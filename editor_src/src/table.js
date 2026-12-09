// Tables edited in place. In live preview a GFM table is drawn as an HTML table whose cells can be
// edited directly; every edit is written back into the note as a tidy markdown table. Ctrl+E
// shows the markdown itself.
//   Tab / Shift+Tab   next / previous cell (Tab in the last cell adds a row)
//   Enter             the cell below (adds a row at the end)
//   Esc, or ↑ / ↓ past the edge   leave the table
import { WidgetType } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import { renderInline } from "./render.js";

/** Split one table line into cells; `\|` stays inside a cell. */
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "\\" && s[i + 1] === "|") { cur += "\\|"; i++; continue; }
    if (c === "|") { cells.push(cur.trim()); cur = ""; continue; }
    cur += c;
  }
  cells.push(cur.trim());
  return cells;
}

export function parseTable(src) {
  const lines = src.split("\n").filter((l) => l.trim());
  const header = splitRow(lines[0] || "");
  const align = splitRow(lines[1] || "").map((p) =>
    p.startsWith(":") && p.endsWith(":") ? "c" : p.endsWith(":") ? "r" : p.startsWith(":") ? "l" : "");
  const rows = [header];
  for (const l of lines.slice(2)) rows.push(splitRow(l));
  const cols = Math.max(header.length, 1);
  for (const r of rows) { while (r.length < cols) r.push(""); r.length = cols; }
  while (align.length < cols) align.push("");
  align.length = cols;
  return { rows, align };
}

const width = (s) => Array.from(s).length;

export function serializeTable(t) {
  const cols = t.rows[0].length;
  const w = [];
  for (let c = 0; c < cols; c++) w.push(Math.max(3, ...t.rows.map((r) => width(r[c]))));
  const pad = (s, n) => s + " ".repeat(Math.max(0, n - width(s)));
  const line = (r) => "| " + r.map((cell, c) => pad(cell, w[c])).join(" | ") + " |";
  const delim = "| " + t.align.map((a, c) => {
    const n = w[c];
    if (a === "c") return ":" + "-".repeat(n - 2) + ":";
    if (a === "r") return "-".repeat(n - 1) + ":";
    if (a === "l") return ":" + "-".repeat(n - 1);
    return "-".repeat(n);
  }).join(" | ") + " |";
  return [line(t.rows[0]), delim, ...t.rows.slice(1).map(line)].join("\n");
}

const clean = (s) => s.replace(/\r?\n/g, " ").replace(/\|/g, (m, i, all) => (all[i - 1] === "\\" ? m : "\\|"));

/** Wraps the table DOM and writes edits back. One controller per drawn table. */
class TableController {
  constructor(view, src, hooks) {
    this.view = view;
    this.hooks = hooks;
    this.dom = document.createElement("div");
    this.dom.className = "pk-table";
    this.dom.setAttribute("contenteditable", "false");
    this.dom.pk = this;
    this.cur = null; // [row, col] of the focused cell
    this.load(src);
    this.dom.addEventListener("keydown", (e) => this.key(e));
    this.dom.addEventListener("input", (e) => this.input(e));
    this.dom.addEventListener("focusin", (e) => this.focusIn(e));
    this.dom.addEventListener("focusout", (e) => this.focusOut(e));
    this.dom.addEventListener("mousedown", (e) => this.mouse(e));
  }

  load(src) {
    this.src = src;
    this.model = parseTable(src);
    this.render();
  }

