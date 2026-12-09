"""The editor area: one QWebEngineView running the CodeMirror bundle, a QWebChannel bridge, a
startup watchdog and a native error panel that replaces the web view if it does not start."""

from __future__ import annotations

import base64
import binascii
import json
from collections import deque
from typing import Callable

from PyQt5.QtCore import QObject, Qt, QTimer, QUrl, pyqtSignal, pyqtSlot
from PyQt5.QtGui import QGuiApplication
from PyQt5.QtWebChannel import QWebChannel
from PyQt5.QtWebEngineWidgets import QWebEnginePage, QWebEngineProfile, QWebEngineView
from PyQt5.QtWidgets import (
    QFrame, QHBoxLayout, QLabel, QMenu, QPlainTextEdit, QPushButton, QStackedWidget, QVBoxLayout, QWidget,
)

from ..logs import log
from .boot import SCHEME
from .scheme import SchemeHandler

BOOT_TIMEOUT_MS = 20000
EDITOR_URL = "pk:/editor.html"

_LEVELS = {0: "info", 1: "warning", 2: "error"}


class Bridge(QObject):
    """Slots called from JavaScript (window.bridge.<slot>). Signal names differ from the slot
    names on purpose: QWebChannel exposes both to JS, and a shared name would clash."""

    booted = pyqtSignal()
    changed = pyqtSignal(str, str)
    wikilinkClicked = pyqtSignal(str, str)
    urlClicked = pyqtSignal(str)
    commandRequested = pyqtSignal(str)
    jsFailed = pyqtSignal(str)
    relayed = pyqtSignal(str, str)  # doc id, change set (JSON) for the other side of a split
    tagClicked = pyqtSignal(str)
    image_saver: Callable[[str, bytes, str], str] | None = None  # (doc id, bytes, name) -> link path
    paster: Callable[[str, str], str] | None = None  # (html, text) -> JSON {md, own}
    embedder: Callable[[str, str], str] | None = None  # (target, from doc) -> JSON {rel, title, text} or ""
    alignChanged = pyqtSignal(str, str)  # doc id, JSON {note, blocks}
    pageMoved = pyqtSignal(str, int, int, int)  # doc id, break line (0: none), page start line, target line

    @pyqtSlot(str, str, result=str, name="smartPaste")
    def on_smart_paste(self, html: str, text: str) -> str:
        if self.paster is None:
            return ""
        try:
            return self.paster(html, text)
        except Exception as e:  # a paste must never break the editor
            log.error("smart paste failed: %s", e)
            return ""

    @pyqtSlot(str, str, result=str, name="embedText")
    def on_embed_text(self, target: str, from_id: str) -> str:
        return self.embedder(target, from_id) if self.embedder else ""

    @pyqtSlot(str, str, name="alignChange")
    def on_align_change(self, doc_id: str, data: str) -> None:
        self.alignChanged.emit(doc_id, data)

    @pyqtSlot(str, int, int, int, name="movePage")
    def on_move_page(self, doc_id: str, break_line: int, start: int, target: int) -> None:
        self.pageMoved.emit(doc_id, break_line, start, target)

    @pyqtSlot(str, str, name="relay")
    def on_relay(self, doc_id: str, changes: str) -> None:
        self.relayed.emit(doc_id, changes)

    @pyqtSlot(str, name="openTag")
    def on_open_tag(self, tag: str) -> None:
        self.tagClicked.emit(tag)

    @pyqtSlot(str, str, str, result=str, name="saveImage")
    def on_save_image(self, doc_id: str, b64: str, name: str) -> str:
        """A pasted or dropped image: store it and return the path to link, or "" on failure."""
        if self.image_saver is None:
            return ""
        try:
            data = base64.b64decode(b64.encode("ascii"), validate=False)
        except (binascii.Error, ValueError) as e:
            log.warning("pasted image unreadable: %s", e)
            return ""
        return self.image_saver(doc_id, data, name) or ""

    @pyqtSlot(name="ready")
    def on_ready(self) -> None:
        self.booted.emit()

    @pyqtSlot(str, str, name="docChanged")
    def on_doc_changed(self, doc_id: str, text: str) -> None:
        self.changed.emit(doc_id, text)

    @pyqtSlot(str, str, name="openWikilink")
    def on_open_wikilink(self, target: str, from_id: str) -> None:
        self.wikilinkClicked.emit(target, from_id)

    @pyqtSlot(str, name="openUrl")
    def on_open_url(self, href: str) -> None:
        self.urlClicked.emit(href)

    @pyqtSlot(str, name="command")
    def on_command(self, name: str) -> None:
        self.commandRequested.emit(name)

    @pyqtSlot(str, name="jsError")
    def on_js_error(self, msg: str) -> None:
        log.error("js error: %s", msg)
        self.jsFailed.emit(msg)


