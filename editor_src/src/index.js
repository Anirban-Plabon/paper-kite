// paper-kite editor: one EditorView, one EditorState per open tab. Python drives it through
// window.PK (runJavaScript) and hears back through the QWebChannel object `bridge`.
// In split view each side is its own page; a note open on both sides stays in step by relaying
// every change set through Python (bridge.relay -> PK.applyRemote on the other side).
import "./polyfills.js";
import { EditorState, Compartment, ChangeSet, Annotation, Transaction } from "@codemirror/state";
import {
  EditorView, keymap, drawSelection, dropCursor, rectangularSelection,
  crosshairCursor, highlightSpecialChars, lineNumbers,
} from "@codemirror/view";
import { defaultKeymap, deleteCharBackward, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, ensureSyntaxTree, syntaxTree,
} from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { searchKeymap, highlightSelectionMatches, openSearchPanel, search } from "@codemirror/search";
import { tags as t } from "@lezer/highlight";
import { WikiLinkExtension } from "./wikilink.js";
import {
  TagExtension, MathExtension, FrontMatterExtension, PageBreakExtension, MarksExtension, FRONT_RE,
} from "./syntax.js";
import { codeLanguages } from "./languages.js";
import { livePreview, linkClicks } from "./live.js";
import { blockWidgets } from "./blocks.js";
import { slashMenu, insertBlock, applyFormat, applyColor, setTemplateHandler, BLOCKS, FORMATS } from "./slash.js";
import { folding } from "./fold.js";
import { applyZoom, zoomStep, renameZoom } from "./zoom.js";
import { alignField, loadAlign, alignBlockAt, alignNoteTo, alignmentOf, alignAt } from "./align.js";
import { pageField, setPages, Layouter } from "./pageview.js";
import { addComment } from "./comments.js";
import { cachedDiagram, renderDiagram, setDiagramTheme } from "./diagram.js";
import { layoutPage } from "./paginate.js";
import { renderDocument } from "./render.js";
import { acceptCompletion } from "@codemirror/autocomplete";
import { env } from "./env.js";

const SEND_DELAY_MS = 500;
// The caret stops blinking after this much rest: on a remote display every blink is a repaint
// sent over the network, and an idle app should not draw at all (paper-pile P38.4).
const CARET_REST_MS = 5000;

const highlight = HighlightStyle.define([
  { tag: t.heading, fontWeight: "700" },
  { tag: t.strong, fontWeight: "700" },
  { tag: t.emphasis, fontStyle: "italic" },
  { tag: t.strikethrough, textDecoration: "line-through" },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: "var(--pk-muted)" },
  { tag: [t.link, t.url], color: "var(--pk-link)" },
  { tag: t.monospace, fontFamily: "var(--pk-mono)" },
  // quotes are greyed by their line class (.pk-quote), so a callout's text keeps the text colour
  { tag: [t.keyword, t.operatorKeyword, t.modifier], color: "var(--pk-syn-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--pk-syn-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--pk-syn-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "var(--pk-syn-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))], color: "var(--pk-syn-func)" },
  { tag: [t.typeName, t.className, t.namespace, t.tagName], color: "var(--pk-syn-type)" },
  { tag: [t.propertyName, t.attributeName], color: "var(--pk-syn-prop)" },
]);

const Remote = Annotation.define(); // a change relayed from the other side of a split
const liveSlot = new Compartment();
const lineSlot = new Compartment();
const docs = new Map(); // id -> { state, scroll, readonly }
const pending = new Map(); // id -> timer
const shared = new Set(); // ids also open on the other side of a split
let view = null;
let activeId = null;
let liveMode = true;
let lineNums = false;
let rawPaste = false; // Ctrl+Shift+V: the next paste is not tidied
const opts = { smartPaste: true, diagrams: true, pageView: null }; // pageView: { style, paper }
const embeds = new Map(); // target -> { rel, title, text } | null (asked from Python)
const layouter = new Layouter();
let layoutTimer = null;
const alignTimers = new Map();

function bridgeCall(name, ...args) {
  const b = window.bridge;
  if (b && typeof b[name] === "function") b[name](...args);
}

