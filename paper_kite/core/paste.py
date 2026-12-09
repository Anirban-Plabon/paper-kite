"""Smart Paste: turn what the clipboard holds into clean markdown. Ctrl+Shift+V pastes raw.

* HTML from a web page, a chat answer, Google Docs or Word becomes markdown: headings, bold /
  italic / struck / code, links, lists (nested), quotes, code blocks with their language, tables
  (a header row, `|` escaped), rules and line breaks. Rendered math (KaTeX / MathJax with a TeX
  annotation, simple MathML) goes back to `$..$` / `$$..$$`. Scripts, styles, buttons, SVG
  icons and other page furniture are dropped. Images become `![alt](url)` (web images are not
  loaded by the editor; the link keeps them findable).
* Plain text: `\\( .. \\)` / `\\[ .. \\]` math delimiters become `$..$` / `$$..$$`; code is left alone.

Standard library only (html.parser): the target's fixed library list is not needed for this.
"""

from __future__ import annotations

import re
from html.parser import HTMLParser

DROP = {"script", "style", "noscript", "button", "svg", "head", "title", "meta", "link", "template",
        "iframe", "object", "canvas", "select", "input", "textarea", "form", "nav", "footer"}
VOID = {"br", "hr", "img", "meta", "link", "input", "col", "wbr", "source", "area", "base"}
BLOCKS = {"p", "div", "section", "article", "main", "header", "aside", "figure", "figcaption",
          "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "blockquote", "pre", "table",
          "thead", "tbody", "tfoot", "tr", "td", "th", "hr", "dl", "dt", "dd", "details", "summary"}


class Node:
    __slots__ = ("tag", "attrs", "kids", "parent")

    def __init__(self, tag: str, attrs: dict, parent: Node | None) -> None:
        self.tag, self.attrs, self.kids, self.parent = tag, attrs, [], parent

    def text(self) -> str:
        return "".join(k if isinstance(k, str) else k.text() for k in self.kids)

    def find(self, tag: str) -> Node | None:
        for k in self.kids:
            if isinstance(k, Node):
                if k.tag == tag:
                    return k
                f = k.find(tag)
                if f:
                    return f
        return None


class _Builder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = Node("root", {}, None)
        self.cur = self.root
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        a = {k: (v or "") for k, v in attrs}
        if self.skip or tag in DROP or _hidden(a):
            if tag not in VOID:
                self.skip += 1
            return
        node = Node(tag, a, self.cur)
        self.cur.kids.append(node)
        if tag not in VOID:
            self.cur = node

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)
        if tag not in VOID and not self.skip and self.cur.tag == tag:
            self.cur = self.cur.parent or self.root

    def handle_endtag(self, tag):
        if self.skip:
            if tag not in VOID:
                self.skip -= 1
            return
        n = self.cur
        while n is not None and n.tag != tag:
            n = n.parent
        if n is not None and n.parent is not None:
            self.cur = n.parent

    def handle_data(self, data):
        if not self.skip:
            self.cur.kids.append(data)


def _hidden(a: dict) -> bool:
    style = a.get("style", "").replace(" ", "").lower()
    # aria-hidden parts are duplicates for the eye (KaTeX's drawn copy of the formula, icons)
    return "display:none" in style or a.get("aria-hidden") == "true" or "hidden" in a


def _tex(node: Node) -> tuple[str, bool] | None:
    """(TeX, display) for rendered math, or None."""
    cls = node.attrs.get("class", "")
    if node.tag == "math":
        ann = node.find("annotation")
        tex = ann.text().strip() if ann is not None else _mathml(node)
        return tex, node.attrs.get("display") == "block"
    if "katex-display" in cls or "MathJax_Display" in cls or "math-display" in cls:
        inner = node.find("annotation")
        if inner is not None:
            return inner.text().strip(), True
    if re.search(r"\bkatex\b", cls) or "MathJax" in cls or node.tag == "mjx-container":
        ann = node.find("annotation")
        if ann is not None:
            return ann.text().strip(), node.attrs.get("display") == "true" or "display" in cls
    if node.tag == "script" and "math/tex" in node.attrs.get("type", ""):
        return node.text().strip(), "display" in node.attrs.get("type", "")
    return None


def _mathml(node: Node) -> str:
    """A rough TeX for presentation MathML without an annotation."""
    out = []
    for k in node.kids:
        if isinstance(k, str):
            out.append(k.strip())
            continue
        t = k.tag
        parts = [_mathml(c) if isinstance(c, Node) else c.strip() for c in k.kids]
        if t == "mfrac" and len(parts) == 2:
            out.append(f"\\frac{{{parts[0]}}}{{{parts[1]}}}")
        elif t == "msup" and len(parts) == 2:
            out.append(f"{{{parts[0]}}}^{{{parts[1]}}}")
        elif t == "msub" and len(parts) == 2:
            out.append(f"{{{parts[0]}}}_{{{parts[1]}}}")
        elif t == "msqrt":
            out.append(f"\\sqrt{{{''.join(parts)}}}")
        else:
            out.append(_mathml(k))
    return "".join(out)


