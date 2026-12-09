"""Links between notes: finding them, resolving them, and rewriting them when notes move.

Two kinds of link are understood:

* `[[target]]`, `[[target|shown]]`, `[[target#heading]]` (wikilinks). `[[b]]` matches any note
  named b; `[[a/b]]` matches the path a/b. Among several matches the one in the linking note's
  folder wins, then the shortest path.
* `[text](relative/path.md)` and `![alt](relative/image.png)` (markdown links and images), relative
  to the linking note's folder. Pasted images live in `<vault>/.image/` and are linked this way, so
  moving a note re-points its images (paper-pile behaviour).

Fenced code blocks are skipped; a link shown as code is not a link.
"""

from __future__ import annotations

import posixpath
import re
from typing import Callable, Iterable
from urllib.parse import quote, unquote

from .vault import is_note

WIKI = re.compile(r"(!?)\[\[([^\[\]\n]+?)\]\]")
# [text](dest "title") and ![alt](dest); dest is <...> or has no spaces
MDLINK = re.compile(r"(!?)\[((?:[^\[\]\n]|\[[^\[\]\n]*\])*)\]\((<[^>\n]+>|[^)\s]+)((?:\s+\"[^\"\n]*\")?)\)")
FENCE = re.compile(r"^\s{0,3}(`{3,}|~{3,})")
SCHEME = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:")


def split_wiki(inner: str) -> tuple[str, str, str]:
    """`target#heading|shown` -> (target, "#heading", "|shown") with the separators kept."""
    bar = inner.find("|")
    raw, shown = (inner[:bar], inner[bar:]) if bar >= 0 else (inner, "")
    hash_ = raw.find("#")
    target, heading = (raw[:hash_], raw[hash_:]) if hash_ >= 0 else (raw, "")
    return target, heading, shown


def code_mask(text: str) -> list[bool]:
    """For each line: True if it is inside (or is a fence of) a fenced code block."""
    out, fence = [], None
    for line in text.split("\n"):
        m = FENCE.match(line)
        if fence is None:
            if m:
                fence = m.group(1)[0] * 3
                out.append(True)
                continue
            out.append(False)
        else:
            out.append(True)
            if m and m.group(1).startswith(fence):
                fence = None
    return out


def _lines_outside_code(text: str):
    """Yields (line number from 0, line) for lines that are not code."""
    for i, (line, code) in enumerate(zip(text.split("\n"), code_mask(text))):
        if not code:
            yield i, line


def _parent(rel: str) -> str:
    p = posixpath.dirname(rel)
    return "" if p == "." else p


def _stem(rel: str) -> str:
    name = rel.rsplit("/", 1)[-1]
    return name.rsplit(".", 1)[0] if is_note(name) else name


class Resolver:
    """Resolves link targets against one list of notes (built once, fast for many links)."""

    def __init__(self, notes: Iterable[str]) -> None:
        self.notes = list(notes)
        self.by_name: dict[str, list[str]] = {}
        self.by_path: dict[str, list[str]] = {}
        for rel in self.notes:
            low = rel.lower()
            stem = low.rsplit(".", 1)[0]
            self.by_path.setdefault(low, []).append(rel)
            self.by_path.setdefault(stem, []).append(rel)
            name = low.rsplit("/", 1)[-1]
            self.by_name.setdefault(name, []).append(rel)
            self.by_name.setdefault(name.rsplit(".", 1)[0], []).append(rel)

    def wiki(self, target: str, from_rel: str = "") -> str | None:
        target = target.strip().strip("/")
        if not target:
            return None
        want = target.lower()
        matches = self.by_path.get(want, []) if "/" in want else self.by_name.get(want, [])
        if not matches:
            return None
        here = _parent(from_rel).lower()

        def rank(rel: str) -> tuple[int, int, str]:
            return (0 if _parent(rel).lower() == here else 1, rel.count("/"), rel.lower())

        return sorted(set(matches), key=rank)[0]

    def unique_name(self, rel: str) -> bool:
        return len(set(self.by_name.get(_stem(rel).lower(), []))) <= 1


def md_target(from_rel: str, dest: str) -> str | None:
    """The vault path a relative markdown link points to, or None (web link, anchor, outside)."""
    if dest.startswith("<") and dest.endswith(">"):
        dest = dest[1:-1]
    if not dest or dest.startswith(("#", "/")) or SCHEME.match(dest):
        return None
    dest = unquote(dest.split("#", 1)[0])
    if not dest:
        return None
    joined = posixpath.normpath(posixpath.join(_parent(from_rel), dest))
    if joined == "." or joined.startswith("../") or joined == "..":
        return None
    return joined


