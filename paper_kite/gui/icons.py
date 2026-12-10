"""Lucide line icons (bundled SVGs in paper_kite/web/icons), coloured for the current theme.

Each SVG uses stroke="currentColor"; the colour is put in before Qt renders it, and the result is
cached per (name, colour). Also writes theme-coloured copies for style sheet url() use.
"""

from __future__ import annotations

from pathlib import Path

from PyQt5.QtCore import QByteArray, QRectF, QSize, Qt
from PyQt5.QtGui import QIcon, QPainter, QPixmap
from PyQt5.QtSvg import QSvgRenderer

from ..logs import log
from .scheme import WEB_DIR
from .theme import tokens

ICON_DIR = WEB_DIR / "icons"

NAMES = {
    "vault": "library",
    "new-note": "file-plus",
    "new-folder": "folder-plus",
    "switcher": "file-search",
    "search": "text-search",
    "outline": "list-tree",
    "backlinks": "link",
    "link": "link",
    "tags": "hash",
    "palette": "command",
    "history": "history",
    "export": "download",
    "print": "printer",
    "pdf": "download",
    "html": "file-code",
    "markdown": "file-type",
    "split": "columns-2",
    "side": "panel-right",
    "more": "ellipsis",
    "plus": "plus",
    "minus": "minus",
    "untrash": "archive-restore",
    "tidy": "wand-sparkles",
    "compose": "square-pen",
    "collapse": "panel-left-close",
    "sliders": "sliders-horizontal",
    "help": "circle-help",
    "image": "images",
    "logo": "feather",
    "live": "eye",
    "source": "code-xml",
    "dark": "moon",
    "light": "sun",
    "settings": "settings",
    "note": "file-text",
    "folder": "folder",
    "folder-open": "folder-open",
    "rename": "pencil",
    "trash": "trash-2",
    "close": "x",
    "warning": "triangle-alert",
    "restore": "rotate-ccw",
    "files": "panel-left",
    "chevron-right": "chevron-right",
    "chevron-down": "chevron-down",
}

STROKE = "1.75"  # paper-pile's line weight
_theme = "light"
_cache: dict = {}


def set_theme(theme: str) -> None:
    global _theme
    _theme = theme


def _svg(name: str, color: str, stroke: str = STROKE) -> bytes:
    data = (ICON_DIR / f"{NAMES.get(name, name)}.svg").read_text(encoding="utf-8")
    return (data.replace("currentColor", color)
                .replace('stroke-width="2"', f'stroke-width="{stroke}"')).encode("utf-8")


def icon(name: str, color: str | None = None, role: str = "text") -> QIcon:
    """`role` picks a token colour (text, muted, accent...) when `color` is not given."""
    t = tokens(_theme)
    color = color or t.get(role, t["text"])
    key = (name, color)
    if key in _cache:
        return _cache[key]
    ic = QIcon()
    try:
        renderer = QSvgRenderer(QByteArray(_svg(name, color)))
        for size in (14, 16, 18, 20, 28, 32, 36, 40):
            pm = QPixmap(size, size)
            pm.fill(Qt.transparent)
            p = QPainter(pm)
            p.setRenderHint(QPainter.Antialiasing)
            renderer.render(p, QRectF(0, 0, size, size))
            p.end()
            ic.addPixmap(pm)
        dis = icon_pixmaps(name, t["faint"])
        for pm in dis:
            ic.addPixmap(pm, QIcon.Disabled)
    except Exception as e:  # a missing file must not stop the app
        log.warning("icon %s unavailable: %s", name, e)
    _cache[key] = ic
    return ic


def icon_pixmaps(name: str, color: str) -> list:
    renderer = QSvgRenderer(QByteArray(_svg(name, color)))
    out = []
    for size in (16, 18, 20, 32, 36, 40):
        pm = QPixmap(size, size)
        pm.fill(Qt.transparent)
        p = QPainter(pm)
        p.setRenderHint(QPainter.Antialiasing)
        renderer.render(p, QRectF(0, 0, size, size))
        p.end()
        out.append(pm)
    return out


def write_art(folder: Path, theme: str) -> Path:
    """Theme-coloured SVG files for the style sheet (tree chevrons). Returns their folder."""
    t = tokens(theme)
    out = folder / theme
    out.mkdir(parents=True, exist_ok=True)
    for name in ("chevron-right", "chevron-down"):
        (out / f"{name}.svg").write_bytes(_svg(name, t["muted"], stroke="2"))
    return out


ICON_SIZE = QSize(18, 18)
SMALL = QSize(16, 16)
