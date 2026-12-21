import {undo,redo,isolateHistory} from '@codemirror/commands'
import {EditorView} from '@codemirror/view'
import {DEFAULT_TABLE, FENCE, alignmentMarker, blockAt, blockSource, extraBlankLines, headingPattern, imageAlignment, diagramAlignment, listPattern, markEdit, rowMarker} from './markdown.js'
import {placeTable} from './table-model.js'
import {context,plan} from './live.js'
import {request,inBrowser} from './bridge.js'
import {div, el, field, formDialog, popup, closePopup, icon, span, button, showError, keys, toast} from './ui.js'

export const blocks = [
  ['text','pilcrow','Text','Plain paragraph'],
  ['h1','heading-1','Heading 1','Large heading'],
  ['h2','heading-2','Heading 2','Section heading'],
  ['h3','heading-3','Heading 3','Small heading'],
  ['bullet','list','Bulleted list','Unordered items'],
  ['number','list-ordered','Numbered list','Ordered steps'],
  ['task','square-check','To-do list','Check boxes and tasks'],
  ['quote','quote','Quote','Block quotation'],
  ['callout','lightbulb','Callout','Highlight a tip or note'],
  ['divider','minus','Divider','Horizontal rule'],
  ['table','table-2','Table','Editable rows and columns'],
  ['image','image','Image','Add a local picture'],
  ['code','square-code','Code block','Syntax-highlighted code'],
  ['math','sigma','Math block','LaTeX equation'],
  ['mermaid','workflow','Mermaid diagram','Flowcharts and diagrams'],
  ['link','link','Link','URL or note link'],
  ['filelink','external-link','Link to outside file','A note outside this vault'],
  ['h4','heading-4','Heading 4','Subheading'],
  ['h5','heading-5','Heading 5','Subheading'],
  ['h6','heading-6','Heading 6','Subheading'],
]
const markers = {bold:'**', italic:'*', strike:'~~', inline:'`', highlight:'=='}
const prefixes = {text:'',bullet:'- ',number:'1. ',task:'- [ ] ',quote:'> ',callout:'> [!NOTE] '}
for (let i=1; i<=6; i++) prefixes['h'+i] = '#'.repeat(i) + ' '

export function currentLine(state) {
  const pos = state.selection.main.head
  const {blocks} = state.field(plan)
  const block = blocks[blockAt(blocks,state.doc.lineAt(pos).number-1)]
  return block?.kind === 'line' ? (block.style || 'text') : block?.kind || 'text'
}

// Pictures, tables and diagrams each have their own default, apart from text.
// A row of pictures and diagrams follows the picture setting.
export function defaultAlignment(prefs,block) {
  const key = {image:'imageAlign',row:'imageAlign',table:'tableAlign',mermaid:'diagramAlign'}[block?.kind]
  return key ? prefs[key] : prefs.textAlign
}

export function currentAlignment(state) {
  const {blocks} = state.field(plan)
  const block = blocks[blockAt(blocks,state.doc.lineAt(state.selection.main.head).number-1)]
  return block?.align || defaultAlignment(state.facet(context).prefs,block)
}

export function alignText(view,value) {
  const {state} = view, {from,to,empty} = state.selection.main
  const {blocks} = state.field(plan)
  const first = blockAt(blocks,state.doc.lineAt(from).number-1)
  const last = blockAt(blocks,state.doc.lineAt(empty ? to : to-1).number-1)
  const changes = []
  const prefs = state.facet(context).prefs
  for (const block of blocks.slice(first,last+1)) {
    const defaultAlign = defaultAlignment(prefs,block)
    if ((block.align || defaultAlign) === value) continue
    const change = alignmentChange(state,block,value,defaultAlign)
    if (change) changes.push(change)
  }
  if (changes.length) {
    const change = state.changes(changes)
    view.dispatch({changes:change,selection:{anchor:change.mapPos(from,1),head:change.mapPos(to,1)},
      annotations:isolateHistory.of('full'),scrollIntoView:true,userEvent:'input'})
  }
  view.focus()
}

