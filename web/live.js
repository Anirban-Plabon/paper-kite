import {EditorState, Facet, RangeSet, StateField, StateEffect} from '@codemirror/state'
import {Decoration, EditorView, GutterMarker, keymap, lineNumberMarkers} from '@codemirror/view'
import {pageMarker} from './paper-model.js'
import {renderInline} from './inline.js'
import {scanDocument, blockAt, changeLine, headingNumbers, alignmentMarker} from './markdown.js'
import {TableWidget} from './table.js'
import {selectionDisplay} from './selection.js'
import {Marker, Checkbox, CodeHeader, PreviewBlock, RowWidget} from './widgets.js'

export const context = Facet.define({combine: values => values[0]})
export const plan = StateField.define({
  create: state => scanDocument(state.doc.toString()),
  update(previous, tr) {
    if (!tr.docChanged) return previous
    if (tr.newDoc.lines === tr.startState.doc.lines) {
      let start = Infinity, end = 0
      tr.changes.iterChangedRanges((_, __, from, to) => {
        start = Math.min(from,start)
        end = Math.max(to,end)
      })
      const line = tr.newDoc.lineAt(start)
      if (end <= line.to) {
        const result = changeLine(previous,line.number-1,line.text)
        if (result) return result
      }
    }
    return scanDocument(tr.newDoc.toString())
  },
})
const focusChange = StateEffect.define()
// Revealing Markdown under a new caret moves text sideways (and code fences move
// lines). CodeMirror re-reads the pointer on every move while the button is held,
// so the layout stays as it was until release and the caret lands where pressed.
const pointerDown = StateEffect.define()
export const refreshPreview = StateEffect.define()
const calloutColors = {
  hint:'green', tip:'green', success:'green', warning:'amber', caution:'amber', danger:'red',
  error:'red', important:'purple', example:'purple', question:'purple', quote:'gray',
}

function draw(state, focused, subset, pressed = false) {
  const ranges = [], atoms = []
  const line = (pos, cls) => ranges.push(Decoration.line({class:'md-' + cls}).range(pos))
  const mark = (from, to, name, attributes) => {
    if (to>from) ranges.push(Decoration.mark({class:'md-' + name, attributes}).range(from,to))
  }
  const replace = (from, to, widget, block = false, atomic = true) => {
    if (from >= to) return
    const range = Decoration.replace({widget,block,inclusive:block}).range(from,to)
    ranges.push(range)
    if (atomic) atoms.push(range)
  }
  const widget = (at,item) => ranges.push(Decoration.widget({widget:item,side:1}).range(at))
  describe(state,focused,subset,{line,mark,replace,widget})
  if (subset) return {ranges, atoms}
  return {decorations:Decoration.set(ranges,true), atoms:Decoration.set(atoms,true), focused, pressed}
}