def _bold(node: Node) -> bool:
    style = node.attrs.get("style", "").replace(" ", "").lower()
    if node.tag == "b" and "font-weight:normal" in style:  # Google Docs wraps everything in <b>
        return False
    return node.tag in ("b", "strong") or re.search(r"font-weight:(bold|[6-9]00)", style) is not None


def _italic(node: Node) -> bool:
    style = node.attrs.get("style", "").replace(" ", "").lower()
    return node.tag in ("i", "em") or "font-style:italic" in style


class _Md:
    def __init__(self) -> None:
        self.lines: list[str] = []

    def inline(self, node: Node) -> str:
        out = []
        for k in node.kids:
            if isinstance(k, str):
                out.append(_escape(re.sub(r"\s+", " ", k)))
                continue
            out.append(self.inline_node(k))
        return "".join(out)

    def inline_node(self, n: Node) -> str:
        math = _tex(n)
        if math:
            tex, display = math
            return f"$${tex}$$" if display else f"${tex}$"
        t = n.tag
        if t == "br":
            return "  \n"
        if t == "img":
            src = n.attrs.get("src", "")
            if not src or src.startswith("data:"):
                return ""
            return f"![{n.attrs.get('alt', '')}]({src})"
        if t == "code" or t in ("kbd", "samp", "tt"):
            code = n.text()
            tick = "``" if "`" in code else "`"
            return f"{tick}{code}{tick}" if code.strip() else ""
        if t == "a":
            label = self.inline(n).strip()
            href = n.attrs.get("href", "")
            if not href or href.startswith(("javascript:", "#")) or not label:
                return label
            return f"[{label}]({href})"
        inner = self.inline(n)
        if not inner.strip():
            return inner
        lead = inner[: len(inner) - len(inner.lstrip())]
        trail = inner[len(inner.rstrip()):]
        core = inner.strip()
        if _bold(n) and _italic(n):
            return f"{lead}***{core}***{trail}"
        if _bold(n):
            return f"{lead}**{core}**{trail}"
        if _italic(n):
            return f"{lead}*{core}*{trail}"
        if t in ("s", "del", "strike"):
            return f"{lead}~~{core}~~{trail}"
        if t == "mark":
            return f"{lead}=={core}=={trail}"
        if t == "sup":
            return f"^{core}^"
        if t == "sub":
            return f"~{core}~"
        if t in BLOCKS:  # a block inside inline content (divs in a span): keep the text
            return " " + inner + " "
        return inner

    def block(self, node: Node, prefix: str = "") -> None:
        """Write the blocks of `node`, each line starting with `prefix` (quotes, list items)."""
        buf: list[Node | str] = []

        def flush() -> None:
            if not buf:
                return
            tmp = Node("span", {}, None)
            tmp.kids = list(buf)
            text = self.inline(tmp).strip()
            buf.clear()
            if text:
                self.para(text, prefix)

        for k in node.kids:
            if isinstance(k, str) or (k.tag not in BLOCKS and not _tex_block(k)):
                buf.append(k)
                continue
            flush()
            self.block_node(k, prefix)
        flush()

    def para(self, text: str, prefix: str) -> None:
        self.gap(prefix)
        for line in text.split("\n"):
            self.lines.append(prefix + line.strip(" ") if line.strip() else prefix.rstrip())

    def gap(self, prefix: str) -> None:
        if self.lines and self.lines[-1].strip() not in ("", prefix.strip()):
            self.lines.append(prefix.rstrip())

    def block_node(self, n: Node, prefix: str) -> None:
        t = n.tag
        math = _tex(n)
        if math:
            self.gap(prefix)
            self.lines += [prefix + "$$", *(prefix + x for x in math[0].split("\n")), prefix + "$$"]
            return
        if re.match(r"h[1-6]$", t):
            text = self.inline(n).strip()
            if text:
                self.gap(prefix)
                self.lines.append(prefix + "#" * int(t[1]) + " " + text.replace("\n", " "))
            return
        if t == "hr":
            self.gap(prefix)
            self.lines.append(prefix + "---")
            return
        if t == "pre":
            code = n.text().rstrip("\n")
            lang = _lang(n)
            fence = "````" if "```" in code else "```"
            self.gap(prefix)
            self.lines += [prefix + fence + lang, *(prefix + x for x in code.split("\n")), prefix + fence]
            return
        if t == "blockquote":
            self.gap(prefix)
            self.block(n, prefix + "> ")
            return
        if t in ("ul", "ol"):
            self.gap(prefix)
            self.list(n, prefix, t == "ol")
            return
        if t == "table":
            self.gap(prefix)
            self.table(n, prefix)
            return
        if t == "li":  # a stray item outside a list
            self.list(_wrap("ul", n), prefix, False)
            return
        self.block(n, prefix)

    def list(self, n: Node, prefix: str, ordered: bool) -> None:
        num = int(n.attrs.get("start", "1") or 1) if ordered else 0
        for li in [k for k in n.kids if isinstance(k, Node) and k.tag == "li"]:
            marker = f"{num}. " if ordered else "- "
            num += 1
            sub = _Md()
            sub.block(li, "")
            body = sub.lines or [""]
            while body and not body[0].strip():
                body.pop(0)
            if not body:
                body = [""]
            # no empty line before a nested list: the list stays tight, as it was on the page
            body = [x for i, x in enumerate(body)
                    if x.strip() or not (i + 1 < len(body) and re.match(r"^\s*(?:[-*+]|\d+\.)\s", body[i + 1]))]
            checkbox = li.find("input")
            if checkbox is not None and checkbox.attrs.get("type") == "checkbox":
                marker += "[x] " if "checked" in checkbox.attrs else "[ ] "
            self.lines.append(prefix + marker + body[0])
            pad = " " * len(marker.split("[")[0])
            for line in body[1:]:
                self.lines.append(prefix + pad + line if line.strip() else prefix.rstrip())

    def table(self, n: Node, prefix: str) -> None:
        rows = []
        for tr in _all(n, "tr"):
            cells = [k for k in tr.kids if isinstance(k, Node) and k.tag in ("td", "th")]
            rows.append([self.inline(c).strip().replace("\n", " ").replace("|", "\\|") for c in cells])
        rows = [r for r in rows if r]
        if not rows:
            return
        cols = max(len(r) for r in rows)
        for r in rows:
            r += [""] * (cols - len(r))
        self.lines.append(prefix + "| " + " | ".join(rows[0]) + " |")
        self.lines.append(prefix + "| " + " | ".join(["---"] * cols) + " |")
        for r in rows[1:]:
            self.lines.append(prefix + "| " + " | ".join(r) + " |")


