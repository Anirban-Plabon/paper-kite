export const pageMarker = '<!-- paperkite-page-break -->'

// A break occupies its own Markdown line, even when splitting a paragraph.
export function pageBreakEdit(line,pos,emptyOnly) {
  if (emptyOnly && line.text.length) return null
  const prefix = pos === line.from ? '' : '\n'
  const insert = prefix+pageMarker+'\n'
  // Reuse an existing newline at the end of the line so the next paragraph starts at the margin.
  const to = pos === line.from+line.text.length && line.hasNext ? pos+1 : pos
  return {changes:{from:pos,to,insert},selection:{anchor:pos+insert.length}}
}

// Dimensions in millimetres. Round inward to whole CSS pixels so the same
// sheet fits the browser print compositor and Qt's point-based PDF writer.
export const paperSizes = {
  a4:[210,297], letter:[215.9,279.4], a5:[148,210], legal:[215.9,355.6],
}
export function pageGeometry({paperSize,pageMargin}) {
  const [mmWidth,mmHeight] = paperSizes[paperSize] || paperSizes.a4
  const pixels = mm => Math.floor(mm*96/25.4)
  const width = pixels(mmWidth), height = pixels(mmHeight), margin = pixels(pageMargin)
  const gap = 22
  return {mmWidth,mmHeight,width,height,margin,gap,
    bodyWidth:width-2*margin,bodyHeight:height-2*margin,stride:height+gap}
}

// Live sheet backgrounds share each measured boundary. Round the absolute
// positions before subtracting so fractional errors don't accumulate.
export function sheetHeights(tops,{stride,gap}) {
  let top = 0
  return tops.map((_,i) => {
    const next = tops[i+1] > top+gap ? Math.round(tops[i+1]*64)/64 : top+stride
    const height = next-top-gap
    top = next
    return height
  })
}

// A unit is a measured block, a table row, or a visual line in a paragraph
// longer than a sheet. The result drives both editor spacers and print sheets.
export function paginate(units,{bodyHeight,stride}) {
  let page = 0, y = 0
  const breaks = []
  const pages = [[]]
  for (let i=0;i<units.length;i++) {
    const item = units[i]
    const next = units[i+1]
    // The marker is a zero-height editor line. Open the next sheet at
    // the following source position, without printing the marker itself.
    const forced = i && units[i-1].marker
    // Keep the heading with a short listing, and the listing with its
    // closing fence. A longer listing may still break between code lines.
    let needed = item.height
    if (item.keep && next && item.height+next.height <= bodyHeight) needed += next.height
    const start = item.codeStart ? i : item.keep && next?.codeStart ? i+1 : -1
    if (start >= 0) {
      let listing = units[start].height
      for (let j=start+1;j<units.length && units[j].code && !units[j].codeStart;j++) {
        listing += units[j].height
        if (listing > bodyHeight) break
      }
      const together = listing + (start === i ? 0 : item.height)
      if (together <= bodyHeight) needed = together
    }
    if (forced || (y && y+needed > bodyHeight+.01)) {
      breaks.push({from:item.from,row:item.row,inline:item.inline,height:stride-y})
      page++
      pages.push([])
      y = 0
    }
    if (item.marker) continue
    pages[page].push({...item,y})
    y += item.height
  }
  return {breaks,pages}
}
