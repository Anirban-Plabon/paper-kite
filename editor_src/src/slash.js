// The slash menu (type / at the start of a line or after a space) and the editing commands it
// shares with the right-click menu: blocks to insert and inline formats.
import { autocompletion } from "@codemirror/autocomplete";
import { syntaxTree } from "@codemirror/language";
import { EditorSelection } from "@codemirror/state";

/** Blocks: [id, label, detail shown on the right, text to insert, caret offset in it (-1 = end)] */
export const BLOCKS = [
  ["h1", "Heading 1", "#", "# ", -1],
  ["h2", "Heading 2", "##", "## ", -1],
  ["h3", "Heading 3", "###", "### ", -1],
  ["bullet", "Bullet list", "-", "- ", -1],
  ["number", "Numbered list", "1.", "1. ", -1],
  ["task", "Task list", "- [ ]", "- [ ] ", -1],
  ["quote", "Quote", ">", "> ", -1],
  ["callout", "Callout", "> [!note]", "> [!note] \n> ", 10],
  ["code", "Code block", "```", "```\n\n```", 4],
  ["table", "Table", "| |", "| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |", -1],
  ["math", "Math block", "$$", "$$\n\n$$", 3],
  ["inline-math", "Inline math", "$x$", "$$", 1],
  ["link", "Link to note", "[[ ]]", "[[]]", 2],
  ["divider", "Divider", "---", "---\n", -1],
  ["properties", "Properties", "---", "---\ntags: \n---\n", 10],
];
const INLINE = new Set(["inline-math", "link"]);

export const FORMATS = [
  ["bold", "Bold", "**"],
  ["italic", "Italic", "*"],
  ["strike", "Strikethrough", "~~"],
  ["code", "Inline code", "`"],
  ["math", "Inline math", "$"],
  ["highlight-link", "Link", null],
];

function inCode(state, pos) {
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|InlineCode|CodeText|BlockMath|InlineMath|FrontMatter)$/.test(n.name)) return true;
  }
  return false;
}

/** Insert block `id` at the caret (or replace [from, to)); blocks go on a line of their own. */
export function insertBlock(view, id, from, to) {
  const spec = BLOCKS.find((b) => b[0] === id);
  if (!spec) return false;
  const state = view.state;
  const sel = state.selection.main;
  if (from === undefined) { from = sel.from; to = sel.to; }
  let text = spec[3];
  let caret = spec[4] < 0 ? text.length : spec[4];
  if (id === "properties") {
    // front matter only works at the very top
    if (state.doc.sliceString(0, 3) === "---") return false;
    view.dispatch({ changes: { from: 0, insert: text }, selection: { anchor: caret }, scrollIntoView: true, userEvent: "input" });
    return true;
  }
  if (!INLINE.has(id)) {
    const line = state.doc.lineAt(from);
    const before = state.doc.sliceString(line.from, from);
    if (before.trim()) { text = "\n" + text; caret += 1; }
    else { from = line.from; } // replace leading blanks
    const after = state.doc.sliceString(to, line.to);
    if (after.trim() && !/^(h\d|bullet|number|task|quote)$/.test(id)) text += "\n";
  }
  view.dispatch({
    changes: { from, to, insert: text },
    selection: { anchor: from + caret },
    scrollIntoView: true,
    userEvent: "input",
  });
  return true;
}

/** Wrap the selection (or the word at the caret) in a format; run again to unwrap. */
export function applyFormat(view, id) {
  const spec = FORMATS.find((f) => f[0] === id);
  if (!spec) return false;
  const state = view.state;
  const changes = state.changeByRange((range) => {
    let { from, to } = range;
    if (from === to) {
      const word = state.wordAt(from);
      if (word) { from = word.from; to = word.to; }
    }
    if (id === "highlight-link") {
      const text = state.doc.sliceString(from, to);
      const ins = "[" + text + "]()";
      return { changes: { from, to, insert: ins }, range: EditorSelection.cursor(from + ins.length - 1) };
    }
    const m = spec[2];
    const before = state.doc.sliceString(from - m.length, from), after = state.doc.sliceString(to, to + m.length);
    if (before === m && after === m) {
      return { changes: [{ from: from - m.length, to: from }, { from: to, to: to + m.length }],
        range: EditorSelection.range(from - m.length, to - m.length) };
    }
    return { changes: [{ from, insert: m }, { from: to, insert: m }],
      range: EditorSelection.range(from + m.length, to + m.length) };
  });
  view.dispatch(state.update(changes, { scrollIntoView: true, userEvent: "input" }));
  return true;
}

function slashSource(ctx) {
  const m = ctx.matchBefore(/(?:^|\s)\/[\w-]*$/);
  if (!m) return null;
  const slash = m.from + m.text.indexOf("/");
  if (inCode(ctx.state, slash)) return null;
  return {
    from: slash + 1,
    validFor: /^[\w-]*$/,
    options: BLOCKS.map(([id, label, detail]) => ({
      label,
      detail,
      type: "text",
      apply: (view, _c, _from, to) => insertBlock(view, id, slash, to),
    })),
  };
}

export const slashMenu = autocompletion({
  override: [slashSource],
  icons: false,
  activateOnTyping: true,
  closeOnBlur: true,
  maxRenderedOptions: 40,
  optionClass: () => "pk-slash-item",
  tooltipClass: () => "pk-slash",
});
