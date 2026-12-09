"""Manual page breaks and moving them (page view's drag).

A page break is a line of its own written `---/` (what paper-pile writes) or one of the HTML
forms other tools write (`<div style="page-break-after: always"></div>`, `<div class="page-break">
</div>`), at top level (not in code, a list or a quote), with an empty line or the start / end of
the note above and below. editor_src/src/syntax.js (PageBreak) follows the same rule.
"""

from __future__ import annotations

import re

from .links import code_mask

PAGE_BREAK = "---/"
_Q = r"""(["'])"""
LINE = re.compile(
    r"^ {0,3}(?:---/|<div[ \t]+(?:"
    rf"style[ \t]*=[ \t]*{_Q}[ \t]*(?:page-break-after[ \t]*:[ \t]*always|break-after[ \t]*:[ \t]*page)[ \t]*;?[ \t]*\1"
    rf"|class[ \t]*=[ \t]*{_Q}[ \t]*page-break[ \t]*\2"
    r")[ \t]*>[ \t]*</div[ \t]*>)[ \t]*$",
    re.IGNORECASE,
)


def is_break_line(line: str) -> bool:
    return LINE.match(line) is not None


def _blank(line: str) -> bool:
    return not line.strip()


def break_lines(text: str) -> list[int]:
    """1-based numbers of the lines that are page breaks."""
    lines = text.split("\n")
    code = code_mask(text)
    out = []
    for i, line in enumerate(lines):
        if code[i] or not is_break_line(line):
            continue
        above_ok = i == 0 or _blank(lines[i - 1])
        below_ok = i == len(lines) - 1 or _blank(lines[i + 1])
        if above_ok and below_ok:
            out.append(i + 1)
    return out


def insert_break(text: str, line: int) -> tuple[str, int]:
    """Put a break above (1-based) `line`. Returns the new text and the break's line."""
    lines = text.split("\n")
    at = max(0, min(line - 1, len(lines)))
    insert = [PAGE_BREAK]
    if at > 0 and not _blank(lines[at - 1]):
        insert.insert(0, "")
    if at < len(lines) and not _blank(lines[at]):
        insert.append("")
    elif at >= len(lines):
        insert.append("")
    lines[at:at] = insert
    return "\n".join(lines), at + insert.index(PAGE_BREAK) + 1


def move_page_break(text: str, line: int | None, target: int) -> str | None:
    """`text` with the break on (1-based) `line` moved so the page starts at line `target`;
    `line` None adds a new break there. A break keeps how it was written and gets the empty lines
    it needs; the empty line it leaves behind goes. None when nothing changes or a break would not
    count there (inside code, a list, a quote)."""
    lines = text.split("\n")
    at = target - 1
    written = PAGE_BREAK
    if line is not None:
        idx = line - 1
        if not 0 <= idx < len(lines) or not is_break_line(lines[idx]):
            return None
        after = idx + 1
        while after < len(lines) and _blank(lines[after]):
            after += 1
        if idx <= at <= after:
            return None  # the page already starts there
        written = lines[idx]
        removed = 1
        del lines[idx]
        if idx < len(lines) and _blank(lines[idx]) and (idx == 0 or _blank(lines[idx - 1])):
            del lines[idx]
            removed += 1
        if at > idx:
            at -= removed
    at = max(0, min(at, len(lines)))
    while at < len(lines) and _blank(lines[at]):
        at += 1  # right above the text the page starts with
    insert = [written]
    if at > 0 and not _blank(lines[at - 1]):
        insert.insert(0, "")
    if at < len(lines):
        insert.append("")
    lines[at:at] = insert
    new = "\n".join(lines)
    where = at + insert.index(written) + 1
    if new == text or where not in break_lines(new) or _in_container(lines, at + insert.index(written)):
        return None
    return new


def _in_container(lines: list[str], idx: int) -> bool:
    """Is the line inside a list item or quote (the paragraph above continues past it)?"""
    j = idx - 1
    while j >= 0 and _blank(lines[j]):
        j -= 1
    k = idx + 1
    while k < len(lines) and _blank(lines[k]):
        k += 1
    nxt = lines[k] if k < len(lines) else ""
    return bool(re.match(r"^( {2,}|\t)\S", nxt)) and j >= 0 and bool(re.match(r"^\s*([-*+]|\d+[.)])\s", lines[j]))
