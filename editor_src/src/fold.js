// Fold a heading's section (everything under it up to the next heading of the same or a higher
// level) with the chevron in the margin, or Ctrl+Shift+[ / ]. Folds are not saved.
import { foldService, foldGutter, codeFolding, foldKeymap, syntaxTree } from "@codemirror/language";
import { keymap } from "@codemirror/view";

const HEAD = /^ {0,3}(#{1,6})(\s|$)/;

function isHeading(state, pos) {
  for (let n = syntaxTree(state).resolveInner(pos, 1); n; n = n.parent) if (/^ATXHeading/.test(n.name)) return true;
  return false;
}

const headingFold = foldService.of((state, lineStart) => {
  const line = state.doc.lineAt(lineStart);
  const m = HEAD.exec(line.text);
  if (!m || !isHeading(state, line.from + m[0].length - 1)) return null;
  const level = m[1].length;
  let end = line.to;
  for (let n = line.number + 1; n <= state.doc.lines; n++) {
    const l = state.doc.line(n);
    const h = HEAD.exec(l.text);
    if (h && h[1].length <= level && isHeading(state, l.from + h[0].length - 1)) break;
    if (l.text.trim()) end = l.to;
  }
  return end > line.to ? { from: line.to, to: end } : null;
});

export const folding = [
  headingFold,
  codeFolding({ placeholderText: "…" }),
  foldGutter({
    markerDOM(open) {
      const s = document.createElement("span");
      s.className = "pk-fold " + (open ? "pk-fold-open" : "pk-fold-closed");
      s.title = open ? "Fold this section" : "Unfold";
      return s;
    },
  }),
  keymap.of(foldKeymap),
];
