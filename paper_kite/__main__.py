"""Command line: python -m paper_kite [VAULT] [--self-check] [--devtools] [--debug] [--gpu]."""

from __future__ import annotations

import argparse
import os
import sys


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="paper-kite", description="Offline live markdown editor.")
    p.add_argument("vault", nargs="?", help="folder to open as the vault (default: the last one)")
    p.add_argument("--self-check", action="store_true", help="check this machine and exit")
    p.add_argument("--devtools", type=int, nargs="?", const=9222, default=0, metavar="PORT",
                   help="open Chromium's remote inspector on 127.0.0.1:PORT (default 9222)")
    p.add_argument("--debug", action="store_true", help="also log to the terminal")
    p.add_argument("--gpu", action="store_true", help="allow GPU drawing (off by default)")
    p.add_argument("--offscreen", action="store_true", help="no window system (for checks on a headless shell)")
    args = p.parse_args(argv)

    missing = []
    for mod in ("platformdirs", "watchdog", "qtawesome", "PyQt5.QtWebEngineWidgets"):
        try:
            __import__(mod)
        except ImportError as e:
            missing.append(f"{mod} ({e})")
    if missing:
        print(f"paper-kite: this Python ({sys.executable}) is missing required libraries:\n  "
              + "\n  ".join(missing)
              + "\nUse the Python that has the fixed library list installed, e.g.\n"
                "  PAPER_KITE_PYTHON=/path/to/python ./run.sh", file=sys.stderr)
        return 3

    from .core.config import Paths, Settings
    from .logs import log, setup

    paths = Paths()
    log_path = setup(paths.logs, debug=args.debug)
    settings = Settings.load(paths.settings_file)
    if not os.environ.get("QT_QPA_PLATFORM") and os.environ.get("WAYLAND_DISPLAY") and not args.offscreen:
        # A Wayland session (e.g. WSLg, GNOME): use it directly. Qt5's X11 plugin needs extra
        # xcb system libraries that such machines often lack. Remote X sessions are unaffected.
        os.environ["QT_QPA_PLATFORM"] = "wayland"
    if args.offscreen or (args.self_check and not os.environ.get("DISPLAY") and not os.environ.get("WAYLAND_DISPLAY")):
        os.environ["QT_QPA_PLATFORM"] = "offscreen"

    from .gui import boot

    flags = boot.prepare(gpu=args.gpu or settings.gpu, devtools_port=args.devtools)
    log.info("starting: python %s, flags %s", sys.version.split()[0], " ".join(flags))
    try:
        boot.register_scheme()
        boot.qt_attributes()
        from PyQt5.QtWidgets import QApplication
    except Exception as e:  # Qt missing or system libraries missing
        log.critical("Qt could not start", exc_info=True)
        print(f"paper-kite: Qt could not start: {type(e).__name__}: {e}\n"
              f"Run with --self-check for details. Log: {log_path}", file=sys.stderr)
        return 2

    if args.self_check:
        from .gui import selfcheck

        return selfcheck.run(paths, gpu=args.gpu)

    app = QApplication(sys.argv[:1])
    app.setApplicationName("paper-kite")
    app.setOrganizationName("paper-kite")
    log.info("interface font: %s", boot.load_fonts())

    from .gui.window import MainWindow

    win = MainWindow(paths, settings, log_path, args.vault)
    win.show()
    if args.devtools:
        print(f"Chromium inspector: open http://127.0.0.1:{args.devtools} in a browser on this machine")
    return app.exec_()


if __name__ == "__main__":
    sys.exit(main())
