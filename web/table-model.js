// Table data stays in GFM. Only explicit size overrides need a metadata comment.
export const TABLE_META = /^<!--\s*paperkite-table\s+(\{.*\})\s*-->$/
export const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n))

export function splitCells(raw) {
  let text = raw.trim()
  if (text.startsWith('|')) text = text.slice(1)
  const cells = []
  let cell = ''
  for (let i = 0; i < text.length; i++) {
    const char = text[i]
    if (char === '\\' && (text[i+1] === '|' || text[i+1] === '\\')) {
      cell += text[++i]
    } else if (char === '|') {
      cells.push(cell.trim())
      cell = ''
    } else cell += char
  }
  if (cell || !text.endsWith('|')) cells.push(cell.trim())
  return cells
}

// Document selections use offsets in the original pipe table (including
// escaped pipes, optional outer delimiters and the alignment separator).
export function cellRanges(raw, columns) {
  let offset = 0
  const rows = []
  for (const [index,line] of raw.split('\n').entries()) {
    const start = offset
    offset += line.length+1
    if (index === 1 || TABLE_META.test(line)) continue
    const boundaries = [start]
    for (let i = 0; i<line.length; i++) {
      if (line[i] === '\\') { i++; continue }
      if (line[i] !== '|') continue
      if (boundaries.length === 1 && !line.slice(0,i).trim()) continue
      if (boundaries.length < columns) boundaries.push(start+i+1)
    }
    rows.push(Array.from({length:columns},(_,i) => ({
      from:boundaries[i] ?? offset-1, to:boundaries[i+1] ?? offset-1,
    })))
  }
  return rows
}

function escapeCell(value) {
  return value.replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>')
}

export function tableSeparator(line) {
  if (!line.includes('|')) return null
  const cells = splitCells(line)
  if (!cells.length || !cells.every(c => /^:?-+:?$/.test(c))) return null
  return cells.map(c => c.endsWith(':') ? (c.startsWith(':') ? 'center' : 'right')
                                         : (c.startsWith(':') ? 'left' : ''))
}

function sizes(count, values, min) {
  return Array.from({length: count}, (_, i) =>
    Number.isFinite(values?.[i]) && values[i] > 0 ? clamp(Math.round(values[i]), min, 2400) : 0)
}