// Text lines carry the marker before their content. Pictures carry it after
// the image, tables in their metadata comment and rows in the opening comment.
function alignmentChange(state,block,value,defaultAlign) {
  const {from,to,kind} = block
  if (kind === 'line') {
    const offset = from + (block.alignStart ?? block.contentStart)
    return {from:offset,to:from+block.contentStart,insert:alignmentMarker(value,defaultAlign)}
  }
  const marker = value === defaultAlign ? '' : value
  if (kind === 'image') return {from,to,insert:imageAlignment(state.sliceDoc(from,to),value,defaultAlign)}
  if (kind === 'table') return {from,to,insert:placeTable(state.sliceDoc(from,to),block.data,marker)}
  if (kind === 'row') return {from,to:state.doc.lineAt(from).to,insert:rowMarker(marker)}
  if (kind === 'mermaid' && block.closed) {
    const line = state.doc.lineAt(from)
    return {from,to:line.to,insert:diagramAlignment(line.text,marker)}
  }
  return null
}

export function insert(view, from, to, text, anchor, head = anchor) {
  view.dispatch({changes:{from,to,insert:text},selection:{anchor,head},scrollIntoView:true,
    annotations:isolateHistory.of('full'),userEvent:'input'})
  view.focus()
}

function toggleMark(view, delimiter) {
  const {state} = view
  const {from,to} = state.selection.main
  const edit = markEdit((a,b) => state.sliceDoc(a,b),from,to,delimiter)
  if (edit.insert == null) {
    view.dispatch({selection:{anchor:edit.anchor}})
    view.focus()
  } else insert(view,edit.from,edit.to,edit.insert,edit.anchor,edit.head)
}

function togglePrefix(view, id) {
  const {doc,selection} = view.state
  const {from,to,empty} = selection.main
  const first = doc.lineAt(from), last = doc.lineAt(empty ? from : to-1)
  const lines = []
  for (let n=first.number; n<=last.number; n++) lines.push(doc.line(n))
  const prefix = text => text.match(headingPattern)?.[0] ||
    text.match(listPattern)?.[0] || text.match(/^> *(?:\[![\w-]+\] *)?/)?.[0] || ''
  const remove = id !== 'text' && lines.every(l => {
    const prev = prefix(l.text)
    return id === 'task' ? /\[[ xX]\]/.test(prev) : id === 'number' ? /^\d+[.)]/.test(prev) : prev === prefixes[id]
  })
  const changes = lines.map((line,i) => {
    const size = prefix(line.text).length
    let replacement = prefixes[id]
    if (id === 'number') replacement = (i+1) + '. '
    if (id === 'callout' && i > 0) replacement = '> '
    return {from:line.from,to:line.from + size, insert:remove ? '' : replacement}
  })
  const set = view.state.changes(changes)
  const cursor = Math.max(first.from + changes[0].insert.length, set.mapPos(from,1))
  view.dispatch({changes:set, selection:empty ? {anchor:cursor} :
    {anchor:cursor, head:set.mapPos(to,1)},scrollIntoView:true,annotations:isolateHistory.of('full')})
  view.focus()
}

function addBlock(view, text, relativeCaret) {
  const {doc,selection} = view.state
  const {from,to} = selection.main
  const line = doc.lineAt(from)
  const before = line.from !== from ? '\n\n' :
    line.number > 1 && doc.line(line.number-1).text.trim() ? '\n' : ''
  const suffix = doc.lineAt(to).to !== to || to === doc.length ? '\n\n' : '\n'
  const content = before + text + suffix
  insert(view,from,to,content,relativeCaret == null ? from + content.length : from+before.length+relativeCaret)
  return from + before.length
}

// Copy a chosen, pasted or dropped picture next to the note and return its
// Markdown, or nothing when the person cancels.
export async function chooseImage(view, file) {
  if (!file && inBrowser()) {
    const picker = el('input')
    picker.type = 'file'
    picker.accept = 'image/png,image/jpeg,image/gif,image/webp,image/bmp'
    const chosen = await new Promise(resolve => {
      picker.onchange = () => resolve(picker.files[0])
      picker.click()
    })
    if (!chosen || !view.dom.isConnected) return null
    file = chosen
  }
  const note = view.state.facet(context).path()
  let result
  if (file) {
    if (file.size > 24*1024*1024) throw Error('Choose an image up to 24 MB.')
    const data = await new Promise((resolve,reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1])
      reader.onerror = () => reject(Error('Could not read this image.'))
      reader.readAsDataURL(file)
    })
    result = await request('paste_image',{note,data,name:file.name || 'Pasted image.png'})
  } else result = await request('choose_image',{note})
  if (!result || !view.dom.isConnected) return null
  return '![' + result.alt + '](' + result.url + ')'
}