def _md_dest(path: str, from_rel: str, old_dest: str) -> str:
    rel = posixpath.relpath(path, _parent(from_rel) or ".")
    frag = ""
    raw = old_dest[1:-1] if old_dest.startswith("<") else old_dest
    if "#" in raw:
        frag = "#" + raw.split("#", 1)[1]
    if old_dest.startswith("<"):
        return f"<{rel}{frag}>"
    if " " in rel:
        return quote(rel, safe="/._-~()") + frag
    return rel + frag


def outgoing(text: str, from_rel: str, resolver: Resolver) -> list[tuple[int, str]]:
    """Every note this text links to, as (line number from 0, target rel)."""
    out = []
    for i, line in _lines_outside_code(text):
        for m in WIKI.finditer(line):
            target = split_wiki(m.group(2))[0]
            rel = resolver.wiki(target, from_rel)
            if rel:
                out.append((i, rel))
        for m in MDLINK.finditer(line):
            path = md_target(from_rel, m.group(3))
            if path and is_note(path):
                out.append((i, path))
    return out


def rewrite_for_moves(
    notes: list[str],
    moves: dict[str, str],
    read: Callable[[str], str | None],
    exists: Callable[[str], bool],
) -> dict[str, str]:
    """New text for every note whose links must change after `moves` (old rel -> new rel).

    Call it *before* the files move: links are resolved against the old layout. The result is
    keyed by each note's rel *after* the move. Notes whose text does not change are left out.
    `moves` must list every moved file (a moved folder lists each file in it).
    """
    if not moves:
        return {}
    before = Resolver(notes)
    after_notes = [moves.get(r, r) for r in notes]
    after = Resolver(after_notes)
    out: dict[str, str] = {}
    for rel in notes:
        text = read(rel)
        if text is None or ("[[" not in text and "](" not in text):
            continue
        new_rel = moves.get(rel, rel)
        changed = False
        lines = text.split("\n")
        mask = code_mask(text)

        def wiki_sub(m: re.Match) -> str:
            nonlocal changed
            target, heading, shown = split_wiki(m.group(2))
            dest = before.wiki(target, rel)
            if not dest or dest not in moves:
                return m.group(0)
            moved = moves[dest]
            had_suffix = is_note(target.strip())
            if "/" not in target.strip() and after.unique_name(moved):
                new_target = moved.rsplit("/", 1)[-1]
            else:
                new_target = moved
            if not had_suffix:
                new_target = new_target.rsplit(".", 1)[0]
            if new_target == target.strip():
                return m.group(0)
            changed = True
            return f"{m.group(1)}[[{new_target}{heading}{shown}]]"

        def md_sub(m: re.Match) -> str:
            nonlocal changed
            dest = m.group(3)
            path = md_target(rel, dest)
            if path is None or not (path in moves or exists(path)):
                return m.group(0)
            new_path = moves.get(path, path)
            if new_path == path and new_rel == rel:
                return m.group(0)
            new_dest = _md_dest(new_path, new_rel, dest)
            if new_dest == dest:
                return m.group(0)
            changed = True
            return f"{m.group(1)}[{m.group(2)}]({new_dest}{m.group(4)})"

        for i, line in enumerate(lines):
            if mask[i] or ("[[" not in line and "](" not in line):
                continue
            line = WIKI.sub(wiki_sub, line)
            lines[i] = MDLINK.sub(md_sub, line)
        if changed:
            out[new_rel] = "\n".join(lines)
    return out


def wikilinks_to_markdown(text: str, from_rel: str, resolver: Resolver) -> str:
    """For Markdown export: `[[Note|shown]]` -> `[shown](Note.md)`, so other tools follow it."""
    mask = code_mask(text)
    lines = text.split("\n")

    def sub(m: re.Match) -> str:
        if m.group(1):  # ![[embed]] stays as it is
            return m.group(0)
        target, heading, shown = split_wiki(m.group(2))
        label = shown[1:] if shown else (target + heading.replace("#", " > ", 1) if heading else target)
        rel = resolver.wiki(target, from_rel)
        if rel is None:
            return label
        dest = posixpath.relpath(rel, _parent(from_rel) or ".")
        anchor = ""
        if heading:
            anchor = "#" + re.sub(r"[^\w\- ]", "", heading[1:]).strip().lower().replace(" ", "-")
        return f"[{label}]({quote(dest, safe='/._-~()')}{anchor})"

    for i, line in enumerate(lines):
        if not mask[i] and "[[" in line:
            lines[i] = WIKI.sub(sub, line)
    return "\n".join(lines)