function stateOf(id) {
  if (id === activeId) return view.state;
  const e = docs.get(id);
  return e ? e.state : null;
}

function flush(id) {
  const timer = pending.get(id);
  if (timer === undefined) return false;
  clearTimeout(timer);
  pending.delete(id);
  const state = stateOf(id);
  if (state) bridgeCall("docChanged", id, state.doc.toString());
  return true;
}

function schedule(id) {
  const old = pending.get(id);
  if (old !== undefined) clearTimeout(old);
  pending.set(id, setTimeout(() => flush(id), SEND_DELAY_MS));
}

function cancel(id) {
  const t0 = pending.get(id);
  if (t0 !== undefined) { clearTimeout(t0); pending.delete(id); }
}

const liveExtensions = (on) => [livePreview(on), on ? blockWidgets : []];

// Window commands also bound in the page, in case the page sees the key before Qt does.
const forward = (name) => () => { bridgeCall("command", name); return true; };

function imageFiles(dt) {
  if (!dt) return [];
  let files = Array.from(dt.files || []);
  if (!files.length && dt.items) {
    files = Array.from(dt.items).filter((i) => i.kind === "file").map((i) => i.getAsFile()).filter(Boolean);
  }
  return files.filter((f) => /^image\//.test(f.type));
}

function readBase64(file) {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ""));
    r.onerror = () => resolve("");
    r.readAsDataURL(file);
  });
}

async function saveImages(files, pos) {
  const id = activeId;
  const links = [];
  for (const f of files) {
    const b64 = await readBase64(f);
    if (!b64) continue;
    const rel = await new Promise((resolve) => {
      if (window.bridge && window.bridge.saveImage) window.bridge.saveImage(id, b64, f.name || "", resolve);
      else resolve("");
    });
    if (rel) links.push("![image](" + rel + ")");
  }
  if (!links.length || id !== activeId) return;
  pos = Math.min(pos, view.state.doc.length);
  const line = view.state.doc.lineAt(pos);
  const text = (pos > line.from ? "\n" : "") + links.join("\n") + (pos < line.to ? "\n" : "");
  view.dispatch({ changes: { from: pos, insert: text }, selection: { anchor: pos + text.length }, userEvent: "input.paste" });
}

function zoom(v, step) {
  if (activeId === null) return false;
  const f = zoomStep(v, activeId, step);
  bridgeCall("command", "zoomed:" + Math.round(f * 100));
  return true;
}

function inCodeAt(state, pos) {
  for (let n = syntaxTree(state).resolveInner(pos, -1); n; n = n.parent) {
    if (/^(FencedCode|CodeBlock|InlineCode|CodeText)$/.test(n.name)) return true;
  }
  return false;
}

/** Smart Paste: HTML (or text with \( \) math) becomes markdown in Python (core/paste.py). */
function smartPaste(e, v) {
  const dt = e.clipboardData;
  if (!dt || !window.bridge || !window.bridge.smartPaste) return false;
  const html = dt.getData("text/html") || "";
  const text = dt.getData("text/plain") || "";
  if (!html && !/\\\(|\\\[/.test(text)) return false;
  if (inCodeAt(v.state, v.state.selection.main.head)) return false;
  e.preventDefault();
  const id = activeId;
  window.bridge.smartPaste(html, text, (res) => {
    let r;
    try { r = JSON.parse(res || "{}"); } catch (err) { r = {}; }
    if (id !== activeId) return;
    let md = typeof r.md === "string" ? r.md : text;
    const sel = view.state.selection.main;
    if (r.own) {
      const line = view.state.doc.lineAt(sel.from);
      if (view.state.doc.sliceString(line.from, sel.from).trim()) md = "\n\n" + md;
      if (view.state.doc.sliceString(sel.to, line.to).trim()) md += "\n\n";
    }
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert: md }, selection: { anchor: sel.from + md.length },
      scrollIntoView: true, userEvent: "input.paste" });
  });
  return true;
}

