// Markdown syntax added to the stock parser: #tags, $math$ / $$math$$, and front matter.
// The tag rule matches paper_kite/core/index.py (TAG): after a space or line start, letters,
// digits, _ - /, with at least one letter.
import { tags } from "@lezer/highlight";

const DOLLAR = 36, HASH = 35, BACKSLASH = 92, NEWLINE = 10;
const TAG_RE = /^#([\p{L}\p{N}\p{M}_/-]+)/u;
const LETTER = /\p{L}/u;
const TAG_BEFORE = /[\s(\[{,;]/;

export const TagExtension = {
  defineNodes: [{ name: "Tag", style: tags.labelName }],
  parseInline: [{
    name: "Tag",
    before: "Emphasis",
    parse(cx, next, pos) {
      if (next !== HASH) return -1;
      if (pos > cx.offset && !TAG_BEFORE.test(cx.slice(pos - 1, pos))) return -1;
      const m = TAG_RE.exec(cx.slice(pos, Math.min(cx.end, pos + 200)));
      if (!m) return -1;
      const body = m[1].replace(/\/+$/, "");
      if (!body || !LETTER.test(body)) return -1;
      return cx.addElement(cx.elt("Tag", pos, pos + 1 + body.length));
    },
  }],
};

export const MathExtension = {
  defineNodes: [
    { name: "InlineMath", style: tags.special(tags.string) },
    { name: "InlineMathMark", style: tags.processingInstruction },
    { name: "BlockMath", block: true, style: tags.special(tags.string) },
  ],
  parseInline: [{
    // $x$ (Pandoc rule: no space inside the dollars, closing $ not followed by a digit) and $$x$$
    name: "InlineMath",
    before: "Escape",
    parse(cx, next, pos) {
      if (next !== DOLLAR) return -1;
      const double = cx.char(pos + 1) === DOLLAR;
      const open = double ? 2 : 1;
      const first = cx.char(pos + open);
      if (first < 0 || first === NEWLINE || first === 32 || first === 9 || first === DOLLAR) return -1;
      for (let i = pos + open; i < cx.end; i++) {
        const c = cx.char(i);
        if (c === NEWLINE) return -1;
        if (c === BACKSLASH) { i++; continue; }
        if (c !== DOLLAR) continue;
        if (double) {
          if (cx.char(i + 1) !== DOLLAR) return -1;
          return cx.addElement(cx.elt("InlineMath", pos, i + 2, [
            cx.elt("InlineMathMark", pos, pos + 2), cx.elt("InlineMathMark", i, i + 2)]));
        }
        const before = cx.char(i - 1);
        if (before === 32 || before === 9) return -1;
        const after = cx.char(i + 1);
        if (after >= 48 && after <= 57) return -1;
        return cx.addElement(cx.elt("InlineMath", pos, i + 1, [
          cx.elt("InlineMathMark", pos, pos + 1), cx.elt("InlineMathMark", i, i + 1)]));
      }
      return -1;
    },
  }],
  parseBlock: [{
    // $$ on its own line ... $$, or $$ x $$ on one line
    name: "BlockMath",
    before: "FencedCode",
    parse(cx, line) {
      const rest = line.text.slice(line.pos);
      if (!rest.startsWith("$$")) return false;
      const start = cx.lineStart + line.pos;
      const after = rest.slice(2).trim();
      let end = cx.lineStart + line.text.length;
      if (after.length > 2 && after.endsWith("$$")) {
        cx.nextLine();
      } else if (after.length === 0) {
        while (cx.nextLine()) {
          end = cx.lineStart + line.text.length;
          if (/\$\$\s*$/.test(line.text)) { cx.nextLine(); break; }
        }
      } else {
        return false;
      }
      cx.addElement(cx.elt("BlockMath", start, end));
      return true;
    },
  }],
};

export const FRONT_RE = /^---[ \t]*\n[\s\S]*?\n(?:---|\.\.\.)[ \t]*(?:\n|$)/;

export const FrontMatterExtension = {
  defineNodes: [{ name: "FrontMatter", block: true, style: tags.meta }],
  parseBlock: [{
    // a YAML block at the very top: --- ... --- (same rule as paper_kite/core/index.py FRONT)
    name: "FrontMatter",
    before: "HorizontalRule",
    parse(cx, line) {
      if (cx.lineStart !== 0 || !/^---[ \t]*$/.test(line.text)) return false;
      const input = cx.input;
      const src = input.read(0, Math.min(input.length, 64000));
      const m = FRONT_RE.exec(src);
      if (!m) return false;
      const end = m[0].endsWith("\n") ? m[0].length - 1 : m[0].length;
      while (cx.lineStart + line.text.length < end && cx.nextLine()) { /* consume */ }
      cx.nextLine();
      cx.addElement(cx.elt("FrontMatter", 0, end));
      return true;
    },
  }],
};

/** Simple `key: value` pairs of a front matter block, for the properties box. */
export function frontMatterPairs(text) {
  const lines = text.split("\n").slice(1, -1);
  const out = [];
  for (const line of lines) {
    const m = /^([^\s:#][^:]*):\s*(.*)$/.exec(line);
    if (m) out.push([m[1].trim(), m[2].trim().replace(/^\[(.*)\]$/, "$1").replace(/^(["'])(.*)\1$/, "$2")]);
    else if (/^\s+-\s+/.test(line) && out.length) {
      const last = out[out.length - 1];
      last[1] = (last[1] ? last[1] + ", " : "") + line.replace(/^\s+-\s+/, "").trim();
    }
  }
  return out;
}

/** Callout header of a blockquote's first line: `> [!type] Title` or paper-pile's `> **Note:** text`. */
const CALLOUT_RE = /^(\s*>\s?)\[!([A-Za-z]+)\]([+-]?)[ \t]*(.*)$/;
const LABEL_RE = /^(\s*>\s?)\*\*([A-Za-z][A-Za-z ]{0,20}?):?\*\*:?/;
const KINDS = {
  ok: ["tip", "hint", "success", "check", "done", "ok"],
  warn: ["warning", "caution", "attention", "important", "question", "help", "faq"],
  bad: ["danger", "error", "bug", "failure", "fail", "missing"],
};
const LABELS = new Set(["note", "info", "abstract", "summary", "tldr", "todo", "example", "quote", "cite",
  ...KINDS.ok, ...KINDS.warn, ...KINDS.bad]);

export function calloutKind(type) {
  const t = type.toLowerCase();
  for (const k of Object.keys(KINDS)) if (KINDS[k].indexOf(t) >= 0) return k;
  return "plain";
}

/** -> { kind, type, markFrom, markTo, title } (offsets within the line) or null. */
export function parseCallout(lineText) {
  let m = CALLOUT_RE.exec(lineText);
  if (m) {
    const markFrom = m[1].length;
    const markTo = markFrom + 3 + m[2].length + m[3].length;
    return { kind: calloutKind(m[2]), type: m[2], markFrom, markTo, title: m[4], obsidian: true };
  }
  m = LABEL_RE.exec(lineText);
  if (m && LABELS.has(m[2].trim().toLowerCase())) {
    return { kind: calloutKind(m[2].trim()), type: m[2].trim(), markFrom: m[1].length, markTo: m[0].length,
      title: "", obsidian: false };
  }
  return null;
}

// ---- Tier 3 ----------------------------------------------------------------------------------

/** A page break line: `---/` or an HTML page-break div (paper_kite/core/pages.py LINE). */
export const BREAK_RE = /^ {0,3}(?:---\/|<div[ \t]+(?:style[ \t]*=[ \t]*(["'])[ \t]*(?:page-break-after[ \t]*:[ \t]*always|break-after[ \t]*:[ \t]*page)[ \t]*;?[ \t]*\1|class[ \t]*=[ \t]*(["'])[ \t]*page-break[ \t]*\2)[ \t]*>[ \t]*<\/div[ \t]*>)[ \t]*$/i;

export const PageBreakExtension = {
  defineNodes: [{ name: "PageBreak", block: true, style: tags.contentSeparator }],
  parseBlock: [{
    // top level, an empty line (or the start / end) above and below; never inside a paragraph
    name: "PageBreak",
    before: "HorizontalRule",
    parse(cx, line) {
      if (cx.depth > 1 || !BREAK_RE.test(line.text)) return false; // depth 1 = top level (the document)
      if (cx.lineStart > 0) {
        const before = cx.input.read(Math.max(0, cx.lineStart - 400), cx.lineStart - 1);
        if (before.slice(before.lastIndexOf("\n") + 1).trim()) return false;
      }
      const next = cx.peekLine();
      if (next && next.trim()) return false;
      const from = cx.lineStart, to = cx.lineStart + line.text.length;
      cx.nextLine();
      cx.addElement(cx.elt("PageBreak", from, to));
      return true;
    },
  }],
};

const EQ = 61, PCT = 37;

/** `==highlight==` and `%%comment%%` (comments may hold a pin colour: `%%{red} text%%`). */
export const MarksExtension = {
  defineNodes: [
    { name: "Highlight" }, { name: "HighlightMark", style: tags.processingInstruction },
    { name: "NoteComment", style: tags.comment }, { name: "NoteCommentMark", style: tags.processingInstruction },
  ],
  parseInline: [{
    name: "Highlight",
    before: "Emphasis",
    parse(cx, next, pos) {
      if (next !== EQ || cx.char(pos + 1) !== EQ || cx.char(pos + 2) === EQ) return -1;
      const first = cx.char(pos + 2);
      if (first < 0 || first === 32 || first === NEWLINE) return -1;
      for (let i = pos + 3; i < cx.end - 1; i++) {
        const c = cx.char(i);
        if (c === NEWLINE) return -1;
        if (c === EQ && cx.char(i + 1) === EQ && cx.char(i - 1) !== 32 && cx.char(i + 2) !== EQ) {
          return cx.addElement(cx.elt("Highlight", pos, i + 2, [
            cx.elt("HighlightMark", pos, pos + 2), cx.elt("HighlightMark", i, i + 2)]));
        }
      }
      return -1;
    },
  }, {
    name: "NoteComment",
    before: "Emphasis",
    parse(cx, next, pos) {
      if (next !== PCT || cx.char(pos + 1) !== PCT) return -1;
      for (let i = pos + 2; i < cx.end - 1; i++) {
        const c = cx.char(i);
        if (c === NEWLINE) return -1;
        if (c === PCT && cx.char(i + 1) === PCT) {
          return cx.addElement(cx.elt("NoteComment", pos, i + 2, [
            cx.elt("NoteCommentMark", pos, pos + 2), cx.elt("NoteCommentMark", i, i + 2)]));
        }
      }
      return -1;
    },
  }],
};

/** `{red} words` -> { color: "red", body: "words" } (no mark: the default grey). */
export function splitComment(inner) {
  const m = /^\{(red|yellow|green)\}\s?/.exec(inner);
  return m ? { color: m[1], body: inner.slice(m[0].length) } : { color: "", body: inner };
}

/** Text colours (paper_kite/core/notetext.py COLORS) and the span that writes one. */
export const COLORS = { gray: "#787774", red: "#e03e3e", orange: "#d9730d", yellow: "#cb912f",
  green: "#448361", blue: "#337ea9", purple: "#9065b0", pink: "#c14c8a" };
export const COLOR_OPEN = /^<span style="color:\s*(#[0-9a-fA-F]{3,8}|[a-z]+)\s*;?">$/;
export function colorValue(name) {
  if (COLORS[name]) return COLORS[name];
  return /^#[0-9a-fA-F]{3,8}$/.test(name) ? name : null;
}

/** `![[note]]` / `![[note#heading]]` alone on a line embeds another note. */
export const EMBED_RE = /^\s*!\[\[([^\[\]\n]+)\]\]\s*$/;
