// What the widgets need from the page around them; index.js fills it in.
export const env = {
  docId: () => "",
  readonly: () => false,
  openWiki: (target) => {},
  openUrl: (href) => {},
  openTag: (tag) => {},
  pageView: () => false,
  diagrams: () => true,
  /** Ask Python for an embedded note: callback({ rel, title, text }) or callback(null). */
  embed: (target, callback) => callback(null),
  /** A link destination in the note -> a URL the page can load, or "" (no network, so no web images). */
  resolveImage(href, id) {
    if (!href || /^[a-z][a-z0-9+.-]*:/i.test(href) || href.startsWith("/")) return "";
    let path;
    try { path = decodeURIComponent(href.split("#")[0]); } catch (e) { path = href; }
    const parts = (id === undefined ? env.docId() || "" : id).split("/").slice(0, -1);
    for (const p of path.split("/")) {
      if (p === "" || p === ".") continue;
      if (p === "..") { if (!parts.length) return ""; parts.pop(); } else parts.push(p);
    }
    return "pk:/vault/" + parts.map(encodeURIComponent).join("/");
  },
};
