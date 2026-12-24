import {WidgetType} from '@codemirror/view'
import katex from 'katex'
import {request, copy} from './bridge.js'
import {isolateHistory, undo} from '@codemirror/commands'
import {imageWidth, diagramWidth, FENCE, blockSource, itemAlignment, plainItem, alignedItem, rowSource, ROW_LIMIT} from './markdown.js'
import {chooseImage} from './format.js'
import {renderDiagram} from './diagram.js'
import {DiagramLabels} from './diagram-labels.js'
import {pickDiagram} from './diagram-picker.js'
import {diagramType, isUntouched} from './diagram-types.js'
import {clamp} from './table-model.js'
import {el, div, span, button, icon, iconButton, drag, field, formDialog, toast, menu, shortcut} from './ui.js'

// Show a diagram at its saved width, or at its natural width, never wider
// than the space it has.
export function sizeDiagram(svg, width) {
  const natural = svg.viewBox?.baseVal?.width || Number(svg.getAttribute('viewBox')?.split(/[\s,]+/)[2]) || 0
  const size = Math.round(width || natural)
  if (!size) return
  svg.style.width = size + 'px'
  svg.style.maxWidth = '100%'
}

// The buttons stand outside the item: a group above its top right corner, add beside the
// middle of its right edge and resize beside the bottom right corner. The rails let the
// group and add follow the visible part of a tall item.
function itemTools(view, host, parts, add) {
  const bar = div('media-tools',...parts.map(buttons => div('media-part',...buttons)))
  bar.onmousedown = event => event.preventDefault()
  bar.onclick = event => event.stopPropagation()
  // Holds the hover on the way from the item to the buttons beside it.
  const reach = div('media-reach')
  reach.onclick = event => event.stopPropagation()
  const place = () => {
    const rect = host.getBoundingClientRect(), scale = rect.width/host.offsetWidth || 1
    const room = view.scrollDOM.getBoundingClientRect()
    // Without room beside the item, the buttons move in over its edge.
    const inset = clamp((rect.right - room.left)/scale + 32 - view.scrollDOM.clientWidth,0,34)
    // The group of a row item stands above the whole row, clear of taller neighbours.
    const row = host.closest('.media-row:not(.wrapping)')
    const rise = row ? Math.max(0,rect.top - row.getBoundingClientRect().top)/scale : 0
    // The group of a narrow item reaches past its left edge. Keep it inside the note.
    const hidden = (room.left - rect.right)/scale + inset - 26 + bar.offsetWidth
    host.style.setProperty('--inset',inset+'px')
    host.style.setProperty('--rise',rise+'px')
    host.style.setProperty('--reach',host.offsetWidth+30+'px')
    bar.style.transform = hidden > 0 ? `translateX(${hidden}px)` : ''
  }
  for (const type of ['mouseenter','mousemove','focusin']) host.addEventListener(type,place)
  host.append(reach,div('media-rail',bar))
  if (!add) return
  add.onmousedown = event => event.preventDefault()
  // Keep the buttons while the menu of add is open.
  new MutationObserver(() => host.classList.toggle('menu-open',add.getAttribute('aria-expanded') === 'true'))
    .observe(add,{attributeFilter:['aria-expanded']})
  host.append(div('media-rail media-middle',add))
}

// A click on a picture, or its pencil, puts the cursor in its Markdown.
function pictureEdit(action) {
  return iconButton('pencil','Edit picture',action,'edit-picture',14)
}