function scheduleAlignSave(id, now) {
  if (id === null) return;
  const st = stateOf(id);
  const v = st && st.field(alignField, false);
  if (!now && (!v || (!v.note && !v.marks.length))) return;
  clearTimeout(alignTimers.get(id));
  alignTimers.set(id, setTimeout(() => {
    alignTimers.delete(id);
    const s2 = stateOf(id);
    if (s2) bridgeCall("alignChange", id, JSON.stringify(alignmentOf(s2)));
  }, now ? 50 : 1200));
}

function renderOpts(id, state, extra) {
  return Object.assign({
    resolveImage: (h) => env.resolveImage(h, id),
    diagram: (code) => { const c = opts.diagrams ? cachedDiagram(code) : null; return c && c.svg ? c.svg : null; },
    embed: (target) => {
      const r = embeds.get(target);
      return r ? { title: r.title, text: r.text, resolveImage: (h) => env.resolveImage(h, r.rel) } : null;
    },
    align: (pos) => alignAt(state, pos),
  }, extra || {});
}

/** Page view: lay the shown note out (a moment after typing stops) and draw the page starts. */
function scheduleLayout(delay) {
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(layout, delay === undefined ? 900 : delay);
}

function layout() {
  if (!opts.pageView || activeId === null) return;
  const id = activeId;
  const st = view.state;
  const html = renderDocument(st.doc.toString(), renderOpts(id, st, { lines: true })).html;
  sinceDoc = st.doc;
  sinceChanges = null;
  layouter.run(html, opts.pageView.paper, (r) => {
    if (!r || id !== activeId || !opts.pageView) return;
    const doc = view.state.doc;
    // the layout was for `st`; map its line starts through what was typed since
    const starts = [];
    for (const line of r.starts.slice(1)) {
      if (line >= 1 && line <= st.doc.lines) {
        let pos = st.doc.line(line).from;
        if (st.doc !== doc) pos = mapSince(st, pos);
        if (pos !== null) starts.push(pos);
      }
    }
    view.dispatch({ effects: setPages.of({ style: opts.pageView.style, starts }) });
    bridgeCall("command", "pages:" + r.pages);
  });
}

// changes made while a layout runs, to map its result onto the current text
let sinceDoc = null, sinceChanges = null;
function mapSince(st, pos) {
  if (sinceDoc !== st.doc || !sinceChanges || sinceChanges.length !== st.doc.length) return null;
  const p = sinceChanges.mapPos(pos, -1);
  return view.state.doc.lineAt(Math.min(p, view.state.doc.length)).from;
}

const pages = pageField({
  move: (breakLine, startLine, target) => bridgeCall("movePage", activeId || "", breakLine, startLine, target),
});

