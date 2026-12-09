"""Open notes and safe saving.

Every open note remembers the fingerprint of the bytes it was loaded from (or last wrote). A save
first compares that with the disk: if the file changed outside the app, the save is refused as a
conflict and the text goes to the recovery journal. An outside edit is never overwritten without
the user choosing "Keep mine", and then the disk version is kept in history first.

Line endings and a UTF-8 BOM are preserved. A note that is not valid UTF-8 opens read-only.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

from .fsutil import atomic_write, fingerprint, is_utf8
from .history import History
from .recovery import Recovery
from .vault import Vault

BOM = b"\xef\xbb\xbf"


@dataclass
class OpenNote:
    rel: str
    fp: str  # fingerprint of the disk bytes we last read or wrote
    saved_text: str  # editor text that matches the disk (LF line endings, no BOM)
    crlf: bool = False
    bom: bool = False
    readonly: bool = False
    conflict: bool = False


class SaveResult:
    SAVED = "saved"
    UNCHANGED = "unchanged"
    CONFLICT = "conflict"
    READONLY = "readonly"
    MISSING = "missing"


def _decode(data: bytes) -> tuple[str, bool, bool, bool]:
    """bytes -> (editor text, crlf, bom, readonly)."""
    readonly = not is_utf8(data)
    bom = data.startswith(BOM)
    if bom:
        data = data[len(BOM):]
    text = data.decode("utf-8", errors="replace")
    crlf = "\r\n" in text
    if crlf:
        text = text.replace("\r\n", "\n")
    return text, crlf, bom, readonly


class NoteStore:
    def __init__(self, vault: Vault, history: History, recovery: Recovery) -> None:
        self.vault = vault
        self.history = history
        self.recovery = recovery
        self.open_notes: dict[str, OpenNote] = {}

    def _encode(self, note: OpenNote, text: str) -> bytes:
        if note.crlf:
            text = text.replace("\n", "\r\n")
        data = text.encode("utf-8")
        return BOM + data if note.bom else data

    def open(self, rel: str) -> OpenNote:
        data = self.vault.abs(rel).read_bytes()
        text, crlf, bom, readonly = _decode(data)
        note = OpenNote(rel, fingerprint(data), text, crlf, bom, readonly)
        self.open_notes[rel] = note
        if not readonly:
            self.history.add(rel, text, pin=True)
        return note

    def close(self, rel: str) -> None:
        self.open_notes.pop(rel, None)

    def disk_fingerprint(self, rel: str) -> str | None:
        try:
            return fingerprint(self.vault.abs(rel).read_bytes())
        except FileNotFoundError:
            return None

    def save(self, rel: str, text: str) -> str:
        note = self.open_notes[rel]
        if note.readonly:
            return SaveResult.READONLY
        if text == note.saved_text and not note.conflict:
            return SaveResult.UNCHANGED
        disk = self.disk_fingerprint(rel)
        if disk is None:
            self.recovery.write(rel, text, reason="note missing on disk")
            return SaveResult.MISSING
        if disk != note.fp or note.conflict:
            note.conflict = True
            self.recovery.write(rel, text, reason="changed outside paper-kite")
            return SaveResult.CONFLICT
        self._write(note, text)
        return SaveResult.SAVED

    def _write(self, note: OpenNote, text: str) -> None:
        self.recovery.write(note.rel, text)
        data = self._encode(note, text)
        atomic_write(self.vault.abs(note.rel), data)
        note.fp = fingerprint(data)
        note.saved_text = text
        note.conflict = False
        self.history.add(note.rel, text)
        self.recovery.clear(note.rel)

    def rewrite(self, rel: str, text: str) -> bool:
        """Write new text for an app-made change (links that follow a moved note).

        An open note is written only while it is in step with the disk; a closed one keeps its
        line endings and BOM. The old text stays in history. Returns False when skipped.
        """
        note = self.open_notes.get(rel)
        if note is not None:
            if note.readonly or note.conflict or self.disk_fingerprint(rel) != note.fp:
                return False
            self.history.add(rel, note.saved_text, pin=True)
            self._write(note, text)
            return True
        path = self.vault.abs(rel)
        data = path.read_bytes()
        old, crlf, bom, readonly = _decode(data)
        if readonly:
            return False
        tmp = OpenNote(rel, fingerprint(data), old, crlf, bom)
        self.history.add(rel, old, pin=True)
        atomic_write(path, self._encode(tmp, text))
        self.history.add(rel, text, pin=True)
        return True

    def keep_mine(self, rel: str, text: str) -> None:
        """Resolve a conflict by writing the editor text. The disk version goes to history first."""
        note = self.open_notes[rel]
        path = self.vault.abs(rel)
        if path.exists():
            disk_text, _, _, ro = _decode(path.read_bytes())
            if not ro:
                self.history.add(rel, disk_text, pin=True)
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
        self._write(note, text)

    def load_disk(self, rel: str, editor_text: str | None = None) -> str:
        """Resolve a conflict (or follow an outside edit) by taking the disk version.

        The editor text, if given and different, is kept in history so it can be found again.
        """
        note = self.open_notes[rel]
        if editor_text is not None and editor_text != note.saved_text:
            self.history.add(rel, editor_text, pin=True)
        data = self.vault.abs(rel).read_bytes()
        text, note.crlf, note.bom, note.readonly = _decode(data)
        note.fp = fingerprint(data)
        note.saved_text = text
        note.conflict = False
        self.recovery.clear(rel)
        self.history.add(rel, text, pin=True)
        return text

    def changed_on_disk(self, rel: str) -> bool:
        note = self.open_notes.get(rel)
        if note is None:
            return False
        disk = self.disk_fingerprint(rel)
        return disk is not None and disk != note.fp

    def renamed(self, old_rel: str, new_rel: str) -> None:
        """Follow a rename of a note or a folder that holds open notes."""
        moved = {}
        for rel, note in list(self.open_notes.items()):
            if rel == old_rel or rel.startswith(old_rel + "/"):
                nr = new_rel + rel[len(old_rel):]
                note.rel = nr
                moved[rel] = nr
        for old, new in moved.items():
            self.open_notes[new] = self.open_notes.pop(old)
        self.history.rename(old_rel, new_rel)
