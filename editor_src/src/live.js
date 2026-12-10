// Obsidian-style live preview: markup is hidden and the text is shown formatted, except for the
// element the caret or selection is in, which shows its raw markdown so it can be edited.
import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { parseWikiLink } from "./wikilink.js";
import { parseCallout, splitComment, COLOR_OPEN, colorValue } from "./syntax.js";
import { PinWidget } from "./comments.js";
import { renderMath, texOf } from "./math.js";
import { splitAlt } from "./render.js";
import { env } from "./env.js";

const hide = Decoration.replace({});

/** A bullet drawn as a CSS shape (exact in every font): level 1 dot, 2 ring, 3 square. */
class BulletWidget extends WidgetType {
  constructor(level) { super(); this.level = level; }
  eq(other) { return other.level === this.level; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "pk-bullet pk-bullet-" + this.level;
    s.setAttribute("aria-hidden", "true");
    return s;
  }
}

class RuleWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "pk-hr";
    return s;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(checked) { super(); this.checked = checked; }
  eq(other) { return other.checked === this.checked; }
  toDOM(view) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "pk-task";
    box.checked = this.checked;
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(box);
      const text = view.state.doc.sliceString(pos, pos + 3);
      if (!/^\[[ xX]\]$/.test(text)) return;
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: this.checked ? " " : "x" } });
    });
    return box;
  }
  ignoreEvent() { return false; }
}

/** The header of a code block written without a language. */
class CodeLabelWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "pk-code-lang";
    s.textContent = "code";
    return s;
  }
}

class InlineMathWidget extends WidgetType {
  constructor(tex, display) { super(); this.tex = tex; this.display = display; }
  eq(o) { return o.tex === this.tex && o.display === this.display; }
  toDOM() {
    const s = document.createElement("span");
    s.className = this.display ? "pk-math pk-math-display" : "pk-math";
    s.innerHTML = renderMath(this.tex, this.display);
    return s;
  }
  ignoreEvent() { return false; } // a click puts the caret there, which shows the TeX
}

class CalloutTitleWidget extends WidgetType {
  constructor(type) { super(); this.type = type; }
  eq(o) { return o.type === this.type; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "pk-callout-title";
    s.textContent = this.type.charAt(0).toUpperCase() + this.type.slice(1).toLowerCase();
    return s;
  }
}

/** A note image. Drag the corner to resize: the width is written into the alt text (`alt|480`). */
class ImageWidget extends WidgetType {
  constructor(src, alt, width, href) { super(); this.src = src; this.alt = alt; this.width = width; this.href = href; }
  eq(o) { return o.src === this.src && o.alt === this.alt && o.width === this.width; }
  toDOM(view) {
    const wrap = document.createElement("span");
    wrap.className = "pk-image";
    if (!this.src) {
      wrap.classList.add("pk-image-missing");
      wrap.textContent = this.alt || this.href;
      wrap.title = "Web images are not loaded (no network): " + this.href;
      return wrap;
    }
    const img = document.createElement("img");
    img.src = this.src;
    img.alt = this.alt;
    img.draggable = false;
    if (this.width) img.style.width = this.width + "px";
    img.onload = () => view.requestMeasure();
    img.onerror = () => { wrap.classList.add("pk-image-missing"); wrap.textContent = "Image not found: " + this.href; view.requestMeasure(); };
    const handle = document.createElement("span");
    handle.className = "pk-image-handle";
    handle.title = "Drag to resize";
    handle.addEventListener("mousedown", (e) => this.drag(e, view, wrap, img));
    wrap.appendChild(img);
    wrap.appendChild(handle);
    return wrap;
  }
  drag(e, view, wrap, img) {
    if (env.readonly()) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX, startW = img.getBoundingClientRect().width;
    const max = view.contentDOM.getBoundingClientRect().width;
    let w = startW;
    const move = (ev) => {
      w = Math.max(40, Math.min(max, Math.round(startW + ev.clientX - startX)));
      img.style.width = w + "px";
    };
    const up = () => {
      window.removeEventListener("mousemove", move, true);
      window.removeEventListener("mouseup", up, true);
      view.requestMeasure();
      let pos;
      try { pos = view.posAtDOM(wrap); } catch (err) { return; }
      const m = /^!\[([^\]\n]*)\]/.exec(view.state.doc.sliceString(pos, pos + 500));
      if (!m) return;
      const alt = splitAlt(m[1]).alt;
      view.dispatch({ changes: { from: pos + 2, to: pos + 2 + m[1].length, insert: (alt || "image") + "|" + w } });
    };
    window.addEventListener("mousemove", move, true);
    window.addEventListener("mouseup", up, true);
  }
  ignoreEvent(e) { return e.target instanceof Element && e.target.classList.contains("pk-image-handle"); }
}

