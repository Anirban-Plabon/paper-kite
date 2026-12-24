import {WidgetType} from '@codemirror/view'
import {undo, redo, isolateHistory} from '@codemirror/commands'
import {clamp, changeAxis, rectangle, selectedText, tableFragment, parseTable, pasteCells, serializeTable, cellRanges} from './table-model.js'
import {div, el, iconButton, drag, separator, showError, $$, menu} from './ui.js'
import {copy} from './bridge.js'
import {previewCell} from './cell.js'
import {emptyHighlights,highlightAt,highlightEdit,markEdit} from './markdown.js'

// Chromium 83 sends clipboard events to <body> for a focused, non-editable grid.
for (const type of ['copy','cut','paste']) {
  document.addEventListener(type, event => {
    const grid = document.activeElement?.closest('.md-table')?.grid
    if (!grid || grid.view.state.readOnly || grid.root.contains(event.target)) return
    if (type === 'paste') grid.paste(event)
    else grid.copy(event,type === 'cut')
  },true)
}

function coordinates(cell) {
  return {row: Number(cell.dataset.row), col: Number(cell.dataset.col)}
}

class Grid {
  constructor(view, block, raw, hooks) {
    this.view = view
    this.hooks = hooks
    this.raw = raw
    this.data = JSON.parse(JSON.stringify(block.data))
    this.start = this.end = {row: 0, col: 0}
    this.axis = ''
    this.root = div('md-table')
    this.root.tabIndex = -1
    this.root.contentEditable = 'false'
    this.root.grid = this
    this.scroller = div('grid-scroll')
    this.actions = div('grid-actions')
    this.root.append(this.actions, this.scroller)
    this.root.onkeydown = e => this.key(e)
    this.root.onfocusout = () => this.hooks.cursor(this.view)
    this.root.onmouseover = e => this.point(e.target)
    this.root.onmouseleave = () => this.point(null)
    this.root.onpaste = e => this.paste(e)
    this.root.oncopy = e => this.copy(e, false)
    this.root.oncut = e => this.copy(e, true)
    this.root.oncontextmenu = e => {
      e.preventDefault()
      const td = e.target.closest('td,th')
      if (td && !td.classList.contains('selected')) this.select(coordinates(td))
      this.options({left:e.clientX, right:e.clientX, top:e.clientY, bottom:e.clientY})
    }
    this.draw()
    if (view.state.readOnly) {
      this.root.onkeydown = this.root.onpaste = this.root.oncut = this.root.oncontextmenu = null
    }
    this.observer = new ResizeObserver(() => {
      const width = this.root.clientWidth
      if (width !== this.lastWidth && width > 0) {
        this.lastWidth = width
        // Reflowing wrapped cells changes the observed table's height. Do that
        // after delivery so Chromium doesn't enqueue a second resize in this pass.
        requestAnimationFrame(() => this.growAll())
      }
    })
    this.observer.observe(this.root)
  }

  get from() { return this.view.posAtDOM(this.root) }
  get range() { return rectangle(this.start, this.end) }
  get multiple() {
    return !!this.axis || this.start.row !== this.end.row || this.start.col !== this.end.col
  }