class Page(QWebEnginePage):
    def __init__(self, profile, parent, console: deque) -> None:
        super().__init__(profile, parent)
        self.console = console

    def javaScriptConsoleMessage(self, level, message, line, source):  # noqa: N802 (Qt name)
        lvl = _LEVELS.get(int(level), "info")
        entry = f"[{lvl}] {message} ({source}:{line})"
        self.console.append(entry)
        (log.error if lvl == "error" else log.info)("js console %s", entry)

    def acceptNavigationRequest(self, url, nav_type, is_main):  # noqa: N802 (Qt name)
        # The page never navigates away from the editor; links are handled through the bridge.
        if url.scheme() == SCHEME.decode() or nav_type == QWebEnginePage.NavigationTypeTyped:
            return True
        log.info("blocked navigation to %s", url.toString())
        return False


class ErrorPanel(QFrame):
    retry = pyqtSignal()

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.setObjectName("errorPanel")
        lay = QVBoxLayout(self)
        lay.setContentsMargins(40, 40, 40, 40)
        self.title = QLabel("The editor could not start")
        self.title.setObjectName("title")
        self.hint = QLabel()
        self.hint.setObjectName("muted")
        self.hint.setWordWrap(True)
        self.details = QPlainTextEdit()
        self.details.setReadOnly(True)
        row = QHBoxLayout()
        copy = QPushButton("Copy details")
        copy.clicked.connect(lambda: QGuiApplication.clipboard().setText(self.details.toPlainText()))
        again = QPushButton("Try again")
        again.setObjectName("primary")
        again.clicked.connect(self.retry.emit)
        row.addStretch(1)
        row.addWidget(copy)
        row.addWidget(again)
        lay.addWidget(self.title)
        lay.addWidget(self.hint)
        lay.addWidget(self.details, 1)
        lay.addLayout(row)

    def show_error(self, reason: str, details: str, log_path: str) -> None:
        self.hint.setText(
            f"{reason}\n\nYour notes are not affected. The window still works; only the editor "
            f"area failed. Run  ./run.sh --self-check  in a terminal for a full report.\n"
            f"Log file: {log_path}"
        )
        self.details.setPlainText(details)


