import {StateField,StateEffect} from '@codemirror/state'
import {Decoration,EditorView,ViewPlugin,WidgetType} from '@codemirror/view'
import {renderDocument} from './document.js'
import {pageGeometry,paginate,sheetHeights} from './paper-model.js'
import {context,refreshPreview} from './live.js'
import {showPage} from './zoom.js'
import {div,el,showError} from './ui.js'

const px = n => n+'px'
function dimensions(node,paper) {
  for (const [key,value] of Object.entries(paper)) node.style.setProperty('--paper-'+key,px(value))
}

// Find soft wraps in the actual font/width of the page. Preserve the text
// positions as well as pixel heights because printers can use different
// font metrics. Re-wrapping a long paragraph at print time could lose words.
function wrappedLines(item,height) {
  const range = document.createRange()
  const style = getComputedStyle(item.node)
  const leading = parseFloat(style.lineHeight)
  const padding = parseFloat(style.paddingTop)+parseFloat(style.borderTopWidth)
  const footer = parseFloat(style.paddingBottom)+parseFloat(style.borderBottomWidth)
  if (height-padding-footer < leading*1.5) return null
  const lines = [{from:item.from}]
  let baseline = null
  for (const {leaf,offset} of item.runs) {
    const length = leaf.length
    const y = i => {
      range.setStart(leaf,i)
      range.setEnd(leaf,i+1)
      return range.getBoundingClientRect().bottom
    }
    let start = 0
    while (start < length) {
      const bottom = y(start)
      if (baseline == null) baseline = bottom
      if (bottom > baseline+leading*.55) {
        lines.push({from:offset+start,leaf,start})
        baseline = bottom
      }
      let lo = start+1, hi = length
      while (lo < hi) {
        const mid = (lo+hi)>>1
        if (y(mid)>bottom+leading*.55) hi = mid
        else lo = mid+1
      }
      start = lo
    }
  }
  // Accumulate actual line-box heights instead of rounding each wrap to
  // whole pixels. This avoids drift on long notes and non-integral leading.
  if (lines.length < 2) return null
  const step = (height-padding-footer)/lines.length
  return lines.map(({from,leaf,start},i) => {
    const top = i ? padding+i*step : 0
    const bottom = i === lines.length-1 ? height : padding+(i+1)*step
    // Store immutable endpoints. Live DOM ranges collapse when the temporary
    // measuring surface is detached from the document.
    const part = {leaf,start,next:lines[i+1]}
    return {item,from,part,inline:i>0,top,height:bottom-top}
  })
}

function sliceLines(source,wraps) {
  const node = source.cloneNode(false)
  node.classList.add('print-wrapped')
  for (const {part:{leaf,start,next}} of wraps) {
    if (node.hasChildNodes()) node.append(el('br'))
    const part = document.createRange()
    part.selectNodeContents(source)
    if (leaf) part.setStart(leaf,start)
    if (next) part.setEnd(next.leaf,next.start)
    let slice = part.cloneContents()
    // cloneContents omits styles common to both ends of the range.
    let parent = part.commonAncestorContainer
    if (parent.nodeType === Node.TEXT_NODE) parent = parent.parentNode
    while (parent && parent !== source) {
      const wrapper = parent.cloneNode(false)
      wrapper.append(slice)
      slice = wrapper
      parent = parent.parentNode
    }
    node.append(slice)
  }
  return node
}

// A large cell can be taller than an entire page. Split only its rendered
// lines, keeping the original textarea, selection and Markdown as one cell.
function splitCell(node,limit,firstLimit) {
  const height = node.getBoundingClientRect().height
  if (height <= firstLimit) return [node.cloneNode(true)]
  const runs = []
  const walker = document.createTreeWalker(node,NodeFilter.SHOW_TEXT)
  let offset = 0
  for (let leaf=walker.nextNode();leaf;leaf=walker.nextNode()) {
    if (leaf.parentElement.closest('.katex')) continue
    runs.push({leaf,offset})
    offset += leaf.length
  }
  const wraps = wrappedLines({node,runs,from:0},height)
  if (!wraps) return [node.cloneNode(true)]
  const capacity = available => Math.max(1,Math.floor(available*wraps.length/height))
  const pieces = []
  for (let i=0;i<wraps.length;) {
    const perPage = capacity(i ? limit : firstLimit)
    const piece = sliceLines(node,wraps.slice(i,i+perPage))
    piece.dataset.offset = wraps[i].from
    piece.dataset.scroll = wraps[i].top
    pieces.push(piece)
    i += perPage
  }
  return pieces
}

