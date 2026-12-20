import {WidgetType} from '@codemirror/view'
import katex from 'katex'
import DOMPurify from 'dompurify'
import {request, copy} from './bridge.js'
import {isolateHistory} from '@codemirror/commands'
import {imageWidth, diagramWidth, FENCE, blockSource, itemAlignment, plainItem, alignedItem, rowSource, ROW_LIMIT} from './markdown.js'
import {chooseImage} from './format.js'
import {clamp} from './table-model.js'
import {el, div, span, button, icon, iconButton, drag, field, formDialog, toast, menu, shortcut} from './ui.js'

let diagramLoader
let diagramId = 0

function mermaid() {
  if (!diagramLoader) diagramLoader = new Promise((resolve, reject) => {
    const script = el('script')
    script.src = 'mermaid.js'
    script.onload = () => window.mermaid ? resolve(window.mermaid) : reject(Error('Mermaid could not start.'))
    script.onerror = () => reject(Error('The offline diagram library could not be loaded.'))
    document.head.append(script)
  })
  return diagramLoader
}

export async function renderDiagram(source) {
  const lib = await mermaid()
  const root = document.documentElement
  const styles = getComputedStyle(root)
  const color = token => styles.getPropertyValue('--' + token).trim()
  lib.initialize({startOnLoad:false, securityLevel:'strict', htmlLabels:false,
    suppressErrorRendering:true, maxTextSize:50000, fontFamily:'Inter, sans-serif',
    theme:'base',
    themeVariables:{darkMode:root.style.colorScheme === 'dark', background:color('base'),
      primaryColor:color('sky-bg'),primaryTextColor:color('ink'),
      primaryBorderColor:color('accent-line'),lineColor:color('soft'),
      secondaryColor:color('lilac-bg'),tertiaryColor:color('butter-bg'),
      textColor:color('ink'),edgeLabelBackground:color('base'),fontFamily:'Inter, sans-serif'}})
  const {svg} = await lib.render('kiteGraph' + ++diagramId, source)
  // Drop external links and interactive hooks even when enabled in diagram source.
  const fragment = DOMPurify.sanitize(svg, {USE_PROFILES:{svg:true,svgFilters:true},
    ADD_TAGS:['style'], FORBID_TAGS:['a','foreignObject','image','script','use'], RETURN_DOM_FRAGMENT:true})
  return fragment
}

// Show a diagram at its saved width, or at its natural width, never wider
// than the space it has.
export function sizeDiagram(svg, width) {
  const natural = svg.viewBox?.baseVal?.width || Number(svg.getAttribute('viewBox')?.split(/[\s,]+/)[2]) || 0
  const size = Math.round(width || natural)
  if (!size) return
  svg.style.width = size + 'px'
  svg.style.maxWidth = '100%'
}

// The corner handle, size tip and reset control shared by pictures and diagrams.
// `target` returns the element whose width changes; `save` writes a width, 0 to reset.
function resizeControls(view, box, width, {target, limit, save}) {
  const grip = iconButton('expand', 'Resize', null, 'image-handle', 14)
  const tip = span('image-size')
  const reset = iconButton('rotate-ccw','Reset size',() => save(0),'image-reset',15)
  reset.hidden = !width
  grip.onclick = event => event.stopPropagation()
  grip.onmousedown = e => {
    const node = target()
    if (!node) return
    const size = Math.round(node.getBoundingClientRect().width)
    let current = size
    box.classList.add('resizing')
    drag(e, 'nwse-resize', event => {
      current = clamp(Math.round(size + event.clientX - e.clientX), 48, Math.max(limit(), 48))
      node.style.width = current + 'px'
      tip.textContent = current + ' px'
      view.requestMeasure()
    }, () => {
      box.classList.remove('resizing')
      if (size !== current) save(current)
    })
  }
  grip.onkeydown = e => {
    const node = target()
    if (!node || !['ArrowLeft','ArrowRight'].includes(e.key)) return
    e.preventDefault()
    save(clamp(Math.round(node.getBoundingClientRect().width) + (e.key === 'ArrowLeft' ? -16 : 16), 48, limit()))
  }
  box.append(grip,tip,reset)
  return {reset}
}