  draw() {
    this.pageSplits = null
    const {rows, widths, heights, align, place} = this.data
    if (place) this.root.dataset.place = place
    else delete this.root.dataset.place
    const scroll = this.scroller.scrollLeft
    const group = el('colgroup')
    const table = el('table', 'grid', group)
    table.setAttribute('aria-label', 'Markdown table')
    this.table = table
    this.cols = widths.map(() => el('col'))
    group.append(...this.cols)
    this.cells = []
    rows.forEach((row, r) => {
      const tr = el('tr')
      tr.style.height = (heights[r] || 38) + 'px'
      this.cells[r] = []
      row.forEach((value, c) => {
        const input = el('textarea', 'grid-input')
        input.rows = 1
        input.readOnly = this.view.state.readOnly
        input.value = value
        input.setAttribute('aria-label', `Row ${r + 1}, column ${c + 1}`)
        input.style.textAlign = align[c] || 'left'
        const cell = el(r ? 'td' : 'th', '', input)
        previewCell(input,this.hooks)
        cell.dataset.row = r
        cell.dataset.col = c
        const point = {row: r, col: c}
        this.cells[r][c] = cell
        input.oninput = event => {
          // A highlight goes once its text does.
          if (!event?.isComposing && !emptyHighlights(rows[r][c]).length) {
            for (const {from,to,insert} of emptyHighlights(input.value).reverse()) input.setRangeText(insert,from,to)
          }
          rows[r][c] = input.value
          this.grow(input)
          this.commit('input.type')
        }
        input.onfocus = () => {
          this.newCell = true
          if (this.start.row !== r || this.start.col !== c || this.multiple) this.select(point)
          if (input.classList.contains('formatted')) this.grow(input)
          this.hooks.cursor(this.view)
        }
        input.onblur = () => {
          previewCell(input,this.hooks)
          if (input.isConnected) this.view.requestMeasure()
        }
        tr.append(cell)
        if (input.readOnly) return
        cell.onmousedown = e => this.pointer(e, point, input)
        if (r === 0) cell.append(this.grip('column', c))
        if (c === 0) cell.append(this.grip('row', r))
        const colResize = div('col-resize')
        const rowResize = div('row-resize')
        colResize.dataset.tip = 'Drag to resize column'
        rowResize.dataset.tip = 'Drag to resize row'
        colResize.onmousedown = e => this.resize(e, 'column', c)
        rowResize.onmousedown = e => this.resize(e, 'row', r)
        cell.append(colResize, rowResize)
      })
      table.append(tr)
    })
    const surface = div('grid-surface', table)
    const addColumn = iconButton('plus', 'Add column', () => this.edit('column', widths.length, 'add'), 'add-col', 15)
    const addRow = iconButton('plus', 'Add row', () => this.edit('row', rows.length, 'add'), 'add-row', 15)
    if (this.view.state.readOnly) this.root.replaceChildren(this.scroller)
    else this.root.replaceChildren(this.actions, this.scroller, addColumn, addRow)
    this.scroller.replaceChildren(surface)
    this.applyWidths()
    this.scroller.scrollLeft = scroll
    this.highlight()
    this.controls()
    requestAnimationFrame(() => this.growAll())
  }

  applyWidths() {
    const {widths} = this.data
    const explicit = widths.some(Boolean)
    const available = this.scroller.clientWidth || 540
    const total = widths.reduce((n,w) => n+(w||100),0)
    let width = 0
    this.cols.forEach((col, c) => {
      const size = widths[c] || Math.max(95, Math.floor((available - 40) / widths.length))
      width += size
      col.style.width = explicit ? size + 'px' : (100 / widths.length) + '%'
      col.style.setProperty('--paper-column',100*(widths[c]||100)/total+'%')
    })
    this.root.style.setProperty('--grid-size',explicit ? width+'px' : '100%')
    this.table.parentNode.style.width = explicit ? width + 'px' : 'calc(100% - 40px)'
    this.table.parentNode.style.minWidth = (widths.length * 72) + 'px'
  }

  setPageGaps(gaps,splits,limit=Infinity) {
    let printedRow = 0
    const heights = new Map(gaps.map(gap => [gap.row,gap.height]))
    for (const [r,cells] of this.cells.entries()) {
      const row = cells[0].parentNode
      const parts = splits?.get(r)
      // A column edit can redraw the grid before the new page measurements arrive.
      if (parts?.[0]?.cells.length === cells.length) {
        if (this.pageSplits !== splits || !row.classList.contains('page-continuation')) {
          row.classList.remove('row-page-break')
          row.classList.add('page-continuation')
          row.style.height = 'auto'
          row.pageGap = 0
          cells.forEach((cell,c) => {
            const stack = div('cell-parts')
            parts.forEach((part,i) => {
              const piece = div('cell-part',part.cells[c].cloneNode(true))
              piece.style.height = part.height+'px'
              piece.style.marginTop = (heights.get(printedRow+i) || 0)+'px'
              stack.append(piece)
            })
            cell.querySelector('.cell-parts')?.remove()
            cell.append(stack)
          })
        }
        printedRow += parts.length
        continue
      }
      if (row.classList.contains('page-continuation')) {
        row.classList.remove('page-continuation')
        for (const cell of cells) cell.querySelector('.cell-parts')?.remove()
      }
      const gap = heights.get(printedRow++) || 0
      const height = Math.min(this.data.heights[r] || 38,limit)+gap
      if ((row.pageGap || 0) === gap && parseFloat(row.style.height) === height) continue
      row.pageGap = gap
      row.style.setProperty('--row-gap',gap+'px')
      row.style.height = height+'px'
      row.classList.toggle('row-page-break',!!gap)
    }
    this.pageSplits = splits
  }

