// Mermaid diagrams. web/mermaid.js (built separately, ~3.5 MB) is loaded on the first diagram
// only. Renders are queued one at a time (mermaid keeps global state); `parse` runs first, so
// a broken diagram shows its error message instead of mermaid's error graphic.
const cache = new Map(); // theme + code -> { svg } | { error }
let loading = null;
let chain = Promise.resolve();
let seq = 0;
let dark = false;

function init() {
  window.mermaid.initialize({
    startOnLoad: false, securityLevel: "strict", theme: dark ? "dark" : "default",
    fontFamily: "Inter, 'Noto Sans', 'DejaVu Sans', sans-serif",
  });
}

function load() {
  if (window.mermaid) return Promise.resolve();
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "mermaid.js";
      s.onload = () => { try { init(); resolve(); } catch (e) { reject(e); } };
      s.onerror = () => reject(new Error("The diagram library (mermaid.js) is missing."));
      document.head.appendChild(s);
    });
  }
  return loading;
}

export function setDiagramTheme(isDark) {
  if (dark === !!isDark) return;
  dark = !!isDark;
  cache.clear();
  if (window.mermaid) chain = chain.then(() => init());
}

const key = (code) => (dark ? "D" : "L") + code;

export function cachedDiagram(code) { return cache.get(key(code)); }

/** Promise of { svg } or { error } for the diagram source `code`. */
export function renderDiagram(code) {
  const k = key(code);
  if (cache.has(k)) return Promise.resolve(cache.get(k));
  const job = chain.then(async () => {
    if (cache.has(k)) return cache.get(k);
    let r;
    try {
      await load();
      await window.mermaid.parse(code);
      const out = await window.mermaid.render("pkd" + (++seq), code);
      r = { svg: out.svg };
    } catch (e) {
      r = { error: String((e && (e.message || e.str)) || e).split("\n").slice(0, 3).join("\n") };
      const junk = document.getElementById("dpkd" + seq); // mermaid's leftover node on failure
      if (junk) junk.remove();
    }
    if (cache.size > 200) cache.clear();
    cache.set(k, r);
    return r;
  });
  chain = job.catch(() => {});
  return job;
}

/** Fill `el` with the diagram (now, or when it is drawn). */
export function fillDiagram(el, code, onDone) {
  const show = (r) => {
    if (r.svg) { el.innerHTML = r.svg; el.classList.remove("pk-diagram-error"); }
    else {
      el.classList.add("pk-diagram-error");
      el.textContent = "Diagram error: " + r.error;
    }
    if (onDone) onDone();
  };
  const c = cachedDiagram(code);
  if (c) { show(c); return; }
  el.textContent = "Drawing diagram…";
  renderDiagram(code).then(show);
}
