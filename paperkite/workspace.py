"""Persist preferences and per-folder workspace state outside the user's vault."""

from __future__ import annotations

import getpass
import hashlib
import json
import os
import re
from pathlib import Path
from urllib.parse import quote, unquote, urlparse
from urllib.request import url2pathname

from .vault import (
    FILE_TYPES,
    MAX_NOTE,
    NOTE_TYPES,
    Denied,
    Locked,
    Missing,
    Ungranted,
    Vault,
    VaultError,
    atomic_write,
    lock_reason,
    readable,
)

# Workspace operations both front ends expose next to VAULT_METHODS.
WORKSPACE_METHODS = {"resolve_link", "grant", "link_path", "list_folder", "trusted", "untrust"}
MAX_LISTED = 300


def _read(path: Path) -> dict:
    try:
        value = json.loads(path.read_text("utf-8"))
        return value if isinstance(value, dict) else {}
    except (FileNotFoundError, ValueError):
        return {}


def _write(path: Path, value: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(value, ensure_ascii=True, separators=(",", ":")).encode("utf-8")
    if not path.exists() or path.read_bytes() != data:
        atomic_write(path, data)


def _username():
    try:
        return getpass.getuser() or "Writer"
    except (KeyError, OSError):
        return "Writer"


def _display(folder: Path) -> str:
    """A folder as people write it, with the home folder shortened to ~."""
    try:
        return "~/" + folder.relative_to(Path.home()).as_posix() if folder != Path.home() else "~"
    except (ValueError, RuntimeError):
        return folder.as_posix()


def _encode_part(part: str) -> str:
    return quote(part, safe="").replace("(", "%28").replace(")", "%29")


class Workspace:
    """One open vault, or one note, plus the outside files the person has allowed."""

    def __init__(self, root: Path, config: Path, only: Path | None = None):
        self.config = config
        self.grants: dict[str, str] = {}
        self.vault = self._vault(root, only)
        self.preferences = _read(config / "preferences.json")
        self.recent = [
            p for p in _read(config / "recent.json").get("paths", []) if isinstance(p, str)
        ]

    def _vault(self, root: Path, only: Path | None = None) -> Vault:
        vault = Vault(root, only)
        vault.outside = self._outside
        vault.outside_notes = self._outside_notes
        return vault

    @property
    def key(self) -> str:
        return str(self.vault.only or self.vault.root)

    @property
    def state_path(self):
        name = hashlib.sha256(self.key.encode()).hexdigest()
        return self.config / "vaults" / f"{name}.json"

    def open(self, directory: Path | None = None, recent: str | None = None) -> dict:
        if recent is not None:
            if recent not in self.recent:
                raise VaultError("Choose a vault from the list.")
            directory = Path(recent)
        if directory:
            vault = self._vault(directory)
        else:
            vault = self.vault
        single = vault.only is not None
        entries = vault.tree()
        root = str(vault.root)
        if single:
            paths = self.recent
            notes = [self.key] + [
                p for p in _read(self.config / "recent-notes.json").get("paths", [])
                if isinstance(p, str) and p != self.key
            ][:7]
            _write(self.config / "recent-notes.json", {"paths": notes})
        else:
            paths = [root] + [path for path in self.recent if path != root][:7]
            _write(self.config / "recent.json", {"paths": paths})
        if vault is not self.vault:
            self.grants.clear()
        self.recent = paths
        self.vault = vault
        result = {
            "name": vault.root.name or root,
            "root": root,
            "entries": entries,
            "recent": [
                {"name": Path(path).name or path, "path": path}
                for path in paths
                if path != root or single
            ][:7],
            "preferences": {"name": _username(), **self.preferences},
            "session": _read(self.state_path),
            "readOnly": vault.read_only,
        }
        if single:
            result["single"] = {
                "name": vault.only.name,
                "path": str(vault.only),
                "folder": root,
                "display": _display(vault.root),
                "missing": not vault.only.exists(),
            }
        return result

    def remember(self, session: dict, preferences: dict):
        _write(self.state_path, session)
        if preferences != self.preferences:
            _write(self.config / "preferences.json", preferences)
            self.preferences = preferences

    # Outside files -------------------------------------------------------

    def _trusted(self) -> list[str]:
        folders = _read(self.config / "trusted.json").get(self.key, [])
        return [folder for folder in folders if isinstance(folder, str)]

    def trusted(self) -> list[str]:
        return self._trusted()

    def untrust(self, folder: str) -> list[str]:
        data = _read(self.config / "trusted.json")
        folders = [f for f in self._trusted() if f != folder]
        if folders:
            data[self.key] = folders
        else:
            data.pop(self.key, None)
        _write(self.config / "trusted.json", data)
        return folders

    def _in_vault(self, file: Path) -> bool:
        return self.vault.only is None and file.is_relative_to(self.vault.root)

    def _check_outside(self, path: str) -> Path:
        """Validate an absolute file name. The result is the real, resolved path."""
        if not isinstance(path, str) or "\0" in path or not Path(path).is_absolute():
            raise VaultError("Invalid file path.")
        given = Path(path)
        file = given.resolve()
        if any(part.startswith(".") for part in file.parts[1:]):
            raise VaultError("Hidden files and folders cannot be opened.")
        if file.suffix.lower() not in FILE_TYPES:
            raise VaultError("Select a supported file.")
        if not file.is_file():
            raise Missing(f"Could not find “{file.name}”.")
        return file

    def _level(self, file: Path) -> str | None:
        level = self.grants.get(file.as_posix())
        if level is None and file.parent.as_posix() in self._trusted():
            level = "read"
        if level is None and self.vault.only is not None and file == self.vault.only:
            level = "edit"
        return level

    def _outside(self, path: str, write: bool) -> Path:
        file = self._check_outside(path)
        if self._in_vault(file):
            raise VaultError("This file is in the vault. Open it from the note list.")
        level = self._level(file)
        if level is None:
            raise Ungranted(f"Allow “{file.name}” before opening it.")
        if write and level != "edit":
            raise Locked(f"“{file.name}” is open read-only. Allow editing first.")
        return file

    def _outside_notes(self) -> list[Path]:
        """Outside notes the person has allowed: opened ones and those in always-allowed folders."""
        files = {Path(path) for path in self.grants}
        for folder in self._trusted():
            try:
                files.update(sorted(Path(folder).iterdir())[:MAX_LISTED])
            except OSError:
                continue
        return sorted(
            file for file in files
            if file.suffix.lower() in NOTE_TYPES and not file.name.startswith(".")
            and not file.is_symlink() and file.is_file() and not self._in_vault(file)
        )

    def _base(self, note: str) -> Path:
        if note.startswith("/") or re.match(r"^[A-Za-z]:/", note):
            return self._check_outside(note).parent
        return self.vault._resolve(note, supported=True).parent

    def resolve_link(self, note: str, url: str) -> dict:
        """Find the file a link names. A file outside the vault needs the person's consent."""
        if not isinstance(url, str) or not url.strip():
            raise VaultError("This link is empty.")
        url = url.strip()
        if url.lower().startswith("file:"):
            parsed = urlparse(url)
            if parsed.netloc not in ("", "localhost"):
                raise VaultError("Links to other computers cannot be opened.")
            target = Path(url2pathname(parsed.path))
        else:
            dest = unquote(url.split("#")[0])
            if not dest:
                raise VaultError("This link points to the same note.")
            if re.match(r"^[a-z][\w+.-]*:", dest, re.IGNORECASE) and not re.match(
                r"^[A-Za-z]:/", dest
            ):
                raise VaultError("Only links to local files can be opened.")
            base = self._base(note)
            outside_note = note.startswith("/") or bool(re.match(r"^[A-Za-z]:/", note))
            if dest.startswith("/") and not outside_note:
                raise Missing("Could not find that note in this vault.")
            target = Path(os.path.normpath(base / Path(dest)))
        candidates = [target]
        if target.suffix.lower() not in FILE_TYPES:
            candidates += [target.with_name(target.name + ext) for ext in sorted(NOTE_TYPES)]
        file = next((c for c in candidates if c.is_file()), target)
        if not file.is_absolute():
            raise VaultError("Invalid file path.")
        real = file.resolve()
        if self.vault.only is not None and real == self.vault.only:
            return {"path": self.vault.only.name}
        if self._in_vault(real):
            relative = real.relative_to(self.vault.root).as_posix()
            try:
                self.vault._resolve(relative, supported=True)
            except VaultError as error:
                raise Missing("Could not find that note in this vault.") from error
            return {"path": relative}
        real = self._check_outside(str(real))
        if not readable(real):
            raise Denied(f"Permission denied: “{real.name}”.")
        if real.stat().st_size > MAX_NOTE:
            raise VaultError(f"“{real.name}” exceeds the 16 MB size limit.")
        return {
            "outside": real.as_posix(),
            "name": real.name,
            "folder": real.parent.as_posix(),
            "lock": lock_reason(real),
            "granted": self._level(real),
        }

    def grant(self, path: str, edit: bool = False, folder: bool = False) -> dict:
        """Record the person's answer to the outside-note dialog."""
        file = self._check_outside(path)
        if self._in_vault(file):
            raise VaultError("This file is in the vault. Open it from the note list.")
        if not readable(file):
            raise Denied(f"Permission denied: “{file.name}”.")
        if edit and (reason := lock_reason(file)):
            raise Locked(f"“{file.name}” is locked: {reason}.")
        key = file.as_posix()
        if edit or self.grants.get(key) == "edit":
            self.grants[key] = "edit"
        else:
            self.grants[key] = "read"
        if folder:
            parent = file.parent.as_posix()
            data = _read(self.config / "trusted.json")
            folders = self._trusted()
            if parent not in folders:
                data[self.key] = [*folders, parent]
                _write(self.config / "trusted.json", data)
        return {"path": key, "granted": self.grants[key]}

    def list_folder(self, note: str, path: str) -> dict:
        """Readable folders and supported files matching a partly typed path, to pick a link from.

        It lists names only. Opening an outside file still needs a grant.
        """
        if not isinstance(path, str) or "\0" in path:
            raise VaultError("Invalid folder path.")
        head, slash, typed = path.replace("\\", "/").rpartition("/")
        if not slash:
            head, typed = path, ""
        try:
            given = Path(head + "/").expanduser()
        except RuntimeError as error:
            raise Missing("Could not find that folder.") from error
        folder = Path(os.path.normpath(self._base(note) / given))
        if any(part.startswith(".") for part in folder.parts[1:]):
            raise VaultError("Hidden files and folders cannot be opened.")
        if not folder.is_dir():
            raise Missing("Could not find that folder.")
        typed = typed.casefold()
        entries = []
        try:
            children = sorted(folder.iterdir(), key=lambda p: p.name.casefold())
        except PermissionError as error:
            raise Denied(f"Permission denied: {folder}") from error
        for child in children:
            if child.name.startswith(".") or typed not in child.name.casefold():
                continue
            try:
                is_folder = child.is_dir()
                if not is_folder and (child.suffix.lower() not in FILE_TYPES or not child.is_file()):
                    continue
                if not readable(child, folder=is_folder):
                    continue
            except OSError:
                continue
            entries.append({"name": child.name, "path": child.as_posix(), "folder": is_folder})
        entries.sort(key=lambda e: (not e["folder"], not e["name"].casefold().startswith(typed)))
        parent = folder.parent.as_posix() if folder.parent != folder else None
        return {
            "folder": folder.as_posix(),
            "display": _display(folder),
            "parent": parent,
            "entries": entries[:MAX_LISTED],
        }

    def link_path(self, note: str, target: str) -> dict:
        """A relative Markdown link from a note to another file, inside or outside the vault."""
        base = self._base(note)
        given = Path(target).expanduser()
        if not given.is_absolute():
            raise VaultError("Enter the full path of the file.")
        file = given.resolve()
        if file.suffix.lower() not in FILE_TYPES:
            raise VaultError("Select a supported file.")
        if not file.is_file():
            raise Missing(f"Could not find “{file.name}”.")
        try:
            relative = os.path.relpath(file, base)
        except ValueError as error:  # Another drive on Windows.
            raise VaultError("Link to a file on the same drive.") from error
        url = "/".join(_encode_part(part) for part in Path(relative).as_posix().split("/"))
        return {"url": url, "label": file.stem}