  grow(input) {
    input.style.height = 'auto'
    input.style.height = Math.max(input.scrollHeight, 22) + 'px'
    this.view.requestMeasure()
  }

  growAll() {
    if (!this.root.isConnected) return
    const inputs = $$('.grid-input', this.table)
    inputs.forEach(node => node.style.height = 'auto')
    const heights = inputs.map(node => node.scrollHeight)
    inputs.forEach((node, i) => node.style.height = Math.max(heights[i], 22) + 'px')
    this.view.requestMeasure()
  }

  commit(userEvent = 'input') {
    const insert = serializeTable(this.data)
    if (insert === this.raw) return
    const {from, raw} = this
    if (this.view.state.sliceDoc(from,from+raw.length) !== raw) {
      throw Error('The table changed. Open it again to edit.')
    }
    this.raw = insert
    const annotations = userEvent !== 'input.type' ? isolateHistory.of('full') :
      this.newCell ? isolateHistory.of('before') : []
    this.newCell = false
    // The editor virtualizes offscreen blocks. Keep the measured height while
    // replacing the Markdown or an edit near the bottom of a tall table
    // can unmount the focused textarea before the new table is measured.
    this.hooks.editingTable = {from,height:this.root.offsetHeight}
    try {
      this.view.dispatch({changes:{from, to:from + raw.length, insert}, userEvent, annotations})
    } finally { this.hooks.editingTable = null }
    this.view.requestMeasure()
  }

  grip(axis, index) {
    const column = axis === 'column'
    const grip = iconButton(column ? 'grip-horizontal' : 'grip-vertical',
      `Select ${axis} ${index + 1}`, null, 'grid-grip ' + (column ? 'col-grip' : 'row-grip'), 14)
    grip.dataset.tip += ' · Drag to move'
    grip.onmousedown = event => {
      this.selectAxis(axis, index)
      this.point(null)
      this.moving = true
      this.root.classList.add('moving')
      grip.classList.add('moving')
      const [near, far, pointer] = column ? ['left','right','clientX'] : ['top','bottom','clientY']
      const table = this.table.getBoundingClientRect()
      const box = grip.getBoundingClientRect()
      const scale = table.width / this.table.offsetWidth || 1
      let target = index
      drag(event, 'grabbing', e => {
        // The grip keeps its place under the pointer, within the table's length.
        // Measure from the table, which may scroll meanwhile.
        const now = this.table.getBoundingClientRect()
        const moved = (e[pointer] - now[near]) - (event[pointer] - table[near])
        const shift = clamp(moved, table[near] - box[near], table[far] - box[far]) / scale
        grip.style.transform = `translate${column ? 'X' : 'Y'}(${shift}px)`
        // Go by position along the axis: the pointer may run beside the table, over the grips.
        const cells = column ? this.cells[0] : this.cells.map(row => row[0])
        const over = cells.findIndex(cell => {
          const rect = cell.getBoundingClientRect()
          return e[pointer] >= rect[near] && e[pointer] < rect[far]
        })
        if (over < 0 || over === target) return
        target = over
        this.selectAxis(axis, target)
      }, e => {
        const inside = e.type !== 'blur' && this.root.contains(e.target)
        this.moving = false
        this.root.classList.remove('moving')
        grip.classList.remove('moving')
        grip.style.transform = ''
        if (target !== index) this.edit(axis, index, 'move', target)
        this.point(inside ? this.cells[column ? 0 : target][column ? target : 0] : null)
      })
    }
    grip.onclick = e => { if (!e.detail) this.selectAxis(axis, index) }
    return grip
  }

