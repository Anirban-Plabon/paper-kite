"""Full-text search, backlinks and tags over the vault.

The index is a cache of note texts in memory, refreshed by comparing each file's size and change
time with the cached copy: only changed notes are read again. Nothing is written to disk, so there
is no index file to go stale or to lock on NFS; the notes stay the only source of truth.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

from .fsutil import read_note
from .links import Resolver, code_mask, outgoing
from .vault import Vault

# A tag: # then letters, digits, _ - /, with at least one letter; after a space or line start.
# editor_src/src/syntax.js uses the same rule.
TAG = re.compile(r"(?<![^\s(\[{,;])#([\w/-]+)")
FRONT = re.compile(r"\A---[ \t]*\n(.*?)\n(?:---|\.\.\.)[ \t]*(?:\n|\Z)", re.S)
MAX_HITS_PER_NOTE = 5


def tags_in(text: str) -> list[str]:
    """Tags of a note: #tags in the text (not in code) and `tags:` in the front matter."""
    out: list[str] = []
    m = FRONT.match(text)
    if m:
        out += _front_tags(m.group(1))
    for line, code in zip(text.split("\n"), code_mask(text)):
        if code or "#" not in line:
            continue
        line = re.sub(r"`[^`]*`", "", line)
        for t in TAG.findall(line):
            t = t.rstrip("/")
            if any(c.isalpha() for c in t):
                out.append(t)
    return out


def _front_tags(block: str) -> list[str]:
    tags, in_list = [], False
    for line in block.split("\n"):
        m = re.match(r"^(tags?)\s*:\s*(.*)$", line, re.I)
        if m:
            val = m.group(2).strip()
            in_list = not val
            if val.startswith("[") and val.endswith("]"):
                val = val[1:-1]
            tags += [v.strip().strip("'\"").lstrip("#") for v in re.split(r"[,\s]+", val) if v.strip()]
            continue
        if in_list:
            m = re.match(r"^\s*-\s*(.+)$", line)
            if m:
                tags.append(m.group(1).strip().strip("'\"").lstrip("#"))
            elif line.strip():
                in_list = False
    return [t for t in tags if t]


@dataclass
class Hit:
    rel: str
    score: int
    lines: list = field(default_factory=list)  # (line number from 0, line text)


def parse_query(q: str) -> list[str]:
    """Words and "quoted phrases", lower case. A word must appear; all of them must match."""
    terms = []
    for m in re.finditer(r'"([^"]+)"|(\S+)', q):
        t = (m.group(1) or m.group(2)).strip().lower()
        if t:
            terms.append(t)
    return terms


class VaultIndex:
    def __init__(self, vault: Vault) -> None:
        self.vault = vault
        self._texts: dict[str, tuple[tuple, str]] = {}  # rel -> ((size, mtime_ns), text)
        self._resolver: Resolver | None = None

    # -- cache ------------------------------------------------------------------------------

    def refresh(self) -> list[str]:
        """Bring the cache up to date with the disk. Returns the current list of notes."""
        notes = self.vault.notes()
        seen = set(notes)
        for rel in list(self._texts):
            if rel not in seen:
                del self._texts[rel]
        for rel in notes:
            try:
                st = self.vault.abs(rel).stat()
            except OSError:
                continue
            key = (st.st_size, st.st_mtime_ns)
            old = self._texts.get(rel)
            if old and old[0] == key:
                continue
            try:
                text, _ = read_note(self.vault.abs(rel))
            except OSError:
                continue
            self._texts[rel] = (key, text.replace("\r\n", "\n"))
        if self._resolver is None or self._resolver.notes != notes:
            self._resolver = Resolver(notes)
        return notes

    def update(self, rel: str, text: str) -> None:
        """The app just wrote `text` to `rel`: keep the cache in step without a read."""
        try:
            st = self.vault.abs(rel).stat()
            self._texts[rel] = ((st.st_size, st.st_mtime_ns), text)
        except OSError:
            self._texts.pop(rel, None)

    def text(self, rel: str) -> str | None:
        entry = self._texts.get(rel)
        return entry[1] if entry else None

    @property
    def resolver(self) -> Resolver:
        if self._resolver is None:
            self.refresh()
        return self._resolver

    # -- queries ----------------------------------------------------------------------------

    def search(self, query: str, limit: int = 300) -> list[Hit]:
        """Notes that contain every term. A term `#tag` matches that tag."""
        terms = parse_query(query)
        if not terms:
            return []
        notes = self.refresh()
        hits = []
        for rel in notes:
            text = self.text(rel)
            if text is None:
                continue
            low = text.lower()
            name = rel.lower()
            ok = True
            score = 0
            for t in terms:
                if t.startswith("#") and len(t) > 1:
                    tags = [x.lower() for x in tags_in(text)]
                    if not any(x == t[1:] or x.startswith(t[1:] + "/") for x in tags):
                        ok = False
                        break
                    score += 5
                    continue
                in_name = t in name.rsplit("/", 1)[-1]
                n = low.count(t)
                if not n and not in_name:
                    ok = False
                    break
                score += n + (20 if in_name else 0)
            if not ok:
                continue
            hit = Hit(rel, score)
            for i, line in enumerate(text.split("\n")):
                ll = line.lower()
                if any((t[1:] if t.startswith("#") else t) in ll for t in terms):
                    hit.lines.append((i, line))
                    if len(hit.lines) >= MAX_HITS_PER_NOTE:
                        break
            hits.append(hit)
        hits.sort(key=lambda h: (-h.score, h.rel.lower()))
        return hits[:limit]

    def backlinks(self, rel: str) -> list[Hit]:
        """Notes that link to `rel`, with the lines that hold the links."""
        notes = self.refresh()
        out = []
        for src in notes:
            if src == rel:
                continue
            text = self.text(src)
            if not text or ("[[" not in text and "](" not in text):
                continue
            lines = sorted({i for i, target in outgoing(text, src, self.resolver) if target == rel})
            if lines:
                split = text.split("\n")
                out.append(Hit(src, len(lines), [(i, split[i]) for i in lines[:MAX_HITS_PER_NOTE]]))
        out.sort(key=lambda h: h.rel.lower())
        return out

    def tags(self) -> dict[str, int]:
        """Every tag in the vault with the number of notes that use it."""
        counts: dict[str, int] = {}
        for rel in self.refresh():
            text = self.text(rel) or ""
            for t in set(tags_in(text)):
                counts[t] = counts.get(t, 0) + 1
        return dict(sorted(counts.items(), key=lambda kv: kv[0].lower()))
