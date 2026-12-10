// Markdown -> HTML for export, print and table cells. It walks the same parse tree as the editor
// (stock GFM parser + paper-kite's syntax), so an export shows what the editor shows.
// Raw HTML in a note is shown as text, except a few harmless inline tags (<br>, <sub>, ...).
import { markdownLanguage } from "@codemirror/lang-markdown";
import { LanguageDescription } from "@codemirror/language";
import { highlightCode, classHighlighter } from "@lezer/highlight";
import { WikiLinkExtension, parseWikiLink } from "./wikilink.js";
import {
  TagExtension, MathExtension, FrontMatterExtension, PageBreakExtension, MarksExtension, frontMatterPairs,
  parseCallout, COLOR_OPEN, colorValue, EMBED_RE,
} from "./syntax.js";
import { renderMath, escapeHtml as esc, texOf } from "./math.js";
import { codeLanguages } from "./languages.js";

export const extraSyntax = [WikiLinkExtension, TagExtension, MathExtension, FrontMatterExtension,
  PageBreakExtension, MarksExtension];
const parser = markdownLanguage.parser.configure(extraSyntax);

const MARKS = new Set(["EmphasisMark", "CodeMark", "LinkMark", "QuoteMark", "ListMark", "HeaderMark",
  "TaskMarker", "StrikethroughMark", "InlineMathMark", "WikiLinkMark", "TableDelimiter", "SuperscriptMark",
  "SubscriptMark", "CodeInfo", "LinkTitle", "LinkLabel", "HighlightMark", "NoteCommentMark"]);
const SAFE_TAG = /^<\/?(br|sub|sup|kbd|u|mark|small|b|i|em|strong)\s*\/?>$/i;
const WEB = /^(https?:|mailto:|ftp:)/i;

/** Image width from an alt text such as `photo|480`. -> { alt, width } */
export function splitAlt(alt) {
  const m = /^(.*?)\|\s*(\d+)(?:x\d+)?\s*$/.exec(alt);
  return m ? { alt: m[1], width: parseInt(m[2], 10) } : { alt, width: 0 };
}

class Ctx {
  constructor(text, opts) {
    this.text = text;
    this.opts = opts || {};
    this.math = false;
    this.depth = this.opts.depth || 0;
    this.lineStarts = null;
  }
  slice(a, b) { return this.text.slice(a, b); }
  /** 1-based line of offset `pos` (for the print layout's data-line marks). */
  line(pos) {
    if (!this.lineStarts) {
      this.lineStarts = [0];
      for (let i = 0; i < this.text.length; i++) if (this.text.charCodeAt(i) === 10) this.lineStarts.push(i + 1);
    }
    let lo = 0, hi = this.lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.lineStarts[mid] <= pos) lo = mid; else hi = mid - 1;
    }
    return lo + 1 + (this.opts.lineOffset || 0);
  }
  /** ` data-line="N"` when the layout needs it, and the block's own alignment. */
  attrs(pos, top) {
    let a = this.opts.lines ? ' data-line="' + this.line(pos) + '"' : "";
    if (top && this.opts.align) {
      const al = this.opts.align(pos);
      if (al) a += ' style="text-align:' + al + '"';
    }
    return a;
  }
}

/** Whole note -> { html, math } (math: true if KaTeX styles are needed). */
export function renderDocument(text, opts) {
  const cx = new Ctx(text, opts);
  return { html: blocks(parser.parse(text).topNode, cx, true), math: cx.math };
}

/** One line of markdown (a table cell) -> inline HTML. */
export function renderInline(text, opts) {
  const cx = new Ctx(text, opts);
  const top = parser.parse(text).topNode;
  let out = "";
  for (let n = top.firstChild; n; n = n.nextSibling) {
    out += n.name === "Paragraph" ? inline(n, n.from, n.to, cx) : block(n, cx);
  }
  return out;
}

function blocks(parent, cx, top) {
  let out = "";
  for (let n = parent.firstChild; n; n = n.nextSibling) out += block(n, cx, top);
  return out;
}

