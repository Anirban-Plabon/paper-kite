"""Pasted and dropped images: saved in <vault>/.image/ and linked relative to the note's folder,
e.g. `![image|480](../.image/pasted-20261210-143000.png)` (the number after | is the width)."""

from __future__ import annotations

import posixpath
import time

from .fsutil import atomic_write
from .vault import IMAGE_DIR, Vault, VaultError

MAX_BYTES = 25 * 1024 * 1024
SIGNATURES = {
    b"\x89PNG\r\n\x1a\n": ".png",
    b"\xff\xd8\xff": ".jpg",
    b"GIF87a": ".gif",
    b"GIF89a": ".gif",
    b"BM": ".bmp",
}


def image_suffix(data: bytes) -> str | None:
    """The file suffix for image bytes, or None if they are not an image we accept."""
    for sig, suffix in SIGNATURES.items():
        if data.startswith(sig):
            return suffix
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    head = data[:512].lstrip().lower()
    if head.startswith(b"<svg") or (head.startswith(b"<?xml") and b"<svg" in head):
        return ".svg"
    return None


def save_image(vault: Vault, note_rel: str, data: bytes, name_hint: str = "") -> str:
    """Store image bytes in .image/ and return the link path relative to the note's folder."""
    if len(data) > MAX_BYTES:
        raise VaultError("The image is larger than 25 MB.")
    suffix = image_suffix(data)
    if suffix is None:
        raise VaultError("That is not a PNG, JPEG, GIF, WebP, BMP or SVG image.")
    stem = "".join(c if c.isalnum() or c in "-_" else "-" for c in posixpath.splitext(name_hint)[0])[:40].strip("-")
    stem = stem or "pasted-" + time.strftime("%Y%m%d-%H%M%S")
    folder = vault.root / IMAGE_DIR
    folder.mkdir(exist_ok=True)
    target, n = folder / (stem + suffix), 2
    while target.exists():  # no spaces in names: links stay plain paths
        target, n = folder / f"{stem}-{n}{suffix}", n + 1
    atomic_write(target, data)
    note_dir = posixpath.dirname(note_rel) or "."
    return posixpath.relpath(vault.rel(target), note_dir)
