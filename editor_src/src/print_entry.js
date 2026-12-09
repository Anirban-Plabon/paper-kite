// The print page (PDF and printing): lays the rendered note out on sheets once fonts and images
// are in, then sets window.pkReady for Python (export.py waits for it before printing).
import "./polyfills.js";
import { paginate } from "./paginate.js";

function images() {
  const imgs = Array.from(document.images).filter((i) => !i.complete);
  return Promise.race([
    Promise.all(imgs.map((i) => new Promise((r) => { i.onload = i.onerror = r; }))),
    new Promise((r) => setTimeout(r, 5000)),
  ]);
}

window.addEventListener("load", () => {
  const fonts = document.fonts && document.fonts.ready ? document.fonts.ready : Promise.resolve();
  fonts.then(images).then(() => {
    try { window.pkLayout = paginate(document); } catch (e) { window.pkLayout = { error: String(e) }; }
    window.pkReady = true;
  });
});
