"""Settings, per-vault session and the app's own folders (config, data, logs)."""

from __future__ import annotations

import hashlib
import json
import os
from dataclasses import asdict, dataclass, field, fields
from pathlib import Path

import platformdirs

from .. import APP_NAME
from .fsutil import atomic_write


class Paths:
    """Where the app keeps its own files. PAPER_KITE_HOME puts all of them in one folder."""

    def __init__(self, home: Path | None = None) -> None:
        home = home or (Path(os.environ["PAPER_KITE_HOME"]) if os.environ.get("PAPER_KITE_HOME") else None)
        if home:
            self.config = home / "config"
            self.data = home / "data"
            self.logs = home / "logs"
        else:
            self.config = Path(platformdirs.user_config_dir(APP_NAME, appauthor=False))
            self.data = Path(platformdirs.user_data_dir(APP_NAME, appauthor=False))
            self.logs = Path(platformdirs.user_log_dir(APP_NAME, appauthor=False))

    @property
    def settings_file(self) -> Path:
        return self.config / "settings.json"

    def vault_dir(self, vault_root: Path) -> Path:
        """Per-vault app data (session, history, recovery), keyed by the vault's absolute path."""
        key = hashlib.sha1(str(vault_root).encode("utf-8")).hexdigest()[:16]
        return self.data / "vaults" / f"{vault_root.name}-{key}"


@dataclass
class Settings:
    theme: str = "light"  # "light" | "dark"
    font_family: str = ""  # empty = the editor's default font list
    font_size: int = 15
    last_vault: str = ""
    recent_vaults: list = field(default_factory=list)
    live_preview: bool = True
    line_numbers: bool = False
    smart_paste: bool = True  # feature switches (Settings → Features)
    diagrams: bool = True
    minimal_settings: bool = True  # Settings lists only the essentials (search finds everything)
    page_view: str = "off"  # "off" | "lines" | "pages"
    paper: str = "A4"  # "A4" | "Letter"
    profile_name: str = ""
    gpu: bool = False  # remote server default: software rendering
    window: dict = field(default_factory=dict)  # geometry / splitter sizes

    @classmethod
    def load(cls, path: Path) -> Settings:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return cls()
        known = {f.name for f in fields(cls)}
        s = cls(**{k: v for k, v in raw.items() if k in known})
        if s.theme not in ("light", "dark"):
            s.theme = "light"
        if s.page_view not in ("off", "lines", "pages"):
            s.page_view = "off"
        if s.paper not in ("A4", "Letter"):
            s.paper = "A4"
        try:
            s.font_size = max(9, min(32, int(s.font_size)))
        except (TypeError, ValueError):
            s.font_size = 15
        return s

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write(path, json.dumps(asdict(self), indent=2).encode("utf-8"))

    def remember_vault(self, root: Path) -> None:
        s = str(root)
        self.last_vault = s
        self.recent_vaults = [s] + [v for v in self.recent_vaults if v != s][:9]


@dataclass
class Session:
    """Open tabs of one vault (both sides of a split), restored on the next start."""

    tabs: list = field(default_factory=list)
    active: str = ""
    split_tabs: list = field(default_factory=list)  # the right side; empty = no split
    split_active: str = ""

    @classmethod
    def load(cls, path: Path) -> Session:
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
            return cls(tabs=[t for t in raw.get("tabs", []) if isinstance(t, str)],
                       active=str(raw.get("active", "")),
                       split_tabs=[t for t in raw.get("split_tabs", []) if isinstance(t, str)],
                       split_active=str(raw.get("split_active", "")))
        except (OSError, ValueError, AttributeError):
            return cls()

    def save(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        atomic_write(path, json.dumps(asdict(self), indent=2).encode("utf-8"))