function splitTable(item,paper) {
  const limit = paper.bodyHeight-32
  const rows = Array.from(item.node.querySelector('.grid').rows)
  for (const row of rows) {
    if (parseFloat(row.style.height)>limit) row.style.height = px(limit)
  }
  const splits = new Map()
  rows.forEach((row,index) => {
    if (row.getBoundingClientRect().height <= limit) return
    // Fill room left by the title and header on the first sheet.
    const top = row.getBoundingClientRect().top-item.node.parentNode.getBoundingClientRect().top
    const room = paper.bodyHeight-top-18
    const first = room >= 44 ? Math.min(limit-18,room) : limit-18
    const cells = Array.from(row.cells,cell => splitCell(cell.firstElementChild,limit-18,first))
    const count = Math.max(...cells.map(pieces => pieces.length))
    if (count < 2) return
    const parts = Array.from({length:count},(_,i) => {
      const part = el('tr')
      for (const [c,values] of cells.entries()) {
        const cell = row.cells[c].cloneNode(false)
        cell.append(values[i] || div('cell-preview'))
        part.append(cell)
      }
      return part
    })
    splits.set(index,parts)
  })
  for (const [index,parts] of splits) rows[index].replaceWith(...parts)
  // Retain only the continuation cells, never the entire measuring surface.
  for (const [index,parts] of splits) {
    splits.set(index,parts.map(tr => ({height:tr.getBoundingClientRect().height,
      cells:Array.from(tr.cells,cell => cell.firstElementChild.cloneNode(true))})))
  }
  return splits
}

function unitsFor(item,paper) {
  const rect = item.node.getBoundingClientRect()
  const {height} = rect
  if (item.runs?.length) item.wraps = wrappedLines(item,height)
  if (height <= paper.bodyHeight) return [{item,from:item.from,top:0,height,keep:item.keep,
    code:item.node.classList.contains('md-code'),codeStart:item.node.classList.contains('md-code-top')}]
  if (item.wraps) return item.wraps
  if (item.table) {
    const rows = Array.from(item.node.querySelectorAll('tr'),tr => tr.getBoundingClientRect())
    return rows.map((r,i) => {
      const top = i ? r.top-rect.top : 0
      const end = i === rows.length-1 ? height : r.bottom-rect.top
      return {item,from:item.from,row:i || undefined,rowCount:rows.length,top,height:end-top}
    })
  }
  return [{item,from:item.from,top:0,height}]
}

export async function layoutDocument(state,prefs,cache) {
  const paper = pageGeometry(prefs)
  const items = await renderDocument(state,cache)
  if (items[0]) items[0].first = true
  const content = div('cm-content paper-text')
  for (const {node} of items) content.append(node)
  const stage = div('note-surface paper-document paper-measure',content)
  dimensions(stage,paper)
  document.body.append(stage)
  try {
    // Layout once before fonts.ready so off-screen math and italic faces
    // have started loading. Never capture an image placeholder as a page.
    void content.offsetHeight
    await Promise.all(Array.from(content.querySelectorAll('img'),img => img.decode().catch(() => {})))
    await document.fonts.ready
    const splits = new Map()
    for (const item of items) {
      if (!item.table || item.node.offsetHeight < paper.bodyHeight) continue
      const pieces = splitTable(item,paper)
      if (pieces.size) splits.set(item.from,pieces)
    }
    const units = items.flatMap(item => item.pageBreak ? [{marker:true,from:item.from,height:0}] : unitsFor(item,paper))
    return {paper,splits,...paginate(units,paper)}
  } finally {stage.remove()}
}

function printedBlock(units) {
  const {item,part,row,inline} = units[0]
  const wraps = part ? units : item.wraps
  if (wraps) {
    const node = sliceLines(item.node,wraps)
    if (inline) {
      node.style.paddingTop = '0'
      node.style.textIndent = '0'
    }
    return node
  }
  if (item.table && units[0].rowCount) {
    const first = row || 0
    const table = item.node.querySelector('.grid')
    const portion = table.cloneNode(false)
    portion.append(table.querySelector('colgroup').cloneNode(true))
    for (let i=first;i<first+units.length;i++) portion.append(table.rows[i].cloneNode(true))
    const surface = div('grid-surface',portion)
    if (first) surface.style.paddingTop = '0'
    return div('md-table',div('grid-scroll',surface))
  }
  return item.node.cloneNode(true)
}

