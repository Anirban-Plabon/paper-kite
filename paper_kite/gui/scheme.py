"""Serves the editor's files at pk:/... from Python.

Chromium could not load the page from file:// on a 9p/drvfs mount in testing, and the target may
keep the app on NFS. Reading the files in Python avoids file-system quirks and needs no network
port. Served are: files inside paper_kite/web, Qt's own qwebchannel.js, images of the open vault
at pk:/vault/<path> (image types only), and export pages kept in memory at pk:/export/<id>.html.
"""

from __future__ import annotations

import mimetypes
import uuid
from pathlib import Path

from PyQt5.QtCore import QBuffer, QByteArray, QFile, QIODevice, QUrl
from PyQt5.QtWebEngineCore import QWebEngineUrlRequestJob, QWebEngineUrlSchemeHandler

from ..logs import log

WEB_DIR = Path(__file__).resolve().parent.parent / "web"
TYPES = {".html": b"text/html", ".js": b"application/javascript", ".css": b"text/css",
         ".json": b"application/json", ".svg": b"image/svg+xml", ".woff2": b"font/woff2",
         ".png": b"image/png", ".jpg": b"image/jpeg", ".jpeg": b"image/jpeg", ".gif": b"image/gif",
         ".webp": b"image/webp", ".bmp": b"image/bmp", ".ttf": b"font/ttf"}
IMAGE_TYPES = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp")

_vault_root: Path | None = None
_pages: dict[str, bytes] = {}


def set_vault(root: Path | None) -> None:
    """The vault whose images pk:/vault/... serves (None: no vault open)."""
    global _vault_root
    _vault_root = Path(root).resolve() if root else None


def put_page(html: str) -> str:
    """Keep an export page in memory and return its pk: URL (setHtml is limited to 2 MB)."""
    key = uuid.uuid4().hex
    _pages[key] = html.encode("utf-8")
    return f"pk:/export/{key}.html"


def drop_page(url: str) -> None:
    _pages.pop(url.rsplit("/", 1)[-1].split(".", 1)[0], None)


def vault_file(rel: str) -> Path | None:
    """The vault image a pk:/vault/ request asks for, or None if it is not allowed."""
    if _vault_root is None or not rel.lower().endswith(IMAGE_TYPES):
        return None
    target = (_vault_root / rel).resolve()
    if _vault_root not in target.parents or not target.is_file():
        return None
    return target


def _qwebchannel_js() -> bytes:
    f = QFile(":/qtwebchannel/qwebchannel.js")
    if not f.open(QIODevice.ReadOnly):
        return b""
    data = bytes(f.readAll())
    f.close()
    return data


class SchemeHandler(QWebEngineUrlSchemeHandler):
    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self._qwc = _qwebchannel_js()

    def requestStarted(self, job: QWebEngineUrlRequestJob) -> None:  # noqa: N802 (Qt name)
        path = job.requestUrl().path(QUrl.FullyDecoded).lstrip("/")
        if path == "qwebchannel.js":
            data, mime = self._qwc, b"application/javascript"
        elif path.startswith("vault/"):
            target = vault_file(path[len("vault/"):])
            if target is None:
                job.fail(QWebEngineUrlRequestJob.UrlNotFound)
                return
            try:
                data = target.read_bytes()
            except OSError:
                job.fail(QWebEngineUrlRequestJob.UrlNotFound)
                return
            mime = TYPES.get(target.suffix.lower(), b"application/octet-stream")
        elif path.startswith("export/"):
            data = _pages.get(path[len("export/"):].split(".", 1)[0])
            if data is None:
                job.fail(QWebEngineUrlRequestJob.UrlNotFound)
                return
            mime = b"text/html"
        else:
            target = (WEB_DIR / path).resolve()
            if WEB_DIR not in target.parents or not target.is_file():
                log.warning("pk: not found: %s", path)
                job.fail(QWebEngineUrlRequestJob.UrlNotFound)
                return
            data = target.read_bytes()
            mime = TYPES.get(target.suffix) or (mimetypes.guess_type(target.name)[0] or "application/octet-stream").encode()
        buf = QBuffer(job)
        buf.setData(QByteArray(data))
        buf.open(QIODevice.ReadOnly)
        job.reply(mime, buf)
