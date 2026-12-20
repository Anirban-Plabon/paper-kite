import {scanDocument} from './markdown.js'

// Notation that completes itself as you type. Brackets and quotes close through
// CodeMirror's closeBrackets, which steps over a closer it inserted and removes an
// empty pair on Backspace. Single quotes are left out where they open something
// with no closer: SKILL symbols ('net), Verilog fill literals ('0), Tcl words and
// English apostrophes in notes.
const code = ['(','[','{','"']
export const brackets = {
  markdown:['(','[','{','"','`'],
  tcl:code, skill:code, tech:code, rules:code, layout:code,
  verilog:code, veriloga:code,
  // HSPICE parameter expressions and Spectre's SPICE sections use '...'.
  spice:[...code,"'"], spectre:[...code,"'"],
  // VHDL character literals such as '1'. An attribute tick (clk'event) follows
  // a word character, so it is never paired.
  vhdl:['(','[','"',"'"],
}

// Markdown delimiters that wrap a selection on both sides. Typed with nothing
// selected they stay single, so lists (* item), prices ($5) and snake_case are
// left alone. Type the mark twice on a selection for **bold**, ~~strike~~ or ==highlight==.
export const wrapMarks = ['*','_','~','=','$']

// Return the line that closes a fenced block opened by `text`, or null.
export function closingFence(text) {
  const fence = text.match(/^( {0,3})(`{3,}|~{3,})(.*)$/)
  if (fence && !(fence[2][0] === '`' && fence[3].includes('`'))) return fence[1] + fence[2]
  const math = text.match(/^(\s*)\$\$\s*$/)
  return math ? math[1] + '$$' : null
}

// The third backtick of a fence is typed alone, never as an inline-code pair.
export const fenceTick = before => /^ {0,3}``+$/.test(before)

const fencedAt = (text,line) => scanDocument(text).blocks.find(b => 'closed' in b && b.start <= line && line < b.end)

// Enter after an opening fence on line `index` adds the closing fence when the
// block would otherwise run to the end of the note, or when it has taken the
// fence of a block further down. A closer the writer typed beforehand is kept.
export function fenceToClose(lines, index) {
  const close = closingFence(lines[index])
  const block = close && fencedAt(lines.join('\n'),index)
  if (!block || block.start !== index) return null
  if (!block.closed) return close
  const without = lines.slice()
  without[index] = ''
  return fencedAt(without.join('\n'),block.end-1)?.closed ? close : null
}