function extensions(readonly) {
  return [
    EditorState.readOnly.of(!!readonly),
    EditorView.editable.of(!readonly),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    rectangularSelection(),
    crosshairCursor(),
    highlightSelectionMatches(),
    search({ top: true }),
    EditorView.lineWrapping,
    markdown({ base: markdownLanguage, codeLanguages, extensions: [WikiLinkExtension, TagExtension, MathExtension,
      FrontMatterExtension, PageBreakExtension, MarksExtension] }),
    folding,
    alignField,
    pages,
    syntaxHighlighting(highlight),
    liveSlot.of(liveExtensions(liveMode)),
    lineSlot.of(lineNums ? lineNumbers() : []),
    linkClicks(
      (target) => bridgeCall("openWikilink", target, activeId || ""),
      (href) => bridgeCall("openUrl", href),
      () => liveMode
    ),
    slashMenu,
    EditorView.domEventHandlers({
      paste(e, v) {
        const raw = rawPaste;
        rawPaste = false;
        if (v.state.readOnly) return false;
        const files = imageFiles(e.clipboardData);
        if (files.length) {
          e.preventDefault();
          saveImages(files, v.state.selection.main.head);
          return true;
        }
        return raw || !opts.smartPaste ? false : smartPaste(e, v);
      },
      drop(e, v) {
        const files = imageFiles(e.dataTransfer);
        if (!files.length || v.state.readOnly) return false;
        e.preventDefault();
        const pos = v.posAtCoords({ x: e.clientX, y: e.clientY });
        saveImages(files, pos === null ? v.state.selection.main.head : pos);
        return true;
      },
    }),
    keymap.of([
      { key: "Mod-e", run: forward("toggle-source") },
      { key: "Mod-Enter", run: (v) => insertBlock(v, "pagebreak") },
      { key: "Shift-Alt-f", run: forward("tidy") },
      { key: "Mod-Shift-v", run: () => { rawPaste = true; setTimeout(() => { rawPaste = false; }, 1000); return false; } },
      { key: "Mod-=", run: (v) => zoom(v, 1) },
      { key: "Mod-+", run: (v) => zoom(v, 1) },
      { key: "Mod--", run: (v) => zoom(v, -1) },
      { key: "Mod-0", run: (v) => zoom(v, 0) },
      { key: "Mod-b", run: forward("toggle-files") },
      { key: "Mod-l", run: forward("toggle-side") },
      { key: "Mod-p", run: forward("palette") },
      { key: "Mod-Shift-o", run: forward("outline") },
      { key: "Mod-Shift-f", run: forward("search") },
      { key: "Mod-h", run: openSearchPanel },
      ...searchKeymap,
      ...defaultKeymap,
      ...historyKeymap,
      indentWithTab,
    ]),
    EditorView.updateListener.of((u) => {
      if (u.docChanged && activeId !== null) {
        let local = false;
        for (const tr of u.transactions) {
          if (!tr.docChanged || tr.annotation(Remote)) continue;
          local = true;
          if (shared.has(activeId)) bridgeCall("relay", activeId, JSON.stringify(tr.changes.toJSON()));
        }
        if (local) schedule(activeId);
        if (opts.pageView) scheduleLayout();
        scheduleAlignSave(activeId);
      }
      for (const tr of u.transactions) {
        if (tr.effects.some((e) => e.is(alignBlockAt) || e.is(alignNoteTo))) scheduleAlignSave(activeId, true);
      }
      if (u.docChanged && sinceDoc !== null) sinceChanges = sinceChanges ? sinceChanges.compose(u.changes) : u.changes;
      if (u.docChanged || u.selectionSet || u.focusChanged) wake();
    }),
  ];
}

let restTimer = null;
function wake() {
  if (!view) return;
  view.dom.classList.remove("pk-rest");
  if (restTimer !== null) clearTimeout(restTimer);
  restTimer = setTimeout(() => view.dom.classList.add("pk-rest"), CARET_REST_MS);
}

function newState(text, readonly) {
  // start below the front matter, so the properties box shows (the caret inside opens it)
  const m = FRONT_RE.exec(text.slice(0, 64000));
  const anchor = m ? Math.min(text.length, m[0].length) : 0;
  return EditorState.create({ doc: text, selection: { anchor }, extensions: extensions(readonly) });
}

function saveActive() {
  if (activeId !== null && docs.has(activeId)) {
    const old = docs.get(activeId);
    docs.set(activeId, { state: view.state, scroll: view.scrollDOM.scrollTop, readonly: old.readonly });
  }
}

/** The smallest change that turns a into b. */
function diff(a, b) {
  let s = 0;
  const n = Math.min(a.length, b.length);
  while (s < n && a.charCodeAt(s) === b.charCodeAt(s)) s++;
  let e = 0;
  while (e < n - s && a.charCodeAt(a.length - 1 - e) === b.charCodeAt(b.length - 1 - e)) e++;
  return { from: s, to: a.length - e, insert: b.slice(s, b.length - e) };
}

