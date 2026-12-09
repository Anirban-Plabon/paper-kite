"""Every image in a vault, for the gallery: where, how big, when, and which notes show it."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from .links import MDLINK, WIKI, code_mask, md_target, split_wiki
from .vault import TRASH_DIR, Vault, is_image


@dataclass
class ImageInfo:
    rel: str
    size: int
    mtime: float
    used_by: list = field(default_factory=list)


def list_images(vault: Vault, texts: dict) -> list[ImageInfo]:
    """The vault's images (hidden folders included, the trash not), newest first. `texts` maps
    each note to its text (the search index has them)."""
    out = []
    for dirpath, dirs, files in os.walk(vault.root, followlinks=False):
        dirs[:] = [d for d in dirs if d != TRASH_DIR]
        for f in files:
            if is_image(f):
                p = Path(dirpath) / f
                try:
                    st = p.stat()
                except OSError:
                    continue
                out.append(ImageInfo(vault.rel(p), st.st_size, st.st_mtime))
    users = image_users(texts)
    by_name: dict = {}
    for img in out:
        by_name.setdefault(img.rel.rsplit("/", 1)[-1].lower(), []).append(img)
    for img in out:
        img.used_by = sorted(users.get(img.rel, set()) | users.get("name:" + img.rel.rsplit("/", 1)[-1].lower(), set()),
                             key=str.lower)
    out.sort(key=lambda i: (-i.mtime, i.rel.lower()))
    return out


def image_users(texts: dict) -> dict:
    """Image path -> notes that show it (`![[x.png]]` counts under "name:x.png")."""
    users: dict = {}
    for rel, text in texts.items():
        if not text or ("![" not in text):
            continue
        for line, code in zip(text.split("\n"), code_mask(text)):
            if code or "![" not in line:
                continue
            for m in MDLINK.finditer(line):
                if m.group(1):
                    path = md_target(rel, m.group(3))
                    if path:
                        users.setdefault(path, set()).add(rel)
            for m in WIKI.finditer(line):
                if m.group(1):
                    name = split_wiki(m.group(2))[0].strip().rsplit("/", 1)[-1].lower()
                    if is_image(name):
                        users.setdefault("name:" + name, set()).add(rel)
    return users
