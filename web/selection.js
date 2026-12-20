import {Decoration,EditorView,ViewPlugin} from '@codemirror/view'
import {blockAt} from './markdown.js'
import {cellRanges,selectedMarkdown} from './table-model.js'

function cellsOf(grid) {
  if (grid.rangeSource !== grid.raw) {
    grid.rangeSource = grid.raw
    grid.sourceRanges = cellRanges(grid.raw,grid.cols.length)
  }
  return grid.sourceRanges
}

// The document owns the selection. Paint the visible, non-editable widgets
// separately, leaving the native textarea selection alone inside a table.
function paint(view) {
  const {from,to,empty} = view.state.selection.main
  for (const node of view.contentDOM.querySelectorAll('.md-table,.preview-block')) {
    const pos = view.posAtDOM(node)
    const grid = node.grid
    const size = grid?.raw.length ?? node.preview?.raw.length ?? view.state.doc.lineAt(pos).length
    const selected = !empty && from < pos+size && to > pos && !node.contains(document.activeElement)
    node.classList.toggle('document-selected',selected)
    if (!grid) continue
    const spans = selected && cellsOf(grid)
    grid.cells.forEach((row,r) => row.forEach((cell,c) => {
      const range = spans && spans[r]?.[c]
      cell.classList.toggle('document-cell',!!range && from < pos+range.to && to > pos+range.from)
    }))
  }
}

const selections = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view
    this.schedule()
  }

  update(update) {
    if (update.selectionSet || update.docChanged || update.viewportChanged || update.focusChanged) this.schedule()
  }

  schedule() {
    cancelAnimationFrame(this.frame)
    this.frame = requestAnimationFrame(() => paint(this.view))
  }

  destroy() {
    cancelAnimationFrame(this.frame)
    this.release?.()
  }

  // CodeMirror treats a block widget as a single cursor stop. When a text
  // drag ends inside a table, extend to that cell's Markdown boundary.
  start(event) {
    if (event.button !== 0 || event.target.closest('.md-table,.preview-block,button,input')) return
    const view = this.view
    const move = e => {
      cancelAnimationFrame(this.dragFrame)
      const cell = document.elementFromPoint(e.clientX,e.clientY)?.closest('.md-table td,.md-table th')
      if (!cell || !view.contentDOM.contains(cell)) return
      this.dragFrame = requestAnimationFrame(() => {
        if (!cell.isConnected || !view.hasFocus) return
        const grid = cell.closest('.md-table').grid
        const range = cellsOf(grid)[cell.dataset.row]?.[cell.dataset.col]
        if (!range) return
        const {anchor} = view.state.selection.main
        const head = grid.from + (anchor <= grid.from ? range.to : range.from)
        view.dispatch({selection:{anchor,head},userEvent:'select.pointer'})
      })
    }
    const finish = () => {
      window.removeEventListener('mousemove',move,true)
      window.removeEventListener('mouseup',finish,true)
      window.removeEventListener('blur',finish)
    }
    this.release?.()
    this.release = () => {finish();cancelAnimationFrame(this.dragFrame)}
    window.addEventListener('mousemove',move,true)
    window.addEventListener('mouseup',finish,true)
    window.addEventListener('blur',finish)
  }
},{
  eventHandlers:{mousedown(event) {this.start(event)}},
})

export function selectionDisplay(plan) {
  const selectedLine = Decoration.line({class:'document-code'})
  const copy = EditorView.clipboardOutputFilter.of((text,state) => {
    const {from,to,empty} = state.selection.main
    if (empty || state.selection.ranges.length !== 1) return text
    const {blocks} = state.field(plan)
    const partial = pos => {
      const block = blocks[blockAt(blocks,state.doc.lineAt(pos).number-1)]
      return block?.kind === 'table' && block.from < pos && pos < block.to
    }
    return partial(from) || partial(to) ? selectedMarkdown(state.doc.toString(),blocks,from,to) : text
  })
  return [selections, copy, EditorView.decorations.compute(['selection',plan],state => {
    const {from,to,empty} = state.selection.main
    if (empty) return Decoration.none
    const {blocks,offsets} = state.field(plan)
    const ranges = []
    for (let i=blockAt(blocks,state.doc.lineAt(from).number-1);i<blocks.length;i++) {
      const block = blocks[i]
      if (block.from >= to) break
      if (block.kind !== 'code' || from > block.from || to < block.to) continue
      for (let line=block.start;line<block.end;line++) ranges.push(selectedLine.range(offsets[line]))
    }
    return Decoration.set(ranges)
  })]
}