// Adding to a row redraws its widget. Reuse pictures and drawings already
// shown so the redraw doesn't blank them and reflow the note.
const images = new Map(), diagrams = new Map()
function remember(cache, key, value, limit) {
  cache.delete(key)
  cache.set(key,value)
  if (cache.size > limit) cache.delete(cache.keys().next().value)
}

function loadImage(image, path, url, failure) {
  const key = path + '\n' + url
  const known = images.get(key)
  const show = ({data,width,height}) => {
    // Reserve the picture's shape before it decodes.
    if (width && height) Object.assign(image,{width,height})
    image.src = data
  }
  if (known) return show(known)
  request('image',{note:path,url}).then(data => {
    image.addEventListener('load',() => {
      if (data.length < 8e6) remember(images,key,{data,width:image.naturalWidth,height:image.naturalHeight},24)
    },{once:true})
    show({data})
  }).catch(failure)
}

function diagramKey(source) {
  const root = document.documentElement
  return [root.dataset.tones,root.style.colorScheme,source].join('\n')
}

async function diagramNode(source) {
  const key = diagramKey(source)
  if (diagrams.has(key)) return diagrams.get(key).cloneNode(true)
  const fragment = await renderDiagram(source)
  remember(diagrams,key,fragment.cloneNode(true),40)
  return fragment
}

export function renderMath(target, source, displayMode = true) {
  katex.render(source, target, {throwOnError:true, displayMode, trust:false, strict:'ignore', maxSize:20})
}