export function parseTable(lines, start) {
  if (!lines[start]?.includes('|') || !lines[start + 1]) return null
  const align = tableSeparator(lines[start+1])
  if (!align) return null
  const header = splitCells(lines[start])
  if (header.length !== align.length) return null
  const rows = [header]
  let end = start + 2
  while (end < lines.length && lines[end].includes('|') && !/^\s*(#|>|```|~~~)/.test(lines[end])) {
    const row = splitCells(lines[end])
    if (row.length > align.length) break
    while (row.length < align.length) row.push('')
    rows.push(row)
    end++
  }
  let meta
  const match = lines[end]?.match(TABLE_META)
  if (match) {
    try {
      meta = JSON.parse(match[1])
      end++
    } catch { /* Leave malformed comments as ordinary text. */ }
  }
  const data = {rows, align, widths: sizes(align.length, meta?.widths, 72),
    heights: sizes(rows.length, meta?.heights, 32)}
  if (places.includes(meta?.place)) data.place = meta.place
  return {end, data}
}

// Where the whole table sits in the text column, apart from cell alignment.
const places = ['left','center','right','justify']
function metadata({widths, heights, place}) {
  if (!widths.some(Boolean) && !heights.some(Boolean) && !place) return ''
  return '<!-- paperkite-table ' + JSON.stringify(place ? {widths, heights, place} : {widths, heights}) + ' -->'
}

export function serializeTable({rows, align, widths, heights, place}) {
  const render = cells => '| ' + cells.map(escapeCell).join(' | ') + ' |'
  const lines = rows.map(render)
  lines.splice(1, 0, render(align.map(a =>
    ({left: ':---', center: ':---:', right: '---:'})[a] || '---')))
  const meta = metadata({widths, heights, place})
  if (meta) lines.push(meta)
  return lines.join('\n')
}

// Change only the metadata comment so a hand-written table keeps its spelling.
export function placeTable(raw, data, place) {
  const lines = raw.split('\n')
  if (TABLE_META.test(lines[lines.length-1])) lines.pop()
  const meta = metadata({...data, place: places.includes(place) ? place : undefined})
  if (meta) lines.push(meta)
  return lines.join('\n')
}

// Apply a row or column operation to cell contents, alignment and sizes together.
export function changeAxis(data, axis, index, operation, destination) {
  const {rows, align, widths, heights} = data
  const column = axis === 'column'
  const length = column ? widths.length : heights.length
  if (operation === 'delete' && length === 1) return false
  if (operation === 'move' && (destination < 0 || destination >= length || destination === index)) {
    return false
  }
  const change = (array, fresh) => {
    if (operation === 'add') array.splice(index, 0, fresh)
    if (operation === 'delete') array.splice(index, 1)
    if (operation === 'move') array.splice(destination, 0, array.splice(index, 1)[0])
  }
  if (column) {
    change(widths, 0)
    change(align, '')
    rows.forEach(row => change(row, ''))
  } else {
    change(heights, 0)
    change(rows, Array(widths.length).fill(''))
  }
  return true
}

export function rectangle(a, b) {
  return {top: Math.min(a.row, b.row), left: Math.min(a.col, b.col),
    bottom: Math.max(a.row, b.row), right: Math.max(a.col, b.col)}
}

export function selectedText(data, bounds) {
  return data.rows.slice(bounds.top, bounds.bottom + 1)
    .map(row => row.slice(bounds.left, bounds.right + 1).join('\t')).join('\n')
}

export function pasteCells(data, start, text) {
  const input = Array.isArray(text) ? text :
    text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(s => s.split('\t'))
  const cols = Math.max(...input.map(r => r.length))
  const bottom = start.row + input.length - 1
  const right = start.col + cols - 1
  if ((bottom+1) * (right+1) > 20000) throw Error('Select a smaller range to paste.')
  while (data.rows.length <= bottom) changeAxis(data, 'row', data.rows.length, 'add')
  while (data.widths.length <= right) changeAxis(data, 'column', data.widths.length, 'add')
  input.forEach((row, r) => row.forEach((cell, c) => {
    data.rows[start.row + r][start.col + c] = cell
  }))
  return {row: bottom, col: right}
}

// Clipboard fragments get their own header and separator. Keep the selected
// columns' alignment, but let a new table fit its destination pane.
export function tableFragment(data,{top,bottom,left,right}) {
  const rows = data.rows.slice(top,bottom+1).map(row => row.slice(left,right+1))
  return serializeTable({rows,align:data.align.slice(left,right+1),widths:[],heights:[]})
}

// A document selection is linear. Only copy the cells painted as selected,
// leaving blank corners where that selection crosses a row boundary.
export function selectedMarkdown(text,blocks,from,to) {
  let result = '', cursor = from
  for (const block of blocks) {
    if (block.from >= to) break
    if (block.kind !== 'table' || block.to <= from || (from <= block.from && to >= block.to)) continue
    const {rows,align} = block.data
    const ranges = cellRanges(text.slice(block.from,block.to),align.length)
    const cells = []
    let left = align.length, right = -1
    ranges.forEach((row,r) => {
      const values = Array(align.length).fill('')
      let selected = false
      row.forEach((range,c) => {
        if (from >= block.from+range.to || to <= block.from+range.from) return
        selected = true
        left = Math.min(left,c)
        right = Math.max(right,c)
        values[c] = rows[r][c]
      })
      if (selected) cells.push(values)
    })
    if (!cells.length) continue
    result += text.slice(cursor,block.from)
    result += tableFragment({rows:cells,align},{top:0,bottom:cells.length-1,left,right})
    cursor = block.to
  }
  return result + text.slice(cursor,to)
}
