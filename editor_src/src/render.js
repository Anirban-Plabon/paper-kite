// Markdown -> HTML for export, print and table cells. It walks the same parse tree as the editor
// (stock GFM parser + paper-kite's syntax), so an export shows what the editor shows.
// Raw HTML in a note is shown as text, except a few harmless inline tags (<br>, <sub>, ...).
import { markdownLanguage } from "@codemirror/lang-markdown";
import { LanguageDescription } from "@codemirror/language";
import { highlightCode, classHighlighter } from "@lezer/highlight";
import { WikiLinkExtension, parseWikiLink } from "./wikilink.js";
import { TagExtension, MathExtension, FrontMatterExtension, frontMatterPairs, parseCallout } from "./syntax.js";
import { renderMath, escapeHtml as esc, texOf } from "./math.js";
import { codeLanguages } from "./languages.js";

export const extraSyntax = [WikiLinkExtension, TagExtension, MathExtension, FrontMatterExtension];
const parser = markdownLanguage.parser.configure(extraSyntax);

const MARKS = new Set(["EmphasisMark", "CodeMark", "LinkMark", "QuoteMark", "ListMark", "HeaderMark",
  "TaskMarker", "StrikethroughMark", "InlineMathMark", "WikiLinkMark", "TableDelimiter", "SuperscriptMark",
  "SubscriptMark", "CodeInfo", "LinkTitle", "LinkLabel"]);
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
  }
  slice(a, b) { return this.text.slice(a, b); }
}

/** Whole note -> { html, math } (math: true if KaTeX styles are needed). */
export function renderDocument(text, opts) {
  const cx = new Ctx(text, opts);
  return { html: blocks(parser.parse(text).topNode, cx), math: cx.math };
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

function blocks(parent, cx) {
  let out = "";
  for (let n = parent.firstChild; n; n = n.nextSibling) out += block(n, cx);
  return out;
}

function block(n, cx) {
  const name = n.name;
  let m;
  if (name === "Paragraph") return "<p>" + inline(n, n.from, n.to, cx).trim() + "</p>\n";
  if ((m = /^(?:ATX|Setext)Heading(\d)$/.exec(name))) {
    const h = "h" + m[1];
    return "<" + h + ">" + inline(n, n.from, n.to, cx).trim() + "</" + h + ">\n";
  }
  switch (name) {
    case "HorizontalRule": return "<hr>\n";
    case "FencedCode": case "CodeBlock": return codeBlock(n, cx);
    case "Blockquote": return quote(n, cx);
    case "BulletList": return "<ul>\n" + blocks(n, cx) + "</ul>\n";
    case "OrderedList": {
      const mark = n.firstChild && n.firstChild.getChild("ListMark");
      const start = mark ? parseInt(cx.slice(mark.from, mark.to), 10) : 1;
      return "<ol" + (start && start !== 1 ? ' start="' + start + '"' : "") + ">\n" + blocks(n, cx) + "</ol>\n";
    }
    case "ListItem": return listItem(n, cx);
    case "Table": return table(n, cx);
    case "BlockMath":
      cx.math = true;
      return '<div class="math-block">' + renderMath(texOf(cx.slice(n.from, n.to)), true) + "</div>\n";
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
  return "<li" + cls + ">" + body + "</li>\n";
}

function codeBlock(n, cx) {
  const info = n.getChild("CodeInfo");
  const lang = info ? cx.slice(info.from, info.to).trim().split(/\s+/)[0] : "";
  let code = "";
  if (n.name === "FencedCode") {
    const texts = n.getChildren("CodeText");
    code = texts.length ? cx.slice(texts[0].from, texts[texts.length - 1].to) : "";
  } else {
    code = cx.slice(n.from, n.to).split("\n").map((l) => l.replace(/^( {4}|\t)/, "")).join("\n");
  }
  return '<pre class="code"' + (lang ? ' data-lang="' + esc(lang) + '"' : "") + "><code>" + highlight(code, lang) + "</code></pre>\n";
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

function quote(n, cx) {
  // strip the quote markers and render the inside as its own small document
  const inner = cx.slice(n.from, n.to).split("\n").map((l) => l.replace(/^\s{0,3}>\s?/, ""));
  const callout = parseCallout("> " + inner[0]);
  if (!callout) return "<blockquote>\n" + renderDocument(inner.join("\n"), cx.opts).html + "</blockquote>\n";
  let title = "", body = inner;
  if (callout.obsidian) {
    title = callout.title || callout.type.charAt(0).toUpperCase() + callout.type.slice(1).toLowerCase();
    body = inner.slice(1);
  }
  const sub = renderDocument(body.join("\n"), cx.opts);
  cx.math = cx.math || sub.math;
  return '<div class="callout callout-' + callout.kind + '">' +
    (title ? '<div class="callout-title">' + renderInline(title, cx.opts) + "</div>" : "") + sub.html + "</div>\n";
}

function table(n, cx) {
  const delim = [];
  for (let c = n.firstChild; c; c = c.nextSibling) {
    if (c.name === "TableDelimiter" && cx.slice(c.from, c.to).indexOf("-") >= 0) {
      for (const part of cx.slice(c.from, c.to).replace(/^\s*\|/, "").replace(/\|\s*$/, "").split("|")) {
        const p = part.trim();
        delim.push(p.startsWith(":") && p.endsWith(":") ? "center" : p.endsWith(":") ? "right" : p.startsWith(":") ? "left" : "");
      }
    }
  }
  let out = "<table>\n";
  for (let row = n.firstChild; row; row = row.nextSibling) {
    if (row.name !== "TableHeader" && row.name !== "TableRow") continue;
    const tag = row.name === "TableHeader" ? "th" : "td";
    out += "<tr>";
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
      return SAFE_TAG.test(s) ? s.toLowerCase() : esc(s);
    }
    case "Comment": case "ProcessingInstruction": return "";
    default: return inner(n, cx);
  }
}
