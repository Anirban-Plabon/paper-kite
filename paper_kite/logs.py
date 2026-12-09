"""Logging to a file in the app's log folder. The log is how a problem on an offline server is
diagnosed, so everything that can fail writes here: Python errors, JS console messages, startup."""

from __future__ import annotations

import logging
import logging.handlers
import sys
from pathlib import Path

LOG_NAME = "paper-kite.log"
log = logging.getLogger("paper_kite")


def setup(folder: Path, debug: bool = False) -> Path:
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / LOG_NAME
    log.setLevel(logging.DEBUG)
    fh = logging.handlers.RotatingFileHandler(path, maxBytes=1_000_000, backupCount=3, encoding="utf-8")
    fh.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    fh.setLevel(logging.DEBUG if debug else logging.INFO)
    log.addHandler(fh)
    if debug:
        sh = logging.StreamHandler(sys.stderr)
        sh.setFormatter(logging.Formatter("%(levelname)s %(name)s: %(message)s"))
        log.addHandler(sh)

    def hook(etype, value, tb):  # PyQt5 aborts on an uncaught error in a slot unless this is set
        log.critical("uncaught error", exc_info=(etype, value, tb))
        sys.__excepthook__(etype, value, tb)

    sys.excepthook = hook
    return path
