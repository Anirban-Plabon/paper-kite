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
  ["pagebreak", "Page break", "---/", "---/\n", -1],
  ["diagram", "Diagram", "mermaid", "```mermaid\ngraph TD\n  A --> B\n```", 21],
  ["embed", "Embed note", "![[ ]]", "![[]]", 3],
  ["template", "Template", "", "", -1],
  ["properties", "Properties", "---", "---\ntags: \n---\n", 10],
];
const INLINE = new Set(["inline-math", "link"]);
let onTemplate = () => {};
/** The window picks a template and inserts it (PK.insertText). */
export function setTemplateHandler(fn) { onTemplate = fn; }

export const FORMATS = [
  ["bold", "Bold", "**"],
  ["italic", "Italic", "*"],
  ["strike", "Strikethrough", "~~"],
  ["highlight", "Highlight", "=="],
  ["underline", "Underline", ["<u>", "</u>"]],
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
  if (id === "template") {
    if (from !== sel.from || to !== sel.to) view.dispatch({ changes: { from, to }, selection: { anchor: from } });
    onTemplate();
    return true;
  }
  let text = spec[3];
  let caret = spec[4] < 0 ? text.length : spec[4];
  if (id === "pagebreak") {
    // a page break needs an empty line above and below
    const line = state.doc.lineAt(from);
    const above = line.number > 1 ? state.doc.line(line.number - 1).text : "";
    const atStart = !state.doc.sliceString(line.from, from).trim();
    text = (atStart ? (above.trim() ? "\n" : "") : "\n\n") + "---/\n" + (state.doc.sliceString(to, line.to).trim() ? "\n" : "");
    caret = text.length;
    if (atStart) from = line.from;
    view.dispatch({ changes: { from, to, insert: text }, selection: { anchor: from + caret }, scrollIntoView: true, userEvent: "input" });
    return true;
  }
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
    const open = Array.isArray(spec[2]) ? spec[2][0] : spec[2];
    const close = Array.isArray(spec[2]) ? spec[2][1] : spec[2];
    const before = state.doc.sliceString(from - open.length, from), after = state.doc.sliceString(to, to + close.length);
    if (before === open && after === close) {
      return { changes: [{ from: from - open.length, to: from }, { from: to, to: to + close.length }],
        range: EditorSelection.range(from - open.length, to - open.length) };
    }
    return { changes: [{ from, insert: open }, { from: to, insert: close }],
      range: EditorSelection.range(from + open.length, to + open.length) };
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

/** Colour the selection (or the word at the caret): `<span style="color:red">…</span>`.
 * name "" removes the colour around the selection. */
export function applyColor(view, name) {
  const state = view.state;
  let { from, to } = state.selection.main;
  if (from === to) {
    const w = state.wordAt(from);
    if (w) { from = w.from; to = w.to; }
  }
  const line = state.doc.lineAt(from);
  const before = state.doc.sliceString(line.from, from);
  const after = state.doc.sliceString(to, line.to);
  const open = /<span style="color:\s*(#[0-9a-fA-F]{3,8}|[a-z]+)\s*;?">$/.exec(before);
  const changes = [];
  let shift = 0;
  if (open && after.startsWith("</span>")) {
    changes.push({ from: from - open[0].length, to: from }, { from: to, to: to + 7 });
    shift = -open[0].length;
  }
  if (name) {
    const tag = '<span style="color:' + name + '">';
    changes.push({ from, insert: tag }, { from: to, insert: "</span>" });
    shift += tag.length;
  }
  if (!changes.length || from === to) return false;
  view.dispatch({ changes, selection: EditorSelection.range(from + shift, to + shift), userEvent: "input" });
  return true;
}
