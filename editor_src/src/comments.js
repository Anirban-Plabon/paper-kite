// Comments in the note: `%%text%%` (pin colour `%%{red} text%%`, grey without a mark). Off the
// caret a comment is hidden and its line gets one pin in the right margin; a click on the pin opens
// a small popup with that line's comments, each editable or deletable. Format → Comment adds one
// after the selected words. Comments are never exported.
import { WidgetType } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import { splitComment } from "./syntax.js";

const PIN_COLORS = ["", "red", "yellow", "green"];
let popup = null;

function close() {
  if (popup) { popup.remove(); popup = null; }
  document.removeEventListener("mousedown", outside, true);
}
function outside(e) { if (popup && !popup.contains(e.target)) close(); }

const mark = (color, body) => "%%" + (color ? "{" + color + "} " : "") + body.replace(/%%/g, "%").replace(/\n/g, " ") + "%%";

/** The comments on the line that starts at `lineFrom`: [{ from, to, color, body }]. */
export function lineComments(state, lineFrom) {
  const line = state.doc.lineAt(lineFrom);
  const out = [];
  syntaxTree(state).iterate({
    from: line.from, to: line.to,
    enter(n) {
      if (n.name === "NoteComment") {
        const c = splitComment(state.doc.sliceString(n.from + 2, n.to - 2));
        out.push({ from: n.from, to: n.to, color: c.color, body: c.body });
        return false;
      }
      return undefined;
    },
  });
  return out;
}

function row(view, c, isNew) {
  const r = document.createElement("div");
  r.className = "pk-comment-row";
  let color = c.color;
  const dots = document.createElement("div");
  dots.className = "pk-comment-dots";
  for (const name of PIN_COLORS) {
    const d = document.createElement("button");
    d.className = "pk-dot pk-dot-" + (name || "gray") + (name === color ? " pk-dot-on" : "");
    d.title = name || "gray";
    d.addEventListener("mousedown", (e) => {
      e.preventDefault();
      color = name;
      dots.querySelectorAll(".pk-dot").forEach((x) => x.classList.remove("pk-dot-on"));
      d.classList.add("pk-dot-on");
    });
    dots.appendChild(d);
  }
  const input = document.createElement("textarea");
  input.className = "pk-comment-text";
  input.value = c.body;
  input.rows = 2;
  input.placeholder = "Comment";
  const save = document.createElement("button");
  save.className = "pk-btn pk-btn-primary";
  save.textContent = isNew ? "Add comment" : "Save";
  const del = document.createElement("button");
  del.className = "pk-btn";
  del.textContent = isNew ? "Cancel" : "Delete";
  const commit = () => {
    const body = input.value.trim();
    if (isNew) {
      if (body) view.dispatch({ changes: { from: c.from, insert: mark(color, body) }, userEvent: "input" });
    } else if (body) {
      view.dispatch({ changes: { from: c.from, to: c.to, insert: mark(color, body) }, userEvent: "input" });
    } else {
      view.dispatch({ changes: { from: c.from, to: c.to }, userEvent: "delete" });
    }
    close();
    view.focus();
  };
  save.addEventListener("click", commit);
  del.addEventListener("click", () => {
    if (!isNew) view.dispatch({ changes: { from: c.from, to: c.to }, userEvent: "delete" });
    close();
    view.focus();
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); commit(); }
    if (e.key === "Escape") { e.preventDefault(); close(); view.focus(); }
  });
  const buttons = document.createElement("div");
  buttons.className = "pk-comment-buttons";
  buttons.append(dots, del, save);
  r.append(input, buttons);
  return r;
}

function show(view, rect, rows) {
  close();
  popup = document.createElement("div");
  popup.className = "pk-popup pk-comments";
  rows.forEach((r) => popup.appendChild(r));
  document.body.appendChild(popup);
  const w = popup.offsetWidth, h = popup.offsetHeight;
  popup.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, rect.right - w)) + "px";
  popup.style.top = (rect.bottom + 6 + h > window.innerHeight ? Math.max(8, rect.top - h - 6) : rect.bottom + 6) + "px";
  const first = popup.querySelector("textarea");
  if (first) { first.focus(); first.setSelectionRange(first.value.length, first.value.length); }
  setTimeout(() => document.addEventListener("mousedown", outside, true), 0);
}

/** Open the comments of a line (from its pin). */
export function openLineComments(view, pos, rect) {
  const list = lineComments(view.state, pos);
  if (list.length) show(view, rect, list.map((c) => row(view, c, false)));
}

/** Format → Comment: a new comment right after the selection. */
export function addComment(view) {
  if (view.state.readOnly) return false;
  const at = view.state.selection.main.to;
  const coords = view.coordsAtPos(at) || { left: 100, right: 100, top: 100, bottom: 100 };
  show(view, coords, [row(view, { from: at, to: at, color: "", body: "" }, true)]);
  return true;
}

export class PinWidget extends WidgetType {
  constructor(color, count) { super(); this.color = color; this.count = count; }
  eq(o) { return o.color === this.color && o.count === this.count; }
  toDOM(view) {
    const pin = document.createElement("span");
    pin.className = "pk-pin pk-dot-" + (this.color || "gray");
    pin.title = this.count === 1 ? "1 comment" : this.count + " comments";
    pin.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      let pos;
      try { pos = view.posAtDOM(pin); } catch (err) { return; }
      openLineComments(view, pos, pin.getBoundingClientRect());
    });
    return pin;
  }
  ignoreEvent() { return true; }
}