// Only the parts assigned to this sheet enter its DOM. The text and table
// rows remain selectable, with no clipped duplicate content on other sheets.
export function printSheets({paper,pages}) {
  const root = div('note-surface paper-document print-sheets')
  dimensions(root,paper)
  for (const units of pages) {
    const body = div('paper-text print-body')
    const page = div('print-sheet',body)
    root.append(page)
    for (let i=0;i<units.length;) {
      const {item,y} = units[i]
      const start = i++
      while (i < units.length && units[i].item === item) i++
      const node = printedBlock(units.slice(start,i))
      const fragment = div('print-fragment',node)
      fragment.style.top = px(y)
      if (item.first && node.classList.contains('cm-line')) node.style.paddingTop = '0'
      body.append(fragment)
    }
  }
  return root
}

class PageGap extends WidgetType {
  constructor(height,page) { super(); this.height = height; this.page = page }
  get estimatedHeight() { return this.height }
  eq(other) { return other.height === this.height && other.page === this.page }
  toDOM() {
    const gap = div('page-gap')
    gap.setAttribute('aria-hidden','true')
    gap.style.height = px(this.height)
    return gap
  }
}

const pageLayout = StateEffect.define()
const gaps = StateField.define({
  create:() => Decoration.none,
  update(value,tr) {
    for (const effect of tr.effects) {
      if (effect.is(pageLayout)) {
        // The page a gap opens lets the sheets follow the editor's height map.
        const widgets = effect.value.map((b,i) => ({...b,page:i+1})).filter(b => b.row == null).map(b =>
          Decoration.widget({widget:new PageGap(b.height,b.page),block:!b.inline,side:-1}).range(b.from))
        return Decoration.set(widgets,true)
      }
    }
    return value.map(tr.changes)
  },
  provide:field => EditorView.decorations.from(field),
})

class PageView {
  constructor(view) {
    this.view = view
    this.cache = new Map()
    this.version = 0
    const {prefs,refit} = view.state.facet(context)
    this.prefs = prefs
    this.refit = refit
    this.stack = div('paper-stack')
    this.stack.setAttribute('aria-hidden','true')
    view.scrollDOM.prepend(this.stack)
    this.resize = new ResizeObserver(() => {
      cancelAnimationFrame(this.resizeFrame)
      this.resizeFrame = requestAnimationFrame(() => {
        this.fit()
        this.refit(view)
      })
    })
    if (view.dom.parentElement) this.resize.observe(view.dom.parentElement)
    this.fit()
    this.measure()
  }

  fit() {
    const {dom} = this.view
    if (!dom.parentElement?.clientWidth) return
    const paper = pageGeometry(this.prefs)
    dimensions(dom,paper)
    const zoom = this.prefs.pageZoom
    const width = dom.parentElement.clientWidth/(paper.width+2*paper.gap+10)
    const available = dom.parentElement.clientHeight
    const height = available/(paper.height+2*paper.gap+10)
    const scale = typeof zoom === 'number' ? zoom :
      Math.max(.2,Math.min(1,width,zoom === 'sheet' ? height : 1))
    dom.style.setProperty('--page-scale',String(scale))
    // The zoom that shows one whole sheet, up to the largest one there is.
    this.whole = Math.min(300,Math.floor(100*Math.min(width,height)/scale))
    this.view.requestMeasure()
  }

  update(update) {
    if (update.docChanged && update.view.hasFocus && update.transactions.some(tr => tr.scrollIntoView)) {
      this.revealCaret = true
    }
    if (update.docChanged && this.signature !== '[]') this.signature = null
    if (update.docChanged || update.transactions.some(tr => tr.effects.some(e => e.is(refreshPreview)))) {
      const {doc} = update.state
      this.measure(update.docChanged && (doc.length > 32000 || doc.lines > 400))
    }
    if (update.viewportChanged || update.docChanged || update.focusChanged) this.showRows()
    if (update.heightChanged || update.viewportChanged || update.geometryChanged ||
        update.startState.field(gaps,false) !== update.state.field(gaps)) this.placeSheets()
  }

