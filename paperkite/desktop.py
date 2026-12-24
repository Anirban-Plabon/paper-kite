"""Native window, file pickers and the narrow asynchronous Qt WebChannel API."""

from __future__ import annotations

import base64
import json
import os
import shutil
import sys
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from PyQt5.QtCore import (
    QByteArray,
    QMarginsF,
    QObject,
    QSettings,
    QStandardPaths,
    Qt,
    QTimer,
    QUrl,
    pyqtSignal,
    pyqtSlot,
)
from PyQt5.QtGui import (
    QDesktopServices,
    QIcon,
    QOffscreenSurface,
    QOpenGLContext,
    QOpenGLVersionProfile,
    QPageLayout,
    QPageSize,
)
from PyQt5.QtWebChannel import QWebChannel
from PyQt5.QtWebEngineWidgets import QWebEnginePage, QWebEngineSettings, QWebEngineView
from PyQt5.QtWidgets import QApplication, QFileDialog, QMainWindow, QMessageBox

from .vault import MAX_IMAGE, VAULT_METHODS, VaultError, atomic_write, explain
from .workspace import WORKSPACE_METHODS, Workspace

STATIC = Path(__file__).with_name("static")
INDEX = QUrl.fromLocalFile(str((STATIC / "index.html").resolve()))
PAPER_SIZES = {
    "a4": QPageSize.A4,
    "letter": QPageSize.Letter,
    "a5": QPageSize.A5,
    "legal": QPageSize.Legal,
}
EXPORT_TYPES = {"md": "Markdown (*.md)", "html": "HTML (*.html)", "pdf": "PDF (*.pdf)"}


def _fonts(names: list[str]) -> dict[str, str]:
    """Embed only bundled font resources in a standalone HTML document."""
    return {
        path.name: base64.b64encode(path.read_bytes()).decode("ascii")
        for path in (STATIC / "fonts").glob("*.woff2")
        if path.name in names
    }


def _write_export(path: Path, data: bytes, kind: str) -> bool:
    if kind == "pdf" and not data.startswith(b"%PDF-"):
        raise VaultError("Could not render this PDF.")
    atomic_write(path, data)
    return True


class Page(QWebEnginePage):
    def acceptNavigationRequest(self, url, kind, main_frame):
        return (
            main_frame
            and url == INDEX
            and kind in (QWebEnginePage.NavigationTypeOther, QWebEnginePage.NavigationTypeTyped)
        )

    def javaScriptConsoleMessage(self, level, message, line, source):
        if level != self.InfoMessageLevel:
            print(f"{source}:{line} {message}", file=sys.stderr)


