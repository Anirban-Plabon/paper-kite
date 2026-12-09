// One shared KaTeX setup (paper-pile lesson N7): the editor widgets, table cells and the export
// renderer all call renderMath, so math looks the same everywhere.
import katex from "katex";

const cache = new Map();
const MAX_CACHE = 400;

/** TeX -> HTML. Errors are shown in place (red source), never thrown. */
export function renderMath(tex, display) {
  const key = (display ? "D" : "I") + tex;
  let html = cache.get(key);
  if (html === undefined) {
    try {
      html = katex.renderToString(tex, {
        displayMode: !!display, throwOnError: false, output: "html", strict: "ignore",
        trust: false, maxExpand: 1000, maxSize: 50,
      });
    } catch (e) {
      html = '<span class="pk-math-error">' + escapeHtml(tex) + "</span>";
    }
    if (cache.size > MAX_CACHE) cache.clear();
    cache.set(key, html);
  }
  return html;
}

export function escapeHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The TeX inside $..$, $$..$$ or a $$ block. */
export function texOf(src) {
  let s = src.trim();
  if (s.startsWith("$$")) s = s.slice(2); else if (s.startsWith("$")) s = s.slice(1);
  if (s.endsWith("$$")) s = s.slice(0, -2); else if (s.endsWith("$")) s = s.slice(0, -1);
  return s.trim();
}