function headingText(state, node, kind) {
  let text = state.doc.sliceString(node.from, node.to);
  if (kind === "ATX") text = text.replace(/^\s*#+\s*/, "").replace(/\s+#+\s*$/, "");
  else text = text.split("\n")[0];
  return text.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, "$2").replace(/[*_`~]/g, "").trim();
}

env.docId = () => activeId;
env.readonly = () => (view ? view.state.readOnly : false);
env.openWiki = (target) => bridgeCall("openWikilink", target, activeId || "");
env.openUrl = (href) => bridgeCall("openUrl", href);
env.openTag = (tag) => bridgeCall("openTag", tag);
env.pageView = () => !!opts.pageView;
env.diagrams = () => opts.diagrams;
env.embed = (target, callback) => {
  if (embeds.has(target)) { callback(embeds.get(target)); return; }
  if (!window.bridge || !window.bridge.embedText) { callback(null); return; }
  window.bridge.embedText(target, activeId || "", (res) => {
    let r = null;
    try { r = res ? JSON.parse(res) : null; } catch (e) { r = null; }
    embeds.set(target, r);
    callback(r);
  });
};
setTemplateHandler(() => bridgeCall("command", "template"));

const PK = {
  init() {
    view = new EditorView({ state: newState(""), parent: document.getElementById("editor") });
    view.dom.style.display = "none";
  },
  /** Open (or re-open) a document under `id` and show it. */
  open(id, text, readonly, background) {
    if (!docs.has(id)) docs.set(id, { state: newState(text, readonly), scroll: 0, readonly: !!readonly });
    if (!background || activeId === null) PK.show(id);
  },
  show(id) {
    if (!docs.has(id)) return false;
    if (activeId !== null && activeId !== id) { flush(activeId); saveActive(); }
    const entry = docs.get(id);
    activeId = id;
    view.setState(entry.state);
    view.dispatch({ effects: [liveSlot.reconfigure(liveExtensions(liveMode)), lineSlot.reconfigure(lineNums ? lineNumbers() : []),
      setPages.of(null)] });
    applyZoom(view, id);
    view.dom.style.display = "";
    if (opts.pageView) scheduleLayout(50);
    requestAnimationFrame(() => { view.scrollDOM.scrollTop = entry.scroll; view.focus(); });
    return true;
  },
  close(id) {
    flush(id);
    docs.delete(id);
    shared.delete(id);
    if (activeId === id) { activeId = null; view.setState(newState("")); view.dom.style.display = "none"; }
  },
  /** Text changed on disk. Refuses (returns "conflict") while unsent edits exist for this doc. */
  externalChange(id, text) {
    if (!docs.has(id)) return "missing";
    if (flush(id)) return "conflict";
    if (id === activeId) {
      const cur = view.state.doc.toString();
      if (cur === text) return "same";
      view.dispatch({ changes: diff(cur, text) });
      cancel(id); // that dispatch is not a user edit
    } else {
      const old = docs.get(id);
      const cur = old.state.doc.toString();
      if (cur === text) return "same";
      const changes = old.state.changes(diff(cur, text));
      old.state = old.state.update({ changes }).state;
      if (shared.has(id)) bridgeCall("relay", id, JSON.stringify(changes.toJSON()));
    }
    return "ok";
  },
  /** Replace the text unconditionally (the user chose the disk version). Unsent edits are dropped. */
  setText(id, text, readonly) {
    cancel(id);
    if (!docs.has(id)) return;
    const old = docs.get(id);
    const ro = readonly === undefined ? old.readonly : !!readonly;
    docs.set(id, { state: newState(text, ro), scroll: old.scroll, readonly: ro });
    if (id === activeId) { activeId = null; PK.show(id); }
  },
  /** Change the text as an edit the user can undo (version restore, links that followed a move). */
  applyText(id, text) {
    if (!docs.has(id)) return false;
    if (id === activeId) {
      const ch = diff(view.state.doc.toString(), text);
      if (ch.from !== ch.to || ch.insert) view.dispatch({ changes: ch, userEvent: "input.replace" });
      return true;
    }
    const e = docs.get(id);
    const changes = e.state.changes(diff(e.state.doc.toString(), text));
    if (changes.empty) return true;
    e.state = e.state.update({ changes, userEvent: "input.replace" }).state;
    if (shared.has(id)) bridgeCall("relay", id, JSON.stringify(changes.toJSON()));
    schedule(id);
    return true;
  },
  /** A change made on the other side of a split. "resync" asks Python to send the whole text. */
  applyRemote(id, json) {
    if (!docs.has(id)) return "missing";
    let cs;
    try { cs = ChangeSet.fromJSON(JSON.parse(json)); } catch (e) { return "resync"; }
    const spec = { changes: cs, annotations: [Remote.of(true), Transaction.addToHistory.of(false)] };
    if (id === activeId) {
      if (view.state.doc.length !== cs.length) return "resync";
      view.dispatch(spec);
    } else {
      const e = docs.get(id);
      if (e.state.doc.length !== cs.length) return "resync";
      e.state = e.state.update(spec).state;
    }
    return "ok";
  },
  setShared(id, on) { if (on) shared.add(id); else shared.delete(id); },
  rename(oldId, newId) {
    if (!docs.has(oldId) || oldId === newId) return;
    flush(oldId);
    docs.set(newId, docs.get(oldId));
    docs.delete(oldId);
    if (shared.delete(oldId)) shared.add(newId);
    renameZoom(oldId, newId);
    if (activeId === oldId) {
      activeId = newId;
      view.dispatch({ effects: liveSlot.reconfigure(liveExtensions(liveMode)) }); // images resolve from the new folder
    }
  },
  /** Send every unsent edit now; returns { id: text } for them (used before quit). */
  flushAll() {
    const out = {};
    for (const id of Array.from(pending.keys())) {
      cancel(id);
      const state = stateOf(id);
      if (state) out[id] = state.doc.toString();
    }
    return out;
  },
  getText(id) {
    const s = stateOf(id);
    return s ? s.doc.toString() : null;
  },
  setLive(on) {
    liveMode = !!on;
    if (view) view.dispatch({ effects: liveSlot.reconfigure(liveExtensions(liveMode)) });
    document.body.classList.toggle("pk-source", !liveMode);
  },
  setLineNumbers(on) {
    lineNums = !!on;
    if (view) view.dispatch({ effects: lineSlot.reconfigure(lineNums ? lineNumbers() : []) });
    document.body.classList.toggle("pk-lines", lineNums);
  },
  setTheme(vars, dark) {
    setDiagramTheme(dark);
    const root = document.documentElement;
    for (const k of Object.keys(vars)) root.style.setProperty("--pk-" + k, vars[k]);
    document.body.classList.toggle("pk-dark", !!dark);
  },
  focus() { if (view) view.focus(); },
  /** Headings of a note: [{ level, text, line }]. */
  outline(id) {
    const st = stateOf(id === undefined ? activeId : id);
    if (!st) return [];
    const tree = ensureSyntaxTree(st, st.doc.length, 300) || syntaxTree(st);
    const out = [];
    tree.iterate({
      enter(n) {
        const m = /^(ATX|Setext)Heading(\d)$/.exec(n.name);
        if (m) {
          out.push({ level: +m[2], text: headingText(st, n, m[1]), line: st.doc.lineAt(n.from).number });
          return false;
        }
        if (/^(FencedCode|CodeBlock|BlockMath|FrontMatter|Table)$/.test(n.name)) return false;
        return undefined;
      },
    });
    return out;
  },
  /** Put the caret on line n (1-based) of the shown note, selecting `term` there if given. */
  gotoLine(n, term) {
    if (!view || activeId === null) return false;
    const doc = view.state.doc;
    const line = doc.line(Math.max(1, Math.min(n, doc.lines)));
    let anchor = line.from, head = line.from;
    if (term) {
      const i = line.text.toLowerCase().indexOf(String(term).toLowerCase());
      if (i >= 0) { anchor = line.from + i; head = anchor + String(term).length; }
    }
    view.dispatch({ selection: { anchor, head }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    view.focus();
    return true;
  },
  /** What is under the mouse for the right-click menu. A click outside the selection moves the caret. */
  contextAt(x, y) {
    if (!view || activeId === null) return null;
    const el = document.elementFromPoint(x, y);
    const link = el && el.closest ? el.closest(".pk-wikilink, .pk-link") : null;
    const sel = view.state.selection.main;
    const pos = view.posAtCoords({ x, y });
    const inSel = !sel.empty && pos !== null && pos >= sel.from && pos <= sel.to;
    const inTable = !!(el && el.closest && el.closest(".pk-table"));
    if (pos !== null && !inSel && !inTable) view.dispatch({ selection: { anchor: pos } });
    return {
      id: activeId,
      selection: inSel,
      readonly: view.state.readOnly,
      wiki: link && link.classList.contains("pk-wikilink") ? link.getAttribute("data-target") : null,
      url: link && link.classList.contains("pk-link") ? link.getAttribute("data-href") : null,
      table: inTable,
    };
  },
  /** Feature switches and page view: { smartPaste, diagrams, pageView: { style, paper } | null }. */
  setOptions(o) {
    const pv = JSON.stringify(opts.pageView), dg = opts.diagrams;
    Object.assign(opts, o || {});
    document.body.classList.toggle("pk-pages", !!(opts.pageView && opts.pageView.style === "pages"));
    if (!view) return;
    if (JSON.stringify(opts.pageView) !== pv || opts.diagrams !== dg) {
      view.dispatch({ effects: [liveSlot.reconfigure(liveExtensions(liveMode)), setPages.of(null)] });
      if (opts.pageView) scheduleLayout(50);
      else bridgeCall("command", "pages:0");
    }
  },
  /** The note's alignment from the store: { note, blocks }. */
  setAlign(id, data) {
    const st = stateOf(id);
    if (!st) return;
    const effects = loadAlign.of(data || { note: null, blocks: {} });
    if (id === activeId) view.dispatch({ effects });
    else docs.get(id).state = st.update({ effects }).state;
  },
  alignBlock(a) { view.dispatch({ effects: alignBlockAt.of({ pos: view.state.selection.main.head, align: a === "default" ? null : a }) }); },
  alignNote(a) { view.dispatch({ effects: alignNoteTo.of(a) }); },
  color(name) { view.focus(); return applyColor(view, name || ""); },
  addComment() { return addComment(view); },
  insertText(text) {
    const sel = view.state.selection.main;
    view.dispatch({ changes: { from: sel.from, to: sel.to, insert: text }, selection: { anchor: sel.from + text.length },
      scrollIntoView: true, userEvent: "input" });
    view.focus();
    return true;
  },
  /** Forget cached embeds (a note changed on disk or was saved). */
  dropEmbeds() { embeds.clear(); },
  setEmbeds(map) { for (const k of Object.keys(map || {})) embeds.set(k, map[k]); },
  /** Start drawing the note's diagrams for an export; returns how many are not drawn yet. */
  prepareDiagrams(id) {
    const st = stateOf(id);
    if (!st || !opts.diagrams) return 0;
    const re = /^```+\s*mermaid\s*\n([\s\S]*?)\n```/gim;
    let m, missing = 0;
    const text = st.doc.toString();
    while ((m = re.exec(text))) {
      if (!cachedDiagram(m[1])) { missing++; renderDiagram(m[1]); }
    }
    return missing;
  },
  zoom(step) { return zoom(view, step); },
  blocks() { return BLOCKS.map((b) => ({ id: b[0], label: b[1] })); },
  formats() { return FORMATS.map((f) => ({ id: f[0], label: f[1] })); },
  insert(id) { view.focus(); return insertBlock(view, id); },
  format(id) { view.focus(); return applyFormat(view, id); },
  /** The note as HTML for export: { html, math, title }. */
  renderHtml(id) {
    const st = stateOf(id);
    if (!st) return null;
    const r = renderDocument(st.doc.toString(), renderOpts(id, st));
    const first = PK.outline(id)[0];
    return { html: r.html, math: r.math, title: first ? first.text : "" };
  },
  /** The print page (PDF, printing): the note on sheets of `paper`, laid out by print.js. */
  printPage(id, paper) {
    const st = stateOf(id);
    if (!st) return null;
    const r = renderDocument(st.doc.toString(), renderOpts(id, st, { lines: true }));
    return layoutPage(r.html, paper || "A4", '<script src="print.js"></script>');
  },
  /** Test hook: number of elements matching a selector in the editor. */
  count(selector) { return document.querySelectorAll("#editor " + selector).length; },
  /** Test hook: x position of column `col` of line `n`, and the line after placing the caret there. */
  probe(n, col, caretHere) {
    const line = view.state.doc.line(n);
    if (caretHere) view.dispatch({ selection: { anchor: line.from + col } });
    else view.dispatch({ selection: { anchor: 0 } });
    const c = view.coordsAtPos(line.from + col);
    return c ? Math.round(c.left) : null;
  },
  /** Test hook: press Backspace with the caret at column `col` of line `n`; returns that line after. */
  backspaceAt(n, col) {
    const line = view.state.doc.line(n);
    view.dispatch({ selection: { anchor: line.from + col } });
    deleteCharBackward(view);
    return view.state.doc.line(n).text;
  },
  /** Test hook: type text at the end of line `n` (1-based) of the shown note, as a user would. */
  typeAt(n, text) {
    const line = view.state.doc.line(Math.min(n, view.state.doc.lines));
    view.dispatch({ selection: { anchor: line.to } });
    view.dispatch(view.state.update(view.state.replaceSelection(text), { userEvent: "input.type" }));
    return true;
  },
  /** Test hook: paste HTML at the end of the note, as a paste from a web page would. */
  pasteHtml(html, text) {
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    const dt = new DataTransfer();
    dt.setData("text/html", html);
    dt.setData("text/plain", text || "");
    view.contentDOM.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    return true;
  },
  /** Test hook: how many page starts page view knows (page lines are drawn only near the screen). */
  pageStarts() {
    const v = view.state.field(pages, false);
    return v ? v.starts.length : 0;
  },
  /** Test hook: the inline font-size the zoom put on the editor. */
  zoomStyle() { return view.dom.style.fontSize; },
  /** Test hook: accept the open completion (slash menu) item. */
  acceptCompletion() { return acceptCompletion(view); },
  /** Test hook: type into cell (r, c) of the first drawn table, as a user would. */
  typeInCell(r, c, text) {
    const td = document.querySelector('#editor .pk-table [data-r="' + r + '"][data-c="' + c + '"]');
    if (!td) return false;
    td.focus();
    td.textContent = td.textContent + text;
    td.dispatchEvent(new Event("input", { bubbles: true }));
    return true;
  },
  find() { if (view) openSearchPanel(view); },
  stats() {
    const text = view ? view.state.doc.toString() : "";
    const words = (text.match(/\S+/g) || []).length;
    return { words, chars: text.length };
  },
  /** Used by --self-check: a load / edit / read round trip plus engine facts. */
  selfTest() {
    const sample = "# Title\n\n**bold** *it* `code` ~~gone~~ [[Other note|alias]] [x](http://a) #tag $x^2$\n\n" +
      "- [ ] task\n- [x] done\n> quote\n\n> [!tip] Tip\n> body\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n" +
      "$$\n\\frac{1}{2}\n$$\n\n```python\nprint(1)\n```\n";
    PK.open("__selftest__", sample);
    view.dispatch({ selection: { anchor: 0 } });
    const back = PK.getText("__selftest__");
    const rendered = document.querySelectorAll(".pk-wikilink, .pk-strong, .pk-task, .pk-h1").length;
    const math = document.querySelectorAll("#editor .katex").length;
    const tables = document.querySelectorAll("#editor .pk-table td").length;
    const html = PK.renderHtml("__selftest__");
    PK.close("__selftest__");
    return {
      roundTrip: back === sample,
      rendered,
      math,
      tables,
      exportOk: !!(html && html.html.indexOf("<table>") >= 0 && html.html.indexOf("katex") >= 0),
      userAgent: navigator.userAgent,
      missing: ["at", "hasOwn", "replaceAll"].filter((n) =>
        n === "hasOwn" ? typeof Object.hasOwn !== "function"
          : n === "at" ? typeof [].at !== "function" : typeof "".replaceAll !== "function"),
    };
  },
};

window.PK = PK;

function start() {
  PK.init();
  const connect = () => {
    // qt.webChannelTransport is injected by QtWebEngine; QWebChannel comes from qwebchannel.js
    new window.QWebChannel(window.qt.webChannelTransport, (channel) => {
      window.bridge = channel.objects.bridge;
      bridgeCall("ready");
    });
  };
  if (window.qt && window.QWebChannel) connect();
  else window.addEventListener("load", connect);
}

window.addEventListener("error", (e) => {
  bridgeCall("jsError", String(e.message || e.error || "error") + " @ " + (e.filename || "") + ":" + (e.lineno || 0));
});

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
