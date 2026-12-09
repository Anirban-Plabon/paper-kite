// Text alignment of the whole note and of single blocks. Markdown has none, so it is view state
// kept by Python (paper_kite/core/viewstate.py); this module draws it and follows blocks while
// the note is edited. A block is a top-level node (paragraph, heading, list, quote...). The store
// knows a block by its key (kind + first line, "#2"... for repeats); while the note is open a
// block is followed by a mark at its start, mapped through every change. Code blocks, tables,
// math and the properties box keep their own layout.
import { StateField, StateEffect } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";

export const ALIGNS = ["left", "center", "right", "justify"];
export const loadAlign = StateEffect.define(); // { note, blocks: { key: align } }
export const alignBlockAt = StateEffect.define(); // { pos, align } (align null = the note's)
export const alignNoteTo = StateEffect.define(); // align

const SKIP = /^(FencedCode|CodeBlock|Table|BlockMath|FrontMatter|PageBreak|HorizontalRule)$/;

function topBlocks(state) {
  const out = [];
  syntaxTree(state).iterate({
    enter(n) {
      if (n.name === "Document") return true;
      out.push({ from: n.from, to: n.to, name: n.name });
      return false;
    },
  });
  return out;
}

function keysOf(state, blocks) {
  const seen = new Map();
  return blocks.map((b) => {
    const first = state.doc.lineAt(b.from).text.trim().slice(0, 80);
    let key = b.name + ":" + first;
    const n = (seen.get(key) || 0) + 1;
    seen.set(key, n);
    if (n > 1) key += "#" + n;
    return key;
  });
}

const blockAt = (blocks, pos) => blocks.find((b) => b.from <= pos && pos <= b.to);

export const alignField = StateField.define({
  create: () => ({ note: null, marks: [] }),
  update(v, tr) {
    let { note, marks } = v;
    if (tr.docChanged) marks = marks.map((m) => ({ pos: tr.changes.mapPos(m.pos, 1), align: m.align }));
    for (const e of tr.effects) {
      if (e.is(loadAlign)) {
        note = e.value.note || null;
        const blocks = topBlocks(tr.state);
        const keys = keysOf(tr.state, blocks);
        marks = [];
        keys.forEach((k, i) => { const a = (e.value.blocks || {})[k]; if (a) marks.push({ pos: blocks[i].from, align: a }); });
      } else if (e.is(alignNoteTo)) {
        note = e.value === "left" ? null : e.value;
      } else if (e.is(alignBlockAt)) {
        const blocks = topBlocks(tr.state);
        const b = blockAt(blocks, e.value.pos);
        if (b) {
          marks = marks.filter((m) => !(b.from <= m.pos && m.pos <= b.to));
          if (e.value.align) marks.push({ pos: b.from, align: e.value.align });
        }
      }
    }
    return note === v.note && marks === v.marks ? v : { note, marks };
  },
  provide: (f) => EditorView.decorations.compute([f, "doc"], (state) => {
    const v = state.field(f);
    if (!v.note && !v.marks.length) return Decoration.none;
    const out = [];
    for (const b of topBlocks(state)) {
      if (SKIP.test(b.name)) continue;
      const own = v.marks.find((m) => b.from <= m.pos && m.pos <= b.to);
      const a = own ? own.align : v.note;
      if (!a || a === "left" && !own) continue;
      const first = state.doc.lineAt(b.from).number, last = state.doc.lineAt(b.to).number;
      for (let n = first; n <= last; n++) out.push(Decoration.line({ class: "pk-al-" + a }).range(state.doc.line(n).from));
    }
    return Decoration.set(out, true);
  }),
});

/** { note, blocks: { key: align } } for the store. */
export function alignmentOf(state) {
  const v = state.field(alignField, false);
  if (!v) return { note: null, blocks: {} };
  const blocks = topBlocks(state);
  const keys = keysOf(state, blocks);
  const out = {};
  for (const m of v.marks) {
    const i = blocks.findIndex((b) => b.from <= m.pos && m.pos <= b.to);
    if (i >= 0 && !SKIP.test(blocks[i].name)) out[keys[i]] = m.align;
  }
  return { note: v.note, blocks: out };
}

/** The alignment of the block starting at `pos` (for export), or null. */
export function alignAt(state, pos) {
  const v = state.field(alignField, false);
  if (!v) return null;
  const blocks = topBlocks(state);
  const b = blockAt(blocks, pos);
  if (!b || SKIP.test(b.name)) return null;
  const own = v.marks.find((m) => b.from <= m.pos && m.pos <= b.to);
  const a = own ? own.align : v.note;
  return a && a !== "left" ? a : null;
}
