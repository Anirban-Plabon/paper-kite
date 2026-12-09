"""Settings that must be in place before QApplication exists: Chromium flags, the GL setup for
a remote display without a GPU, and the pk: URL scheme."""

from __future__ import annotations

import os

SCHEME = b"pk"


def prepare(gpu: bool, devtools_port: int = 0) -> list[str]:
    """Set environment for QtWebEngine. Returns the Chromium flags in use (for the log)."""
    flags = os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", "").split()
    if not gpu:
        # Remote X / VNC with no GPU: draw in software and keep Qt from asking for OpenGL on X.
        flags += ["--disable-gpu", "--disable-gpu-compositing"]
        os.environ.setdefault("QT_XCB_GL_INTEGRATION", "none")
    if hasattr(os, "geteuid") and os.geteuid() == 0:
        flags.append("--no-sandbox")  # Chromium's sandbox refuses to run as root
    if devtools_port:
        os.environ["QTWEBENGINE_REMOTE_DEBUGGING"] = str(devtools_port)
    flags = list(dict.fromkeys(flags))
    os.environ["QTWEBENGINE_CHROMIUM_FLAGS"] = " ".join(flags)
    os.environ.setdefault("QTWEBENGINE_DISABLE_SANDBOX", "1" if "--no-sandbox" in flags else "0")
    return flags


def register_scheme() -> None:
    from PyQt5.QtWebEngineCore import QWebEngineUrlScheme

    if QWebEngineUrlScheme.schemeByName(SCHEME).name():
        return
    s = QWebEngineUrlScheme(SCHEME)
    s.setSyntax(QWebEngineUrlScheme.Syntax.Path)
    s.setFlags(QWebEngineUrlScheme.SecureScheme | QWebEngineUrlScheme.LocalScheme
               | QWebEngineUrlScheme.LocalAccessAllowed)
    QWebEngineUrlScheme.registerScheme(s)


def qt_attributes() -> None:
    from PyQt5.QtCore import QCoreApplication, Qt

    QCoreApplication.setAttribute(Qt.AA_ShareOpenGLContexts)
    QCoreApplication.setAttribute(Qt.AA_EnableHighDpiScaling)
    QCoreApplication.setAttribute(Qt.AA_UseHighDpiPixmaps)


def load_fonts() -> str:
    """Register the bundled Inter font and make it the interface font. Returns the family used."""
    from pathlib import Path

    from PyQt5.QtGui import QFont, QFontDatabase
    from PyQt5.QtWidgets import QApplication

    from .theme import UI_FONT, UI_PX

    folder = Path(__file__).resolve().parent.parent / "web" / "fonts"
    loaded = [QFontDatabase.addApplicationFont(str(f)) for f in sorted(folder.glob("*.ttf"))]
    family = UI_FONT if any(i >= 0 for i in loaded) else QApplication.font().family()
    f = QFont(family)
    f.setPixelSize(UI_PX)
    f.setHintingPreference(QFont.PreferNoHinting)
    # greyscale smoothing: subpixel (coloured) edges tint words and smear over remote displays
    f.setStyleStrategy(QFont.PreferAntialias | QFont.NoSubpixelAntialias)
    QApplication.setFont(f)
    return family