def _wrap(tag: str, child: Node) -> Node:
    w = Node(tag, {}, None)
    w.kids = [child]
    return w


def _all(n: Node, tag: str) -> list[Node]:
    out = []
    for k in n.kids:
        if isinstance(k, Node):
            if k.tag == tag:
                out.append(k)
            out += _all(k, tag) if k.tag != tag else []
    return out


def _tex_block(n: Node) -> bool:
    m = _tex(n)
    return bool(m and m[1])


def _lang(pre: Node) -> str:
    for node in (pre, pre.find("code")):
        if node is None:
            continue
        m = re.search(r"(?:language|lang)-([\w+#-]+)", node.attrs.get("class", "")) or \
            re.match(r"([\w+#-]+)$", node.attrs.get("data-language", ""))
        if m:
            return m.group(1)
    return ""


def _escape(s: str) -> str:
    """Characters that would turn plain pasted text into markup by accident."""
    s = re.sub(r"([*`<])", r"\\\1", s)
    return re.sub(r"(?<!\w)_|_(?!\w)", r"\\_", s)


def html_to_md(html: str) -> str:
    b = _Builder()
    b.feed(html)
    b.close()
    md = _Md()
    md.block(b.root)
    text = "\n".join(md.lines)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return "\n".join(line.rstrip() if not line.endswith("  ") else line for line in text.split("\n")).strip("\n")


_CODE = re.compile(r"(```.*?```|`[^`\n]*`)", re.S)


def normalize(text: str) -> str:
    """`\\( x \\)` -> `$x$`, `\\[ x \\]` -> `$$x$$`; code is left as it is."""
    parts = _CODE.split(text)
    for i in range(0, len(parts), 2):
        p = re.sub(r"\\\[(.+?)\\\]", lambda m: "$$" + m.group(1).strip() + "$$", parts[i], flags=re.S)
        parts[i] = re.sub(r"\\\((.+?)\\\)", lambda m: "$" + m.group(1).strip() + "$", p)
    return "".join(parts)


def needs_own_lines(md: str) -> bool:
    """Must the pasted markdown start and end on lines of its own to render as it should?"""
    return "\n" in md.strip() or bool(re.match(r"^(#{1,6} |[-*+] |\d+[.)] |> |```|\$\$|\||---)", md.strip()))


def smart_paste(html: str, text: str) -> str:
    """The markdown to insert for a paste of `html` / `text` (either may be empty)."""
    if html and html.strip():
        md = html_to_md(html)
        if md.strip():
            return md
    return normalize(text or "")
