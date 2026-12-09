// Mermaid, built as its own script (web/mermaid.js) and loaded only when a note has a diagram:
// it is large, and the editor must start without it. Target Chrome 83 like the editor.
import "./polyfills.js";
import mermaid from "mermaid";
window.mermaid = mermaid;
