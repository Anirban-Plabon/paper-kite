"""Tidy a note (Shift+Alt+F): a clean, consistent layout that means the same.

* exactly one empty line between blocks; none at the start; one newline at the end;
* trailing spaces removed (two or more at the end of a line that continues the paragraph are a
  line break: kept as exactly two);
* inside lists and quotes, runs of empty lines become one;
* headings get one space after the #s; a one-line `Title` over `===` / `---` becomes `# Title` /
  `## Title`; rules (`***`, `___`, `* * *`) become `---`;
* tables are aligned (only when every row has the same number of cells, so nothing is lost).

Never changed: front matter, fenced or indented code, `$$` math, page breaks, HTML blocks.
Pure: str -> str (LF line endings in, LF out).
"""

from __future__ import annotations

import re

from .pages import is_break_line

FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
ATX = re.compile(r"^( {0,3})(#{1,6})([ \t]+)(.*?)[ \t]*$")
RULE = re.compile(r"^ {0,3}(?:(?:\*[ \t]*){3,}|(?:_[ \t]*){3,}|(?:-[ \t]*){3,})$")
LIST = re.compile(r"^\s*(?:[-*+]|\d+[.)])(?:\s|$)")
QUOTE = re.compile(r"^ {0,3}>")
TABLE_ROW = re.compile(r"^\s*\|.*\|\s*$")
DELIM = re.compile(r"^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$")
HTML = re.compile(r"^ {0,3}<(?:/?[a-zA-Z][\w-]*[\s/>]|!--)")
FRONT = re.compile(r"\A---[ \t]*\n.*?\n(?:---|\.\.\.)[ \t]*(?:\n|\Z)", re.S)


def _blank(s: str) -> bool:
    return not s.strip()


def tidy(text: str) -> str:
    front = ""
    m = FRONT.match(text)
    if m:
        front, text = m.group(0).rstrip("\n"), text[m.end():]
    lines = text.split("\n")
    blocks: list[list[str]] = []
    i, n = 0, len(lines)
    while i < n:
        line = lines[i]
        if _blank(line):
            i += 1
            continue
        f = FENCE.match(line)
        if f:  # fenced code: kept exactly, closing fence included
            mark = f.group(1)[0] * len(f.group(1))
            j = i + 1
            while j < n and not (FENCE.match(lines[j]) and lines[j].strip().startswith(mark)):
                j += 1
            blocks.append(lines[i:min(j + 1, n)])
            i = j + 1
            continue
        if line.strip().startswith("$$"):
            rest = line.strip()[2:].strip()
            j = i
            if not (len(rest) > 2 and rest.endswith("$$")):
                j = i + 1
                while j < n and not lines[j].rstrip().endswith("$$"):
                    j += 1
            blocks.append(lines[i:min(j + 1, n)])
            i = j + 1
            continue
        if is_break_line(line) or HTML.match(line):
            j = i
            while j < n and not _blank(lines[j]):
                j += 1
            blocks.append(lines[i:j])
            i = j
            continue
        if line.startswith(("    ", "\t")) and (not blocks or not _is_list(blocks[-1])):
            j = i
            while j < n and (lines[j].startswith(("    ", "\t")) or _blank(lines[j])):
                j += 1
            while j > i and _blank(lines[j - 1]):
                j -= 1
            blocks.append(lines[i:j])
            i = j
            continue
        a = ATX.match(line)
        if a or re.match(r"^ {0,3}#{1,6}$", line):
            blocks.append([_heading(line)])
            i += 1
            continue
        if RULE.match(line):
            blocks.append(["---"])
            i += 1
            continue
        if LIST.match(line) or QUOTE.match(line):
            j, group = i, []
            quote = bool(QUOTE.match(line))
            while j < n:
                cur = lines[j]
                if _blank(cur):
                    k = j
                    while k < n and _blank(lines[k]):
                        k += 1
                    if k < n and _continues(lines[k], quote):
                        group.append("")
                        j = k
                        continue
                    break
                if j > i and (FENCE.match(cur) and not quote and not cur.startswith((" ", "\t"))):
                    break
                if j > i and (ATX.match(cur) or (RULE.match(cur) and not LIST.match(cur))):
                    break
                group.append(cur)
                j += 1
            blocks.append(_text_lines(group))
            i = j
            continue
        # a paragraph (or a table, or a setext heading)
        j = i
        while j < n and not _blank(lines[j]):
            cur = lines[j]
            if j > i and (ATX.match(cur) or FENCE.match(cur) or is_break_line(cur)):
                break
            if j > i and RULE.match(cur) and not re.match(r"^ {0,3}-+[ \t]*$", cur):
                break
            if j > i and LIST.match(cur) and not TABLE_ROW.match(lines[i]):
                break
            if j == i + 1 and re.match(r"^ {0,3}(=+|-+)[ \t]*$", cur):
                break  # a setext heading underline (handled below)
            j += 1
        para = lines[i:j]
        if j < n and j == i + 1 and re.match(r"^ {0,3}(=+|-+)[ \t]*$", lines[j]) and not TABLE_ROW.match(lines[i]):
            blocks.append([f"{'#' if '=' in lines[j] else '##'} {lines[i].strip()}"])
            i = j + 1
            continue
        if len(para) >= 2 and TABLE_ROW.match(para[0]) and DELIM.match(para[1]):
            blocks.append(_table(para))
        else:
            blocks.append(_text_lines(para))
        i = j
    body = "\n\n".join("\n".join(b) for b in blocks if b)
    out = (front + "\n\n" + body) if front and body else (front or body)
    return out.rstrip("\n") + "\n" if out.strip() else ""


