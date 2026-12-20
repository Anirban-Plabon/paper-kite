"""Persist preferences and per-folder workspace state outside the user's vault."""

from __future__ import annotations

import getpass
import hashlib
import json
from pathlib import Path

from .vault import Vault, VaultError, atomic_write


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


class Workspace:
    def __init__(self, root: Path, config: Path):
        self.config = config
        self.vault = Vault(root)
        self.preferences = _read(config / "preferences.json")
        self.recent = [
            p for p in _read(config / "recent.json").get("paths", []) if isinstance(p, str)
        ]

    @property
    def state_path(self):
        name = hashlib.sha256(str(self.vault.root).encode()).hexdigest()
        return self.config / "vaults" / f"{name}.json"

    def open(self, directory: Path | None = None, recent: str | None = None) -> dict:
        if recent is not None:
            if recent not in self.recent:
                raise VaultError("Choose a vault from the list.")
            directory = Path(recent)
        vault = Vault(directory) if directory else self.vault
        entries = vault.tree()
        root = str(vault.root)
        paths = [root] + [path for path in self.recent if path != root][:7]
        _write(self.config / "recent.json", {"paths": paths})
        self.recent = paths
        self.vault = vault
        return {
            "name": vault.root.name or root,
            "root": root,
            "entries": entries,
            "recent": [{"name": Path(path).name or path, "path": path} for path in paths[1:]],
            "preferences": {"name": _username(), **self.preferences},
            "session": _read(self.state_path),
        }

    def remember(self, session: dict, preferences: dict):
        _write(self.state_path, session)
        if preferences != self.preferences:
            _write(self.config / "preferences.json", preferences)
            self.preferences = preferences
