"""Crash recovery: a journal of text that is not safely on disk yet.

The journal entry is written before each save and removed after it succeeds. Entries that remain
(a crash during save, a save conflict, a disk error) are offered at the next start, and restoring
one always creates a new note: recovery never overwrites a file.
"""

from __future__ import annotations

import hashlib
import json
import time
from dataclasses import dataclass
from pathlib import Path

from .fsutil import atomic_write


@dataclass
class Entry:
    rel: str
    text: str
    ts: float
    reason: str
    file: Path


class Recovery:
    def __init__(self, folder: Path) -> None:
        self.folder = folder
        folder.mkdir(parents=True, exist_ok=True)

    def _file(self, rel: str) -> Path:
        return self.folder / (hashlib.sha1(rel.encode("utf-8")).hexdigest() + ".json")

    def write(self, rel: str, text: str, reason: str = "saving") -> None:
        data = {"rel": rel, "text": text, "ts": time.time(), "reason": reason}
        atomic_write(self._file(rel), json.dumps(data, ensure_ascii=False).encode("utf-8"))

    def clear(self, rel: str) -> None:
        try:
            self._file(rel).unlink()
        except FileNotFoundError:
            pass

    def entries(self) -> list[Entry]:
        out = []
        for f in sorted(self.folder.glob("*.json")):
            try:
                d = json.loads(f.read_text(encoding="utf-8"))
                out.append(Entry(d["rel"], d["text"], float(d["ts"]), d.get("reason", ""), f))
            except (OSError, ValueError, KeyError):
                continue
        return sorted(out, key=lambda e: e.ts)

    def discard(self, entry: Entry) -> None:
        try:
            entry.file.unlink()
        except FileNotFoundError:
            pass