const bullets = [1, 2, 3].map((n) => Decoration.replace({ widget: new BulletWidget(n) }));

/** The leading spaces of a nested bullet, drawn as a fixed 15 px step per level (paper-pile P37.1),
 * so the step does not depend on the font's space width. Only under plain bullets: under a number
 * or a checkbox the parent's text column decides where the child starts. */
class IndentWidget extends WidgetType {
  constructor(steps) { super(); this.steps = steps; }
  eq(other) { return other.steps === this.steps; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "pk-indent";
    s.style.width = 15 * this.steps + "px";
    return s;
  }
}
const indents = new Map();
const indent = (n) => {
  if (!indents.has(n)) indents.set(n, Decoration.replace({ widget: new IndentWidget(n) }));
  return indents.get(n);
};
const rule = Decoration.replace({ widget: new RuleWidget() });
const checked = Decoration.replace({ widget: new CheckboxWidget(true) });
const unchecked = Decoration.replace({ widget: new CheckboxWidget(false) });

const lineClass = (cls) => Decoration.line({ class: cls });
const markClass = (cls, attrs) => Decoration.mark(attrs ? { class: cls, attributes: attrs } : { class: cls });

const INLINE_MARKS = {
  Emphasis: ["pk-em", "EmphasisMark"],
  StrongEmphasis: ["pk-strong", "EmphasisMark"],
  Strikethrough: ["pk-strike", "StrikethroughMark"],
  InlineCode: ["pk-code", "CodeMark"],
};

function touches(sel, from, to) {
  for (const r of sel.ranges) if (r.from <= to && r.to >= from) return true;
  return false;
}

function lineTouches(state, from, to) {
  const doc = state.doc;
  const a = doc.lineAt(from).from;
  const b = doc.lineAt(to).to;
  return touches(state.selection, a, b);
}