// The resize button, size tip and reset button shared by pictures and diagrams.
// `target` returns the element whose width changes; `save` writes a width, 0 to reset.
function resizeControls(view, box, width, {target, limit, save}) {
  const grip = iconButton('expand', 'Resize', null, 'image-handle', 14)
  grip.dataset.tip = 'Drag to resize'
  const tip = span('image-size')
  const reset = iconButton('rotate-ccw','Reset size',() => save(0),'image-reset',14)
  reset.disabled = !width
  grip.onclick = event => event.stopPropagation()
  grip.onmousedown = e => {
    const node = target()
    if (!node) return
    const size = Math.round(node.getBoundingClientRect().width/view.scaleX)
    let current = size
    box.classList.add('resizing')
    drag(e, 'nwse-resize', event => {
      current = clamp(Math.round(size + (event.clientX - e.clientX)/view.scaleX), 48, Math.max(limit(), 48))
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
    save(clamp(Math.round(node.getBoundingClientRect().width/view.scaleX) + (e.key === 'ArrowLeft' ? -16 : 16), 48, limit()))
  }
  box.append(tip,grip)
  return {grip,reset}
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
  constructor(kind, label = '', href = '') { super(); this.kind = kind; this.label = label; this.href = href }
  eq(other) { return this.kind === other.kind && this.label === other.label && this.href === other.href }
  // The editor opens a link from its icon as it does from its text.
  ignoreEvent() { return this.kind !== 'link' }
  toDOM(view) {
    if (this.kind === 'link') {
      const mark = span('link-icon link-icon-'+this.label,
        icon({note:'file-text',outside:'external-link',missing:'unlink'}[this.label],14))
      if (view) mark.dataset.link = this.href
      return mark
    }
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
    this.labels = !math && !view.state.readOnly ? new DiagramLabels(this) : null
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
    this.editButton = iconButton('pencil','Edit ' + (math ? 'math' : 'diagram'),() => this.edit(),'edit-block',math ? 15 : 14)
    const copyButton = iconButton('copy','Copy '+(math ? 'equation' : 'diagram')+' source',
      () => this.copySource(),math ? 'edit-block copy-preview' : '',math ? 15 : 14)
    this.content.onclick = event => {
      const key = this.labels?.at(event.target)
      if (!this.root.classList.contains('editing')) return key ? this.labels.open(key) : this.edit()
      if (!key) return
      // With the source open, a click on the drawing finds its text there.
      const {from,to} = this.labels.model.scan.labels.get(key)
      this.input.focus({preventScroll:true})
      this.input.setSelectionRange(from,to)
    }
    this.input = el('textarea','block-input code-input')
    this.input.setAttribute('aria-label',label + ' source')
    this.input.spellcheck = false
    this.input.rows = math ? 1 : 3
    this.input.value = body
    this.input.placeholder = math ? 'Enter a LaTeX equation' : 'Enter Mermaid syntax'
    this.input.oninput = () => { this.commit() }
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
    this.root.append(this.content)
    if (math) this.root.append(this.editButton,copyButton)
    else if (view.state.readOnly) {
      if (!options.locate) itemTools(view,this.root,[[copyButton]])
    } else {
      const {reset} = resizeControls(view,options.host || this.root,this.width,{
        target:() => this.content.querySelector('svg'),
        limit:() => options.limit ? options.limit() : view.contentDOM.clientWidth,
        save:width => this.saveWidth(width),
      })
      this.reset = reset
      // A row places these on its cell.
      this.buttons = [reset,copyButton,this.editButton]
      if (!options.locate) itemTools(view,this.root,[this.buttons],
        besideButton(view,this.root,() => this.raw,() => this.at()))
    }
    this.preview()
    if (drawn) this.labels?.refresh(body).then(() => this.settled())
  }

  // Keep this widget mounted: the next render only needs the new width.
  saveWidth(width) {
    const {view,raw} = this
    const from = this.at()
    if (view.state.sliceDoc(from,from+raw.length) !== raw) return stale()
    const next = diagramWidth(raw,width)
    this.width = width
    this.raw = next
    this.reset.disabled = !width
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

  // A cursor past the start of a row would turn the whole row into source.
  start() {
    return this.options.start ? this.options.start() : this.at()
  }

  // The position in the block's source being edited, for the status bar.
  get caret() {
    return this.labels?.position ?? this.input.selectionStart
  }

  // Start on a diagram that has just been inserted: on its first box when its text can be
  // edited in place, or else in its source.
  begin() {
    const {root} = this
    if (diagramType(this.input.value)?.id !== 'flowchart') return this.edit()
    // Hold the focus while the drawing is made, so that early keys do not land in the note.
    root.tabIndex = -1
    root.focus({preventScroll:true})
    this.starting = true
    if (this.labels.ready && this.content.querySelector('svg')) this.settled()
  }

  // The latest source has been drawn and its labels are known.
  settled() {
    if (!this.starting) return
    this.starting = false
    const {root,labels} = this
    if (!root.isConnected || document.activeElement !== root) return
    const [first] = labels.ready ? labels.keys('node') : []
    if (first) labels.open(first)
    else this.edit()
  }

  // Another type replaces an untouched example. Otherwise it starts a new diagram below.
  useType({sample}) {
    const {view} = this
    this.labels?.close()
    if (isUntouched(this.input.value)) {
      this.close()
      this.input.value = sample
      if (this.commit({annotations:isolateHistory.of('full')})) this.begin()
      return
    }
    const end = this.options.end ? this.options.end() : this.at() + this.raw.length
    const pos = end+2
    view.dispatch({changes:{from:end,insert:'\n\n' + diagramSource(sample) + (end === view.state.doc.length ? '\n' : '')},
      selection:{anchor:pos},scrollIntoView:true,annotations:isolateHistory.of('full'),userEvent:'input'})
    beginDiagram(view,pos)
  }

  edit() {
    if (this.view.state.readOnly) return
    this.labels?.close()
    for (const other of this.view.dom.querySelectorAll('.preview-block.editing')) {
      if (other !== this.root) other.preview.close()
    }
    this.view.dispatch({selection:{anchor:this.start()}})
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
    this.labels?.finish()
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

  // Write the source into the note. False when the note no longer holds this block.
  commit({annotations = [], userEvent = 'input.type'} = {}) {
    const {view,raw,input,root} = this
    const from = this.at()
    if (view.state.sliceDoc(from,from+raw.length) !== raw) {
      toast('This block changed. Reopen it to edit.')
      return false
    }
    const next = blockSource(raw,input.value)
    if (next === raw) return true
    // Keep the original fences and map cursors in other panes to the edit.
    let start = 0, suffix = 0
    const limit = Math.min(raw.length,next.length)
    while (start < limit && raw[start] === next[start]) start++
    while (suffix < limit-start && raw[raw.length-1-suffix] === next[next.length-1-suffix]) suffix++
    this.raw = next
    view.dispatch({changes:{from:from+start,to:from+raw.length-suffix,insert:next.slice(start,next.length-suffix)},
      annotations,userEvent})
    if (!root.isConnected) return false
    this.resize()
    this.preview(true)
    return true
  }

  // Undo the last step when it leads back to `source`, so that a cancelled edit leaves no trace.
  takeBack(source) {
    const {view} = this, from = this.at(), raw = blockSource(this.raw,source)
    let step
    undo({state:view.state,dispatch:tr => step = tr})
    if (step?.newDoc.sliceString(from,from+raw.length) !== raw) return false
    this.raw = raw
    this.input.value = source
    view.dispatch(step)
    this.preview(true)
    return true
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
      await this.labels?.refresh(source)
      if (this.generation === token) this.settled()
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
    const edit = () => {
      view.dispatch({selection:{anchor:view.posAtDOM(root)+2}})
      view.focus()
    }
    root.onclick = event => { if (!event.target.closest('button')) edit() }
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
      const {reset} = resizeControls(view,wrapper,width,{target:() => wrapper,limit:() => root.clientWidth,
        save:size => replace(imageWidth(this.raw,size))})
      itemTools(view,wrapper,[[reset,pictureEdit(edit)]],
        besideButton(view,root,() => this.raw,() => view.posAtDOM(root)))
    }
    root.append(wrapper)
    image.onload = () => view.requestMeasure()
    image.onerror = () => failure(Error('Could not display this image.'))
    loadImage(image,this.path,url,failure)
    return root
  }
}

export const diagramSource = body => FENCE + 'mermaid\n' + body + '\n' + FENCE

// Start on the diagram an edit has just put at `pos`.
export function beginDiagram(view, pos) {
  requestAnimationFrame(() => {
    if (!view.dom.isConnected) return
    Array.from(view.dom.querySelectorAll('.md-mermaid')).find(node => view.posAtDOM(node) === pos)?.preview?.begin()
  })
}

function stale() {
  toast('This block changed. Open it again to edit.')
}

// Start on a diagram that an edit has just added to a row.
function editRowItem(view, from, index) {
  requestAnimationFrame(() => {
    if (!view.dom.isConnected) return
    const row = Array.from(view.dom.querySelectorAll('.media-row-block'),node => node.row).find(r => r?.from === from)
    row?.cells[index]?.preview?.begin()
  })
}

function addMenu(button, choose) {
  menu(button,[['image','Picture',() => choose('image')],['workflow','Mermaid diagram',() => choose('mermaid')]],'left')
}

async function newItem(view, choice, button) {
  if (choice === 'image') return chooseImage(view)
  const type = await pickDiagram(button)
  return type && diagramSource(type.sample)
}

// The plus of a lone picture or diagram turns it into a two-item row.
function besideButton(view, root, raw, locate) {
  const node = iconButton('plus','Add a picture or diagram beside',() => addMenu(node,async choice => {
    try {
      const item = await newItem(view,choice,node)
      if (!item || !root.isConnected) return
      const source = raw(), from = locate()
      if (view.state.sliceDoc(from,from+source.length) !== source) return stale()
      const insert = rowSource([plainItem(source),item],itemAlignment(source))
      view.dispatch({changes:{from,to:from+source.length,insert},annotations:isolateHistory.of('full'),userEvent:'input'})
      if (choice === 'mermaid') editRowItem(view,from,1)
    } catch (error) { toast(error.message || String(error)) }
  }),'add-beside',15)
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
    let buttons = [], grip
    if (item.kind === 'image') {
      const edit = () => {
        view.dispatch({selection:{anchor:this.from + this.offset(index) + 2}})
        view.focus()
      }
      const image = el('img')
      image.alt = item.alt
      image.title = item.title
      image.draggable = false
      const picture = div('picture',image)
      if (item.width) picture.style.width = item.width + 'px'
      if (editable) {
        const sizing = resizeControls(view,node,item.width,{target:() => picture,limit:() => this.list.clientWidth,
          save:size => this.replaceItem(index,imageWidth(this.source(index),size))})
        grip = sizing.grip
        buttons = [sizing.reset,pictureEdit(edit)]
      }
      picture.onclick = event => { if (!event.target.closest('button')) edit() }
      node.append(picture)
      image.onload = () => view.requestMeasure()
      const failure = () => {
        for (const button of [grip,...buttons]) button?.remove()
        picture.replaceWith(div('preview-content preview-error',icon('circle-alert'),span('','Could not display this image.')))
        view.requestMeasure()
      }
      image.onerror = failure
      loadImage(image,this.path,item.url,failure)
    } else {
      const raw = this.source(index)
      cell.preview = new InlinePreview(view,item,raw,{
        host:node,
        locate:() => this.from + this.offset(index),
        start:() => this.from,
        end:() => this.from + this.raw.length,
        limit:() => this.list.clientWidth,
        remove:() => this.remove(index),
      })
      node.append(cell.preview.root)
      buttons = cell.preview.buttons
    }
    if (editable) {
      const count = this.block.items.length
      const add = count < ROW_LIMIT && iconButton('plus','Add a picture or diagram after this one',
        () => addMenu(add,choice => this.add(choice,index,add)),'add-beside',15)
      const left = iconButton('arrow-left','Move left',() => this.move(index,index-1),'',14)
      const right = iconButton('arrow-right','Move right',() => this.move(index,index+1),'',14)
      left.disabled = index === 0
      right.disabled = index === count-1
      itemTools(view,node,[[left,right],buttons,
        [iconButton('x','Remove from row',() => this.remove(index),'',14)]],add)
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

  async add(choice, index, button) {
    try {
      const item = await newItem(this.view,choice,button)
      if (!item || !this.root.isConnected) return
      const at = this.offset(index) + this.source(index).length
      const from = this.from
      this.edit(() => ({from:from+at,insert:'\n'+item}),'input')
      if (choice === 'mermaid') editRowItem(this.view,from,index+1)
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
