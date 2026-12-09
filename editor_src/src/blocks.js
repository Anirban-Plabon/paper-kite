// Block widgets for live preview: tables (edited in place), $$ math blocks and the front matter
// properties box. CodeMirror only accepts block decorations from a state field, not a view plugin.
// Math and properties show their markdown while the caret is inside them, with the rendered math
// as a preview below.
import { StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { TableWidget } from "./table.js";
import { renderMath, escapeHtml, texOf } from "./math.js";
import { frontMatterPairs, EMBED_RE } from "./syntax.js";
import { env } from "./env.js";
import { fillDiagram } from "./diagram.js";
import { renderDocument } from "./render.js";
import { parseWikiLink } from "./wikilink.js";

function revealOnClick(dom, view, offset) {
  dom.addEventListener("mousedown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    let pos;
    try { pos = view.posAtDOM(dom); } catch (err) { return; }
    view.focus();
    view.dispatch({ selection: { anchor: Math.min(view.state.doc.length, pos + offset) } });
  });
}

class MathBlockWidget extends WidgetType {
  constructor(tex, preview) { super(); this.tex = tex; this.preview = preview; }
  eq(o) { return o.tex === this.tex && o.preview === this.preview; }
  toDOM(view) {
    const d = document.createElement("div");
    d.className = this.preview ? "pk-math-block pk-math-preview" : "pk-math-block";
    d.innerHTML = renderMath(this.tex, true);
    if (!this.preview) revealOnClick(d, view, 2);
    return d;
  }
  ignoreEvent() { return !this.preview; }
}

class PageBreakWidget extends WidgetType {
  constructor(hidden) { super(); this.hidden = hidden; }
  eq(o) { return o.hidden === this.hidden; }
  toDOM(view) {
    const d = document.createElement("div");
    d.className = this.hidden ? "pk-break-hidden" : "pk-break";
    if (!this.hidden) {
      d.innerHTML = '<span class="pk-break-label">Page break</span>';
      d.title = "Page break (---/). Click to edit; Ctrl+Enter adds one.";
      revealOnClick(d, view, 0);
    }
    return d;
  }
  ignoreEvent() { return true; }
}

class DiagramWidget extends WidgetType {
  constructor(code, preview) { super(); this.code = code; this.preview = preview; }
  eq(o) { return o.code === this.code && o.preview === this.preview; }
  toDOM(view) {
    const d = document.createElement("div");
    d.className = this.preview ? "pk-diagram pk-diagram-preview" : "pk-diagram";
    fillDiagram(d, this.code, () => view.requestMeasure());
    if (!this.preview) revealOnClick(d, view, 4);
    return d;
  }
  ignoreEvent() { return !this.preview; }
  get estimatedHeight() { return 200; }
}

/** `![[note]]` alone on a line: the other note's text, read-only. A click opens that note. */
class EmbedWidget extends WidgetType {
  constructor(target) { super(); this.target = target; }
  eq(o) { return o.target === this.target; }
  toDOM(view) {
    const d = document.createElement("div");
    d.className = "pk-embed";
    const head = document.createElement("div");
    head.className = "pk-embed-head";
    head.textContent = this.target;
    const body = document.createElement("div");
    body.className = "pk-embed-body";
    body.textContent = "…";
    d.append(head, body);
    env.embed(this.target, (res) => {
      if (!res) {
        body.textContent = "No note called “" + parseWikiLink(this.target).target + "”.";
        d.classList.add("pk-embed-missing");
      } else {
        head.textContent = res.title;
        body.innerHTML = renderDocument(res.text, { resolveImage: (h) => env.resolveImage(h, res.rel) }).html;
      }
      view.requestMeasure();
    });
    d.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      env.openWiki(parseWikiLink(this.target).target);
    });
    return d;
  }
  ignoreEvent() { return true; }
  get estimatedHeight() { return 120; }
}

class PropertiesWidget extends WidgetType {
  constructor(src) { super(); this.src = src; }
  eq(o) { return o.src === this.src; }
  toDOM(view) {
    const d = document.createElement("div");
    const rows = frontMatterPairs(this.src);
    const color = (rows.find((r) => r[0].toLowerCase() === "color") || [])[1];
    d.className = "pk-props" + (/^(gray|red|yellow|green)$/i.test(color || "") ? " pk-props-" + color.toLowerCase() : "");
    d.innerHTML = rows.length
      ? rows.map(([k, v]) => '<div class="pk-prop"><span class="pk-prop-key">' + escapeHtml(k) +
          '</span><span class="pk-prop-val">' + escapeHtml(v) + "</span></div>").join("")
      : '<div class="pk-prop pk-prop-empty">Properties</div>';
    revealOnClick(d, view, 4);
    return d;
  }
  ignoreEvent() { return true; }
}

