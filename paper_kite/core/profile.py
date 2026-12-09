"""The local profile: a name and an optional picture, shown at the bottom of the ribbon.
Nothing leaves the machine; the picture is kept next to settings.json."""

from __future__ import annotations

from pathlib import Path

from .fsutil import atomic_write
from .images import image_suffix

MAX_BYTES = 5 * 1024 * 1024


def initials(name: str) -> str:
    """Up to two capital letters ("Ada Lovelace" -> "AL")."""
    parts = [p for p in name.replace("-", " ").split() if p[:1].isalpha()]
    return "".join(p[0] for p in parts[:2]).upper()


def avatar_path(config_dir: Path) -> Path | None:
    for p in sorted(config_dir.glob("avatar.*")):
        if p.suffix.lower() in (".png", ".jpg", ".gif", ".webp", ".bmp"):
            return p
    return None


def save_avatar(config_dir: Path, data: bytes) -> Path:
    suffix = image_suffix(data)
    if suffix is None or suffix == ".svg":
        raise ValueError("Use a PNG, JPEG, GIF, WebP or BMP picture.")
    if len(data) > MAX_BYTES:
        raise ValueError("The picture is larger than 5 MB.")
    remove_avatar(config_dir)
    config_dir.mkdir(parents=True, exist_ok=True)
    path = config_dir / f"avatar{suffix}"
    atomic_write(path, data)
    return path


def remove_avatar(config_dir: Path) -> None:
    for p in config_dir.glob("avatar.*"):
        try:
            p.unlink()
        except OSError:
            pass