function block(n, cx, top) {
  const name = n.name;
  const at = cx.attrs(n.from, top && name !== "FencedCode" && name !== "CodeBlock");
  let m;
  if (name === "Paragraph") {
    const line = cx.slice(n.from, n.to);
    const em = EMBED_RE.exec(line);
    if (em && cx.opts.embed && cx.depth < 1) {
      const target = em[1].split("|")[0].trim();
      const res = cx.opts.embed(target);
      if (res) {
        const sub = renderDocument(res.text, Object.assign({}, cx.opts, { depth: cx.depth + 1, lines: false, align: null,
          resolveImage: res.resolveImage || cx.opts.resolveImage }));
        cx.math = cx.math || sub.math;
        return '<div class="embed"' + at + '><div class="embed-title">' + esc(res.title || target) + "</div>" + sub.html + "</div>\n";
      }
    }
    return "<p" + at + ">" + inline(n, n.from, n.to, cx).trim() + "</p>\n";
  }
  if ((m = /^(?:ATX|Setext)Heading(\d)$/.exec(name))) {
    const h = "h" + m[1];
    return "<" + h + at + ">" + inline(n, n.from, n.to, cx).trim() + "</" + h + ">\n";
  }
  switch (name) {
    case "PageBreak": return '<div class="page-break"' + at + "></div>\n";
    case "HorizontalRule": return "<hr" + at + ">\n";
    case "FencedCode": case "CodeBlock": return codeBlock(n, cx);
    case "Blockquote": return quote(n, cx, at);
    case "BulletList": return "<ul" + at + ">\n" + blocks(n, cx) + "</ul>\n";
    case "OrderedList": {
      const mark = n.firstChild && n.firstChild.getChild("ListMark");
      const start = mark ? parseInt(cx.slice(mark.from, mark.to), 10) : 1;
      return "<ol" + at + (start && start !== 1 ? ' start="' + start + '"' : "") + ">\n" + blocks(n, cx) + "</ol>\n";
    }
    case "ListItem": return listItem(n, cx);
    case "Table": return table(n, cx, at);
    case "BlockMath":
      cx.math = true;
      return '<div class="math-block"' + at + ">" + renderMath(texOf(cx.slice(n.from, n.to)), true) + "</div>\n";
    case "FrontMatter": {
      const rows = frontMatterPairs(cx.slice(n.from, n.to));
      if (!rows.length) return "";
      return '<table class="properties">' + rows.map(([k, v]) =>
        "<tr><th>" + esc(k) + "</th><td>" + esc(v) + "</td></tr>").join("") + "</table>\n";
    }
    case "LinkReference": case "CommentBlock": case "ProcessingInstructionBlock": return "";
    case "HTMLBlock": return '<pre class="raw-html">' + esc(cx.slice(n.from, n.to)) + "</pre>\n";
    default: return "<p>" + esc(cx.slice(n.from, n.to)) + "</p>\n";
  }
}

function listItem(n, cx) {
  let body = "", task = null, paras = 0;
  for (let c = n.firstChild; c; c = c.nextSibling) if (c.name === "Paragraph") paras++;
  for (let c = n.firstChild; c; c = c.nextSibling) {
    if (c.name === "ListMark") continue;
    if (c.name === "Task") {
      const marker = c.getChild("TaskMarker");
      task = marker && /x/i.test(cx.slice(marker.from, marker.to));
      body += '<input type="checkbox" disabled' + (task ? " checked" : "") + "> " + inline(c, c.from, c.to, cx).trim();
    } else if (c.name === "Paragraph" && paras === 1) {
      body += inline(c, c.from, c.to, cx).trim();
    } else {
      body += block(c, cx);
    }
  }
  const cls = task === null ? "" : task ? ' class="task done"' : ' class="task"';
  return "<li" + cls + cx.attrs(n.from, false) + ">" + body + "</li>\n";
}

