"""Watches the vault for outside edits (watchdog) and reports changed note paths to the Qt thread.

inotify does not see edits made from other machines on NFS, so the window also re-checks open
notes when it regains focus and before every save (see MainWindow and NoteStore.save). Set
PAPER_KITE_POLL=1 to use watchdog's polling observer instead of inotify.
"""

from __future__ import annotations

import os

from PyQt5.QtCore import QObject, QTimer, pyqtSignal

from ..core.vault import is_note
from ..logs import log


# Only events that mean the content may have changed. Opened / closed events are ignored: the
# app's own reads would otherwise trigger checks that read the file again, in a loop.
CONTENT_EVENTS = ("modified", "created", "moved", "deleted")
SETTLE_MS = 250  # an editor save is often several events; check once they settle


class VaultWatcher(QObject):
    changed = pyqtSignal(str)  # absolute path of a note whose content may have changed
    _raw = pyqtSignal(str)

    def __init__(self, root: str, parent=None) -> None:
        super().__init__(parent)
        self.root = root
        self.observer = None
        self._dirty: set = set()
        self._timer = QTimer(self)
        self._timer.setSingleShot(True)
        self._timer.timeout.connect(self._emit)
        self._raw.connect(self._collect)
        try:
            from watchdog.events import FileSystemEventHandler

            if os.environ.get("PAPER_KITE_POLL") == "1":
                from watchdog.observers.polling import PollingObserver as Observer
            else:
                from watchdog.observers import Observer

            sig = self._raw

            class Handler(FileSystemEventHandler):
                def on_any_event(self, event):  # runs on watchdog's thread
                    if event.is_directory or event.event_type not in CONTENT_EVENTS:
                        return
                    for p in (getattr(event, "dest_path", None), event.src_path):
                        if p and is_note(p) and "/." not in p[len(root):]:
                            sig.emit(p)  # queued across threads by Qt

            self.observer = Observer()
            self.observer.schedule(Handler(), root, recursive=True)
            self.observer.daemon = True
            self.observer.start()
            log.info("watching %s with %s", root, type(self.observer).__name__)
        except Exception as e:  # e.g. inotify watch limit reached
            log.warning("file watcher unavailable (%s); outside edits are checked on focus and save", e)
            self.observer = None

    def _collect(self, path: str) -> None:
        self._dirty.add(path)
        self._timer.start(SETTLE_MS)

    def _emit(self) -> None:
        paths, self._dirty = self._dirty, set()
        for p in sorted(paths):
            self.changed.emit(p)

    def stop(self) -> None:
        self._timer.stop()
        if self.observer is not None:
            self.observer.stop()
            self.observer.join(timeout=2)
            self.observer = None
