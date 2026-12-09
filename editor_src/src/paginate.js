// The print layout: moves a rendered note (#pk-source, blocks marked with data-line) onto sheets
// of paper (#pk-sheets). Each sheet is a box exactly one page tall, so what is measured here is
// what prints: the PDF and page view's page lines come from the same sheets.
//
// Rules (as in paper-pile, simplified):
//   * a page break (.page-break) starts a new sheet;
//   * a heading stays with what follows it;
//   * lists split between items, tables between rows (the header row is repeated), code blocks
//     between lines; other blocks (paragraphs, quotes, math, diagrams, images) move whole;
//   * a block taller than a whole page is shrunk to fit (pictures) or cut at the sheet's edge.

const MM = 96 / 25.4;
export const PAPERS = { A4: [210, 297], Letter: [215.9, 279.4] };
export const MARGIN_MM = 18;

export function paperSize(name) { return PAPERS[name] || PAPERS.A4; }

/** CSS for a page holding sheets of `paper` (also the @page rule for printing). */
export function sheetCss(paper) {
  const [w, h] = paperSize(paper);
  return "@page { size: " + w + "mm " + h + "mm; margin: 0; }\n" +
    "html, body { margin: 0; padding: 0; background: #fff; }\n" +
    "body { max-width: none; }\n" +
    "#pk-source { position: absolute; left: -10000px; top: 0; width: " + (w - 2 * MARGIN_MM) + "mm; visibility: hidden; }\n" +
    ".pk-sheet { width: " + w + "mm; height: " + h + "mm; box-sizing: border-box; padding: " + MARGIN_MM + "mm; " +
    "overflow: hidden; position: relative; page-break-after: always; break-after: page; }\n" +
    ".pk-sheet:last-child { page-break-after: auto; break-after: auto; }\n" +
    ".pk-sheet-body { height: 100%; overflow: hidden; }\n" +
    ".pk-sheet-body > :first-child { margin-top: 0; }\n" +
    ".page-break { display: none; }\n" +
    ".pk-sheet img, .pk-sheet svg { max-height: " + (h - 2 * MARGIN_MM - 4) + "mm; }\n";
}

function firstLine(el) {
  if (el.dataset && el.dataset.line) return +el.dataset.line;
  const d = el.querySelector && el.querySelector("[data-line]");
  return d ? +d.dataset.line : 0;
}

const isHeading = (el) => /^H[1-6]$/.test(el.tagName);

/** Split `node` so the part that fits goes into `body`; returns the rest (or null: cannot split). */
function split(node, body, fits) {
  const tag = node.tagName;
  let items, shell, head = null;
  if (tag === "UL" || tag === "OL") {
    items = Array.from(node.children).filter((c) => c.tagName === "LI");
    shell = node.cloneNode(false);
  } else if (tag === "TABLE") {
    const rows = Array.from(node.querySelectorAll("tr"));
    head = rows[0] && rows[0].classList.contains("head") ? rows[0] : null;
    items = head ? rows.slice(1) : rows;
    shell = node.cloneNode(false);
    if (head) shell.appendChild(head.cloneNode(true));
  } else if (tag === "PRE") {
    const code = node.querySelector("code");
    items = code ? Array.from(code.children).filter((c) => c.classList.contains("cl")) : [];
    shell = node.cloneNode(false);
    shell.appendChild(node.ownerDocument.createElement("code"));
  } else {
    return null;
  }
  if (items.length < 2) return null;
  const into = tag === "PRE" ? shell.firstChild : shell;
  body.appendChild(shell);
  let n = 0;
  for (const it of items) {
    into.appendChild(it);
    if (!fits()) { into.removeChild(it); break; }
    n++;
  }
  if (n === 0 || n === items.length) {
    // nothing fits, or all of it: put the items back where they were
    body.removeChild(shell);
    const back = tag === "PRE" ? node.querySelector("code") : node;
    for (const it of items) back.appendChild(it);
    return null;
  }
  const rest = node.cloneNode(false);
  const restInto = tag === "PRE" ? rest.appendChild(node.ownerDocument.createElement("code")) : rest;
  if (head) rest.appendChild(head.cloneNode(true));
  for (const it of items.slice(n)) restInto.appendChild(it);
  if (tag === "OL") rest.setAttribute("start", String((+node.getAttribute("start") || 1) + n));
  return rest;
}

/** Lay the note out on sheets. Returns { starts: [first line of each page], pages }. */
export function paginate(doc) {
  const src = doc.getElementById("pk-source");
  const host = doc.getElementById("pk-sheets");
  host.textContent = "";
  let body = null;
  const sheets = [];
  const newSheet = () => {
    const sheet = doc.createElement("div");
    sheet.className = "pk-sheet";
    body = doc.createElement("div");
    body.className = "pk-sheet-body";
    sheet.appendChild(body);
    host.appendChild(sheet);
    sheets.push(body);
  };
  const fits = () => body.scrollHeight <= body.clientHeight + 1;
  newSheet();
  const queue = Array.from(src.children);
  while (queue.length) {
    const node = queue.shift();
    if (node.classList.contains("page-break")) {
      if (body.children.length) newSheet();
      continue;
    }
    body.appendChild(node);
    if (fits()) continue;
    body.removeChild(node);
    const rest = body.children.length ? split(node, body, fits) : null;
    if (rest) {
      newSheet();
      queue.unshift(rest);
      continue;
    }
    if (!body.children.length) {
      body.appendChild(node); // taller than a page on its own: it gets the page to itself
      continue;
    }
    // a heading at the bottom of a sheet goes along with what follows it
    const last = body.lastElementChild;
    const carry = last && isHeading(last) && body.children.length > 1 ? last : null;
    if (carry) body.removeChild(carry);
    newSheet();
    if (carry) body.appendChild(carry);
    queue.unshift(node);
  }
  if (!body.children.length && sheets.length > 1) {
    host.removeChild(host.lastChild);
    sheets.pop();
  }
  const starts = sheets.map((b, i) => (i === 0 ? 1 : firstLine(b)));
  return { starts, pages: sheets.length };
}

/** The whole document for the layout frame / the print page. */
export function layoutPage(bodyHtml, paper, extraHead) {
  return "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><base href=\"pk:/\">" +
    "<link rel=\"stylesheet\" href=\"katex/katex.min.css\"><link rel=\"stylesheet\" href=\"export.css\">" +
    "<style>" + sheetCss(paper) + "</style>" + (extraHead || "") + "</head><body>" +
    "<div id=\"pk-source\">" + bodyHtml + "</div><div id=\"pk-sheets\"></div></body></html>";
}

export { MM };
