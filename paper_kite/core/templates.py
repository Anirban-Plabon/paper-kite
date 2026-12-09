"""Note templates (also called snippets): notes in the vault's `.template/` folder, inserted at
the caret from the slash menu or the command palette. `{{date}}`, `{{time}}`, `{{title}}` and
`{{date:FORMAT}}` / `{{time:FORMAT}}` (tokens YYYY YY MMMM MMM MM M DD D dddd ddd HH mm ss) are
filled in; anything else is left as written."""

from __future__ import annotations

import re
from datetime import datetime

from .vault import Vault, VaultError, clean_name, is_note

TEMPLATE_DIR = ".template"
_TOKENS = re.compile(r"YYYY|YY|MMMM|MMM|MM|M|DD|D|dddd|ddd|HH|mm|ss|\[[^\]]*\]")


def format_date(value: datetime, fmt: str) -> str:
    def tok(m: re.Match) -> str:
        t = m.group(0)
        return {
            "YYYY": f"{value.year:04d}", "YY": f"{value.year % 100:02d}", "MMMM": value.strftime("%B"),
            "MMM": value.strftime("%b"), "MM": f"{value.month:02d}", "M": str(value.month),
            "DD": f"{value.day:02d}", "D": str(value.day), "dddd": value.strftime("%A"),
            "ddd": value.strftime("%a"), "HH": f"{value.hour:02d}", "mm": f"{value.minute:02d}",
            "ss": f"{value.second:02d}",
        }.get(t, t[1:-1] if t.startswith("[") else t)

    return _TOKENS.sub(tok, fmt)


def render_template(text: str, title: str, now: datetime | None = None) -> str:
    now = now or datetime.now()

    def sub(m: re.Match) -> str:
        name, fmt = m.group(1).lower(), m.group(2)
        if name == "title":
            return title
        if name == "date":
            return format_date(now, fmt or "YYYY-MM-DD")
        if name == "time":
            return format_date(now, fmt or "HH:mm")
        return m.group(0)

    return re.sub(r"\{\{\s*(date|time|title)(?::([^}]*))?\s*\}\}", sub, text, flags=re.I)


def list_templates(vault: Vault) -> list[str]:
    folder = vault.root / TEMPLATE_DIR
    if not folder.is_dir():
        return []
    return sorted((vault.rel(p) for p in folder.rglob("*") if p.is_file() and is_note(p.name)), key=str.lower)


def new_template(vault: Vault, name: str) -> str:
    name = clean_name(name, note=True)
    folder = vault.root / TEMPLATE_DIR
    folder.mkdir(exist_ok=True)
    if (folder / name).exists():
        raise VaultError(f"A template named {name} already exists.")
    return vault.create_note(f"{TEMPLATE_DIR}/{name}", "# {{title}}\n\n{{date}}\n")