function build(view, live) {
  const { state } = view;
  const doc = state.doc;
  const sel = state.selection;
  const out = [];
  const atomic = []; // bullet + indent: the caret steps over them and Backspace removes them whole
  const add = (from, to, deco) => { if (from <= to) out.push(deco.range(from, to)); };
  const pins = new Map(); // line start -> { color, count, at }
  const lineDeco = (pos, cls) => { const l = doc.lineAt(pos); out.push(lineClass(cls).range(l.from)); };

  for (const { from, to } of view.visibleRanges) {
    syntaxTree(state).iterate({
      from, to,
      enter(node) {
        const name = node.name;
        const nf = node.from, nt = node.to;

        const h = /^ATXHeading(\d)$/.exec(name);
        if (h) {
          lineDeco(nf, "pk-h pk-h" + h[1]);
          if (live && !lineTouches(state, nf, nt)) {
            const mark = node.node.getChild("HeaderMark");
            if (mark) {
              const end = doc.sliceString(mark.to, mark.to + 1) === " " ? mark.to + 1 : mark.to;
              add(mark.from, end, hide);
            }
          }
          return;
        }

        const im = INLINE_MARKS[name];
        if (im) {
          add(nf, nt, markClass(im[0]));
          if (live && !touches(sel, nf, nt)) {
            for (const m of node.node.getChildren(im[1])) add(m.from, m.to, hide);
          }
          return;
        }

        if (name === "WikiLink") {
          const inner = doc.sliceString(nf + 2, nt - 2);
          const { target, aliasStart } = parseWikiLink(inner);
          const active = touches(sel, nf, nt);
          const textFrom = nf + 2 + aliasStart;
          add(textFrom, nt - 2, markClass("pk-wikilink", { "data-target": target, "data-active": active ? "1" : "0" }));
          if (live && !active) {
            add(nf, textFrom, hide);
            add(nt - 2, nt, hide);
          }
          return false;
        }

        if (name === "Highlight") {
          add(nf, nt, markClass("pk-highlight"));
          if (live && !touches(sel, nf, nt)) for (const m of node.node.getChildren("HighlightMark")) add(m.from, m.to, hide);
          return false;
        }

        if (name === "NoteComment") {
          const line = doc.lineAt(nf);
          const c = splitComment(doc.sliceString(nf + 2, nt - 2));
          const p = pins.get(line.from) || { color: c.color, count: 0, at: line.to };
          p.count++;
          if (!p.color) p.color = c.color;
          pins.set(line.from, p);
          if (live && !touches(sel, nf, nt)) add(nf, nt, hide);
          else add(nf, nt, markClass("pk-comment-src"));
          return false;
        }

        if (name === "HTMLTag") {
          // <span style="color:..">words</span> and <u>words</u>: tags hidden off the caret
          const tag = doc.sliceString(nf, nt);
          const line = doc.lineAt(nf);
          const rest = doc.sliceString(nt, line.to);
          const cm = COLOR_OPEN.exec(tag);
          const close = cm ? "</span>" : /^<u>$/i.test(tag) ? "</u>" : null;
          if (close) {
            const end = rest.toLowerCase().indexOf(close.toLowerCase());
            if (end >= 0) {
              const a = nt, b = nt + end;
              const value = cm ? colorValue(cm[1]) : null;
              if (cm && value) add(a, b, Decoration.mark({ attributes: { style: "color:" + value } }));
              else if (!cm) add(a, b, markClass("pk-underline"));
              if (live && !touches(sel, nf, b + close.length)) {
                add(nf, nt, hide);
                add(b, b + close.length, hide);
              } else {
                add(nf, nt, markClass("pk-tag-src"));
                add(b, b + close.length, markClass("pk-tag-src"));
              }
            }
          }
          return false;
        }

        if (name === "Tag") {
          const active = touches(sel, nf, nt);
          add(nf, nt, markClass("pk-tag", { "data-tag": doc.sliceString(nf + 1, nt), "data-active": active ? "1" : "0" }));
          return false;
        }

        if (name === "InlineMath") {
          const src = doc.sliceString(nf, nt);
          if (live && !touches(sel, nf, nt)) {
            add(nf, nt, Decoration.replace({ widget: new InlineMathWidget(texOf(src), src.startsWith("$$")) }));
          } else {
            add(nf, nt, markClass("pk-math-src"));
          }
          return false;
        }

        if (name === "Image") {
          const n = node.node;
          const url = n.getChild("URL");
          const marks = n.getChildren("LinkMark");
          const href = url ? doc.sliceString(url.from, url.to).replace(/^<|>$/g, "") : "";
          if (live && !touches(sel, nf, nt) && marks.length >= 2) {
            const { alt, width } = splitAlt(doc.sliceString(marks[0].to, marks[1].from));
            add(nf, nt, Decoration.replace({ widget: new ImageWidget(env.resolveImage(href), alt, width, href) }));
          } else {
            add(nf, nt, markClass("pk-image-src"));
          }
          return false;
        }

        if (name === "Link" || name === "Autolink") {
          const n = node.node;
          const url = n.getChild("URL");
          const href = url ? doc.sliceString(url.from, url.to) : "";
          const active = touches(sel, nf, nt);
          const marks = n.getChildren("LinkMark");
          if (name === "Link" && marks.length >= 2) {
            const textFrom = marks[0].to, textTo = marks[1].from;
            add(textFrom, textTo, markClass("pk-link", { "data-href": href, "data-active": active ? "1" : "0" }));
            if (live && !active) {
              add(nf, textFrom, hide);
              add(textTo, nt, hide);
            }
          } else {
            add(nf, nt, markClass("pk-link", { "data-href": href, "data-active": active ? "1" : "0" }));
          }
          return false;
        }

        if (name === "Blockquote") {
          const firstLine = doc.lineAt(nf);
          const first = firstLine.number, last = doc.lineAt(nt).number;
          const co = parseCallout(firstLine.text);
          const base = co ? "pk-callout pk-callout-" + co.kind : "pk-quote";
          const edge = co ? "pk-callout" : "pk-quote";
          for (let n = first; n <= last; n++) {
            let cls = base;
            if (n === first) cls += " " + edge + "-first";
            if (n === last) cls += " " + edge + "-last";
            out.push(lineClass(cls).range(doc.line(n).from));
          }
          if (co) {
            const mFrom = firstLine.from + co.markFrom, mTo = firstLine.from + co.markTo;
            if (!co.obsidian) {
              add(mFrom, mTo, markClass("pk-callout-title"));
            } else if (live && !lineTouches(state, firstLine.from, firstLine.to)) {
              if (co.title) {
                const tFrom = Math.min(firstLine.to, mTo + (doc.sliceString(mTo, mTo + 1) === " " ? 1 : 0));
                add(mFrom, tFrom, hide);
                add(tFrom, firstLine.to, markClass("pk-callout-title"));
              } else {
                add(mFrom, mTo, Decoration.replace({ widget: new CalloutTitleWidget(co.type) }));
              }
            } else {
              add(mFrom, mTo, markClass("pk-callout-mark"));
            }
          }
          return;
        }
        if (name === "QuoteMark") {
          if (live && !lineTouches(state, nf, nt)) {
            const end = doc.sliceString(nt, nt + 1) === " " ? nt + 1 : nt;
            add(nf, end, hide);
          }
          return;
        }

        if (name === "FencedCode") {
          // a bordered box: the opening fence is a header showing the language, the closing fence
          // the box's bottom edge, and every code line carries its number (data-ln, drawn by CSS)
          const first = doc.lineAt(nf), last = doc.lineAt(nt);
          const closed = last.number > first.number && /^\s*(`{3,}|~{3,})\s*$/.test(last.text);
          const bodyEnd = closed ? last.number - 1 : last.number;
          const n0 = node.node;
          const info = n0.getChild("CodeInfo");
          const editingHead = lineTouches(state, first.from, first.to);
          let head = "pk-codeblock pk-code-head";
          if (live && !editingHead) {
            const marks = n0.getChildren("CodeMark");
            if (marks.length) add(marks[0].from, marks[0].to, hide);
            if (!info) { add(first.to, first.to, Decoration.widget({ widget: new CodeLabelWidget(), side: 1 })); }
            head += " pk-code-head-live";
          }
          out.push(lineClass(head).range(first.from));
          if (info) add(info.from, info.to, markClass("pk-code-lang"));
          for (let n = first.number + 1; n <= bodyEnd; n++) {
            let cls = "pk-codeblock pk-cl";
            if (n === first.number + 1) cls += " pk-cl-first";
            if (n === bodyEnd) cls += " pk-cl-last";
            out.push(Decoration.line({ class: cls, attributes: { "data-ln": String(n - first.number) } }).range(doc.line(n).from));
          }
          if (closed) {
            const editingFoot = lineTouches(state, last.from, last.to);
            out.push(lineClass("pk-codeblock pk-code-foot" + (live && !editingFoot ? " pk-code-foot-live" : "")).range(last.from));
            if (live && !editingFoot) add(last.from, last.to, hide);
          }
          return false;
        }

        if (name === "HorizontalRule") {
          if (live && !lineTouches(state, nf, nt)) add(nf, nt, rule);
          return;
        }

        if (name === "ListMark") {
          const parentList = node.node.parent && node.node.parent.parent;
          const item = node.node.parent;
          const isTask = item && item.getChild("Task");
          // A bullet keeps its dot and its indent on the line being edited too, so the text never
          // shifts when the caret arrives (lists look the same while editing; paper-pile 2026-11-28).
          if (live && parentList && parentList.name === "BulletList" && !isTask) {
            let depth = 0, allBullets = true;
            for (let a = parentList; a; a = a.parent) {
              if (a.name === "BulletList") depth++;
              else if (a.name === "OrderedList") { depth++; allBullets = false; }
              else if (a.name === "Task") allBullets = false;
            }
            const line = doc.lineAt(nf);
            if (depth > 1 && allBullets && nf > line.from && /^[ \t]+$/.test(doc.sliceString(line.from, nf))) {
              add(line.from, nf, indent(depth - 1));
              atomic.push(indent(depth - 1).range(line.from, nf));
            }
            // the marker AND its space: the gap to the text is the widget's, not the font's space
            const end = doc.sliceString(nt, nt + 1) === " " ? nt + 1 : nt;
            add(nf, end, bullets[(depth - 1) % 3]);
            atomic.push(bullets[(depth - 1) % 3].range(nf, end));
          }
          if (live && isTask && !lineTouches(state, nf, nt)) add(nf, Math.min(nt + 1, doc.lineAt(nf).to), hide);
          return;
        }

        if (name === "TaskMarker") {
          const text = doc.sliceString(nf, nt);
          const done = /x/i.test(text);
          if (live && !touches(sel, nf, nt)) add(nf, nt, done ? checked : unchecked);
          if (done) {
            const l = doc.lineAt(nf);
            add(nt, l.to, markClass("pk-task-done"));
          }
          return;
        }
      },
    });
  }
  for (const p of pins.values()) {
    out.push(Decoration.widget({ widget: new PinWidget(p.color, p.count), side: 1 }).range(p.at));
  }
  return { decorations: Decoration.set(out, true), atomic: Decoration.set(atomic, true) };
}

/** The live-preview plugin. `live` false keeps only styling (the raw source view). */
export function livePreview(live) {
  const plugin = ViewPlugin.fromClass(
    class {
      constructor(view) { this.set(build(view, live)); }
      set(r) { this.decorations = r.decorations; this.atomic = r.atomic; }
      update(u) {
        if (u.docChanged || u.viewportChanged || u.selectionSet || syntaxTree(u.startState) !== syntaxTree(u.state)) {
          this.set(build(u.view, live));
        }
      }
    },
    { decorations: (v) => v.decorations }
  );
  return [
    plugin,
    EditorView.atomicRanges.of((view) => {
      const p = view.plugin(plugin);
      return p ? p.atomic : Decoration.none;
    }),
  ];
}

/** Clicks on rendered links. A rendered link opens on click; a revealed one needs Ctrl+click. */
export function linkClicks(onWiki, onUrl, isLive) {
  return EditorView.domEventHandlers({
    mousedown(e) {
      const el = e.target instanceof Element ? e.target.closest(".pk-wikilink, .pk-link, .pk-tag") : null;
      if (!el || e.button !== 0) return false;
      const rendered = isLive() && el.getAttribute("data-active") !== "1";
      if (!rendered && !(e.ctrlKey || e.metaKey)) return false;
      e.preventDefault();
      if (el.classList.contains("pk-tag")) env.openTag(el.getAttribute("data-tag") || "");
      else if (el.classList.contains("pk-wikilink")) onWiki(el.getAttribute("data-target") || "");
      else onUrl(el.getAttribute("data-href") || "");
      return true;
    },
  });
}