class Bridge(QObject):
    result = pyqtSignal(int, str)
    ready = pyqtSignal()
    canClose = pyqtSignal()
    activated = pyqtSignal()

    def __init__(self, window: QMainWindow, workspace: Workspace):
        super().__init__(window)
        self.window = window
        self.workspace = workspace
        self.closing = False
        # All vault operations execute in order, including edits from split panes.
        self.worker = ThreadPoolExecutor(max_workers=1, thread_name_prefix="vault")

    def _run(self, key, function, args):
        try:
            data = function(**args)
            reply = {"ok": True, "data": data}
        except (VaultError, OSError, ValueError) as error:
            code, message = explain(error)
            reply = {"ok": False, "code": code, "message": message}
        except Exception:  # noqa: BLE001 - never leave a pending WebChannel request
            traceback.print_exc()
            reply = {
                "ok": False,
                "code": "error",
                "message": "Paper Kite could not complete this action.",
            }
        self.result.emit(key, json.dumps(reply, separators=(",", ":")))

    @pyqtSlot(int, str, str)
    def request(self, key, operation, payload):
        # Qt may deliver a delayed UI timer between accepting close and destroying
        # the page. At that point the window has already flushed the note buffers.
        if self.closing:
            return
        args = json.loads(payload)
        if operation in VAULT_METHODS:
            function = getattr(self.workspace.vault, operation)
        elif operation in WORKSPACE_METHODS:
            function = getattr(self.workspace, operation)
        elif operation == "choose_link":
            vault = self.workspace.vault
            name, _ = QFileDialog.getOpenFileName(
                self.window, "Link to a file", str(vault.root.parent), "Notes (*.md *.markdown *.mdown);;All files (*)"
            )
            if not name:
                self._run(key, lambda: None, {})
                return
            function = self.workspace.link_path
            args = {"note": args["note"], "target": name}
        elif operation == "start":
            function, args = self.workspace.open, {}
        elif operation == "remember":
            function = self.workspace.remember
        elif operation == "fonts":
            function = _fonts
        elif operation == "export":
            self._export(key, **args)
            return
        elif operation == "switch":
            if args.get("recent"):
                args = {"recent": args["recent"]}
            elif args.get("directory"):
                # "Open folder as vault" from a single note or an outside note.
                args = {"directory": Path(args["directory"]).expanduser()}
            else:
                directory = QFileDialog.getExistingDirectory(
                    self.window,
                    "Open a vault",
                    str(self.workspace.vault.root.parent),
                )
                if not directory:
                    self._run(key, lambda: None, {})
                    return
                args = {"directory": Path(directory)}
            function = self.workspace.open
        elif operation == "choose_image":
            name, _ = QFileDialog.getOpenFileName(
                self.window,
                "Insert an image",
                str(self.workspace.vault.root),
                "Images (*.png *.jpg *.jpeg *.gif *.webp *.bmp)",
            )
            if not name:
                self._run(key, lambda: None, {})
                return
            vault = self.workspace.vault

            def function(note):
                with Path(name).open("rb") as stream:
                    return vault.import_image(note, Path(name).name, stream.read(MAX_IMAGE + 1))

        elif operation == "open_url":
            url = QUrl(args["url"])
            allowed = url.isValid() and url.scheme() in ("http", "https") and url.host()
            if (
                allowed
                and QMessageBox.question(
                    self.window,
                    "Open external link?",
                    f"Open this link in your browser?\n\n{url.toDisplayString()}",
                    QMessageBox.Open | QMessageBox.Cancel,
                    QMessageBox.Cancel,
                )
                == QMessageBox.Open
            ):
                QDesktopServices.openUrl(url)
            self._run(key, lambda: None, {})
            return
        else:
            self.result.emit(key, '{"ok":false,"message":"Unknown action."}')
            return
        self.worker.submit(self._run, key, function, args)

    def _export(self, key, title, kind, text="", paper="a4"):
        if kind not in EXPORT_TYPES or paper not in PAPER_SIZES:
            self.result.emit(key, '{"ok":false,"message":"Unknown export format."}')
            return
        folder = QStandardPaths.writableLocation(QStandardPaths.DownloadLocation)
        suggested = Path(folder) / (Path(title).name + "." + kind)
        name, _ = QFileDialog.getSaveFileName(
            self.window, "Export note", str(suggested), EXPORT_TYPES[kind]
        )
        if not name:
            self._run(key, lambda: False, {})
            return
        path = Path(name)
        if not path.suffix:
            path = path.with_suffix("." + kind)
            if path.exists() or path.is_symlink():
                self.result.emit(key, '{"ok":false,"message":"This file already exists."}')
                return

        def save(data):
            if not self.closing:
                self.worker.submit(
                    self._run, key, _write_export, {"path": path, "data": bytes(data), "kind": kind}
                )

        if kind == "pdf":
            layout = QPageLayout(QPageSize(PAPER_SIZES[paper]), QPageLayout.Portrait, QMarginsF())
            self.window.page.printToPdf(save, layout)
        else:
            save(text.encode("utf-8"))

    @pyqtSlot(str)
    def title(self, value):
        self.window.setWindowTitle(f"{value} · Paper Kite" if value else "Paper Kite")

    @pyqtSlot(str)
    def copy(self, value):
        QApplication.clipboard().setText(value)

    @pyqtSlot()
    def loaded(self):
        self.ready.emit()

    @pyqtSlot()
    def finish(self):
        self.canClose.emit()