  // CodeMirror estimates offscreen heights. Use each page start to position
  // both sides of the gutter so an estimate changing cannot overlap sheets.
  // The printed pages and the amount of content per page stay fixed.
  placeSheets() {
    const {view,stack} = this
    const sheets = stack.children
    if (!sheets.length) return
    const paper = pageGeometry(this.prefs)
    const tops = new Array(sheets.length).fill(null)
    tops[0] = 0
    view.state.field(gaps).between(0,view.state.doc.length,(from,to,deco) => {
      const {widget,block} = deco.spec
      if (!block || !(widget.page < sheets.length)) return
      const line = view.lineBlockAt(from)
      // After an edit CodeMirror can retain an equivalent gap in its height
      // map even though the new layout created a fresh widget.
      const part = (Array.isArray(line.type) ? line.type : [line]).find(
        b => b.widget instanceof PageGap && widget.eq(b.widget))
      // CodeMirror reports scaled viewport pixels. The stack inherits zoom.
      if (part) tops[widget.page] = part.bottom / view.scaleY
    })
    let total = paper.gap
    sheetHeights(tops,paper).forEach((height,i) => {
      const value = height === paper.height ? '' : px(height)
      if (sheets[i].style.height !== value) sheets[i].style.height = value
      total += height+paper.gap
    })
    view.dom.style.setProperty('--paper-total',px(total))
  }

  measure(defer=false) {
    const version = ++this.version
    clearTimeout(this.timer)
    cancelAnimationFrame(this.frame)
    const render = async () => {
      if (!this.view.dom.isConnected) return
      this.resize.observe(this.view.dom.parentElement)
      this.fit()
      this.refit(this.view)
      try {
        const {breaks,pages,splits} = await layoutDocument(this.view.state,this.prefs,this.cache)
        if (version !== this.version || !this.view.dom.isConnected) return
        const {view,stack} = this
        this.rowGaps = breaks.filter(b => b.row != null)
        this.splits = splits
        const count = pages.length
        if (stack.childElementCount !== count) {
          stack.replaceChildren()
          for (let i=0;i<count;i++) stack.append(div('paper-sheet',div('sheet-number',String(i+1))))
        }
        this.placeSheets()
        view.dom.dataset.pages = count
        const signature = JSON.stringify(breaks)
        if (this.signature !== signature) {
          this.signature = signature
          view.dispatch({effects:pageLayout.of(breaks),scrollIntoView:!!this.revealCaret && view.hasFocus})
        }
        this.revealCaret = false
        this.showRows()
        view.requestMeasure()
      } catch (error) {
        if (version === this.version) showError(error)
      }
    }
    // Keep mapped gaps during a typing burst in a long document. Export
    // always lays out its own current snapshot without waiting for this timer.
    const schedule = () => {this.frame = requestAnimationFrame(render)}
    if (defer) this.timer = setTimeout(schedule,120)
    else schedule()
  }

  showRows() {
    cancelAnimationFrame(this.rowsFrame)
    this.rowsFrame = requestAnimationFrame(() => {
      for (const table of this.view.contentDOM.querySelectorAll('.md-table')) {
        const grid = table.grid
        if (!grid) continue
        const from = grid.from
        grid.setPageGaps(this.rowGaps?.filter(b => b.from === from) || [],this.splits?.get(from),
          pageGeometry(this.prefs).bodyHeight-32)
      }
    })
  }

  destroy() {
    this.version++
    clearTimeout(this.timer)
    cancelAnimationFrame(this.frame)
    cancelAnimationFrame(this.rowsFrame)
    this.resize.disconnect()
    cancelAnimationFrame(this.resizeFrame)
    this.stack.remove()
    for (const table of this.view.contentDOM.querySelectorAll('.md-table')) table.grid?.setPageGaps([])
    for (const key of ['--page-scale','--paper-total']) this.view.dom.style.removeProperty(key)
    delete this.view.dom.dataset.pages
    requestAnimationFrame(() => this.refit(this.view))
  }
}

const sheets = ViewPlugin.fromClass(PageView)

export function pageFit(view) { return view.plugin(sheets)?.whole }

// Resize the page that is in the pane, then bring its top into view.
export function fitPage(view,resize) {
  const {stack,prefs} = view.plugin(sheets)
  const box = view.scrollDOM.getBoundingClientRect()
  const tops = Array.from(stack.children,sheet => sheet.getBoundingClientRect())
  // A pane that just grew can show more than the sheet it was fitted to, so look no further.
  const middle = box.top+Math.min(box.height,tops[0]?.height || 0)/2
  const page = Math.max(0,tops.filter(sheet => sheet.top <= middle).length-1)
  resize()
  showPage(view,() => stack.children[page],pageGeometry(prefs).gap)
}

export const pageMode = [gaps, sheets,EditorView.editorAttributes.of({class:'page-mode'})]
