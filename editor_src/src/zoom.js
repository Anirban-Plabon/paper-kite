// Ctrl + mouse wheel zooms the note's text on screen (50-300 %), Ctrl+0 back to 100 %, Ctrl+= /
// Ctrl+- in steps. Per note, not saved. The factor scales the editor's font size, so everything
// sized in em (headings, code, widgets) follows.
const zooms = new Map(); // doc id -> factor
const STEPS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];

export function zoomOf(id) { return zooms.get(id) || 1; }

export function applyZoom(view, id) {
  const f = zoomOf(id);
  view.dom.style.fontSize = f === 1 ? "" : "calc(var(--pk-size) * " + f + ")";
  view.requestMeasure();
}

/** step: +1 / -1, or 0 for 100 %. Returns the new factor. */
export function zoomStep(view, id, step) {
  const cur = zoomOf(id);
  let f = 1;
  if (step > 0) f = STEPS.find((s) => s > cur + 0.001) || 3;
  else if (step < 0) f = [...STEPS].reverse().find((s) => s < cur - 0.001) || 0.5;
  if (f === 1) zooms.delete(id); else zooms.set(id, f);
  applyZoom(view, id);
  return f;
}

export function renameZoom(oldId, newId) {
  if (zooms.has(oldId)) { zooms.set(newId, zooms.get(oldId)); zooms.delete(oldId); }
}
