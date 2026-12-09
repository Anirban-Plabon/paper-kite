"""A vault: one folder of plain .md / .txt notes. The files are the only source of truth."""

from __future__ import annotations

import os
import re
from pathlib import Path, PurePosixPath

NOTE_SUFFIXES = (".md", ".txt")
IMAGE_SUFFIXES = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp")
TRASH_DIR = ".trash"
IMAGE_DIR = ".image"  # pasted and dropped images, shared by all notes (as in paper-pile)
_BAD_NAME = re.compile(r'[\\/\x00-\x1f]')


class VaultError(Exception):
    """A user-facing problem (bad name, name taken, path outside the vault)."""


def is_note(path: Path | str) -> bool:
    return str(path).lower().endswith(NOTE_SUFFIXES)


def is_image(path: Path | str) -> bool:
    return str(path).lower().endswith(IMAGE_SUFFIXES)


def clean_name(name: str, *, note: bool) -> str:
    """Check a file or folder name typed by the user. Adds .md to a note name without a suffix."""
    name = name.strip()
    if not name or name in (".", "..") or _BAD_NAME.search(name):
        raise VaultError("Names cannot be empty or contain / \\ or control characters.")
    if name.startswith("."):
        raise VaultError("Names cannot start with a dot (those files are hidden).")
    if note and not is_note(name):
        name += ".md"
    return name


class Vault:
    def __init__(self, root: Path | str) -> None:
        root = Path(root).expanduser()
        if not root.is_dir():
            raise VaultError(f"Not a folder: {root}")
        self.root = root.resolve()

    # -- paths -------------------------------------------------------------------------------

    def abs(self, rel: str) -> Path:
        """Absolute path of a vault-relative posix path. Refuses paths that leave the vault."""
        p = (self.root / PurePosixPath(rel)).resolve() if rel else self.root
        if p != self.root and self.root not in p.parents:
            raise VaultError(f"Path is outside the vault: {rel}")
        return p

    def rel(self, path: Path | str) -> str:
        p = Path(path).resolve()
        if p == self.root:
            return ""
        return p.relative_to(self.root).as_posix()

    # -- listing -----------------------------------------------------------------------------

    def notes(self) -> list[str]:
        """Every note, as sorted vault-relative posix paths. Hidden folders are skipped."""
        out: list[str] = []
        for dirpath, dirnames, filenames in os.walk(self.root, followlinks=False):
            dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
            base = Path(dirpath)
            for f in filenames:
                if not f.startswith(".") and is_note(f):
                    out.append((base / f).relative_to(self.root).as_posix())
        out.sort(key=str.lower)
        return out

    def files_under(self, rel: str) -> list[str]:
        """Every file in a folder (hidden ones too), or [rel] for a file. Used to plan moves."""
        p = self.abs(rel)
        if p.is_file():
            return [rel]
        out = []
        for dirpath, _dirs, filenames in os.walk(p, followlinks=False):
            for f in filenames:
                out.append(self.rel(Path(dirpath) / f))
        return sorted(out)

    # -- links -------------------------------------------------------------------------------

    def resolve_link(self, target: str, from_rel: str = "") -> str | None:
        """The note a [[target]] points to, or None.

        `[[a/b]]` matches the path a/b(.md); `[[b]]` matches any note named b. Among several
        matches the one in the linking note's folder wins, then the shortest path.
        """
        from .links import Resolver

        return Resolver(self.notes()).wiki(target, from_rel)

    def link_create_path(self, target: str) -> str:
        """Where clicking a missing [[target]] creates the note (vault root, or its folder)."""
        parts = [p for p in PurePosixPath(target.strip()).parts if p not in ("", "/")]
        if not parts:
            raise VaultError("Empty link.")
        names = [clean_name(p, note=False) for p in parts[:-1]]
        names.append(clean_name(parts[-1], note=True))
        rel = "/".join(names)
        self.abs(rel)  # refuses paths outside the vault
        return rel

    # -- changes -----------------------------------------------------------------------------

    def create_note(self, rel: str, text: str = "") -> str:
        """Create a note at rel (parent folders too). Fails if it exists."""
        p = self.abs(rel)
        if p.exists():
            raise VaultError(f"A note named {p.name} already exists here.")
        p.parent.mkdir(parents=True, exist_ok=True)
        with open(p, "x", encoding="utf-8", newline="") as f:
            f.write(text)
        return self.rel(p)

    def new_note(self, folder_rel: str, name: str) -> str:
        name = clean_name(name, note=True)
        folder = self.abs(folder_rel)
        if not folder.is_dir():
            raise VaultError("That folder no longer exists.")
        return self.create_note(self.rel(folder / name))

    def new_folder(self, parent_rel: str, name: str) -> str:
        name = clean_name(name, note=False)
        p = self.abs(parent_rel) / name
        if p.exists():
            raise VaultError(f"{name} already exists here.")
        p.mkdir()
        return self.rel(p)

    def move(self, rel: str, folder_rel: str) -> str:
        """Move a note or folder into another folder. Returns the new relative path."""
        src = self.abs(rel)
        if not src.exists():
            raise VaultError("That item no longer exists.")
        folder = self.abs(folder_rel)
        if not folder.is_dir():
            raise VaultError("The target folder no longer exists.")
        if folder == src or src in folder.parents:
            raise VaultError("A folder cannot be moved into itself.")
        dst = folder / src.name
        if dst == src:
            return rel
        if dst.exists():
            raise VaultError(f"{src.name} already exists in /{folder_rel}.")
        src.rename(dst)
        return self.rel(dst)

    def rename(self, rel: str, new_name: str) -> str:
        """Rename a note or folder in place. Returns the new relative path."""
        src = self.abs(rel)
        if not src.exists():
            raise VaultError("That item no longer exists.")
        new_name = clean_name(new_name, note=src.is_file() and is_note(src.name))
        dst = src.with_name(new_name)
        if dst.exists() and dst.resolve() != src.resolve():
            raise VaultError(f"{new_name} already exists here.")
        if src.name == new_name:
            return rel
        if src.name.lower() == new_name.lower():  # case-only rename on case-insensitive disks
            tmp = src.with_name(f".pk-rename-{os.getpid()}")
            src.rename(tmp)
            tmp.rename(dst)
        else:
            src.rename(dst)
        return self.rel(dst)
