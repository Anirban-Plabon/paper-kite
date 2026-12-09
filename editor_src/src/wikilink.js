// [[wikilink]] support for the markdown parser: a WikiLink node with two WikiLinkMark children.
// Forms: [[Note]], [[Note|shown text]], [[Note#Heading]], [[folder/Note]].
import { tags } from "@lezer/highlight";

const OPEN = 91; // [
const CLOSE = 93; // ]
const NEWLINE = 10;

export const WikiLinkExtension = {
  defineNodes: [
    { name: "WikiLink", style: tags.link },
    { name: "WikiLinkMark", style: tags.processingInstruction },
  ],
  parseInline: [
    {
      name: "WikiLink",
      before: "Link",
      parse(cx, next, pos) {
        if (next !== OPEN || cx.char(pos + 1) !== OPEN) return -1;
        for (let i = pos + 2; i < cx.end - 1; i++) {
          const c = cx.char(i);
          if (c === NEWLINE || c === OPEN) return -1;
          if (c === CLOSE) {
            if (cx.char(i + 1) !== CLOSE || i === pos + 2) return -1;
            return cx.addElement(
              cx.elt("WikiLink", pos, i + 2, [
                cx.elt("WikiLinkMark", pos, pos + 2),
                cx.elt("WikiLinkMark", i, i + 2),
              ])
            );
          }
        }
        return -1;
      },
    },
  ],
};

/** Split the inside of [[...]] into the note target and the shown text. */
export function parseWikiLink(inner) {
  const bar = inner.indexOf("|");
  const raw = bar >= 0 ? inner.slice(0, bar) : inner;
  const shown = bar >= 0 ? inner.slice(bar + 1) : inner;
  const hash = raw.indexOf("#");
  const target = (hash >= 0 ? raw.slice(0, hash) : raw).trim();
  return { target, shown: shown.trim(), aliasStart: bar >= 0 ? bar + 1 : 0 };
}
