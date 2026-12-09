"""View state of one vault that is not in the notes: text alignment and folder looks.

Markdown has no alignment and folders have no colour, so both are kept in the app's own folder
for the vault (`view.json` next to the history), never in the vault. Losing the file loses only
the looks. Renames and moves rewrite the paths; deleted items drop out.

    {"align": {"notes/a.md": {"note": "center", "blocks": {"Paragraph:Some text": "right"}}},
     "folders": {"Projects": {"color": "red", "icon": "briefcase"}},
     "pinned": ["Projects"]}
"""

from __future__ import annotations

import json
from pathlib import Path

from .fsutil import atomic_write

ALIGNS = ("left", "center", "right", "justify")
FOLDER_COLORS = ("gray", "red", "orange", "yellow", "green", "blue", "purple", "pink")
FOLDER_ICONS = ("folder", "book-open", "briefcase", "graduation-cap", "code", "flask-conical", "lightbulb",
                "star", "heart", "image", "music", "calendar", "users", "archive", "globe", "inbox")


class ViewState:
    def __init__(self, path: Path) -> None:
        self.path = path
        try:
            raw = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raw = {}
        self.align: dict = {}
        for rel, v in (raw.get("align") or {}).items():
            if isinstance(v, dict):
                note = v.get("note") if v.get("note") in ALIGNS else None
                blocks = {k: a for k, a in (v.get("blocks") or {}).items() if isinstance(k, str) and a in ALIGNS}
                if note or blocks:
                    self.align[rel] = {"note": note, "blocks": blocks}
        self.folders: dict = {}
        for rel, v in (raw.get("folders") or {}).items():
            if isinstance(v, dict):
                look = {}
                if v.get("color") in FOLDER_COLORS:
                    look["color"] = v["color"]
                if v.get("icon") in FOLDER_ICONS and v["icon"] != "folder":
                    look["icon"] = v["icon"]
                if look:
                    self.folders[rel] = look
        self.pinned: list = [p for p in raw.get("pinned") or [] if isinstance(p, str)]

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        data = {"align": self.align, "folders": self.folders, "pinned": self.pinned}
        atomic_write(self.path, json.dumps(data, indent=1, ensure_ascii=False).encode("utf-8"))

    # -- alignment -------------------------------------------------------------------------------

    def alignment(self, rel: str) -> dict:
        v = self.align.get(rel) or {}
        return {"note": v.get("note"), "blocks": dict(v.get("blocks") or {})}

    def set_alignment(self, rel: str, note: str | None, blocks: dict) -> None:
        note = note if note in ALIGNS and note != "left" else None
        blocks = {k: a for k, a in blocks.items() if a in ALIGNS}
        if note or blocks:
            self.align[rel] = {"note": note, "blocks": blocks}
        else:
            self.align.pop(rel, None)
        self.save()

    # -- folders ---------------------------------------------------------------------------------

    def look(self, rel: str) -> dict:
        return dict(self.folders.get(rel) or {})

    def set_look(self, rel: str, color: str | None = None, icon: str | None = None) -> None:
        look = self.look(rel)
        if color is not None:
            look.pop("color", None)
            if color in FOLDER_COLORS:
                look["color"] = color
        if icon is not None:
            look.pop("icon", None)
            if icon in FOLDER_ICONS and icon != "folder":
                look["icon"] = icon
        if look:
            self.folders[rel] = look
        else:
            self.folders.pop(rel, None)
        self.save()

    def toggle_pin(self, rel: str) -> bool:
        if rel in self.pinned:
            self.pinned.remove(rel)
        else:
            self.pinned.append(rel)
        self.save()
        return rel in self.pinned

    # -- following the files ---------------------------------------------------------------------

    def renamed(self, old: str, new: str) -> None:
        def move(key: str) -> str:
            return new + key[len(old):] if key == old or key.startswith(old + "/") else key

        self.align = {move(k): v for k, v in self.align.items()}
        self.folders = {move(k): v for k, v in self.folders.items()}
        self.pinned = [move(p) for p in self.pinned]
        self.save()

    def removed(self, rel: str) -> None:
        def gone(key: str) -> bool:
            return key == rel or key.startswith(rel + "/")

        self.align = {k: v for k, v in self.align.items() if not gone(k)}
        self.folders = {k: v for k, v in self.folders.items() if not gone(k)}
        self.pinned = [p for p in self.pinned if not gone(p)]
        self.save()
