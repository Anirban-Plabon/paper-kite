import {parseTable} from './table-model.js'

export const DEFAULT_TABLE = '| Column 1 | Column 2 | Column 3 |\n| --- | --- | --- |\n|  |  |  |\n|  |  |  |'
export const FENCE = '```'
export const tagPattern = /(^|[^\p{L}\p{M}\p{N}_/\\])#([\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*)/gu
export const listPattern = /^(\s*)([-+*]|\d+[.)])(\s+)(?:\[([ xX])\](\s+|$))?/
export const headingPattern = /^(#{1,6})(?:[ \t]+|$)/
export const alignments = ['left','center','right','justify']
export function alignmentMarker(value,defaultAlign='left') {
  return alignments.includes(value) && value !== defaultAlign ? '<!-- paperkite-align '+value+' -->' : ''
}
const alignmentPattern = /^<!-- paperkite-align (left|center|right|justify) -->/
// A picture keeps its alignment after the image so other Markdown readers
// still see an ordinary paragraph with an image in it.
const trailingAlignment = /\s*<!-- paperkite-align (left|center|right|justify) -->\s*$/
export const imagePattern = /^!\[([^\]]*)\]\((?:<([^>]+)>|([^\s]+?))(?:\s+["'](.*?)["'])?\)\s*$/
// Up to three pictures or diagrams side by side. Other readers ignore the
// comments and show the items one after another.
export const ROW_LIMIT = 3
const rowStart = /^<!-- paperkite-row(?: (left|center|right|justify))? -->\s*$/
const rowEnd = /^<!-- \/paperkite-row -->\s*$/
export function rowMarker(align) {
  return '<!-- paperkite-row' + (alignments.includes(align) ? ' ' + align : '') + ' -->'
}
export function rowSource(items, align) {
  return rowMarker(align) + '\n' + items.join('\n') + '\n<!-- /paperkite-row -->'
}
// Drop the trailing marker of a picture that moves into a row.
export function plainImage(raw) {
  return raw.replace(trailingAlignment,'')
}
export function imageAlignment(raw, align, defaultAlign='left') {
  const marker = alignmentMarker(align,defaultAlign)
  return plainImage(raw) + (marker ? ' ' + marker : '')
}

// The same selection edit can target a CodeMirror document or a table cell.
export function markEdit(slice,from,to,delimiter) {
  const text = slice(from,to)
  const n = delimiter.length
  if (from >= n && slice(from-n,from) === delimiter && slice(to,to+n) === delimiter) {
    return {from:from-n,to:to+n,insert:text,anchor:from-n,head:to-n}
  }
  if (text.length >= 2*n && text.startsWith(delimiter) && text.endsWith(delimiter)) {
    return {from,to,insert:text.slice(n,-n),anchor:from,head:to-2*n}
  }
  if (!text && slice(to,to+n) === delimiter) return {anchor:to+n,head:to+n}
  return {from,to,insert:delimiter+text+delimiter,anchor:from+n,head:to+n}
}

// ==text== is yellow. Another color follows as a comment, which other Markdown readers hide
// while they still show the highlight.
export const highlightColors = ['yellow','green','blue','pink','purple']
const highlightPattern = /==((?:[^=\n]|=(?!=))*)==(?:<!-- (green|blue|pink|purple) -->)?/g

export const allHighlights = text => Array.from(text.matchAll(highlightPattern),match => ({
  start:match.index, end:match.index+match[0].length, close:match.index+2+match[1].length,
  color:match[2] || 'yellow', inner:match[1],
}))

// The highlight that holds a whole selection, as offsets into text.
export function highlightAt(text,from,to) {
  return allHighlights(text).find(({start,end}) =>
    from >= start && to <= end && (from < to || (from > start && from < end))) || null
}

// Highlight a selection, change its color, or remove the color it already has.
// Without an insert there is nothing to change: only the selection moves.
export function highlightEdit(text,from,to,color) {
  const suffix = color === 'yellow' ? '' : '<!-- '+color+' -->'
  const found = highlightAt(text,from,to)
  if (!found) {
    if (from < to && !text.slice(from,to).trim()) return {anchor:from,head:to}
    // Take in the rest of any highlight the selection cuts through.
    if (from < to) for (const match of text.matchAll(highlightPattern)) {
      const start = match.index, end = start+match[0].length
      if (start < to && end > from) { from = Math.min(from,start); to = Math.max(to,end) }
    }
    const inner = text.slice(from,to).replace(highlightPattern,'$1')
    return {from,to,insert:'=='+inner+'=='+suffix,anchor:from+2,head:from+2+inner.length}
  }
  const {start,end,close,inner} = found
  if (found.color === color) {
    // At the end of the marked text, the same color again continues with plain text.
    if (from === to && inner && from === close) return {anchor:end,head:end}
    const within = pos => Math.max(start,Math.min(pos,close)-2)
    return {from:start,to:end,insert:inner,anchor:within(from),head:within(to)}
  }
  const within = pos => Math.max(start+2,Math.min(pos,close))
  return {from:close+2,to:end,insert:suffix,anchor:within(from),head:within(to)}
}

// The highlights in text left with nothing, or only spaces, to mark.
export const emptyHighlights = text => Array.from(text.matchAll(highlightPattern)).filter(match => !match[1].trim())
  .map(match => ({from:match.index,to:match.index+match[0].length,insert:match[1]}))

export const plainHighlights = text => text.replace(highlightPattern,'$1')

export function imageParts(raw) {
  const place = raw.match(trailingAlignment)
  const match = (place ? raw.slice(0,place.index) : raw).match(imagePattern)
  if (!match) return null
  const alt = match[1].match(/^(.*?)(?:\|(\d{1,4}))?$/)
  const parts = {alt: alt[1], width: Number(alt[2]) || 0, url: match[2] || match[3], title: match[4] || ''}
  if (place) Object.assign(parts,{align: place[1], alignStart: place.index})
  return parts
}

// A diagram's display width and alignment ride in the fence's info string,
// after the language (```mermaid width=420 align=right), where other readers ignore them.
const fenceAttribute = name => new RegExp('[ \\t]+' + name + '=([\\w-]+)(?=\\s|$)')
function diagramParts(line) {
  const width = Number(line.match(fenceAttribute('width'))?.[1]?.match(/^\d{1,4}$/)?.[0]) || 0
  const align = line.match(fenceAttribute('align'))?.[1]
  return {width, ...(alignments.includes(align) && {align})}
}
function setFenceAttribute(raw, name, value) {
  const end = raw.indexOf('\n')
  const first = (end < 0 ? raw : raw.slice(0,end)).replace(fenceAttribute(name),'').replace(/\s+$/,'')
  return first + (value ? ' ' + name + '=' + value : '') + (end < 0 ? '' : raw.slice(end))
}
export function diagramWidth(raw, width) {
  return setFenceAttribute(raw,'width',width ? Math.round(width) : '')
}
export function diagramAlignment(raw, align) {
  return setFenceAttribute(raw,'align',alignments.includes(align) ? align : '')
}
// The alignment a picture or diagram carries, and its source without it,
// for moving into or out of a row, which carries one alignment for all.
export function itemAlignment(raw) {
  return raw.startsWith('![') ? imageParts(raw)?.align : diagramParts(raw.split('\n')[0]).align
}
export function plainItem(raw) {
  return raw.startsWith('![') ? plainImage(raw) : diagramAlignment(raw,'')
}
export function alignedItem(raw, align) {
  return raw.startsWith('![') ? imageAlignment(raw,align,'') : diagramAlignment(raw,align)
}

function fenceEnd(lines, i) {
  const fence = lines[i].match(/^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/)
  if (!fence) return -1
  const closing = new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}\\s*$')
  let j = i + 1
  while (j < lines.length && !closing.test(lines[j])) j++
  return j < lines.length ? j + 1 : -1
}

// Items are pictures (one per line) and closed Mermaid fences. Anything else
// inside the markers leaves them as ordinary lines.
function scanRow(lines, offsets, i) {
  const opening = lines[i].match(rowStart)
  if (!opening) return null
  const items = []
  for (let j = i + 1; j < lines.length;) {
    const line = lines[j]
    if (rowEnd.test(line)) return items.length ? {end: j + 1, align: opening[1], items} : null
    if (!line.trim()) { j++; continue }
    const from = offsets[j]
    const image = line.startsWith('![') && imageParts(line)
    if (image) {
      items.push({kind: 'image', from, to: from + line.length, ...image})
      j++
      continue
    }
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})\s*mermaid(?:\s[^`]*)?$/i)
    const end = fence ? fenceEnd(lines, j) : -1
    if (end < 0) return null
    items.push({kind: 'mermaid', from, to: offsets[end-1] + lines[end-1].length, width: diagramParts(line).width,
      lang: 'mermaid', closed: true, body: lines.slice(j+1, end-1).join('\n')})
    j = end
  }
  return null
}

export function imageWidth(raw, width) {
  const alt = imageParts(raw).alt
  return '![' + alt + (width ? '|' + Math.round(width) : '') + raw.slice(raw.indexOf(']'))
}

function frontmatter(lines, tags) {
  if (lines[0].trim() !== '---') return 0
  const end = lines.findIndex((s, i) => i > 0 && ['---','...'].includes(s.trim()))
  if (end < 1 || end >= 512) return 0
  let list = false
  for (let i = 1; i < end; i++) {
    const field = lines[i].match(/^tags?\s*:\s*(.*)$/i)
    const item = lines[i].match(/^\s*-\s+(.+)$/)
    if (field) list = true
    else if (!item) list = false
    if (list) {
      const value = field ? field[1].replace(/^\[|\]$/g, '') : item[1]
      value.split(',').forEach(s => {
        const tag = s.trim().replace(/^["'#]+|["']+$/g, '').toLowerCase()
        if (tag) tags.add(tag)
      })
    }
  }
  return end + 1
}

export function inlineTags(line, offset = 0, tags) {
  const ranges = []
  if (!line.includes('#')) return ranges
  const plain = line.replace(/`[^`]*`|\]\([^)]*\)|<!--.*?-->/g, m => ' '.repeat(m.length))
  for (const match of plain.matchAll(tagPattern)) {
    if (/^\p{Nd}+$/u.test(match[2])) continue
    const tag = match[2].toLowerCase()
    tags?.add(tag)
    const from = offset + match.index + match[1].length
    ranges.push({tag, from, to: from + match[2].length + 1})
  }
  return ranges
}

// Number only real headings. A skipped level starts at one, so an H3
// immediately below the first H1 reads 1.1.1 instead of 1.0.1.
const numbersByOutline = new WeakMap()
export function headingNumbers(headings) {
  if (numbersByOutline.has(headings)) return numbersByOutline.get(headings)
  const result = new Map(), counters = []
  for (const {level,position} of headings) {
    if (level > 3) continue
    counters.length = level
    for (let i=0;i<level-1;i++) counters[i] ||= 1
    counters[level-1] = (counters[level-1] || 0)+1
    result.set(position,counters.join('.'))
  }
  numbersByOutline.set(headings,result)
  return result
}

export function scanDocument(text) {
  const lines = text.split('\n')
  const blocks = [], headings = [], tags = new Set(), offsets = []
  let offset = 0
  for (const line of lines) {
    offsets.push(offset)
    offset += line.length + 1
  }
  const push = (kind, start, end, data = {}) => {
    const from = offsets[start], to = offsets[end-1] + lines[end-1].length
    blocks.push({kind, start, end, from, to, ...data})
  }
  let i = frontmatter(lines, tags)
  if (i) push('frontmatter', 0, i)
  let callout = null
  while (i < lines.length) {
    const line = lines[i]
    if (!/^>\s?/.test(line)) callout = null
    const row = line.startsWith('<!-- paperkite-row') && scanRow(lines, offsets, i)
    if (row) {
      push('row', i, row.end, {align: row.align, items: row.items})
      i = row.end
      continue
    }
    const fence = line.match(/^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)/)
    const math = /^\s*\$\$\s*$/.test(line)
    if (fence || math) {
      const closing = math ? /^\s*\$\$\s*$/ : new RegExp('^ {0,3}' + fence[1][0] + '{' + fence[1].length + ',}\\s*$')
      let j = i + 1
      while (j < lines.length && !closing.test(lines[j])) j++
      const closed = j < lines.length
      const lang = math ? 'math' : fence[2].toLowerCase()
      const special = closed && ['math', 'latex', 'mermaid', 'katex'].includes(lang)
      push(special ? (lang === 'mermaid' ? 'mermaid' : 'math') : 'code', i, j + Number(closed),
        {lang, closed, body: lines.slice(i+1, j).join('\n'), ...(lang === 'mermaid' && closed && diagramParts(line))})
      i = j + Number(closed)
      continue
    }
    const singleMath = line.match(/^\s*\$\$(.+?)\$\$\s*$/)
    if (singleMath) {
      push('math', i, i+1, {body: singleMath[1]})
      i++
      continue
    }
    const image = line.startsWith('![') && imageParts(line)
    if (image) {
      push('image', i, i+1, image)
      i++
      continue
    }
    const table = parseTable(lines, i)
    if (table) {
      for (let row = i; row < table.end; row++) inlineTags(lines[row],offsets[row],tags)
      push('table', i, table.end, {data: table.data, align: table.data.place})
      i = table.end
      continue
    }
    if (/^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/.test(line)) {
      push('rule', i, i+1)
      i++
      continue
    }
    const title = line.match(headingPattern)
    const setext = !title && line.trim() && /^(?:=+|-+)\s*$/.test(lines[i+1] || '') && !listPattern.test(line)
    const item = line.match(listPattern)
    const quote = line.match(/^>\s?(?:\[!([\w-]+)\][+-]?\s*)?/)
    let contentStart = 0, style = '', extra = {}
    if (title || setext) {
      const level = title ? title[1].length : (lines[i+1][0] === '=' ? 1 : 2)
      contentStart = title?.[0].length || 0
      style = 'h' + level
      const name = plainHighlights(line.slice(contentStart).replace(alignmentPattern,'')).replace(/\s+#+\s*$/, '').replace(/[*`~]/g, '').trim()
      if (name) headings.push({level, name, position: offsets[i], line: i+1})
    } else if (quote) {
      if (quote[1]) callout = quote[1].toLowerCase()
      contentStart = quote[0].length
      style = callout ? 'callout' : 'quote'
      extra = {type: callout, first: !!quote[1] || !/^>/.test(lines[i-1] || ''),
        last: !/^>/.test(lines[i+1] || '') || /^>\s?\[!/.test(lines[i+1])}
    } else if (item) {
      style = item[4] != null ? 'task' : /^\d/.test(item[2]) ? 'number' : 'bullet'
      contentStart = item[0].length
      extra = {indent: item[1].length, checked: !!item[4]?.trim(), label: item[2]}
    } else if (!line) style = 'blank'
    const alignment = line.slice(contentStart).match(alignmentPattern)
    if (alignment) {
      extra.align = alignment[1]
      extra.alignStart = contentStart
      contentStart += alignment[0].length
      if (!style && contentStart === line.length) style = 'blank'
    }
    const tagRanges = inlineTags(line,offsets[i],tags)
    push('line', i, i+1, {style, contentStart, tagRanges, ...extra})
    i++
    if (setext) {
      push('setext', i, i+1)
      i++
    }
  }
  return {blocks, lines, offsets, headings, tags: [...tags]}
}

// Delete only the gaps between blocks so selections map through the edit and
// whitespace inside fences, math, diagrams and front matter stays untouched.
export function extraBlankLines({blocks,lines}) {
  const blank = block => block?.kind === 'line' && !lines[block.start].trim()
  const indented = line => /^(?: {4}| {0,3}\t)/.test(line)
  const changes = []
  for (let i=0;i<blocks.length;) {
    const first = blocks[i++]
    if (!blank(first)) continue
    while (blank(blocks[i])) i++
    const next = blocks[i]
    let from = first.from
    let to = next?.from ?? blocks[i-1].to
    if (!next) from = Math.max(0,from-1)
    else if (from) {
      // Preserve indented code and keep one separator between paragraphs.
      if (indented(lines[first.start-1]) && indented(lines[next.start])) continue
      to--
    }
    if (to > from) changes.push({from,to})
  }
  return changes
}

export function noteLookup(files) {
  const paths = new Map(), names = new Map()
  for (const file of files) {
    const path = file.toLowerCase(), name = path.split('/').pop()
    if (!paths.has(path)) paths.set(path,file)
    if (!names.has(name)) names.set(name,file)
  }
  return {paths,names}
}

export function relativeNote(note, url, files) {
  let dest
  try { dest = decodeURIComponent(url.split('#')[0]) } catch { return null }
  if (!dest) return note
  if (/^[a-z][\w+.-]*:|^\/\//i.test(dest)) return null
  const parts = dest.startsWith('/') ? [] : note.split('/').slice(0, -1)
  for (const part of dest.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else parts.push(part)
  }
  const {paths,names} = Array.isArray(files) ? noteLookup(files) : files
  const match = (map, key) => {
    const s = key.toLowerCase()
    return map.get(s) || map.get(s+'.md') || map.get(s+'.markdown') || map.get(s+'.mdown')
  }
  return match(paths,parts.join('/')) || match(paths,dest) ||
    (!dest.includes('/') && match(names,dest)) || null
}

// Binary search also handles multi-line markdown blocks.
export function blockAt(blocks, line) {
  let low = 0, high = blocks.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (blocks[mid].end <= line) low = mid+1
    else high = mid
  }
  return low
}

// Fast path for ordinary single-line typing. Structural edits fall back to scanning
// the full document, which keeps tables, quotes, fences and setext headings coherent.
export function changeLine(previous, line, text) {
  const index = blockAt(previous.blocks,line)
  const old = previous.blocks[index]
  if (!old || old.kind !== 'line' || old.tagRanges.length || old.type !== undefined) return null
  if (previous.blocks[index+1]?.kind === 'setext' || text.includes('|') || text.includes('paperkite-row') ||
      /^(?:\s*[-=]+\s*|>\s?.*)$/.test(text) || /^(?:-+|=+)\s*$/.test(previous.lines[line+1] || '')) return null
  const part = scanDocument(text)
  const fresh = part.blocks[0]
  if (fresh.kind !== 'line' || fresh.tagRanges.length) return null
  const delta = text.length - previous.lines[line].length
  const lines = previous.lines.slice()
  lines[line] = text
  const offsets = previous.offsets.slice()
  const blocks = previous.blocks.slice()
  blocks[index] = {...fresh,start:line,end:line+1,from:old.from,to:old.to+delta}
  if (delta) {
    for (let i=line+1; i<offsets.length; i++) offsets[i] += delta
    for (let i=index+1; i<blocks.length; i++) {
      const b = blocks[i]
      const next = {...b, from:b.from+delta, to:b.to+delta, inline:null}
      if (b.tagRanges?.length) {
        next.tagRanges = b.tagRanges.map(t => ({...t,from:t.from+delta,to:t.to+delta}))
      }
      blocks[i] = next
    }
  }
  const headings = previous.headings.filter(h => h.line !== line+1).map(h =>
    h.line > line+1 && delta ? {...h, position:h.position+delta} : h)
  if (part.headings.length) {
    const at = headings.findIndex(h => h.line>line+1)
    headings.splice(at < 0 ? headings.length : at,0,{...part.headings[0],line:line+1,position:old.from})
  }
  return {lines,offsets,blocks,headings,tags:previous.tags,edited:index}
}

// Paths in the tree are vault-relative. Markdown destinations are note-relative.
export function relativeURL(note, target) {
  const base = note.split('/').slice(0,-1), path = target.split('/')
  while (base.length && base[0] === path[0]) {base.shift(); path.shift()}
  const encode = s => encodeURIComponent(s).replaceAll('(','%28').replaceAll(')','%29')
  return '../'.repeat(base.length) + path.map(encode).join('/')
}

export function noteLink(note, target) {
  const label = target.split('/').pop().replace(/\.(md|markdown|mdown)$/i,'').replace(/[\[\]]/g,'\\$&')
  return '[' + label + '](' + relativeURL(note,target) + ')'
}

// A relative link that climbs above the vault root names a file outside it. Keep
// the climb as leading '..' parts so the link can be rebased like any other.
export function escapingTarget(note, url) {
  let dest
  try { dest = decodeURIComponent(url) } catch { return null }
  if (!dest || /^\/|^[a-z][\w+.-]*:|\\/i.test(dest) || !/\.[\w-]+$/.test(dest)) return null
  const parts = note.split('/').slice(0,-1), up = []
  for (const part of dest.split('/')) {
    if (!part || part === '.') continue
    if (part !== '..') parts.push(part)
    else if (parts.length) parts.pop()
    else up.push('..')
  }
  return up.length ? [...up,...parts].join('/') : null
}

// What a link in a note leads to: {kind, path}. Kinds are web, here (the same note), note (in the
// vault), outside (an absolute path) and missing. Only the vault's own files can be checked.
export function linkTarget(note, url, files, root='') {
  if (/^[a-z][\w+.-]+:/i.test(url) && !/^file:/i.test(url)) return {kind:'web',path:url}
  const absolute = path => /^(?:\/|[A-Za-z]:\/)/.test(path)
  const outside = absolute(note)
  let dest
  try { dest = decodeURIComponent(url.split('#')[0]) } catch { return {kind:'missing',path:url} }
  if (!dest) return {kind:'here',path:note}
  if (!outside) {
    const path = relativeNote(note,url,files)
    if (path) return {kind:path === note ? 'here' : 'note',path}
  }
  root = root.replace(/\\/g,'/').replace(/\/$/,'')
  if (!outside && !root) return {kind:'missing',path:dest}
  const file = /^file:/i.test(dest)
  if (file) dest = dest.replace(/^file:(?:\/\/(?:localhost)?(?=\/))?/i,'').replace(/^\/(?=[A-Za-z]:\/)/,'')
  if (absolute(dest) ? !outside && !file : dest.includes('\\')) return {kind:'missing',path:dest}
  const parts = []
  const start = absolute(dest) ? dest : (outside ? note : root+'/'+note).split('/').slice(0,-1).join('/')+'/'+dest
  for (const part of start.split('/')) {
    if (part === '..') parts.pop()
    else if (part && part !== '.') parts.push(part)
  }
  const path = (start.startsWith('/') ? '/' : '')+parts.join('/')
  if (root && path.startsWith(root+'/')) {
    const inside = relativeNote('',path.slice(root.length+1).split('/').map(encodeURIComponent).join('/'),files)
    return inside ? {kind:inside === note ? 'here' : 'note',path:inside} : {kind:'missing',path:path.slice(root.length+1)}
  }
  return {kind:path === note ? 'here' : 'outside',path}
}

// The shortest wiki name that leads from one vault note to another, or null if none does.
export function wikiName(note, target, files) {
  const short = target.replace(/\.(md|markdown|mdown)$/i,'')
  return [short.split('/').pop(),short,target].find(name =>
    !/[\[\]|#%\n]/.test(name) && relativeNote(note,name,files) === target) || null
}

// moved maps the old names of files that move in the same step to their new ones.
export function rebaseLink(raw, image, oldPath, newPath, files, keepSource=false, moved=null) {
  const bracketed = raw.startsWith('<') && raw.endsWith('>')
  const url = bracketed ? raw.slice(1,-1) : raw
  const path = url.split('#')[0]
  if (!path || /^\/|^[a-z][\w+.-]*:|[?\\]/i.test(path)) return raw
  let target
  if (image) {
    let decoded
    try { decoded = decodeURIComponent(path) } catch { return raw }
    if (/^\/|[:\\]/.test(decoded)) return raw
    const parts = oldPath.split('/').slice(0,-1)
    for (const part of decoded.split('/')) {
      if (part === '..') {
        if (!parts.length) return raw
        parts.pop()
      } else if (part !== '.' && part) parts.push(part)
    }
    target = parts.join('/')
    if (!/\.(png|jpe?g|webp|bmp|gif)$/i.test(target)) return raw
  } else target = relativeNote(oldPath,path,files) || escapingTarget(oldPath,path)
  if (!target || (target === oldPath && !keepSource)) return raw
  const destination = moved?.get(target) || target
  if (destination !== target && relativeURL(oldPath,target) === relativeURL(newPath,destination)) return raw
  const next = relativeURL(newPath,destination) + url.slice(path.length)
  return bracketed ? '<' + next + '>' : next
}

// Preserve the original spelling and length of the delimiters. A single-line
// equation needs the multiline form when its body is cleared or gains a newline.
export function blockSource(raw, body) {
  if (!raw.includes('\n')) {
    const start = raw.indexOf('$$') + 2
    if (body && !body.includes('\n')) return raw.slice(0,start) + body + raw.slice(raw.lastIndexOf('$$'))
    return '$$\n' + body + '\n$$'
  }
  let first = raw.slice(0,raw.indexOf('\n'))
  let last = raw.slice(raw.lastIndexOf('\n')+1)
  const fence = first.match(/^ {0,3}(`{3,}|~{3,})/)?.[1]
  if (fence) {
    // A pasted code sample may itself contain a closing fence.
    const closing = new RegExp('^ {0,3}(' + fence[0] + '{' + fence.length + ',})[ \\t]*$','gm')
    let length = fence.length
    for (const match of body.matchAll(closing)) length = Math.max(length,match[1].length+1)
    if (length !== fence.length) {
      first = first.replace(fence,fence[0].repeat(length))
      last = last.replace(/`{3,}|~{3,}/,fence[0].repeat(length))
    }
  } else if (/^\s*\$\$\s*$/m.test(body)) {
    return blockSource(FENCE + 'math\n\n' + FENCE,body)
  }
  return first + '\n' + body + '\n' + last
}