def _is_list(block: list[str]) -> bool:
    return bool(block) and bool(LIST.match(block[0]))


def _continues(line: str, quote: bool) -> bool:
    if quote:
        return bool(QUOTE.match(line))
    return bool(LIST.match(line)) or line.startswith(("  ", "\t"))


def _heading(line: str) -> str:
    m = ATX.match(line)
    if not m:
        return line.strip()
    return f"{m.group(1)}{m.group(2)} {m.group(4)}".rstrip()


def _text_lines(lines: list[str]) -> list[str]:
    """Trailing spaces off, except a two-space line break inside a paragraph."""
    out = []
    for k, line in enumerate(lines):
        stripped = line.rstrip()
        nxt = lines[k + 1] if k + 1 < len(lines) else ""
        if len(line) - len(line.rstrip(" ")) >= 2 and stripped and nxt.strip() and not LIST.match(nxt):
            stripped += "  "
        # collapse runs of empty lines (lists, quotes) to one
        if not stripped.strip() and out and not out[-1].strip():
            continue
        if QUOTE.match(stripped) and not stripped.replace(">", "").strip():
            stripped = stripped.rstrip()
        out.append(stripped)
    return out


def _cells(line: str) -> list[str]:
    s = line.strip()
    if s.startswith("|"):
        s = s[1:]
    if s.endswith("|") and not s.endswith("\\|"):
        s = s[:-1]
    return [c.strip() for c in re.split(r"(?<!\\)\|", s)]


def _table(lines: list[str]) -> list[str]:
    rows = [_cells(line) for line in lines]
    cols = len(rows[0])
    if any(len(r) != cols for r in rows):
        return [line.rstrip() for line in lines]  # aligning would lose or invent cells
    align = []
    for p in rows[1]:
        align.append("c" if p.startswith(":") and p.endswith(":") else "r" if p.endswith(":") else "l" if p.startswith(":") else "")
    body = [rows[0]] + rows[2:]
    width = [max(3, *(len(r[c]) for r in body)) for c in range(cols)]

    def row(r: list[str]) -> str:
        return "| " + " | ".join(cell.ljust(width[c]) for c, cell in enumerate(r)) + " |"

    def delim(c: int) -> str:
        w, a = width[c], align[c]
        return (":" + "-" * (w - 2) + ":") if a == "c" else ("-" * (w - 1) + ":") if a == "r" else (":" + "-" * (w - 1)) if a == "l" else "-" * w

    return [row(body[0]), "| " + " | ".join(delim(c) for c in range(cols)) + " |"] + [row(r) for r in body[1:]]
