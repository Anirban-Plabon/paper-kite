import {isolateHistory} from '@codemirror/commands'
import {readFlowchart} from './diagram.js'
import {labelText, onlyLabelChanged, setLabel} from './flowchart.js'
import {div, el, popupOpen, span, toast} from './ui.js'

const names = {node:'Box text',edge:'Arrow label',group:'Group title'}

// Edits the text of a drawn flowchart in place. `host` is the block that owns the source.
// Every change goes into the note as it is typed, once Mermaid's parser confirms that it
// changes that label and nothing else.
export class DiagramLabels {
  constructor(host) {
    this.host = host
    this.model = null
    this.session = null
  }

  // Match the labels to a new drawing.
  async refresh(source) {
    const model = await readFlowchart(source)
    if (this.host.input.value !== source) return
    this.model = model
    this.host.root.classList.toggle('labeled',!!model)
    this.place()
  }

  get ready() { return !!this.model && this.model.source === this.host.input.value }

  // The key of the label drawn at an element, if it can be edited.
  at(target) {
    if (!this.ready) return null
    const item = target.closest?.('.node,.edgeLabel,.cluster-label')
    if (!item || !this.host.content.contains(item)) return null
    return [...this.model.scan.labels.keys()].find(key => this.find(key) === item) || null
  }

  find(key) {
    const [kind] = key.split(':',1), id = key.slice(kind.length+1)
    const drawn = selector => [...this.host.content.querySelectorAll(selector)]
    const name = node => node.id.replace(/^kiteGraph\d+-/,'')
    if (kind === 'node') return drawn('.node').find(node => name(node).replace(/^flowchart-|-\d+$/g,'') === id)
    if (kind === 'group') return drawn('.cluster').find(node => name(node) === id)?.querySelector('.cluster-label')
    const edge = this.model.shape.edges[id]
    return edge && drawn('.edgeLabel [data-id]').find(node => node.dataset.id === edge.id)?.closest('.edgeLabel')
  }

  // Where a label sits in the source, for the status bar.
  get position() { return this.session?.label.from }

  open(key) {
    const {host} = this, {view} = host
    const label = this.model.scan.labels.get(key)
    for (const other of view.dom.querySelectorAll('.preview-block.editing')) other.preview.close()
    view.dispatch({selection:{anchor:host.start()}})
    const text = labelText(label)
    const input = el('textarea','label-input'), mirror = span('label-mirror')
    input.setAttribute('aria-label',names[label.kind])
    input.spellcheck = false
    input.rows = 1
    input.value = text
    const box = div('label-editor '+label.kind,mirror,input)
    const session = this.session = {key,label,text,input,mirror,box,model:this.model,turn:0,pending:null,valid:true}
    input.oninput = () => {
      this.grow()
      session.pending = this.change(session)
    }
    input.onkeydown = event => this.key(event)
    input.onblur = () => {
      // Another window or a menu of the toolbar only borrows the focus.
      if (this.session === session && document.hasFocus() && !popupOpen()) this.finish()
    }
    box.onmousedown = box.onclick = event => event.stopPropagation()
    this.grow()
    host.root.append(box)
    this.mark(true)
    this.place()
    input.focus({preventScroll:true})
    input.select()
    box.scrollIntoView({block:'nearest',inline:'nearest'})
  }

  grow() {
    const {input,mirror} = this.session
    // A trailing line break needs a character after it to take up space.
    mirror.textContent = input.value + '\u200b'
  }

  // Lay the field over its label. Mermaid may have moved it since the last drawing.
  place() {
    const {session,host} = this
    if (!session) return
    const item = this.find(session.key), svg = host.content.querySelector('svg')
    if (!item || !svg) return
    const {scaleX,scaleY} = host.view
    const root = host.root.getBoundingClientRect(), rect = item.getBoundingClientRect()
    const text = item.querySelector('text')
    const natural = svg.viewBox?.baseVal?.width
    const drawn = natural ? svg.getBoundingClientRect().width/scaleX/natural : 1
    const size = parseFloat(getComputedStyle(text || svg).fontSize) || 16
    Object.assign(session.box.style,{
      left:(rect.left+rect.width/2-root.left)/scaleX+'px',
      top:(rect.top+rect.height/2-root.top)/scaleY+'px',
      minWidth:rect.width/scaleX+'px',
      minHeight:rect.height/scaleY+'px',
      fontSize:Math.max(11,size*drawn)+'px',
    })
  }

  // Each edit starts from the source as it was, so typing the old text back restores it exactly.
  async change(session) {
    const turn = ++session.turn, {value} = session.input
    // An arrow keeps an empty label until the field closes, or there would be nothing to type in.
    const next = setLabel(session.model.source,session.label,value.trim() ? value : ' ')
    const model = await readFlowchart(next)
    if (this.session !== session || session.turn !== turn) return
    session.valid = !!model && onlyLabelChanged(session.model,model,session.key)
    session.box.classList.toggle('invalid',!session.valid)
    if (session.valid) this.write(next,model)
  }

  write(source, model) {
    const {host,session} = this
    if (host.input.value === source) return
    // All typing in one field is a single step for Undo, however long it takes.
    const edit = session.written ? {userEvent:'input.type.compose'} : {annotations:isolateHistory.of('before')}
    session.written = true
    host.input.value = source
    if (host.commit(edit)) this.model = model
    else this.close()
  }

  close() {
    const {session} = this
    if (!session) return
    this.session = null
    session.box.remove()
    this.mark(false)
  }

  // Hides the buttons around the diagram, which in a row belong to its cell.
  mark(on) {
    const {root} = this.host
    for (const node of [root,root.closest('.media-cell')]) node?.classList.toggle('labeling',on)
  }

  // Keep what was typed. Returns once it is in the note.
  async finish() {
    const {session} = this
    if (!session) return
    await session.pending
    if (this.session !== session) return
    if (!session.valid) toast('Mermaid cannot use that text, so the last working version was kept.')
    else if (session.label.kind === 'edge' && !session.input.value.trim()) {
      const next = setLabel(session.model.source,session.label,'')
      const model = await readFlowchart(next)
      if (this.session !== session) return
      if (model) this.write(next,model)
    }
    this.close()
  }

  cancel() {
    const {session} = this
    if (!session) return
    session.turn++
    if (session.written && !this.host.takeBack(session.model.source)) this.write(session.model.source,session.model)
    this.model = session.model
    this.close()
  }

  async key(event) {
    if (event.isComposing) return
    const {session,host} = this
    if (event.key === 'Escape') {
      event.preventDefault()
      this.cancel()
      host.done()
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      await this.finish()
      if (!this.session) host.done()
    } else if (event.key === 'Tab') {
      event.preventDefault()
      const step = event.shiftKey ? -1 : 1
      await this.finish()
      if (this.session || !this.ready) return
      const keys = this.keys(session.label.kind)
      if (keys.length) this.open(keys[(Math.max(0,keys.indexOf(session.key))+step+keys.length) % keys.length])
    }
  }

  // The drawn labels of one kind, in the order of the source.
  keys(kind) {
    const {nodes,labels} = this.model.scan
    const keys = kind === 'node' ? Array.from(nodes.keys(),id => 'node:'+id)
      : [...labels.keys()].filter(key => key.startsWith(kind+':'))
    return keys.filter(key => this.find(key))
  }
}