class EditorView(QWidget):
    """Owns the web view. Calls made before the page is ready are queued."""

    ready = pyqtSignal()
    failed = pyqtSignal(str)

    def __init__(self, log_path: str, parent=None) -> None:
        super().__init__(parent)
        self.log_path = log_path
        self.console: deque = deque(maxlen=60)
        self.bridge = Bridge()
        self._ready = False
        self._queue: list[tuple[str, Callable | None]] = []
        self._booted_once = False
        self._dead = False  # after shutdown(), replies from the page are dropped
        self.blocks: list = []  # the slash menu's blocks and formats, for the right-click menu
        self.formats: list = []

        self.stack = QStackedWidget(self)
        lay = QVBoxLayout(self)
        lay.setContentsMargins(0, 0, 0, 0)
        lay.addWidget(self.stack)

        profile = QWebEngineProfile.defaultProfile()
        if not profile.urlSchemeHandler(SCHEME):
            self._handler = SchemeHandler(profile)
            profile.installUrlSchemeHandler(SCHEME, self._handler)
        self.view = QWebEngineView(self)
        self.page = Page(profile, self.view, self.console)
        self.view.setPage(self.page)
        self.channel = QWebChannel(self.page)
        self.channel.registerObject("bridge", self.bridge)
        self.page.setWebChannel(self.channel)
        # Chromium's own menu offers Back / Reload / View source; show only editing actions.
        self.view.setContextMenuPolicy(Qt.CustomContextMenu)
        self.view.customContextMenuRequested.connect(self._context_menu)
        self.errors = ErrorPanel(self)
        self.errors.retry.connect(self.reload)
        self.stack.addWidget(self.view)
        self.stack.addWidget(self.errors)

        self.bridge.booted.connect(self._on_ready)
        self.page.loadFinished.connect(self._on_load_finished)
        self.page.renderProcessTerminated.connect(self._on_crash)
        self.watchdog = QTimer(self)
        self.watchdog.setSingleShot(True)
        self.watchdog.timeout.connect(lambda: self._fail("The editor page did not finish starting in time."))
        self.reload()

    def _context_menu(self, pos) -> None:
        """Right-click: link actions, Cut / Copy / Paste on top (as in paper-pile), then Format and
        Insert (the slash menu's blocks). Asks the page what is under the mouse first."""
        if not self._ready:
            return
        self.run(f"JSON.stringify(PK.contextAt({int(pos.x())}, {int(pos.y())}))",
                 lambda r: self._show_menu(pos, json.loads(r) if r else None))

    def _show_menu(self, pos, ctx: dict | None) -> None:
        from . import icons  # here: icons needs a QApplication, the self-check imports this module early

        ctx = ctx or {}
        menu = QMenu(self)
        P = QWebEnginePage
        if ctx.get("wiki"):
            menu.addAction(icons.icon("link"), "Open link",
                           lambda: self.bridge.wikilinkClicked.emit(ctx["wiki"], ctx.get("id") or ""))
        if ctx.get("url"):
            menu.addAction(icons.icon("link"), "Open link", lambda: self.bridge.urlClicked.emit(ctx["url"]))
            menu.addAction("Copy link address", lambda: QGuiApplication.clipboard().setText(ctx["url"]))
        if ctx.get("wiki") or ctx.get("url"):
            menu.addSeparator()
        for act, label in ((P.Cut, "Cut"), (P.Copy, "Copy"), (P.Paste, "Paste")):
            a = self.page.action(act)
            a.setText(label)
            menu.addAction(a)
        if not ctx.get("readonly") and not ctx.get("table") and ctx.get("id") is not None:
            menu.addSeparator()
            fmt = menu.addMenu("Format")
            for f in self.formats:
                fmt.addAction(f["label"], lambda i=f["id"]: self.call("format", i))
            col = fmt.addMenu("Text colour")
            for name in ("gray", "red", "orange", "yellow", "green", "blue", "purple", "pink"):
                col.addAction(name.capitalize(), lambda n=name: self.call("color", n))
            col.addSeparator()
            col.addAction("No colour", lambda: self.call("color", ""))
            al = fmt.addMenu("Align block")
            for a in ("left", "center", "right", "justify"):
                al.addAction(icons.icon("align-" + a), a.capitalize(), lambda x=a: self.call("alignBlock", x))
            al.addSeparator()
            al.addAction("As the note", lambda: self.call("alignBlock", "default"))
            menu.addAction("Add comment", lambda: self.call("addComment"))
            ins = menu.addMenu("Insert")
            for b in self.blocks:
                ins.addAction(b["label"], lambda i=b["id"]: self.call("insert", i))
        menu.addSeparator()
        for act, label in ((P.Undo, "Undo"), (P.Redo, "Redo"), (None, None), (P.SelectAll, "Select all")):
            if act is None:
                menu.addSeparator()
                continue
            a = self.page.action(act)
            a.setText(label)
            menu.addAction(a)
        menu.exec_(self.view.mapToGlobal(pos))

    # -- lifecycle ----------------------------------------------------------------------------

    def reload(self) -> None:
        self._ready = False
        self.stack.setCurrentWidget(self.view)
        self.watchdog.start(BOOT_TIMEOUT_MS)
        log.info("loading editor page %s", EDITOR_URL)
        self.view.load(QUrl(EDITOR_URL))

    def _on_load_finished(self, ok: bool) -> None:
        if not ok and not self._ready:
            self._fail("The editor page failed to load (missing or damaged web files?).")

    def _on_ready(self) -> None:
        self.watchdog.stop()
        self._ready = True
        log.info("editor ready")
        queued, self._queue = self._queue, []
        restarted = self._booted_once
        self._booted_once = True
        for js, cb in queued:
            self._run_now(js, cb)
        self._run_now("JSON.stringify([PK.blocks(), PK.formats()])", self._got_menus)
        self.ready.emit()
        if restarted:
            log.info("editor restarted")

    def _got_menus(self, r) -> None:
        try:
            self.blocks, self.formats = json.loads(r or "[[], []]")
        except ValueError:
            pass

    def _on_crash(self, status, code) -> None:
        self._fail(f"The editor process stopped (status {int(status)}, exit code {code}).")

    def _fail(self, reason: str) -> None:
        self.watchdog.stop()
        self._ready = False
        log.error("editor failed: %s", reason)
        details = "Last messages from the editor page:\n" + ("\n".join(self.console) or "(none)")
        self.errors.show_error(reason, details, self.log_path)
        self.stack.setCurrentWidget(self.errors)
        self.failed.emit(reason)

    @property
    def is_ready(self) -> bool:
        return self._ready

    # -- calls into JS ------------------------------------------------------------------------

    def run(self, js: str, callback: Callable | None = None) -> None:
        if self._ready:
            self._run_now(js, callback)
        else:
            self._queue.append((js, callback))

    def _run_now(self, js: str, callback: Callable | None) -> None:
        if callback is None:
            self.page.runJavaScript(js)
        else:
            self.page.runJavaScript(js, lambda r: None if self._dead else callback(r))

    def shutdown(self) -> None:
        """The window is closing: ignore any reply that arrives later."""
        self._dead = True
        self.watchdog.stop()

    def call(self, fn: str, *args, callback: Callable | None = None) -> None:
        self.run(f"PK.{fn}({', '.join(json.dumps(a) for a in args)})", callback)

    def open(self, doc_id: str, text: str) -> None:
        self.call("open", doc_id, text)

    def show_doc(self, doc_id: str) -> None:
        self.call("show", doc_id)

    def close_doc(self, doc_id: str) -> None:
        self.call("close", doc_id)

    def rename_doc(self, old: str, new: str) -> None:
        self.call("rename", old, new)

    def external_change(self, doc_id: str, text: str, callback: Callable) -> None:
        self.call("externalChange", doc_id, text, callback=callback)

    def flush_all(self, callback: Callable) -> None:
        if not self._ready:
            callback({})
            return
        self.run("PK.flushAll()", lambda r: callback(r or {}))

    def set_live(self, on: bool) -> None:
        self.call("setLive", bool(on))

    def set_theme(self, css: dict, dark: bool) -> None:
        self.call("setTheme", css, bool(dark))

    def find(self) -> None:
        self.call("find")

    def set_line_numbers(self, on: bool) -> None:
        self.call("setLineNumbers", bool(on))

    def focus_editor(self) -> None:
        self.view.setFocus()
        self.call("focus")
