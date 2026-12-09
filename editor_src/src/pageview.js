// Page view: the editor shows where the pages of the note's PDF begin. A moment after typing
// stops, the note is rendered and laid out on sheets in a hidden frame (paginate.js), exactly as
// the PDF will be; the frame reports the source line each page starts on. Two styles:
//   * lines: a dashed "Page N" line above each page's first line;
//   * pages: the note on sheets of paper on a grey desk; a gap at each page start shows the end of
//     one sheet and the top of the next. (Sheets are not padded to the paper's height on screen.)
// Hold the mouse on a page line and drop it on another line to make the page start there: the
// window moves the page break (paper_kite/core/pages.py), or adds one for a page the layout made.
import { StateField, StateEffect, ChangeSet } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { paginate, layoutPage } from "./paginate.js";

export const setPages = StateEffect.define(); // { style, starts: [pos] } | null

class PageWidget extends WidgetType {
  constructor(n, style, hooks) { super(); this.n = n; this.style = style; this.hooks = hooks; }
  eq(o) { return o.n === this.n && o.style === this.style; }
  toDOM(view) {
    const d = document.createElement("div");
    d.className = this.style === "pages" ? "pk-pagegap" : "pk-pageline";
    if (this.style === "pages") {
      d.innerHTML = '<div class="pk-sheet-end"><span>' + (this.n - 1) + '</span></div><div class="pk-desk"></div><div class="pk-sheet-top"></div>';
    }
    const label = document.createElement("span");
    label.className = "pk-page-label";
    label.textContent = "Page " + this.n;
    label.title = "Drag to make this page start at another line";
    d.appendChild(label);
    d.addEventListener("mousedown", (e) => drag(e, view, d, this.hooks));
    return d;
  }
  ignoreEvent() { return true; }
}

export function pageField(hooks) {
  return StateField.define({
    create: () => null,
    update(v, tr) {
      for (const e of tr.effects) if (e.is(setPages)) v = e.value;
      if (v && tr.docChanged) v = { style: v.style, starts: v.starts.map((p) => tr.changes.mapPos(p, -1)) };
      return v;
    },
    provide: (f) => EditorView.decorations.from(f, (v) => {
      if (!v) return Decoration.none;
      const out = v.starts.map((pos, i) => Decoration.widget({ widget: new PageWidget(i + 2, v.style, hooks), block: true, side: -1 }).range(pos));
      return Decoration.set(out, true);
    }),
  });
}

/** The page break line that starts the page at `line` (blank lines skipped), or 0. */
function breakAbove(state, line) {
  for (let n = line - 1; n >= 1; n--) {
    const l = state.doc.line(n);
    if (!l.text.trim()) continue;
    const node = syntaxTree(state).resolveInner(l.from, 1);
    for (let x = node; x; x = x.parent) if (x.name === "PageBreak") return n;
    return 0;
  }
  return 0;
}

function drag(e, view, widget, hooks) {
  if (e.button !== 0 || view.state.readOnly) return;
  e.preventDefault();
  e.stopPropagation();
  let pos;
  try { pos = view.posAtDOM(widget); } catch (err) { return; }
  const startLine = view.state.doc.lineAt(pos).number;
  const scroller = view.scrollDOM;
  const mark = document.createElement("div");
  mark.className = "pk-page-drop";
  scroller.appendChild(mark);
  let target = startLine;
  const move = (ev) => {
    const r = view.contentDOM.getBoundingClientRect();
    const p = view.posAtCoords({ x: r.left + 20, y: ev.clientY }, false);
    const line = view.state.doc.lineAt(p);
    target = line.number;
    const c = view.coordsAtPos(line.from);
    if (c) mark.style.top = (c.top - scroller.getBoundingClientRect().top + scroller.scrollTop - 2) + "px";
    const sr = scroller.getBoundingClientRect();
    if (ev.clientY < sr.top + 30) scroller.scrollTop -= 12;
    else if (ev.clientY > sr.bottom - 30) scroller.scrollTop += 12;
  };
  const up = () => {
    window.removeEventListener("mousemove", move, true);
    window.removeEventListener("mouseup", up, true);
    mark.remove();
    if (target !== startLine) hooks.move(breakAbove(view.state, startLine), startLine, target);
  };
  window.addEventListener("mousemove", move, true);
  window.addEventListener("mouseup", up, true);
  move(e);
}

/** Lays notes out in a hidden frame. One layout at a time; edits made meanwhile are mapped. */
export class Layouter {
  constructor() {
    this.frame = null;
    this.busy = false;
    this.again = null;
  }
  ensureFrame() {
    if (this.frame) return this.frame;
    const f = document.createElement("iframe");
    f.setAttribute("aria-hidden", "true");
    f.tabIndex = -1;
    f.style.cssText = "position:absolute;left:-20000px;top:0;width:1000px;height:1400px;border:0;visibility:hidden;";
    document.body.appendChild(f);
    this.frame = f;
    return f;
  }
  /** html: the rendered note (with data-line marks). done({ starts, pages }) */
  run(html, paper, done) {
    if (this.busy) { this.again = [html, paper, done]; return; }
    this.busy = true;
    const f = this.ensureFrame();
    const finish = (r) => {
      this.busy = false;
      done(r);
      if (this.again) { const a = this.again; this.again = null; this.run(...a); }
    };
    f.onload = () => {
      const doc = f.contentDocument;
      const ready = doc.fonts && doc.fonts.ready ? doc.fonts.ready : Promise.resolve();
      ready.then(() => imagesLoaded(doc)).then(() => {
        try { finish(paginate(doc)); } catch (err) { finish(null); }
      });
    };
    f.srcdoc = layoutPage(html, paper);
  }
}

function imagesLoaded(doc) {
  const imgs = Array.from(doc.images).filter((i) => !i.complete);
  if (!imgs.length) return Promise.resolve();
  return Promise.race([
    Promise.all(imgs.map((i) => new Promise((r) => { i.onload = i.onerror = r; }))),
    new Promise((r) => setTimeout(r, 3000)),
  ]);
}

export { ChangeSet };