  render() {
    this.dom.textContent = "";
    const bar = document.createElement("div");
    bar.className = "pk-table-bar";
    for (const [cmd, label, title] of [["addRow", "Row", "Add a row below"], ["addCol", "Column", "Add a column to the right"],
      ["delRow", "Row", "Delete this row"], ["delCol", "Column", "Delete this column"]]) {
      const b = document.createElement("button");
      b.className = "pk-table-btn pk-icon-" + (cmd.startsWith("add") ? "plus" : "minus");
      b.textContent = label;
      b.title = title;
      b.tabIndex = -1;
      b.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); this[cmd](); });
      bar.appendChild(b);
    }
    const table = document.createElement("table");
    this.model.rows.forEach((row, r) => {
      const tr = document.createElement("tr");
      row.forEach((cell, c) => {
        const td = document.createElement(r === 0 ? "th" : "td");
        td.setAttribute("contenteditable", this.hooks.readonly() ? "false" : "plaintext-only");
        td.spellcheck = false;
        td.dataset.r = r;
        td.dataset.c = c;
        const a = this.model.align[c];
        if (a) td.style.textAlign = a === "c" ? "center" : a === "r" ? "right" : "left";
        this.show(td, cell);
        tr.appendChild(td);
      });
      table.appendChild(tr);
    });
    this.dom.appendChild(bar);
    this.dom.appendChild(table);
  }

  show(td, raw) {
    td.innerHTML = raw ? renderInline(raw, { live: true, resolveImage: this.hooks.resolveImage }) : "";
  }

  cell(r, c) { return this.dom.querySelector('[data-r="' + r + '"][data-c="' + c + '"]'); }

  focusCell(r, c) {
    const td = this.cell(r, c);
    if (!td) return;
    td.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(td);
    range.collapse(false); // caret at the end of the cell
    sel.removeAllRanges();
    sel.addRange(range);
  }

  focusIn(e) {
    const td = e.target.closest && e.target.closest("[data-r]");
    if (!td) return;
    const r = +td.dataset.r, c = +td.dataset.c;
    this.cur = [r, c];
    td.textContent = this.model.rows[r][c]; // edit the markdown of the cell
    this.dom.classList.add("pk-table-active");
  }

  focusOut(e) {
    const td = e.target.closest && e.target.closest("[data-r]");
    if (td) this.show(td, this.model.rows[+td.dataset.r][+td.dataset.c]);
    if (!this.dom.contains(e.relatedTarget)) this.dom.classList.remove("pk-table-active");
  }

  mouse(e) {
    // a rendered link in a cell that is not being edited opens like a link in the text
    const link = e.target.closest && e.target.closest(".pk-wikilink, .pk-link");
    const td = e.target.closest && e.target.closest("[data-r]");
    if (link && td && document.activeElement !== td && e.button === 0) {
      e.preventDefault();
      if (link.classList.contains("pk-wikilink")) this.hooks.openWiki(link.getAttribute("data-target") || "");
      else this.hooks.openUrl(link.getAttribute("data-href") || "");
    }
  }

  input(e) {
    const td = e.target.closest && e.target.closest("[data-r]");
    if (!td) return;
    this.model.rows[+td.dataset.r][+td.dataset.c] = clean(td.textContent);
    this.commit();
  }

  /** Write the table back into the note. Returns false if the note moved under us. */
  commit() {
    const next = serializeTable(this.model);
    if (next === this.src) return true;
    let from;
    try { from = this.view.posAtDOM(this.dom); } catch (e) { return false; }
    const doc = this.view.state.doc;
    if (doc.sliceString(from, from + this.src.length) !== this.src) {
      const found = doc.toString().indexOf(this.src); // the widget moved: find our table text
      if (found < 0) return false;
      from = found;
    }
    const to = from + this.src.length;
    this.src = next;
    this.view.dispatch({ changes: { from, to, insert: next }, userEvent: "input.table" });
    return true;
  }

  structural(fn, r, c) {
    fn();
    this.cur = [r, c];
    this.render();
    this.commit();
    this.focusCell(r, c);
  }

  addRow() {
    const r = this.cur ? this.cur[0] : this.model.rows.length - 1;
    const c = this.cur ? this.cur[1] : 0;
    this.structural(() => this.model.rows.splice(r + 1, 0, this.model.rows[0].map(() => "")), r + 1, c);
  }

  addCol() {
    const r = this.cur ? this.cur[0] : 0;
    const c = this.cur ? this.cur[1] : this.model.rows[0].length - 1;
    this.structural(() => {
      for (const row of this.model.rows) row.splice(c + 1, 0, "");
      this.model.align.splice(c + 1, 0, "");
    }, r, c + 1);
  }

  delRow() {
    if (!this.cur || this.cur[0] === 0 || this.model.rows.length <= 2) return; // keep the header and one row
    const [r, c] = this.cur;
    this.structural(() => this.model.rows.splice(r, 1), Math.min(r, this.model.rows.length - 2), c);
  }

  delCol() {
    if (!this.cur || this.model.rows[0].length <= 1) return;
    const [r, c] = this.cur;
    this.structural(() => {
      for (const row of this.model.rows) row.splice(c, 1);
      this.model.align.splice(c, 1);
    }, r, Math.min(c, this.model.rows[0].length - 2));
  }

  leave(after) {
    let from;
    try { from = this.view.posAtDOM(this.dom); } catch (e) { return; }
    const doc = this.view.state.doc;
    let pos = after ? Math.min(doc.length, from + this.src.length + 1) : Math.max(0, from - 1);
    if (after && from + this.src.length >= doc.length) {
      this.view.dispatch({ changes: { from: doc.length, insert: "\n" } }); // room to type after the table
      pos = this.view.state.doc.length;
    }
    this.dom.classList.remove("pk-table-active");
    this.view.focus();
    this.view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  }

  key(e) {
    const td = e.target.closest && e.target.closest("[data-r]");
    if (!td) return;
    const r = +td.dataset.r, c = +td.dataset.c;
    const rows = this.model.rows.length, cols = this.model.rows[0].length;
    const mod = e.ctrlKey || e.metaKey;
    let handled = true;
    if (e.key === "Tab") {
      if (e.shiftKey) {
        if (c > 0) this.focusCell(r, c - 1); else if (r > 0) this.focusCell(r - 1, cols - 1);
      } else if (c < cols - 1) this.focusCell(r, c + 1);
      else if (r < rows - 1) this.focusCell(r + 1, 0);
      else { this.cur = [r, c]; this.addRow(); this.focusCell(r + 1, 0); }
    } else if (e.key === "Enter" && !e.shiftKey) {
      if (r < rows - 1) this.focusCell(r + 1, c);
      else { this.cur = [r, c]; this.addRow(); }
    } else if (e.key === "Escape") {
      this.leave(true);
    } else if (e.key === "ArrowDown" && r === rows - 1 && !e.shiftKey) {
      this.leave(true);
    } else if (e.key === "ArrowUp" && r === 0 && !e.shiftKey) {
      this.leave(false);
    } else if (mod && !e.shiftKey && (e.key === "z" || e.key === "Z")) {
      undo(this.view);
    } else if (mod && (e.key === "y" || e.key === "Y" || (e.shiftKey && (e.key === "z" || e.key === "Z")))) {
      redo(this.view);
    } else {
      handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  }
}

export class TableWidget extends WidgetType {
  constructor(src, hooks) { super(); this.src = src; this.hooks = hooks; }
  eq(other) { return other.src === this.src; }
  toDOM(view) { return new TableController(view, this.src, this.hooks).dom; }
  updateDOM(dom) {
    const ctl = dom.pk;
    if (!ctl) return false;
    if (ctl.src !== this.src) {
      // changed from outside the cells (undo, an outside edit): redraw, keep the focused cell
      const had = ctl.cur && dom.contains(document.activeElement) ? ctl.cur : null;
      ctl.load(this.src);
      if (had) ctl.focusCell(Math.min(had[0], ctl.model.rows.length - 1), Math.min(had[1], ctl.model.rows[0].length - 1));
    }
    return true;
  }
  ignoreEvent() { return true; }
  get estimatedHeight() { return 32 * this.src.split("\n").length; }
}
