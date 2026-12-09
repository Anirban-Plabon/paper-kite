"""Text-level helpers for Tier 3 marks in notes.

* `%%comment%%` (pin colour `%%{red} text%%`, grey without a mark) is hidden by the editor and
  never exported.
* `==highlight==`, `<u>underline</u>` and `<span style="color:red">coloured</span>` are kept on
  export (other apps show them too).
* `![[note]]` / `![[note#heading]]` alone on a line embeds another note (or one of its sections).
"""

from __future__ import annotations

import re

from .links import code_mask

COMMENT = re.compile(r"%%([^\n%]*(?:%(?!%)[^\n%]*)*)%%")
CODE_SPAN = re.compile(r"`[^`\n]*`")
COLORS = {"gray": "#787774", "red": "#e03e3e", "orange": "#d9730d", "yellow": "#cb912f",
          "green": "#448361", "blue": "#337ea9", "purple": "#9065b0", "pink": "#c14c8a"}
COMMENT_COLORS = ("red", "yellow", "green")
EMBED_LINE = re.compile(r"^\s*!\[\[([^\[\]\n]+)\]\]\s*$")
HEADING = re.compile(r"^ {0,3}(#{1,6})[ \t]+(.*?)[ \t#]*$")


def strip_comments(text: str) -> str:
    """The note without `%%comments%%` (outside code); a line that held only comments goes."""
    out = []
    mask = code_mask(text)
    for line, code in zip(text.split("\n"), mask):
        if code or "%%" not in line:
            out.append(line)
            continue
        parts, pos = [], 0
        for m in list(CODE_SPAN.finditer(line)) + [None]:
            end = m.start() if m else len(line)
            parts.append(COMMENT.sub("", line[pos:end]))
            if m:
                parts.append(m.group(0))
                pos = m.end()
        new = "".join(parts)
        if new.strip() or not line.strip():
            out.append(new.rstrip() if new.strip() != line.strip() else new)
    return "\n".join(out)


def section(text: str, heading: str) -> str | None:
    """The part of `text` under `heading` (its line included) up to the next heading of the same
    or a higher level; None if there is no such heading."""
    want = heading.strip().lower()
    lines = text.split("\n")
    mask = code_mask(text)
    start = level = None
    for i, line in enumerate(lines):
        if mask[i]:
            continue
        m = HEADING.match(line)
        if not m:
            continue
        if start is None and m.group(2).strip().lower() == want:
            start, level = i, len(m.group(1))
        elif start is not None and len(m.group(1)) <= level:
            return "\n".join(lines[start:i]).rstrip()
    return "\n".join(lines[start:]).rstrip() if start is not None else None


def embed_targets(text: str) -> list[str]:
    """The `target#heading` of every embed line (outside code)."""
    mask = code_mask(text)
    return [m.group(1).split("|")[0].strip() for line, code in zip(text.split("\n"), mask)
            if not code and (m := EMBED_LINE.match(line))]