function codeBlock(n, cx) {
  const info = n.getChild("CodeInfo");
  const lang = info ? cx.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
  let code = "", codeFrom = n.from;
  if (n.name === "FencedCode") {
    const texts = n.getChildren("CodeText");
    code = texts.length ? cx.slice(texts[0].from, texts[texts.length - 1].to) : "";
    codeFrom = texts.length ? texts[0].from : n.from;
  } else {
    code = cx.slice(n.from, n.to).split("\n").map((l) => l.replace(/^( {4}|\t)/, "")).join("\n");
  }
  const at = cx.attrs(n.from, false);
  if (/^mermaid$/i.test(lang) && cx.opts.diagram) {
    const svg = cx.opts.diagram(code);
    if (svg) return '<div class="diagram"' + at + ">" + svg + "</div>\n";
    return '<div class="diagram mermaid-src"' + at + ">" + esc(code) + "</div>\n";
  }
  // one element per source line: numbered by CSS, and the print layout can break between them
  const first = cx.opts.lines ? cx.line(codeFrom) : 0;
  const body = highlight(code, lang).split("\n").map((l, i) =>
    '<span class="cl"' + (first ? ' data-line="' + (first + i) + '"' : "") + ">" + (l || " ") + "</span>").join("");
  return '<pre class="code"' + at + (lang ? ' data-lang="' + esc(lang) + '"' : "") + "><code>" + body + "</code></pre>\n";
}

function highlight(code, lang) {
  const desc = lang ? LanguageDescription.matchLanguageName(codeLanguages, lang, true) : null;
  if (!desc || !desc.support) return esc(code);
  try {
    let out = "";
    const tree = desc.support.language.parser.parse(code);
    highlightCode(code, tree, classHighlighter,
      (text, classes) => { out += classes ? '<span class="' + classes + '">' + esc(text) + "</span>" : esc(text); },
      () => { out += "\n"; });
    return out;
  } catch (e) {
    return esc(code);
  }
}

function quote(n, cx, at) {
  // strip the quote markers and render the inside as its own small document
  const inner = cx.slice(n.from, n.to).split("\n").map((l) => l.replace(/^\s{0,3}>\s?/, ""));
  const callout = parseCallout("> " + inner[0]);
  const subOpts = Object.assign({}, cx.opts, { lines: false, align: null });
  if (!callout) {
    const sub = renderDocument(inner.join("\n"), subOpts);
    cx.math = cx.math || sub.math;
    return "<blockquote" + (at || "") + ">\n" + sub.html + "</blockquote>\n";
  }
  let title = "", body = inner;
  if (callout.obsidian) {
    title = callout.title || callout.type.charAt(0).toUpperCase() + callout.type.slice(1).toLowerCase();
    body = inner.slice(1);
  }
  const sub = renderDocument(body.join("\n"), subOpts);
  cx.math = cx.math || sub.math;
  return '<div class="callout callout-' + callout.kind + '"' + (at || "") + ">" +
    (title ? '<div class="callout-title">' + renderInline(title, cx.opts) + "</div>" : "") + sub.html + "</div>\n";
}

function table(n, cx, at) {
  const delim = [];
  for (let c = n.firstChild; c; c = c.nextSibling) {
    if (c.name === "TableDelimiter" && cx.slice(c.from, c.to).indexOf("-") >= 0) {
      for (const part of cx.slice(c.from, c.to).replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|")) {
        const p = part.trim();
        delim.push(p.startsWith(":") && p.endsWith(":") ? "center" : p.endsWith(":") ? "right" : p.startsWith(":") ? "left" : "");
      }
    }
  }
  let out = "<table" + (at || "") + ">\n";
  for (let row = n.firstChild; row; row = row.nextSibling) {
    if (row.name !== "TableHeader" && row.name !== "TableRow") continue;
    const tag = row.name === "TableHeader" ? "th" : "td";
    out += "<tr" + cx.attrs(row.from, false) + (tag === "th" ? ' class="head"' : "") + ">";
    let i = 0;
    for (let c = row.firstChild; c; c = c.nextSibling) {
      if (c.name !== "TableCell") continue;
      const a = delim[i++] || "";
      out += "<" + tag + (a ? ' style="text-align:' + a + '"' : "") + ">" + inline(c, c.from, c.to, cx).trim() + "</" + tag + ">";
    }
    while (i < delim.length) { out += "<" + tag + "></" + tag + ">"; i++; }
    out += "</tr>\n";
  }
  return out + "</table>\n";
}