// Link to any file on this computer with a relative path, inside or outside the vault.
async function fileLink(view, from, to) {
  const note = view.state.facet(context).path()
  const place = result => {
    if (!result || !view.dom.isConnected) return
    const label = view.state.sliceDoc(from,to) || result.label.replace(/[\[\]]/g,'\\$&')
    const text = '[' + label + '](' + result.url + ')'
    insert(view,from,to,text,from+text.length)
  }
  if (!inBrowser()) return place(await request('choose_link',{note}))
  const path = field('/home/you/Notes/Plan.md')
  formDialog('Link to outside file',[
    el('label','form-label','File path',path),
    el('p','dialog-message','Enter the full path of a note on the computer running Paper Kite. The link is saved as a relative path.'),
  ],'Insert link',async () => {
    if (!path.value.trim()) throw Error('Enter a file path.')
    place(await request('link_path',{note,target:path.value.trim()}))
  })
}

async function image(view, file) {
  const text = await chooseImage(view,file)
  if (text) addBlock(view,text)
}

export function pasteImage(view, event) {
  if (view.state.readOnly) return false
  const transfer = event.clipboardData || event.dataTransfer
  const file = Array.from(transfer?.files || []).find(item => item.type.startsWith('image/'))
  if (!file) return false
  event.preventDefault()
  if (event.type === 'drop') {
    const pos = view.posAtCoords({x:event.clientX,y:event.clientY})
    if (pos != null) view.dispatch({selection:{anchor:pos}})
  }
  image(view,file).catch(showError)
  return true
}

export function format(view, id) {
  if (!view || view.state.readOnly) return false
  const grid = document.activeElement?.closest('.md-table')?.grid
  const inTable = grid && grid.view === view
  if (inTable && Object.hasOwn(markers,id)) {
    grid.toggleMark(markers[id])
    return true
  }
  if (inTable && !['undo','redo','link'].includes(id)) grid.leave()
  const {from,to} = view.state.selection.main
  if (id === 'undo' || id === 'redo') {
    const action = id === 'undo' ? undo : redo
    action(view)
    view.focus()
  } else if (id === 'cleanup') {
    const changes = extraBlankLines(view.state.field(plan))
    if (changes.length) {
      view.dispatch({changes,annotations:isolateHistory.of('full'),userEvent:'delete.cleanup',scrollIntoView:true})
      toast('Removed extra blank lines')
    } else toast('No extra blank lines')
    view.focus()
  } else if (Object.hasOwn(markers,id)) toggleMark(view,markers[id])
  else if (Object.hasOwn(prefixes,id)) togglePrefix(view,id)
  else if (id === 'link') {
    const input = inTable && grid.cells[grid.start.row][grid.start.col].firstElementChild
    const start = input?.selectionStart, end = input?.selectionEnd
    const text = field('Link text',input ? input.value.slice(start,end) : view.state.sliceDoc(from,to))
    const url = field('https://… or a note path')
    formDialog('Insert link',[
      el('label','form-label','Text',text),el('label','form-label','Destination',url),
    ],'Insert link',() => {
      const href = url.value.trim().replace(/ /g,'%20')
      if (!href) throw Error('Enter a web address or a note path.')
      const str = '[' + (text.value || href) + '](' + href + ')'
      if (input) {
        input.setRangeText(str,start,end,'end')
        input.focus()
        input.oninput()
      } else insert(view,from,to,str,from+str.length)
    })
    if (text.value) url.focus()
  } else if (id === 'filelink') {
    fileLink(view,from,to).catch(showError)
  } else if (id === 'table') {
    const pos = addBlock(view,DEFAULT_TABLE)
    requestAnimationFrame(() => {
      const table = Array.from(view.dom.querySelectorAll('.md-table')).find(t => t.grid?.from === pos)
      table?.grid.focus(0,0)
    })
  } else if (id === 'divider') addBlock(view,'---')
  else if (id === 'image') image(view).catch(showError)
  else if (id === 'code') {
    const body = view.state.sliceDoc(from,to)
    addBlock(view,FENCE + '\n' + body + '\n' + FENCE,4)
  } else if (id === 'math' || id === 'mermaid') {
    const sample = id === 'math' ? 'E = mc^2' : 'flowchart LR\n  Idea --> Draft --> Review --> Publish'
    const body = view.state.sliceDoc(from,to) || sample
    const opening = id === 'math' ? '$$' : FENCE + 'mermaid'
    const text = blockSource(opening + '\n\n' + (id === 'math' ? '$$' : FENCE),body)
    const pos = addBlock(view,text)
    if (view.dom.classList.contains('mode-source')) {
      const anchor = pos + text.indexOf('\n') + 1
      view.dispatch({selection:{anchor,head:anchor+body.length},scrollIntoView:true})
    } else requestAnimationFrame(() => {
      if (!view.dom.isConnected) return
      const block = Array.from(view.dom.querySelectorAll('.md-' + id)).find(node => view.posAtDOM(node) === pos)
      block?.preview?.edit()
    })
  } else return false
  return true
}