  // Show only the two grips of the cell under the pointer. The gap between a
  // cell and its grip keeps the last ones, so they don't vanish on the way.
  point(target) {
    if (this.moving) return
    const cell = target?.closest('td,th')
    if (target && (!cell || target.closest('.grid-grip'))) return
    for (const grip of $$('.grid-grip.at',this.table)) grip.classList.remove('at')
    if (!cell) return
    const {row, col} = coordinates(cell)
    this.cells[0][col].querySelector('.col-grip')?.classList.add('at')
    this.cells[row][0].querySelector('.row-grip')?.classList.add('at')
  }

  resize(event, axis, i) {
    const col = axis === 'column'
    const start = col ? event.clientX : event.clientY
    const row = this.table.rows[i]
    const size = col ? this.table.rows[0].cells[i].offsetWidth : row.offsetHeight-(row.pageGap || 0)
    const scale = this.table.getBoundingClientRect().width / this.table.offsetWidth || 1
    if (col) this.data.widths = Array.from(this.table.rows[0].cells).map(td => td.offsetWidth)
    this.root.classList.add('resizing')
    drag(event, col ? 'col-resize' : 'row-resize', e => {
      const length = size + ((col ? e.clientX : e.clientY) - start)/scale
      if (col) {
        this.data.widths[i] = clamp(length, 72, 2400)
        this.applyWidths()
      } else {
        this.data.heights[i] = clamp(length, 32, 2400)
        row.style.height = (this.data.heights[i]+(row.pageGap || 0)) + 'px'
      }
    }, () => {
      this.root.classList.remove('resizing')
      this.commit()
      this.growAll()
    })
  }

  pointer(event, point, input) {
    if (event.button !== 0) return
    const first = event.shiftKey ? this.start : point
    if (event.shiftKey) event.preventDefault()
    this.select(first, point)
    if (!event.shiftKey && event.target !== input) {
      event.preventDefault()
      const part = event.target.closest('.cell-part')
      if (part) {
        const text = part.firstElementChild
        const caret = document.caretRangeFromPoint?.(event.clientX,event.clientY)
        let start = Number(text.dataset.offset) || 0
        if (caret && text.contains(caret.startContainer)) {
          const before = document.createRange()
          before.selectNodeContents(text)
          before.setEnd(caret.startContainer,caret.startOffset)
          start += before.toString().length
        }
        input.style.setProperty('--part-top',part.offsetTop+'px')
        input.style.setProperty('--part-height',part.offsetHeight+'px')
        input.focus({preventScroll:true})
        input.setSelectionRange(start,start)
        input.scrollTop = Number(text.dataset.scroll) || 0
      } else input.focus()
    }
    let dragging = false, documentSelection = false
    const move = e => {
      if (!e.buttons) return release()
      const hit = document.elementFromPoint(e.clientX,e.clientY)
      const td = hit?.closest('td,th')
      if (!td || !this.table.contains(td)) {
        // A drag can begin in a cell and finish in the surrounding prose.
        // Transfer that selection to the document at the cell boundary.
        if (!hit?.closest('.cm-line') || !this.view.contentDOM.contains(hit)) return
        const head = this.view.posAtCoords({x:e.clientX,y:e.clientY})
        if (head == null) return
        const cell = cellRanges(this.raw,this.cols.length)[first.row][first.col]
        const anchor = this.from + (head < this.from ? cell.to : cell.from)
        e.preventDefault()
        documentSelection = true
        this.view.dispatch({selection:{anchor,head},userEvent:'select.pointer'})
        this.view.focus()
        return
      }
      if (documentSelection) {
        this.view.dispatch({selection:{anchor:this.from}})
        documentSelection = false
        dragging = true
      }
      const next = coordinates(td)
      if (!dragging && next.row === first.row && next.col === first.col) return
      dragging = true
      e.preventDefault()
      this.select(first, next)
      this.root.focus({preventScroll:true})
    }
    const release = () => {
      document.removeEventListener('mousemove', move, true)
      document.removeEventListener('mouseup', release, true)
    }
    document.addEventListener('mousemove', move, true)
    document.addEventListener('mouseup', release, true)
  }