function inline(node, from, to, cx) {
  let out = "", pos = from;
  for (let c = node.firstChild; c; c = c.nextSibling) {
    if (c.to <= from || c.from >= to) continue;
    out += esc(cx.slice(pos, c.from));
    out += inlineNode(c, cx);
    pos = c.to;
  }
  return out + esc(cx.slice(pos, to));
}

function inner(n, cx) { return inline(n, n.from, n.to, cx); }

function inlineNode(n, cx) {
  const name = n.name;
  if (MARKS.has(name)) return "";
  switch (name) {
    case "Emphasis": return "<em>" + inner(n, cx) + "</em>";
    case "StrongEmphasis": return "<strong>" + inner(n, cx) + "</strong>";
    case "Strikethrough": return "<del>" + inner(n, cx) + "</del>";
    case "Highlight": return "<mark>" + inner(n, cx) + "</mark>";
    case "NoteComment": return "";
    case "Superscript": return "<sup>" + inner(n, cx) + "</sup>";
    case "Subscript": return "<sub>" + inner(n, cx) + "</sub>";
    case "HardBreak": return "<br>";
    case "Escape": return esc(cx.slice(n.from + 1, n.to));
    case "Entity": return /^&(#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);$/i.test(cx.slice(n.from, n.to)) ? cx.slice(n.from, n.to) : esc(cx.slice(n.from, n.to));
    case "InlineCode": {
      const marks = n.getChildren("CodeMark");
      const a = marks.length ? marks[0].to : n.from, b = marks.length > 1 ? marks[marks.length - 1].from : n.to;
      return "<code>" + esc(cx.slice(a, b).trim() || cx.slice(a, b)) + "</code>";
    }
    case "InlineMath": {
      cx.math = true;
      const src = cx.slice(n.from, n.to);
      return renderMath(texOf(src), src.startsWith("$$"));
    }
    case "Tag": return '<span class="tag">' + esc(cx.slice(n.from, n.to)) + "</span>";
    case "WikiLink": {
      const { target, shown } = parseWikiLink(cx.slice(n.from + 2, n.to - 2));
      const text = esc(shown || target);
      if (cx.opts.live) return '<span class="pk-wikilink" data-target="' + esc(target) + '" data-active="0">' + text + "</span>";
      return '<span class="wikilink">' + text + "</span>";
    }
    case "Link": case "Autolink": case "URL": {
      const url = name === "URL" ? n : n.getChild("URL");
      const href = url ? cx.slice(url.from, url.to).replace(/^<|>$/g, "") : "";
      const marks = n.getChildren("LinkMark");
      const label = name === "Link" && marks.length >= 2 ? inline(n, marks[0].to, marks[1].from, cx) : esc(href);
      if (cx.opts.live) return '<span class="pk-link" data-href="' + esc(href) + '" data-active="0">' + label + "</span>";
      return WEB.test(href) ? '<a href="' + esc(href) + '">' + label + "</a>" : '<span class="link">' + label + "</span>";
    }
    case "Image": {
      const url = n.getChild("URL");
      const marks = n.getChildren("LinkMark");
      const altRaw = marks.length >= 2 ? cx.slice(marks[0].to, marks[1].from) : "";
      const { alt, width } = splitAlt(altRaw);
      const href = url ? cx.slice(url.from, url.to).replace(/^<|>$/g, "") : "";
      const src = cx.opts.resolveImage ? cx.opts.resolveImage(href) : href;
      if (!src) return '<span class="image-missing">' + esc(alt || href) + "</span>";
      return '<img src="' + esc(src) + '" alt="' + esc(alt) + '"' + (width ? ' width="' + width + '"' : "") + ">";
    }
    case "HTMLTag": {
      const s = cx.slice(n.from, n.to);
      const cm = COLOR_OPEN.exec(s);
      if (cm) {
        const v = colorValue(cm[1]);
        return v ? '<span style="color:' + v + '">' : "<span>";
      }
      if (/^<\/span\s*>$/i.test(s)) return "</span>";
      return SAFE_TAG.test(s) ? s.toLowerCase() : esc(s);
    }
    case "Comment": case "ProcessingInstruction": return "";
    default: return inner(n, cx);
  }
}
