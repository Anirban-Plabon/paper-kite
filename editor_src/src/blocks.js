// Block widgets for live preview: tables (edited in place), $$ math blocks and the front matter
// properties box. CodeMirror only accepts block decorations from a state field, not a view plugin.
// Math and properties show their markdown while the caret is inside them, with the rendered math
// as a preview below.
import { StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { TableWidget } from "./table.js";
import { renderMath, escapeHtml, texOf } from "./math.js";
import { frontMatterPairs } from "./syntax.js";
import { env } from "./env.js";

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

class PropertiesWidget extends WidgetType {
  constructor(src) { super(); this.src = src; }
  eq(o) { return o.src === this.src; }
  toDOM(view) {
    const d = document.createElement("div");
    d.className = "pk-props";
    const rows = frontMatterPairs(this.src);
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