  selectAxis(axis, i) {
    const column = axis === 'column'
    this.select({row: column ? 0 : i, col: column ? i : 0},
      {row: column ? this.data.rows.length-1 : i, col: column ? i : this.cols.length-1}, axis)
  }

  toggleMark(delimiter,color) {
    const {top, bottom, left, right} = this.range
    for (let r=top; r<=bottom; r++) {
      for (let c=left; c<=right; c++) {
        const input = this.cells[r][c].firstElementChild
        if (this.multiple && !input.value) continue
        let a = this.multiple ? 0 : input.selectionStart
        let b = this.multiple ? input.value.length : input.selectionEnd
        // With only a caret in the cell, a color marks the whole cell.
        if (color && a === b && !highlightAt(input.value,a,b)) { a = 0; b = input.value.length }
        if (color && !input.value.trim()) continue
        const edit = color ? highlightEdit(input.value,a,b,color)
          : markEdit((from,to) => input.value.slice(from,to),a,b,delimiter)
        if (edit.insert != null) {
          input.setRangeText(edit.insert,edit.from,edit.to)
          this.data.rows[r][c] = input.value
        }
        if (this.multiple) previewCell(input,this.hooks)
        else input.setSelectionRange(edit.anchor,edit.head)
      }
    }
    this.commit()
    this.growAll()
  }

  leave() {
    const pos = this.from + this.raw.length
    const append = pos === this.view.state.doc.length
    this.view.dispatch({changes: append ? {from:pos,insert:'\n'} : [],
      selection:{anchor:pos+1},scrollIntoView:true})
    this.view.focus()
  }

  select(start, end = start, axis = '') {
    this.start = start
    this.end = end
    this.axis = axis
    if (this.multiple) this.root.focus({preventScroll:true})
    this.highlight()
    this.controls()
    this.hooks.cursor(this.view)
  }

  highlight() {
    const {top, bottom, left, right} = this.range
    this.root.classList.toggle('multi', this.multiple)
    this.cells.forEach((row, r) => row.forEach((cell, c) => {
      cell.classList.toggle('selected', r>=top && r<=bottom && c>=left && c<=right)
    }))
  }

  edit(axis, index, operation, destination) {
    if (!changeAxis(this.data, axis, index, operation, destination)) return
    this.commit()
    const start = {...this.start}
    this.start = this.end = {row: 0, col: 0}
    this.axis = ''
    this.draw()
    if (operation === 'move') this.selectAxis(axis, destination)
    else this.focus(axis === 'row' ? index : start.row, axis === 'column' ? index : start.col)
  }

  focus(row, col, select = true) {
    row = clamp(row, 0, this.cells.length-1)
    col = clamp(col, 0, this.cols.length-1)
    this.select({row, col})
    const input = this.cells[row][col].firstElementChild
    input.focus({preventScroll:true})
    if (select) input.select()
    input.scrollIntoView({block:'nearest',inline:'nearest'})
  }

