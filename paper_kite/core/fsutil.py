"""File helpers: atomic writes and content fingerprints."""

from __future__ import annotations

import hashlib
import os
import tempfile
from pathlib import Path


def fingerprint(data: bytes) -> str:
    """A content hash used to tell our own writes from outside edits."""
    return hashlib.sha1(data).hexdigest()


def read_note(path: Path) -> tuple[str, str]:
    """Read a note as text. Returns (text, fingerprint of the bytes on disk).

    Bytes that are not UTF-8 are decoded with replacement characters; the caller marks such a
    note read-only so a save cannot damage it (see NoteStore.open).
    """
    data = path.read_bytes()
    return data.decode("utf-8", errors="replace"), fingerprint(data)


def is_utf8(data: bytes) -> bool:
    try:
        data.decode("utf-8")
    except UnicodeDecodeError:
        return False
    return True


def atomic_write(path: Path, data: bytes) -> None:
    """Write via a temp file in the same folder, fsync, then rename over the target.

    The file keeps its permission bits. A crash leaves either the old or the new content, never a
    half-written note.
    """
    path = Path(path)
    mode = None
    try:
        mode = path.stat().st_mode & 0o7777
    except FileNotFoundError:
        pass
    fd, tmp = tempfile.mkstemp(prefix=".pk-", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        if mode is not None:
            os.chmod(tmp, mode)
        os.replace(tmp, path)
    except BaseException:
        try:
            os.unlink(tmp)
        except FileNotFoundError:
            pass
        raise


def unique_path(path: Path) -> Path:
    """`path` if free, else `name 2.ext`, `name 3.ext`, ..."""
    if not path.exists():
        return path
    stem, suffix = path.stem, path.suffix
    n = 2
    while True:
        cand = path.with_name(f"{stem} {n}{suffix}")
        if not cand.exists():
            return cand
        n += 1