// Editing and publishing consume the same line styles, inline ranges and
// widgets. A print document always asks for the unfocused rendering.
export function describe(state,focused,subset,{line,mark,replace,widget}) {
  const {blocks, lines, offsets, headings} = state.field(plan)
  const selection = state.selection.main
  const doc = state.facet(context)
  const path = doc.path()
  const numbers = doc.prefs.numberedHeadings && headingNumbers(headings)
  const theme = document.documentElement.dataset.tones
  const editing = (from, to) => focused && selection.empty && selection.head >= from && selection.head <= to

  // Links show what they lead to: an icon for a note, and a warning when it does not exist.
  const markInline = (from,to,name,attributes) => {
    const href = attributes?.['data-link']
    if (!href) return mark(from,to,name,attributes)
    const target = doc.target(href)
    mark(from,to,name+' md-link-'+target.kind,{...attributes,
      'data-tip':target.kind === 'missing' ? 'Note not found: '+target.path : target.kind === 'here' ? href : target.path})
  }
  const replaceInline = (from,to,formula,href) => {
    if (formula) replace(from,to,new Marker('formula',formula),false,false)
    else if (href && ['note','outside','missing'].includes(doc.target(href).kind)) {
      replace(from,to,new Marker('link',doc.target(href).kind,href))
    }
    else replace(from,to)
  }

  for (const block of subset || blocks) {
    const {from,to,kind,start,end,style,contentStart} = block
    const text = lines[start]
    if (kind === 'line') {
      if (text === pageMarker) {
        line(from,'page-break')
        replace(from,to)
        continue
      }
      if (style) line(from,style)
      if (style === 'blank' && editing(from,to) && state.doc.length > 0) {
        line(from,'empty-prompt')
      }
      const body = from + (block.alignStart ?? contentStart)
      if (block.align) {
        line(from,'align-'+block.align)
        replace(body,from+contentStart)
      }
      if (style.startsWith('h')) {
        if (editing(from,to)) mark(from,body,'syntax')
        else replace(from,body)
        const number = numbers && numbers.get(from)
        if (number) widget(from+contentStart,new Marker('heading-number',number))
      } else if (style === 'task') {
        const offset = text.indexOf('[') + 1 - block.indent
        replace(from+block.indent,body,new Checkbox(offset,block.checked))
        if (block.checked) mark(body,to,'completed')
      } else if (style === 'number' || style === 'bullet') {
        if (editing(from,to)) mark(from+block.indent,body,'syntax')
        else replace(from+block.indent,body,new Marker(style,block.label))
      } else if (style === 'quote' || style === 'callout') {
        if (style === 'callout') line(from,'tint-' + (calloutColors[block.type] || 'blue'))
        if (block.first) line(from,'first')
        if (block.last) line(from,'last')
        const marker = style === 'callout' && block.first ? new Marker('callout',block.type) : undefined
        if (editing(from,to)) mark(from,body,'syntax')
        else {
          replace(from,body,marker)
          if (marker && !text.slice(contentStart)) {
            line(from,'callout-name')
            widget(from+contentStart,new CalloutName(block.type))
          }
        }
      }
      renderInline(block, text, editing, markInline, replaceInline)
    } else if (kind === 'frontmatter') {
      for (let i = start; i < end; i++) line(offsets[i],'meta')
    } else if (kind === 'code') {
      for (let i = start; i < end; i++) line(offsets[i],'code')
      line(from,'code-top')
      if (block.closed && !editing(from,to)) {
        replace(from,from+text.length,new CodeHeader(block,state.sliceDoc(from,to)))
      }
      if (block.closed) {
        line(offsets[end-1],'code-bottom')
        if (!editing(from,to)) replace(offsets[end-1],to)
      }
    } else if (kind === 'rule') {
      line(from,'rule')
      if (!editing(from,to)) replace(from,to,new Marker('rule'))
    } else if (kind === 'setext') {
      if (!editing(from,to)) { replace(from,to); line(from,'setext') }
    } else if (editing(from+1,to)) {
      // A hand-typed pipe separator can become a valid table before the last
      // delimiter is complete. Leave the source editable until the caret exits.
      for (let i=start; i<end; i++) line(offsets[i],'block-source')
    } else {
      const raw = state.sliceDoc(from,to)
      const widget = kind === 'table' ? new TableWidget(block,raw,doc)
        : kind === 'row' ? new RowWidget(block,raw,path,theme)
        : new PreviewBlock(block,raw,path,kind === 'mermaid' ? theme : null)
      replace(from,to,widget,true)
    }
  }
}

class CalloutName extends Marker {
  toDOM() {
    const label = document.createElement('strong')
    label.textContent = this.kind[0].toUpperCase() + this.kind.slice(1)
    return label
  }
}

const liveField = StateField.define({
  create: state => draw(state, false),
  update(value, tr) {
    let focus = value.focused, pressed = value.pressed, refresh = tr.docChanged || !!tr.selection
    for (const effect of tr.effects) {
      if (effect.is(pointerDown)) {
        pressed = effect.value
        if (!pressed) return draw(tr.state,focus)
      }
      if (effect.is(focusChange)) {focus = effect.value; refresh = true}
      if (effect.is(refreshPreview)) return draw(tr.state,focus,undefined,pressed)
    }
    if (pressed && !tr.docChanged) {
      return focus === value.focused && pressed === value.pressed ? value : {...value,focused:focus,pressed}
    }
    if (!refresh) return value
    const {blocks,edited} = tr.state.field(plan)
    if (tr.docChanged) {
      if (edited == null) return draw(tr.state,focus,undefined,pressed)
      // Changing a heading level or emptying its title can renumber every later heading.
      if (tr.state.facet(context).prefs.numberedHeadings &&
          [blocks[edited],tr.startState.field(plan).blocks[edited]].some(b => /^h[123]$/.test(b.style))) {
        return draw(tr.state,focus,undefined,pressed)
      }
    }

    // Remap untouched ranges with CodeMirror. Only the edited line and the two
    // cursor locations can have different markup visibility after this change.
    const affected = new Set()
    if (tr.docChanged) affected.add(edited)
    const addCursor = pos => affected.add(blockAt(blocks,tr.newDoc.lineAt(pos).number-1))
    if (value.focused) addCursor(tr.changes.mapPos(tr.startState.selection.main.head))
    if (focus) addCursor(tr.state.selection.main.head)
    let decorations = value.decorations.map(tr.changes)
    let atoms = value.atoms.map(tr.changes)
    for (const i of affected) {
      const block = blocks[i]
      if (!block) continue
      const changes = draw(tr.state,focus,[block])
      const {from,to} = block
      const filter = {filterFrom:from,filterTo:to,filter:p => p<from || p>to,sort:true}
      decorations = decorations.update({...filter,add:changes.ranges})
      atoms = atoms.update({...filter,add:changes.atoms})
    }
    return {decorations,atoms,focused:focus,pressed}
  },
  provide: field => [
    EditorView.decorations.from(field, value => value.decorations),
    EditorView.atomicRanges.of(view => view.state.field(field).atoms),
    EditorView.focusChangeEffect.of((_,focus) => focusChange.of(focus)),
  ],
})