class Window(QMainWindow):
    def __init__(self, workspace: Workspace):
        super().__init__()
        self.setWindowTitle("Paper Kite")
        self.setWindowIcon(QIcon(str(STATIC / "kite.svg")))
        self.setMinimumSize(700, 475)
        self.resize(1340, 860)
        geometry = QSettings().value("geometry")
        if isinstance(geometry, QByteArray):
            self.restoreGeometry(geometry)
        self.allow_close = True
        self.view = QWebEngineView(self)
        self.page = Page(self.view)
        self.view.setPage(self.page)
        self.view.iconChanged.connect(self.setWindowIcon)
        self.setCentralWidget(self.view)
        self.channel = QWebChannel(self.page)
        self.bridge = Bridge(self, workspace)
        self.bridge.ready.connect(self._ready)
        self.bridge.canClose.connect(self._finish, Qt.QueuedConnection)
        self.channel.registerObject("vault", self.bridge)
        self.page.setWebChannel(self.channel)
        settings = self.page.settings()
        for option in (
            QWebEngineSettings.LocalContentCanAccessRemoteUrls,
            QWebEngineSettings.JavascriptCanOpenWindows,
            QWebEngineSettings.LocalStorageEnabled,
            QWebEngineSettings.PluginsEnabled,
            QWebEngineSettings.HyperlinkAuditingEnabled,
            QWebEngineSettings.DnsPrefetchEnabled,
            QWebEngineSettings.WebGLEnabled,
        ):
            settings.setAttribute(option, False)
        settings.setUnknownUrlSchemePolicy(QWebEngineSettings.DisallowUnknownUrlSchemes)
        self.view.setContextMenuPolicy(Qt.NoContextMenu)
        self.page.renderProcessTerminated.connect(self._failed)
        self.view.load(INDEX)

    def _ready(self):
        self.allow_close = False

    def _finish(self):
        self.allow_close = True
        QTimer.singleShot(0, self.close)

    def _failed(self, _reason, _code):
        self.allow_close = True
        QMessageBox.warning(
            self, "Editor stopped", "The editor process stopped. Reopen Paper Kite to resume."
        )

    def changeEvent(self, event):
        super().changeEvent(event)
        if (
            event.type() == event.ActivationChange
            and self.isActiveWindow()
            and hasattr(self, "bridge")
            and not self.allow_close
        ):
            self.bridge.activated.emit()

    def closeEvent(self, event):
        if not self.allow_close:
            event.ignore()
            self.page.runJavaScript("window.paperKiteClose()")
            return
        QSettings().setValue("geometry", self.saveGeometry())
        self.bridge.closing = True
        self.bridge.worker.shutdown(wait=True)
        event.accept()


def emulated_gl() -> bool:
    """Whether OpenGL is missing or drawn by the processor. Needs a QApplication."""
    surface = QOffscreenSurface()
    surface.create()
    context = QOpenGLContext()
    if not context.create() or not context.makeCurrent(surface):
        return True
    try:
        profile = QOpenGLVersionProfile()
        profile.setVersion(2, 0)
        functions = context.versionFunctions(profile)
        if functions is None:
            return False
        renderer = functions.glGetString(functions.GL_RENDERER) or ""
    finally:
        context.doneCurrent()
    return any(name in renderer.lower() for name in ("llvmpipe", "softpipe", "swrast", "software"))


def shared_memory() -> int:
    """Free bytes of shared memory."""
    try:
        return shutil.disk_usage("/dev/shm").free
    except OSError:
        return 0


def choose_renderer():
    """Draw without OpenGL where it is only emulated, as in containers and remote desktops.

    Emulated OpenGL redraws the whole window for each blink of the caret. On a 4K screen
    that keeps many processor cores busy and can stall the app. Call before any web view exists.
    """
    if sys.platform != "linux" or "QT_QUICK_BACKEND" in os.environ or not emulated_gl():
        return
    # Without OpenGL whole frames pass through shared memory, and the page crashes when it
    # runs out. Docker allows 64 MB unless told otherwise, too little for a 4K screen.
    if shared_memory() < 512 * 1024 * 1024:
        return
    os.environ["QT_QUICK_BACKEND"] = "software"
    flags = os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", "").split()
    if "--disable-gpu" not in flags:
        os.environ["QTWEBENGINE_CHROMIUM_FLAGS"] = " ".join([*flags, "--disable-gpu"])


def launch(root: Path, only: Path | None = None) -> int:
    QApplication.setAttribute(Qt.AA_EnableHighDpiScaling)
    QApplication.setAttribute(Qt.AA_UseHighDpiPixmaps)
    app = QApplication(["paperkite"])
    app.setOrganizationName("Paper Kite")
    app.setApplicationName("Paper Kite")
    choose_renderer()
    config = Path(QStandardPaths.writableLocation(QStandardPaths.AppConfigLocation))
    window = Window(Workspace(root, config, only))
    window.show()
    return app.exec_()