function touchesLines(state, from, to) {
  const a = state.doc.lineAt(from).from, b = state.doc.lineAt(to).to;
  for (const r of state.selection.ranges) if (r.from <= b && r.to >= a) return true;
  return false;
}

const tableHooks = {
  readonly: () => env.readonly(),
  resolveImage: (h) => env.resolveImage(h),
  openWiki: (t) => env.openWiki(t),
  openUrl: (h) => env.openUrl(h),
};

function build(state) {
  const out = [], atomic = [];
  const doc = state.doc;
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name === "Document") return true;
      const from = n.from, to = n.to;
      if (n.name === "Table") {
        if (doc.lineAt(from).from === from && doc.lineAt(to).to === to) {
          const deco = Decoration.replace({ widget: new TableWidget(doc.sliceString(from, to), tableHooks), block: true });
          out.push(deco.range(from, to));
          atomic.push(deco.range(from, to));
        }
      } else if (n.name === "BlockMath") {
        const tex = texOf(doc.sliceString(from, to));
        if (touchesLines(state, from, to)) {
          for (let l = doc.lineAt(from).number; l <= doc.lineAt(to).number; l++) {
            out.push(Decoration.line({ class: "pk-math-src" }).range(doc.line(l).from));
          }
          if (tex) out.push(Decoration.widget({ widget: new MathBlockWidget(tex, true), block: true, side: 1 }).range(doc.lineAt(to).to));
        } else if (doc.lineAt(from).from === from) {
          out.push(Decoration.replace({ widget: new MathBlockWidget(tex, false), block: true }).range(from, doc.lineAt(to).to));
        }
      } else if (n.name === "PageBreak") {
        const line = doc.lineAt(from);
        if (env.pageView()) out.push(Decoration.replace({ widget: new PageBreakWidget(true), block: true }).range(line.from, line.to));
        else if (!touchesLines(state, from, to)) out.push(Decoration.replace({ widget: new PageBreakWidget(false), block: true }).range(line.from, line.to));
        else out.push(Decoration.line({ class: "pk-break-src" }).range(line.from));
      } else if (n.name === "FencedCode" && env.diagrams()) {
        const info = n.node.getChild("CodeInfo");
        if (info && /^mermaid$/i.test(doc.sliceString(info.from, info.to).trim())) {
          const texts = n.node.getChildren("CodeText");
          const code = texts.length ? doc.sliceString(texts[0].from, texts[texts.length - 1].to) : "";
          if (touchesLines(state, from, to)) {
            if (code.trim()) out.push(Decoration.widget({ widget: new DiagramWidget(code, true), block: true, side: 1 }).range(doc.lineAt(to).to));
          } else if (doc.lineAt(from).from === from) {
            out.push(Decoration.replace({ widget: new DiagramWidget(code, false), block: true }).range(from, doc.lineAt(to).to));
          }
        }
      } else if (n.name === "Paragraph") {
        const line = doc.lineAt(from);
        const m = line.to >= to ? EMBED_RE.exec(line.text) : null;
        if (m && !touchesLines(state, from, to)) {
          out.push(Decoration.replace({ widget: new EmbedWidget(m[1].split("|")[0].trim()), block: true }).range(line.from, line.to));
        }
      } else if (n.name === "FrontMatter") {
        if (touchesLines(state, from, to)) {
          for (let l = 1; l <= doc.lineAt(to).number; l++) {
            out.push(Decoration.line({ class: "pk-front-src" }).range(doc.line(l).from));
          }
        } else {
          out.push(Decoration.replace({ widget: new PropertiesWidget(doc.sliceString(from, to)), block: true }).range(from, to));
        }
      }
      return false;
    },
  });
  return { deco: Decoration.set(out, true), atomic: Decoration.set(atomic, true) };
}

export const blockWidgets = StateField.define({
  create: (state) => build(state),
  update(value, tr) {
    if (tr.docChanged || tr.selection || tr.reconfigured || syntaxTree(tr.startState) !== syntaxTree(tr.state)) {
      return build(tr.state);
    }
    return value;
  },
  provide: (f) => [
    EditorView.decorations.from(f, (v) => v.deco),
    // the caret steps over a drawn table as one unit; math and properties open when it arrives
    EditorView.atomicRanges.of((view) => {
      const v = view.state.field(f, false);
      return v ? v.atomic : Decoration.none;
    }),
  ],
});