// A hidden setext underline renders only a few pixels tall, so its number
// would land on top of the next line's.
const noNumber = new class extends GutterMarker { toDOM() { return document.createElement('span') } }
const quietNumbers = lineNumberMarkers.compute([liveField], state => {
  const quiet = []
  state.field(liveField).decorations.between(0,state.doc.length,(from,to,{spec}) => {
    if (spec.class === 'md-setext') quiet.push(noNumber.range(from))
  })
  return RangeSet.of(quiet,true)
})

const holdWhilePressed = EditorView.domEventHandlers({
  mousedown(event,view) {
    if (event.button !== 0 || view.state.field(liveField).pressed) return false
    view.dispatch({effects:pointerDown.of(true)})
    const events = ['mouseup','blur','dragend','drop']
    const release = () => {
      for (const name of events) window.removeEventListener(name,release)
      try { view.dispatch({effects:pointerDown.of(false)}) } catch {}
    }
    // Listening on window runs after CodeMirror's own mouseup handler on the document.
    for (const name of events) window.addEventListener(name,release)
    return false
  },
})

// Pictures, tables and rows also carry an alignment, but no hidden marker
// before their text, so only text lines take part in these key handlers.
function lineBlock(state,position) {
  const {blocks} = state.field(plan)
  const block = blocks[blockAt(blocks,state.doc.lineAt(position).number-1)]
  return block?.kind === 'line' ? block : undefined
}

// Home, clicks and focus changes must all land on the text side of the
// hidden marker. Handle moving left explicitly so a second Home stays put.
const skipAlignment = EditorState.transactionFilter.of(tr => {
  if (tr.docChanged || !tr.newSelection.main.empty ||
      (!tr.selection && !tr.effects.some(e => e.is(focusChange) && e.value))) return tr
  const {head} = tr.newSelection.main
  const block = lineBlock(tr.startState,head)
  if (!block?.align || head < block.from+block.alignStart || head >= block.from+block.contentStart) return tr
  return [tr,{selection:{anchor:block.from+block.contentStart}}]
})

function alignmentKey(view,key) {
  const {state} = view
  const {head,empty} = state.selection.main
  if (!empty) return false
  const block = lineBlock(state,head)
  const edit = (from,to,insert='') => {
    view.dispatch({changes:{from,to,insert},selection:{anchor:from+insert.length},scrollIntoView:true,
      userEvent:insert ? 'input.type' : 'delete'})
    return true
  }
  if (key === 'Delete') {
    if (head !== state.doc.lineAt(head).to || head >= state.doc.length) return false
    const next = lineBlock(state,head+1)
    if (!next?.align || next.alignStart) return false
    return edit(head,next.from+next.contentStart)
  }
  if (!block?.align) return false
  const start = block.from+block.contentStart
  if (key === 'Enter') {
    if (head < start || (block.style && block.style !== 'blank')) return false
    return edit(head,head,'\n'+alignmentMarker(block.align,state.facet(context).prefs.textAlign))
  }
  if (head !== start) return false
  if (key === 'Backspace') {
    const join = !block.alignStart && block.from > 0 && lineBlock(state,block.from-1)?.align === block.align
    return edit(join ? block.from-1 : block.from+block.alignStart,start)
  }
  const anchor = block.alignStart ? block.from : Math.max(0,block.from-1)
  view.dispatch({selection:{anchor},scrollIntoView:true,userEvent:'select'})
  return true
}

const alignmentKeys = keymap.of(['ArrowLeft','Enter','Backspace','Delete'].map(key =>
  ({key,run:view => alignmentKey(view,key)})))
export const live = [liveField,holdWhilePressed,quietNumbers,skipAlignment,alignmentKeys,selectionDisplay(plan),
  EditorView.editorAttributes.of({class:'mode-live'})]
export const source = [EditorView.editorAttributes.of({class:'mode-source'})]

