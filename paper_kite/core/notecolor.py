"""A note's colour: `color: <name>` in its front matter (gray, red, yellow, green, as in
paper-pile). The window tints the note's tab icon and the editor its properties box. It lives in
the file, so it travels with the note; other apps see an ordinary property."""

from __future__ import annotations

import re

NOTE_COLORS = ("gray", "red", "yellow", "green")
HEAD_LINES = 200
_LINE = re.compile(r"^color:[ \t]*([\"']?)([A-Za-z]*)\1[ \t]*$")


def _front_end(lines: list[str]) -> int:
    """Index of the closing --- line, or -1 when there is no front matter."""
    if not lines or lines[0].rstrip() != "---":
        return -1
    for i in range(1, min(len(lines), HEAD_LINES)):
        if lines[i].rstrip() in ("---", "..."):
            return i
    return -1


def note_color(text: str) -> str:
    lines = text.split("\n", HEAD_LINES)[:HEAD_LINES]
    end = _front_end(lines)
    for line in lines[1:end] if end > 0 else []:
        m = _LINE.match(line)
        if m:
            name = m.group(2).lower()
            return name if name in NOTE_COLORS else ""
    return ""


def with_color(text: str, color: str) -> str:
    """`text` with its colour set (`""` removes it). A note without front matter gets one."""
    lines = text.split("\n")
    end = _front_end(lines)
    if end < 0:
        return f"---\ncolor: {color}\n---\n" + text if color else text
    for i in range(1, end):
        if _LINE.match(lines[i]):
            if color:
                lines[i] = f"color: {color}"
            else:
                del lines[i]
                if end - 1 == 1:  # the front matter is now empty: remove it
                    del lines[0:2]
                    if lines and not lines[0].strip():
                        del lines[0]
            return "\n".join(lines)
    if color:
        lines.insert(end, f"color: {color}")
    return "\n".join(lines)
