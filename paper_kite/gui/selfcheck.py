"""--self-check: everything a user can run on the target to see why the app would not work.

Prints one line per check and exits 0 when all pass. Needs no network.
"""

from __future__ import annotations

import hashlib
import importlib
import json
import os
import platform
import sqlite3
import sys
from pathlib import Path

from .scheme import WEB_DIR

REQUIRED = ["PyQt5", "PyQt5.QtWebEngineWidgets", "PyQt5.QtWebChannel", "qtawesome", "watchdog",
            "platformdirs"]


class Report:
    def __init__(self) -> None:
        self.failed = 0

    def line(self, ok: bool | None, name: str, detail: str = "") -> None:
        tag = "PASS" if ok else ("INFO" if ok is None else "FAIL")
        if ok is False:
            self.failed += 1
        print(f"[{tag}] {name}" + (f": {detail}" if detail else ""), flush=True)


def check_files(r: Report) -> None:
    info_path = WEB_DIR / "BUILD_INFO.json"
    try:
        info = json.loads(info_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        r.line(False, "web files", f"cannot read {info_path}: {e}")
        return
    bad = []
    for name, want in info.get("files", {}).items():
        p = WEB_DIR / name
        got = hashlib.sha256(p.read_bytes()).hexdigest() if p.is_file() else "missing"
        if got != want:
            bad.append(name)
    r.line(not bad, "web files match BUILD_INFO.json",
           f"damaged or changed: {', '.join(bad)}" if bad else f"built {info.get('built', '?')}, target {info.get('target')}")


def check_display(r: Report) -> bool:
    """Open a QApplication in a child process: if Qt cannot load its platform plugin it aborts the
    process, so the check must not run in this one. On failure, list missing system libraries."""
    import subprocess

    code = "from PyQt5.QtWidgets import QApplication; QApplication([]); print('ok')"
    try:
        out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    except Exception as e:
        r.line(False, "Qt can open the display", f"{type(e).__name__}: {e}")
        return False
    if out.returncode == 0 and "ok" in out.stdout:
        r.line(True, "Qt can open the display", os.environ.get("QT_QPA_PLATFORM") or "default platform")
        return True
    msg = " ".join(line.strip() for line in out.stderr.splitlines() if "plugin" in line.lower())[:400]
    r.line(False, "Qt can open the display", msg or f"exit code {out.returncode}")
    try:
        import PyQt5

        plugin = Path(PyQt5.__file__).parent / "Qt5" / "plugins" / "platforms" / "libqxcb.so"
        libs = [plugin, Path(PyQt5.__file__).parent / "Qt5" / "lib" / "libQt5XcbQpa.so.5"]
        missing = set()
        for lib in libs:
            if lib.exists():
                ldd = subprocess.run(["ldd", str(lib)], capture_output=True, text=True, timeout=30).stdout
                missing.update(line.split()[0] for line in ldd.splitlines() if "not found" in line)
        if missing:
            print("       system libraries Qt's X11 plugin cannot find (ask the server admin to install):\n"
                  "       " + " ".join(sorted(missing)))
    except Exception:
        pass
    return False


def check_engine(r: Report, timeout_ms: int = 25000) -> None:
    from PyQt5.QtCore import QTimer
    from PyQt5.QtWidgets import QApplication

    from .editor import EditorView

    app = QApplication.instance() or QApplication(sys.argv[:1])
    view = EditorView(log_path="(self-check)")
    view.resize(800, 600)
    view.show()
    result: dict = {}

    def ready() -> None:
        view.run("JSON.stringify(PK.selfTest())", lambda s: (result.update(json.loads(s or "{}")), app.quit()))

    def failed(reason: str) -> None:
        result["error"] = reason
        app.quit()

    view.ready.connect(ready)
    view.failed.connect(failed)
    QTimer.singleShot(timeout_ms, lambda: (result.setdefault("error", "timed out"), app.quit()))
    app.exec_()
    if "error" in result:
        r.line(False, "editor starts in QtWebEngine", result["error"])
        if view.console:
            print("       last console messages:\n       " + "\n       ".join(view.console))
        return
    r.line(None, "browser engine", result.get("userAgent", "?"))
    r.line(bool(result.get("roundTrip")), "editor load / read round trip")
    r.line(result.get("rendered", 0) >= 4, "live preview renders", f"{result.get('rendered')} styled elements")
    r.line(result.get("math", 0) >= 2, "math (KaTeX) renders", f"{result.get('math')} formulas")
    r.line(result.get("tables", 0) >= 2, "tables are drawn for editing", f"{result.get('tables')} cells")
    r.line(bool(result.get("exportOk")), "export renders HTML (table and math)")
    missing = result.get("missing") or []
    r.line(not missing, "JavaScript built-ins present", ", ".join(missing) if missing else "")


def run(paths, gpu: bool) -> int:
    r = Report()
    from .. import __version__

    r.line(None, "paper-kite", __version__)
    r.line(sys.version_info >= (3, 9), "Python version", sys.version.split()[0] + f" ({sys.executable})")
    r.line(None, "system", f"{platform.platform()}, glibc {platform.libc_ver()[1] or '?'}")
    r.line(None, "display", f"DISPLAY={os.environ.get('DISPLAY', '')!r} WAYLAND_DISPLAY="
                            f"{os.environ.get('WAYLAND_DISPLAY', '')!r} QT_QPA_PLATFORM="
                            f"{os.environ.get('QT_QPA_PLATFORM', '')!r}")
    r.line(None, "Chromium flags", os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", ""))
    for mod in REQUIRED:
        try:
            m = importlib.import_module(mod)
            ver = getattr(m, "__version__", "")
            if mod == "PyQt5":
                from PyQt5.QtCore import PYQT_VERSION_STR, QT_VERSION_STR

                ver = f"PyQt {PYQT_VERSION_STR}, Qt {QT_VERSION_STR}"
            r.line(True, f"import {mod}", str(ver))
        except Exception as e:
            r.line(False, f"import {mod}", f"{type(e).__name__}: {e}")
    try:
        con = sqlite3.connect(":memory:")
        con.execute("CREATE VIRTUAL TABLE t USING fts5(x)")
        con.close()
        fts = "FTS5 available"
    except sqlite3.Error:
        fts = "no FTS5 (not needed: search reads the notes into memory)"
    r.line(None, "SQLite", f"{sqlite3.sqlite_version}, {fts}")
    try:
        from PyQt5 import QtPrintSupport  # noqa: F401  (print and the PDF page setup)

        r.line(True, "import PyQt5.QtPrintSupport")
    except Exception as e:
        r.line(None, "import PyQt5.QtPrintSupport", f"printing unavailable ({type(e).__name__}: {e}); PDF export still works")
    try:
        import subprocess

        fonts = subprocess.run(["fc-list", ":", "family"], capture_output=True, text=True, timeout=20).stdout
        fams = sorted({f.split(",")[0].strip() for f in fonts.splitlines() if f.strip()})
        r.line(None, "fonts", f"{len(fams)} families; e.g. {', '.join(fams[:6])}")
    except Exception as e:
        r.line(None, "fonts", f"fc-list not available ({type(e).__name__})")
    for name, folder in (("config", paths.config), ("data", paths.data), ("logs", paths.logs)):
        try:
            folder.mkdir(parents=True, exist_ok=True)
            probe = folder / ".pk-write-test"
            probe.write_text("x")
            probe.unlink()
            r.line(True, f"{name} folder writable", str(folder))
        except OSError as e:
            r.line(False, f"{name} folder writable", f"{folder}: {e}")
    check_files(r)
    if not check_display(r):
        print("       (the editor check needs a working display; skipped)")
    elif not r.failed or os.environ.get("PAPER_KITE_FORCE_ENGINE_CHECK"):
        try:
            check_engine(r)
        except Exception as e:
            r.line(False, "editor starts in QtWebEngine", f"{type(e).__name__}: {e}")
    print(("ALL CHECKS PASSED" if not r.failed else f"{r.failed} CHECK(S) FAILED") +
          f"  (log folder: {paths.logs})")
    return 0 if not r.failed else 1


def web_dir() -> Path:
    return WEB_DIR