  controls() {
    const {row:r, col:c} = this.start
    const actions = []
    const add = (name, label, axis, index, op, dest) => {
      const style = op === 'add' ? 'add-'+axis+'-button' : 'move-'+axis
      const btn = iconButton(name,label,() => this.edit(axis,index,op,dest),style,15)
      const length = axis === 'column' ? this.cols.length : this.cells.length
      btn.disabled = op === 'move' && (dest < 0 || dest >= length)
      actions.push(btn)
    }
    add('rows-2', 'Insert row below', 'row', r+1, 'add')
    add('columns-2', 'Insert column right', 'column', c+1, 'add')
    actions.push(separator())
    add('arrow-up', 'Move row up', 'row', r, 'move', r-1)
    add('arrow-down', 'Move row down', 'row', r, 'move', r+1)
    add('arrow-left', 'Move column left', 'column', c, 'move', c-1)
    add('arrow-right', 'Move column right', 'column', c, 'move', c+1)
    actions.push(separator(),
      iconButton('copy', 'Copy selected cells', () => copy(tableFragment(this.data, this.range)), 'copy-cells', 15),
      iconButton('ellipsis', 'Table options', (e, button) => this.options(button), '', 16))
    this.actions.replaceChildren(...actions)
  }

  options(target) {
    const {row, col} = this.start
    const align = value => {
      const {left, right} = this.range
      this.data.align.fill(value,left,right+1)
      this.commit()
      this.draw()
      this.focus(row,col)
    }
    // The whole table's position in the text column, apart from cell alignment.
    const place = value => {
      if (value === this.hooks.prefs.tableAlign) delete this.data.place
      else this.data.place = value
      this.commit()
      this.draw()
      this.focus(row,col)
    }
    menu(target, [
      ['rows-2','Select row',() => this.selectAxis('row',row)],
      ['columns-2','Select column',() => this.selectAxis('column',col)],
      ['table','Select table',() => this.select({row:0,col:0},{row:this.cells.length-1,col:this.cols.length-1},'all')],
      null,
      ['arrow-up','Insert row above',() => this.edit('row',row,'add')],
      ['arrow-down','Insert row below',() => this.edit('row',row+1,'add')],
      ['arrow-left','Insert column left',() => this.edit('column',col,'add')],
      ['arrow-right','Insert column right',() => this.edit('column',col+1,'add')],
      null,
      ...['left','center','right'].map(value => ['align-' + value, 'Align ' + value, () => align(value)]),
      null,
      ...[['left','start'],['center','center'],['right','end']].map(([value,symbol]) =>
        ['text-align-' + symbol, 'Place table ' + value, () => place(value), null,
          value === (this.data.place || this.hooks.prefs.tableAlign) ? 'selected-option' : '']),
      ['rotate-ccw','Reset sizes',() => {
        this.data.heights.fill(0)
        this.data.widths.fill(0)
        this.commit()
        this.draw()
      }],
      null,
      ['trash-2','Delete row',this.cells.length>1 ? () => this.edit('row',row,'delete') : null, '', 'danger'],
      ['trash-2','Delete column',this.cols.length>1 ? () => this.edit('column',col,'delete') : null, '', 'danger'],
      ['trash-2','Delete table',() => {
        this.view.dispatch({changes:{from:this.from, to:this.from + this.raw.length}, selection:{anchor:this.from}})
        this.view.focus()
      }, '', 'danger'],
    ])
  }

  clear() {
    const {top, bottom, left, right} = this.range
    for (let r=top; r<=bottom; r++) {
      for (let c=left; c<=right; c++) {
        this.data.rows[r][c] = ''
        const input = this.cells[r][c].firstElementChild
        input.value = ''
        previewCell(input,this.hooks)
      }
    }
    this.commit('delete')
    this.growAll()
  }

  copy(e, cut) {
    if (!this.multiple && e.target.selectionStart !== e.target.selectionEnd) return
    e.preventDefault()
    e.stopPropagation()
    // Keep TSV for spreadsheets and grid-to-grid transfers. HTML also
    // describes one-column and one-row selections without guessing from tabs.
    e.clipboardData.setData('text/plain',selectedText(this.data,this.range))
    const {top,bottom,left,right} = this.range
    const table = el('table','paperkite-cells')
    for (let r=top;r<=bottom;r++) {
      const row = el('tr')
      for (let c=left;c<=right;c++) {
        const cell = el(r === top ? 'th' : 'td')
        cell.textContent = this.data.rows[r][c]
        cell.style.textAlign = this.data.align[c]
        row.append(cell)
      }
      table.append(row)
    }
    e.clipboardData.setData('text/html',table.outerHTML)
    e.clipboardData.setData('text/markdown',tableFragment(this.data,this.range))
    if (cut) this.clear()
  }