let slash = null
function clear() {
  if (slash) closePopup()
}

function choose(index) {
  if (!slash) return
  const {view,items,from,to} = slash
  const id = items[index]?.[0]
  clear()
  if (!id) return
  view.dispatch({changes:{from,to},selection:{anchor:from},userEvent:'delete'})
  format(view,id)
}

function moveSelection(index) {
  if (!slash) return
  const {entries} = slash
  entries[slash.index]?.classList.remove('highlight')
  slash.index = (index+entries.length)%entries.length
  entries[slash.index].classList.add('highlight')
  entries[slash.index].scrollIntoView({block:'nearest'})
}

export function navigateSlash(event, view) {
  if (slash?.view !== view) return false
  if (event.key === 'ArrowUp') moveSelection(slash.index-1)
  else if (event.key === 'ArrowDown') moveSelection(slash.index+1)
  else if (event.key === 'Enter' || event.key === 'Tab') choose(slash.index)
  else if (event.key === 'Escape') clear()
  else return false
  event.preventDefault()
  return true
}

export function updateSlash(update) {
  if (!update.docChanged && !update.selectionSet) return
  const {view,state} = update
  const {head,empty} = state.selection.main
  const existed = slash?.view === view
  if (existed) clear()
  if (!view.hasFocus || !empty || (!existed && !update.docChanged)) return
  const match = state.sliceDoc(state.doc.lineAt(head).from,head).match(/(?:^|\s)\/([\w-]*)$/)
  if (!match || ['code','mermaid','math','table'].includes(currentLine(state))) return
  const query = match[1].toLowerCase()
  const items = blocks.filter(([id,,title,hint]) =>
    [id,title,hint].some(s => s.toLowerCase().includes(query)) || (id === 'task' && 'checkbox'.includes(query)))
  if (!items.length) return
  requestAnimationFrame(() => {
    if (state.doc !== view.state.doc || !view.hasFocus || view.state.selection.main.head !== head) return
    const rect = view.coordsAtPos(head)
    if (!rect) return
    const panel = div('slash-list',div('menu-label','Insert block'))
    const entries = items.map(([id,name,title,hint],index) => {
      const row = button(title,() => choose(index),'choice block-choice',
        span('block-symbol',icon(name,18)),div('',div('choice-title',title),div('choice-description',hint)))
      row.onmousemove = () => moveSelection(index)
      panel.append(row)
      return row
    })
    panel.onmousedown = e => e.preventDefault()
    popup(panel,rect,'left',() => slash = null)
    slash = {view,from:head-query.length-1,to:head,index:0,items,entries}
    moveSelection(0)
  })
}

export function goTo(view, position, center = false) {
  if (!view) return
  const pos = Math.min(view.state.doc.length,Math.max(0,position))
  view.dispatch({selection:{anchor:pos}, effects:EditorView.scrollIntoView(pos,{y:center ? 'center':'start',yMargin:26})})
  view.focus()
}

export function toolbarItems(id) {
  const entries = {
    undo:['undo-2','Undo','Ctrl+Z'], redo:['redo-2','Redo','Ctrl+Shift+Z'],
    bold:['bold','Bold','Ctrl+B'],italic:['italic','Italic','Ctrl+I'],
    strike:['strikethrough','Strikethrough','Ctrl+Shift+X'], inline:['code','Inline code','Ctrl+E'],
    highlight:['highlighter','Highlight'],link:['link','Insert link','Ctrl+L'],
    cleanup:['brush-cleaning','Remove extra blank lines'],
  }
  const [,name,title] = blocks.find(item => item[0] === id) || []
  const [symbol,label,shortcut] = entries[id] || [name,title]
  return [symbol, label, shortcut ? label + '  ' + keys(shortcut) : label]
}

