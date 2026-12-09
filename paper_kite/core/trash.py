"""Delete = move into <vault>/.trash/, keeping the folder layout. Nothing is deleted for good.

The Trash dialog lists every file in the trash and moves the chosen ones back to where they came
from (the same path without the `.trash/` prefix). A name that is taken again gets " 2", " 3"...
"""

from __future__ import annotations

import os
import shutil
from dataclasses import dataclass
from pathlib import Path

from .fsutil import unique_path
from .vault import TRASH_DIR, Vault, VaultError


@dataclass
class TrashItem:
    rel: str  # path inside the vault, starting with .trash/
    original: str  # where it came from
    deleted: float  # when it was moved to the trash (the file's change time)
    size: int


def move_to_trash(vault: Vault, rel: str) -> str:
    """Move a note or folder into the trash. Returns its path inside the vault (.trash/...)."""
    if not rel:
        raise VaultError("The vault folder itself cannot be deleted.")
    src = vault.abs(rel)
    if not src.exists():
        raise VaultError("That item no longer exists.")
    if rel == TRASH_DIR or rel.startswith(TRASH_DIR + "/"):
        raise VaultError("This is already in the trash.")
    dst = unique_path(vault.root / TRASH_DIR / rel)
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src), str(dst))
    os.utime(dst)  # so the Trash dialog can sort by deletion time
    return vault.rel(dst)


def list_trash(vault: Vault) -> list[TrashItem]:
    """Every file in the trash, newest deletion first."""
    root = vault.root / TRASH_DIR
    out = []
    if not root.is_dir():
        return out
    for dirpath, _dirs, files in os.walk(root, followlinks=False):
        for f in files:
            p = Path(dirpath) / f
            try:
                st = p.stat()
            except OSError:
                continue
            rel = vault.rel(p)
            out.append(TrashItem(rel, rel[len(TRASH_DIR) + 1:], max(st.st_mtime, st.st_ctime), st.st_size))
    out.sort(key=lambda i: (-i.deleted, i.rel.lower()))
    return out


def restore(vault: Vault, item_rel: str) -> str:
    """Move a file out of the trash to its old place. Returns its new vault path."""
    if not item_rel.startswith(TRASH_DIR + "/"):
        raise VaultError("That item is not in the trash.")
    src = vault.abs(item_rel)
    if not src.is_file():
        raise VaultError("That item is no longer in the trash.")
    dst = unique_path(vault.abs(item_rel[len(TRASH_DIR) + 1:]))
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src), str(dst))
    # remove folders the restore left empty inside the trash
    parent = src.parent
    trash_root = vault.root / TRASH_DIR
    while parent != trash_root and trash_root in parent.parents:
        try:
            parent.rmdir()
        except OSError:
            break
        parent = parent.parent
    return vault.rel(dst)