  paste(e) {
    e.stopPropagation()
    const text = e.clipboardData.getData('text/plain')
    if (!text || (!this.multiple && e.target.tagName === 'TEXTAREA' && !/[\n\t]/.test(text))) return
    e.preventDefault()
    try {
      const start = {row:this.range.top, col:this.range.left}
      const lines = text.replace(/\r\n?/g,'\n').split('\n')
      const table = parseTable(lines,0)
      const end = pasteCells(this.data,start,table?.end === lines.length ? table.data.rows : text)
      this.commit('input.paste')
      this.draw()
      this.select(start, end)
      if (!this.multiple) this.focus(start.row, start.col)
    } catch (error) { showError(error) }
  }

  key(e) {
    e.stopPropagation()
    if (e.isComposing) return
    let {row, col} = this.start
    const mod = e.ctrlKey || e.metaKey
    const key = e.key
    if (mod && ['z','y'].includes(key.toLowerCase())) {
      e.preventDefault()
      const {from,view} = this
      const action = e.shiftKey || key.toLowerCase() === 'y' ? redo : undo
      if (!action(view)) return
      // Undo can replace the whole widget. Keep the next keystroke inside the
      // editor instead of letting Chromium apply its native DOM undo history.
      const next = $$('.md-table',view.dom).find(node => node.grid?.from === from)
      if (next) next.grid.focus(row,col)
      else view.focus()
      return
    } else if (key === 'Escape') {
      this.leave()
    } else if (mod && key.toLowerCase() === 'a' && this.multiple) {
      this.select({row:0,col:0},{row:this.cells.length-1,col:this.cols.length-1},'all')
    } else if (this.multiple && (key === 'Delete' || key === 'Backspace')) {
      this.clear()
    } else if (key === 'Tab' || key === 'Enter' || key.startsWith('Arrow')) {
      if (key === 'Tab') {
        col += e.shiftKey ? -1 : 1
        if (col < 0 && row > 0) { col = this.cols.length - 1; row-- }
        if (col >= this.cols.length) { col = 0; row++ }
      } else if (key === 'Enter') row += e.shiftKey ? -1 : 1
      else {
        if (!this.multiple && !e.shiftKey) {
          if (key === 'ArrowLeft' && e.target.selectionStart > 0) return
          if (key === 'ArrowRight' && e.target.selectionEnd < e.target.value?.length) return
        }
        if (e.shiftKey) { row = this.end.row; col = this.end.col }
        if (key === 'ArrowUp') row--
        if (key === 'ArrowDown') row++
        if (key === 'ArrowLeft') col--
        if (key === 'ArrowRight') col++
        if (e.shiftKey) {
          this.select(this.start, {row:clamp(row,0,this.cells.length-1), col:clamp(col,0,this.cols.length-1)})
          e.preventDefault()
          return
        }
      }
      if (row >= this.cells.length && !key.startsWith('Arrow')) this.edit('row',row,'add')
      this.focus(row,col)
    } else if (this.multiple && key.length === 1 && !mod && !e.altKey) {
      this.focus(row, col)
      return
    } else return
    e.preventDefault()
  }
}

export class TableWidget extends WidgetType {
  constructor(block, raw, hooks) {
    super()
    this.block = block
    this.raw = raw
    this.hooks = hooks
    this.height = hooks.editingTable?.from === block.from ? hooks.editingTable.height : 0
  }
  eq(other) { return this.raw === other.raw }
  get estimatedHeight() { return this.height || this.block.data.rows.length * 38 + 32 }
  toDOM(view) { return new Grid(view, this.block, this.raw, this.hooks).root }
  destroy(dom) { dom.grid?.observer.disconnect() }
  updateDOM(dom) {
    // Keep a cell's native selection and IME intact across its own Markdown updates.
    return dom.grid?.raw === this.raw
  }
}