function codeDialog(body, language, save) {
  const label = 'Code block'
  const input = el('textarea', 'field code-input')
  input.setAttribute('aria-label', label + ' source')
  input.value = body
  input.spellcheck = false
  const content = []
  const lang = field('Language', language)
  content.push(el('label','form-label','Language',lang))
  content.push(input)
  const panel = formDialog(label, content, 'Apply', () => {
    const language = lang.value.trim()
    if (!/^[a-z0-9_+.#-]*$/i.test(language)) throw Error('Enter a language such as python or js.')
    const fence = FENCE + '`'.repeat(Math.max(0,
      ...(input.value.match(/^`{3,}/gm) || []).map(run => run.length - 2)))
    save(fence + language + '\n' + input.value + '\n' + fence)
  }, {classes:'source-dialog'})
  input.focus()
  input.select()
  input.onkeydown = e => {
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault()
      input.setRangeText('  ',input.selectionStart,input.selectionEnd,'end')
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      panel.querySelector('button[type=submit]').click()
    }
  }
}

const calloutIcons = {
  note:'info', tip:'lightbulb', success:'circle-check', warning:'triangle-alert',
  important:'circle-alert', danger:'octagon-alert', question:'circle-help', example:'list',
  quote:'quote', hint:'lightbulb', caution:'triangle-alert', error:'circle-x',
}

export class Marker extends WidgetType {
  constructor(kind, label = '') { super(); this.kind = kind; this.label = label }
  eq(other) { return this.kind === other.kind && this.label === other.label }
  toDOM(view) {
    if (this.kind === 'heading-number') return span('heading-number',this.label+' ')
    if (this.kind === 'bullet' || this.kind === 'number') {
      const marker = this.kind === 'bullet' ? span('list-dot','•') : span('list-number',this.label)
      if (view) marker.onclick = () => {
        view.dispatch({selection:{anchor:view.posAtDOM(marker)}})
        view.focus()
      }
      return marker
    }
    if (this.kind === 'callout') {
      const change = type => {
        const line = view.state.doc.lineAt(view.posAtDOM(node))
        const match = line.text.match(/\[![\w-]+\]/)
        if (!match) return
        const from = line.from + match.index
        view.dispatch({changes:{from,to:from+match[0].length,insert:'[!'+type.toUpperCase()+']'},userEvent:'input'})
        view.focus()
      }
      const node = iconButton(calloutIcons[this.label] || 'info','Change callout type',() => {
        menu(node,Object.entries(calloutIcons).slice(0,9).map(([type,name]) =>
          [name,type[0].toUpperCase()+type.slice(1),()=>change(type)]),'left')
      },'callout-icon',18)
      return node
    }
    if (this.kind === 'formula') {
      const result = span('inline-math')
      if (view) result.onclick = () => {
        view.dispatch({selection:{anchor:view.posAtDOM(result)+1}})
        view.focus()
      }
      try { renderMath(result,this.label,false) } catch { result.textContent = '$' + this.label + '$' }
      return result
    }
    const rule = span('horizontal-rule')
    if (view) rule.onclick = () => {
      view.dispatch({selection:{anchor:view.posAtDOM(rule)}})
      view.focus()
    }
    return rule
  }
}

export class Checkbox extends WidgetType {
  constructor(position, checked) { super(); this.position = position; this.checked = checked }
  eq(other) { return this.position === other.position && this.checked === other.checked }
  toDOM(view) {
    const input = el('input', 'task-box')
    input.type = 'checkbox'
    input.checked = this.checked
    input.disabled = !view || view.state.readOnly
    input.setAttribute('aria-label', this.checked ? 'Mark incomplete' : 'Mark complete')
    input.onmousedown = e => e.preventDefault()
    input.onchange = () => {
      const from = view.posAtDOM(input) + this.position
      view.dispatch({changes:{from,to:from+1,insert:input.checked ? 'x' : ' '},userEvent:'input'})
    }
    return input
  }
}

export class CodeHeader extends WidgetType {
  constructor(block, raw) { super(); this.block = block; this.raw = raw }
  eq(other) { return this.raw === other.raw }
  toDOM(view) {
    const {lang,body} = this.block
    const label = button('Edit code block', () => {
      const from = view.posAtDOM(header)
      codeDialog(body,lang, insert => view.dispatch({changes:{from,to:from+this.raw.length,insert},userEvent:'input'}))
    },
      'code-lang', icon('code', 15), lang || 'Plain text', icon('chevron-down',13))
    label.disabled = view.state.readOnly
    const header = span('code-actions', label, iconButton('copy', 'Copy code', () => {
      copy(body)
      toast('Code copied')
    }, '', 15))
    header.onclick = event => {
      if (event.target !== header) return
      view.dispatch({selection:{anchor:view.posAtDOM(header)}})
      view.focus()
    }
    return header
  }
}

// The input stays mounted across CodeMirror transactions, including while an
// IME is composing. Only the Markdown document owns the saved source.
class InlinePreview {
  constructor(view, {kind,body,width,align}, raw, options = {}) {
    this.view = view
    this.options = options
    this.width = width || 0
    this.kind = kind
    this.raw = raw
    this.generation = 0
    const math = kind === 'math'
    const label = math ? 'Math block' : 'Mermaid diagram'
    this.root = div('preview-block md-' + kind)
    this.root.contentEditable = 'false'
    this.root.preview = this
    if (align && !options.locate) this.root.dataset.place = align
    this.content = div('preview-content')
    const drawn = !math && body.trim() && diagrams.get(diagramKey(body))
    if (drawn) {
      const result = div('',drawn.cloneNode(true))
      const svg = result.querySelector('svg')
      if (svg) sizeDiagram(svg,this.width)
      this.content.append(result)
      this.shown = body
    } else if (!math && body.trim()) {
      const pending = div('diagram-pending','Rendering diagram…')
      pending.setAttribute('role','status')
      this.content.append(pending)
    }
    this.editButton = iconButton('pencil','Edit ' + (math ? 'math' : 'diagram'),() => this.edit(),'edit-block',15)
    const copyButton = iconButton('copy','Copy '+(math ? 'equation' : 'diagram')+' source',
      () => this.copySource(),'edit-block copy-preview',15)
    this.content.onclick = () => {
      if (!this.root.classList.contains('editing')) this.edit()
    }
    this.input = el('textarea','block-input code-input')
    this.input.setAttribute('aria-label',label + ' source')
    this.input.spellcheck = false
    this.input.rows = math ? 1 : 3
    this.input.value = body
    this.input.placeholder = math ? 'Enter a LaTeX equation' : 'Enter Mermaid syntax'
    this.input.oninput = () => this.commit()
    this.input.onkeydown = event => {
      if (event.isComposing) return
      if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault()
        this.input.setRangeText('  ',this.input.selectionStart,this.input.selectionEnd,'end')
        this.commit()
      }
      if (event.key === 'Escape' || (event.key === 'Enter' && (event.ctrlKey || event.metaKey))) {
        event.preventDefault()
        this.done()
      }
    }
    const done = button('Finish editing ' + (math ? 'math' : 'diagram'),() => this.done(),
      'block-done',icon('check',14),'Done')
    const head = div('block-heading',icon(math ? 'sigma' : 'workflow',15),math ? 'LaTeX' : 'Mermaid',
      div('flex-space'),shortcut('Ctrl+Enter'),done)
    this.source = div('block-source',head,this.input)
    this.editButton.hidden = view.state.readOnly
    this.root.append(this.content,this.editButton,copyButton)
    if (kind === 'mermaid' && !view.state.readOnly) {
      this.sizing = resizeControls(view,this.root,this.width,{
        target:() => this.content.querySelector('svg'),
        limit:() => options.limit ? options.limit() : view.contentDOM.clientWidth,
        save:width => this.saveWidth(width),
      })
      if (!options.locate) this.root.append(besideButton(view,this.root,() => this.raw,() => this.at()))
    }
    this.preview()
  }

  // Keep this widget mounted: the next render only needs the new width.
  saveWidth(width) {
    const {view,raw} = this
    const from = this.at()
    if (view.state.sliceDoc(from,from+raw.length) !== raw) return stale()
    const next = diagramWidth(raw,width)
    this.width = width
    this.raw = next
    this.sizing.reset.hidden = !width
    view.dispatch({changes:{from,to:from+raw.length,insert:next},annotations:isolateHistory.of('full'),userEvent:'input'})
    const svg = this.content.querySelector('svg')
    if (svg) {
      svg.style.width = ''
      sizeDiagram(svg,width)
    }
    view.requestMeasure()
  }

  // A diagram inside a row starts part way into the row's widget.
  at() {
    return this.options.locate ? this.options.locate() : this.view.posAtDOM(this.root)
  }

  edit() {
    if (this.view.state.readOnly) return
    for (const other of this.view.dom.querySelectorAll('.preview-block.editing')) {
      if (other !== this.root) other.preview.close()
    }
    const from = this.at()
    this.view.dispatch({selection:{anchor:from}})
    this.root.closest('.media-cell')?.classList.add('editing')
    this.root.closest('.media-row')?.classList.add('wrapping')
    this.root.prepend(this.source)
    this.editButton.hidden = true
    this.root.classList.add('editing')
    this.resize()
    this.input.focus({preventScroll:true})
    this.input.select()
    this.source.scrollIntoView({block:'nearest'})
  }

  async copySource() {
    await copy(this.input.value)
    toast('Source copied')
  }

  remove() {
    const {root,view,raw} = this
    if (!root.isConnected) return
    if (this.options.remove) return this.options.remove()
    const from = this.at()
    if (view.state.sliceDoc(from,from+raw.length) !== raw) return
    const to = Math.min(view.state.doc.length,from+raw.length+1)
    view.dispatch({changes:{from,to},selection:{anchor:from},userEvent:'delete'})
    view.focus()
  }

  close() {
    this.source.remove()
    this.editButton.hidden = false
    this.root.classList.remove('editing')
    this.root.closest('.media-cell')?.classList.remove('editing')
    this.root.closest('.media-row')?.classList.remove('wrapping')
    this.view.requestMeasure()
  }

  done() {
    this.close()
    const from = this.at()
    const end = this.options.end ? this.options.end() : from + this.raw.length
    const pos = end < this.view.state.doc.length ? end+1 : from
    this.view.dispatch({selection:{anchor:pos}})
    this.view.focus()
    this.view.requestMeasure()
  }

  resize() {
    this.input.style.height = 'auto'
    this.input.style.height = this.input.scrollHeight + 'px'
    this.view.requestMeasure()
  }

  commit() {
    const {view,raw,input,root} = this
    const from = this.at()
    if (view.state.sliceDoc(from,from+raw.length) !== raw) {
      toast('This block changed. Reopen it to edit.')
      return
    }
    const next = blockSource(raw,input.value)
    if (next === raw) return
    // Keep the original fences and map cursors in other panes to the edit.
    let start = 0, suffix = 0
    const limit = Math.min(raw.length,next.length)
    while (start < limit && raw[start] === next[start]) start++
    while (suffix < limit-start && raw[raw.length-1-suffix] === next[next.length-1-suffix]) suffix++
    this.raw = next
    view.dispatch({changes:{from:from+start,to:from+raw.length-suffix,insert:next.slice(start,next.length-suffix)},
      userEvent:'input.type'})
    if (!root.isConnected) return
    this.resize()
    this.preview(true)
  }

  preview(typing=false) {
    const {content,kind} = this
    const token = ++this.generation
    const source = this.input.value
    clearTimeout(this.timer)
    if (!typing && this.shown === source) return
    const render = async () => {
      if (!this.root.isConnected || token !== this.generation) return
      try {
        const result = div('')
        if (!source.trim()) result.append(span('empty-block',kind === 'math' ? 'Empty equation' : 'Empty diagram'))
        else if (kind === 'math') renderMath(result,source)
        else {
          result.append(await diagramNode(source))
          const svg = result.querySelector('svg')
          if (svg) sizeDiagram(svg,this.width)
        }
        if (this.generation !== token || !this.root.isConnected) return
        content.classList.remove('preview-error')
        content.replaceChildren(result)
      } catch (error) {
        if (this.generation !== token || !this.root.isConnected) return
        const message = String(error.message || error).split('\n').slice(0,4).join('\n')
        content.classList.add('preview-error')
        content.replaceChildren(icon('circle-alert'),span('',message.slice(0,360)))
      }
      this.view.requestMeasure()
    }
    this.timer = setTimeout(render, typing && kind === 'mermaid' ? 260 : 0)
  }
}

export class PreviewBlock extends WidgetType {
  constructor(block, raw, path, theme) {
    super()
    this.block = block
    this.raw = raw
    this.path = path
    this.theme = theme
  }
  eq(other) {
    return this.path === other.path && this.raw === other.raw && this.theme === other.theme
  }
  get estimatedHeight() {
    return this.block.kind === 'math' ? 88 : 220
  }
  updateDOM(dom) {
    if (!dom.preview || dom.preview.raw !== this.raw) return false
    if (this.block.kind === 'mermaid') dom.preview.preview(true)
    return true
  }
  destroy(dom) {
    if (dom.preview) clearTimeout(dom.preview.timer)
  }
  toDOM(view) {
    const {kind} = this.block
    if (kind !== 'image') return new InlinePreview(view,this.block,this.raw).root
    const root = div('preview-block md-' + kind)
    root.contentEditable = 'false'
    root.onclick = event => {
      if (event.target.closest('button')) return
      view.dispatch({selection:{anchor:view.posAtDOM(root)+2}})
      view.focus()
    }
    const replace = insert => {
      if (!root.isConnected) return
      const from = view.posAtDOM(root), to = from + this.raw.length
      if (view.state.sliceDoc(from,to) !== this.raw) {
        toast('This block changed. Open it again to edit.')
        return
      }
      view.dispatch({changes:{from,to,insert},userEvent:'input'})
    }
    const failure = error => {
      root.classList.add('preview-error')
      root.replaceChildren(icon('circle-alert'), span('', error.message.split('\n').slice(0,3).join('\n')))
      view.requestMeasure()
    }
    const {url, width, alt, title, align} = this.block
    if (align) root.dataset.place = align
    const image = el('img')
    image.alt = alt
    image.title = title
    image.draggable = false
    const wrapper = div('picture',image)
    if (width) wrapper.style.width = width + 'px'
    if (!view.state.readOnly) {
      resizeControls(view,wrapper,width,{target:() => wrapper,limit:() => root.clientWidth,
        save:size => replace(imageWidth(this.raw,size))})
      wrapper.append(besideButton(view,root,() => this.raw,() => view.posAtDOM(root)))
    }
    root.append(wrapper)
    image.onload = () => view.requestMeasure()
    image.onerror = () => failure(Error('Could not display this image.'))
    loadImage(image,this.path,url,failure)
    return root
  }
}

const DIAGRAM = FENCE + 'mermaid\nflowchart LR\n  Idea --> Draft --> Review\n' + FENCE

function stale() {
  toast('This block changed. Open it again to edit.')
}

// Open the source editor of a diagram that an edit has just added to a row.
function editRowItem(view, from, index) {
  requestAnimationFrame(() => {
    if (!view.dom.isConnected) return
    const row = Array.from(view.dom.querySelectorAll('.media-row-block'),node => node.row).find(r => r?.from === from)
    row?.cells[index]?.preview?.edit()
  })
}

function addMenu(button, choose) {
  menu(button,[['image','Picture',() => choose('image')],['workflow','Mermaid diagram',() => choose('mermaid')]],'left')
}

async function newItem(view, choice) {
  return choice === 'image' ? await chooseImage(view) : DIAGRAM
}

// The plus beside a lone picture or diagram turns it into a two-item row.
function besideButton(view, root, raw, locate) {
  const node = iconButton('plus','Add a picture or diagram beside',() => addMenu(node,async choice => {
    try {
      const item = await newItem(view,choice)
      if (!item || !root.isConnected) return
      const source = raw(), from = locate()
      if (view.state.sliceDoc(from,from+source.length) !== source) return stale()
      const insert = rowSource([plainItem(source),item],itemAlignment(source))
      view.dispatch({changes:{from,to:from+source.length,insert},annotations:isolateHistory.of('full'),userEvent:'input'})
      if (choice === 'mermaid') editRowItem(view,from,1)
    } catch (error) { toast(error.message || String(error)) }
  }),'add-beside',15)
  node.onmousedown = event => event.preventDefault()
  return node
}

class MediaRow {
  constructor(view, block, raw, path, theme) {
    this.view = view
    this.path = path
    this.theme = theme
    this.root = div('media-row-block')
    this.root.contentEditable = 'false'
    this.root.row = this
    this.list = div('media-row')
    this.root.append(this.list)
    this.build(block,raw)
  }

  get from() { return this.view.posAtDOM(this.root) }

  // Item positions are relative to the row, so they hold after edits above it.
  offset(i) { return this.block.items[i].from - this.block.from }
  source(i) {
    const item = this.block.items[i]
    return this.raw.slice(item.from - this.block.from, item.to - this.block.from)
  }

  build(block, raw) {
    this.block = block
    this.raw = raw
    this.place(block.align)
    const editable = !this.view.state.readOnly
    this.cells = block.items.map((item,i) => this.cell(item,i,editable))
    this.list.replaceChildren(...this.cells.map(cell => cell.node))
    this.list.dataset.count = block.items.length
    if (editable && block.items.length < ROW_LIMIT) {
      const add = iconButton('plus','Add a picture or diagram to this row',() => addMenu(add,choice => this.add(choice)),
        'add-beside',15)
      add.onmousedown = event => event.preventDefault()
      this.cells[this.cells.length-1].node.append(add)
    }
  }

  place(align) {
    if (align) this.root.dataset.place = align
    else delete this.root.dataset.place
  }

  // Keep a diagram's source editor mounted while its own typing updates the row.
  update(block, raw) {
    const old = this.block.items
    if (block.items.length !== old.length || block.items.some((item,i) => item.kind !== old[i].kind)) return false
    const fresh = block.items.map(item => raw.slice(item.from - block.from, item.to - block.from))
    if (fresh.some((text,i) => text !== (this.cells[i].preview?.raw ?? this.source(i)))) return false
    this.block = block
    this.raw = raw
    this.place(block.align)
    return true
  }

  cell(item, index, editable) {
    const {view} = this
    const node = div('media-cell')
    const cell = {node}
    if (item.kind === 'image') {
      const image = el('img')
      image.alt = item.alt
      image.title = item.title
      image.draggable = false
      const picture = div('picture',image)
      if (item.width) picture.style.width = item.width + 'px'
      if (editable) resizeControls(view,picture,item.width,{target:() => picture,limit:() => this.list.clientWidth,
        save:size => this.replaceItem(index,imageWidth(this.source(index),size))})
      picture.onclick = event => {
        if (event.target.closest('button')) return
        view.dispatch({selection:{anchor:this.from + this.offset(index) + 2}})
        view.focus()
      }
      node.append(picture)
      image.onload = () => view.requestMeasure()
      const failure = () => {
        picture.replaceWith(div('preview-content preview-error',icon('circle-alert'),span('','Could not display this image.')))
        view.requestMeasure()
      }
      image.onerror = failure
      loadImage(image,this.path,item.url,failure)
    } else {
      const raw = this.source(index)
      cell.preview = new InlinePreview(view,item,raw,{
        locate:() => this.from + this.offset(index),
        end:() => this.from + this.raw.length,
        limit:() => this.list.clientWidth,
        remove:() => this.remove(index),
      })
      node.append(cell.preview.root)
    }
    if (editable) {
      const count = this.block.items.length
      const left = iconButton('arrow-left','Move left',() => this.move(index,index-1),'',14)
      const right = iconButton('arrow-right','Move right',() => this.move(index,index+1),'',14)
      left.disabled = index === 0
      right.disabled = index === count-1
      const tools = div('media-tools',left,right,
        iconButton('x','Remove from row',() => this.remove(index),'',14))
      tools.onmousedown = event => event.preventDefault()
      node.append(tools)
    }
    return cell
  }

  edit(change, edit) {
    const from = this.from
    if (this.view.state.sliceDoc(from,from+this.raw.length) !== this.raw) return stale()
    this.view.dispatch({changes:change(from),annotations:isolateHistory.of('full'),userEvent:edit})
    this.view.focus()
  }

  replaceItem(index, insert) {
    const start = this.offset(index), end = start + this.source(index).length
    this.edit(from => ({from:from+start,to:from+end,insert}),'input')
  }

  move(a, b) {
    if (b < 0 || b >= this.block.items.length) return
    const [first,second] = a < b ? [a,b] : [b,a]
    const start = this.offset(first), end = this.offset(second) + this.source(second).length
    const between = this.raw.slice(start + this.source(first).length, this.offset(second))
    this.edit(from => ({from:from+start,to:from+end,insert:this.source(second)+between+this.source(first)}),'input')
  }

  // A row of one becomes that picture or diagram again.
  remove(index) {
    const {items,align} = this.block
    if (items.length <= 2) {
      const rest = items.length === 2 ? this.source(1-index) : ''
      const insert = rest && align ? alignedItem(rest,align) : rest
      return this.edit(from => ({from,to:from+this.raw.length,insert}),'delete')
    }
    const start = this.offset(index)
    this.edit(from => ({from:from+start-1,to:from+start+this.source(index).length}),'delete')
  }

  async add(choice) {
    try {
      const item = await newItem(this.view,choice)
      if (!item || !this.root.isConnected) return
      const last = this.block.items.length-1, at = this.offset(last) + this.source(last).length
      const from = this.from
      this.edit(() => ({from:from+at,insert:'\n'+item}),'input')
      if (choice === 'mermaid') editRowItem(this.view,from,last+1)
    } catch (error) { toast(error.message || String(error)) }
  }

  destroy() {
    for (const cell of this.cells) if (cell.preview) clearTimeout(cell.preview.timer)
  }
}

export class RowWidget extends WidgetType {
  constructor(block, raw, path, theme) {
    super()
    this.block = block
    this.raw = raw
    this.path = path
    this.theme = theme
  }
  eq(other) {
    return this.path === other.path && this.raw === other.raw && this.theme === other.theme
  }
  get estimatedHeight() { return 240 }
  updateDOM(dom) {
    const row = dom.row
    if (!row || row.path !== this.path || row.theme !== this.theme) return false
    return row.update(this.block,this.raw)
  }
  destroy(dom) { dom.row?.destroy() }
  toDOM(view) { return new MediaRow(view,this.block,this.raw,this.path,this.theme).root }
}
