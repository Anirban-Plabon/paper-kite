"""Export a note as HTML, PDF or Markdown, and print it.

The editor page renders the note to HTML with the same parser it edits with (PK.renderHtml), so
the export shows what the editor shows. PDF and print load that HTML into a hidden page of the same
engine. An HTML file is self-contained: images and KaTeX fonts are embedded as data URLs; the
interface font is not (the file falls back to the reader's sans-serif).
"""

from __future__ import annotations

import base64
import html
import re
from pathlib import Path
from typing import Callable

from PyQt5.QtCore import QMarginsF, QObject, QTimer, QUrl
from PyQt5.QtGui import QPageLayout, QPageSize
from PyQt5.QtWebEngineWidgets import QWebEnginePage, QWebEngineProfile

from ..logs import log
from . import scheme
from .scheme import WEB_DIR

LOAD_TIMEOUT_MS = 20000
SETTLE_MS = 400  # after loading: let fonts and images finish before printing


def page_html(body: str, title: str, math: bool, standalone: bool) -> str:
    """A full HTML document around a rendered note."""
    css = (WEB_DIR / "export.css").read_text(encoding="utf-8")
    head = [f"<meta charset=\"utf-8\"><title>{html.escape(title)}</title>"]
    if standalone:
        css = re.sub(r"@font-face\s*\{[^}]*\}\s*", "", css)  # no font files next to a lone .html
        if math:
            head.append("<style>" + _katex_inline_css() + "</style>")
        body = _inline_images(body)
    else:
        head.append('<base href="pk:/">')
        if math:
            head.append('<link rel="stylesheet" href="katex/katex.min.css">')
    head.append("<style>" + css + "</style>")
    return ("<!DOCTYPE html>\n<html><head>" + "".join(head) + "</head>\n<body>\n" + body + "</body></html>\n")


def _katex_inline_css() -> str:
    folder = WEB_DIR / "katex"
    css = (folder / "katex.min.css").read_text(encoding="utf-8")

    def font(m: re.Match) -> str:
        p = folder / m.group(1)
        if not p.is_file():
            return "url()"
        return "url(data:font/woff2;base64," + base64.b64encode(p.read_bytes()).decode("ascii") + ")"

    css = re.sub(r"url\((fonts/[^)]+\.woff2)\)", font, css)
    # drop the woff / ttf fallbacks: they are not shipped
    return re.sub(r",\s*url\(fonts/[^)]+\.(?:woff|ttf)\)\s*format\(\"(?:woff|truetype)\"\)", "", css)


def _inline_images(body: str) -> str:
    def sub(m: re.Match) -> str:
        url = html.unescape(m.group(1))
        target = scheme.vault_file(QUrl(url).path(QUrl.FullyDecoded).lstrip("/")[len("vault/"):])
        if target is None:
            return m.group(0)
        mime = scheme.TYPES.get(target.suffix.lower(), b"application/octet-stream").decode()
        return 'src="data:' + mime + ";base64," + base64.b64encode(target.read_bytes()).decode("ascii") + '"'

    return re.sub(r'src="(pk:/vault/[^"]+)"', sub, body)


class PagePrinter(QObject):
    """Loads export HTML into a hidden page, then makes a PDF or prints it. One job at a time."""

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.page: QWebEnginePage | None = None
        self.url = ""
        self._printer = None  # kept alive until printing finishes

    def _load(self, doc: str, then: Callable[[QWebEnginePage], None], fail: Callable[[str], None]) -> None:
        """Load the page; once loaded, wait for its layout script (window.pkReady) if it has one."""
        self._cleanup()
        self.page = QWebEnginePage(QWebEngineProfile.defaultProfile(), self)
        self.url = scheme.put_page(doc)
        state = {"done": False}
        timer = QTimer(self)
        timer.setSingleShot(True)

        def finished(ok: bool) -> None:
            if state["done"]:
                return
            state["done"] = True
            timer.stop()
            if not ok:
                fail("The page for printing did not load.")
                return
            QTimer.singleShot(SETTLE_MS, lambda: wait_ready(0))

        def wait_ready(tries: int) -> None:
            page = self.page
            if page is None:
                return

            def got(r) -> None:
                if r or tries > 80:  # laid out (or no layout script: plain HTML), or 20 s passed
                    then(page)
                else:
                    QTimer.singleShot(250, lambda: wait_ready(tries + 1))

            page.runJavaScript("!document.getElementById('pk-sheets') || window.pkReady === true", got)

        def timeout() -> None:
            if not state["done"]:
                state["done"] = True
                fail("The page for printing took too long to load.")

        timer.timeout.connect(timeout)
        timer.start(LOAD_TIMEOUT_MS)
        self.page.loadFinished.connect(finished)
        self.page.load(QUrl(self.url))

    def _cleanup(self) -> None:
        if self.url:
            scheme.drop_page(self.url)
            self.url = ""
        if self.page is not None:
            self.page.deleteLater()
            self.page = None

    def pdf(self, doc: str, path: str, done: Callable[[bool, str], None], paper: str = "A4") -> None:
        # the sheets carry their own margins (paginate.js), so the PDF page has none
        size = QPageSize(QPageSize.Letter if paper == "Letter" else QPageSize.A4)
        layout = QPageLayout(size, QPageLayout.Portrait, QMarginsF(0, 0, 0, 0), QPageLayout.Millimeter)

        def go(page: QWebEnginePage) -> None:
            def finished(p: str, ok: bool) -> None:
                page.pdfPrintingFinished.disconnect(finished)
                self._cleanup()
                done(ok, "" if ok else f"Could not write {p}")

            page.pdfPrintingFinished.connect(finished)
            page.printToPdf(path, layout)

        self._load(doc, go, lambda msg: (self._cleanup(), done(False, msg)))

    def print(self, doc: str, printer, done: Callable[[bool, str], None]) -> None:
        self._printer = printer

        def go(page: QWebEnginePage) -> None:
            def finished(ok: bool) -> None:
                self._printer = None
                self._cleanup()
                done(ok, "" if ok else "Printing failed or was cancelled.")

            try:
                page.print(printer, finished)
            except Exception as e:  # no print support on this system
                log.error("print failed: %s", e)
                finished(False)

        self._load(doc, go, lambda msg: (self._cleanup(), done(False, msg)))


def write_text(path: str, text: str) -> None:
    Path(path).write_text(text, encoding="utf-8")
