import {parseGDS,layoutScene} from './gds.js'
import {button,div,dropdown,el,icon,iconButton,span} from './ui.js'
import {clamp} from './table-model.js'

const colors = ['#4182dc','#e15568','#239a73','#e7a129','#9568d5','#169eb6','#dd6f37','#9dbe41']
function distance(metres) {
  const [unit,suffix] = metres >= .001 ? [.001,'mm'] : metres >= 1e-6 ? [1e-6,'µm'] : [1e-9,'nm']
  return Number((metres/unit).toPrecision(5))+' '+suffix
}

function libraryFor(note) {
  if (note.gds != null) {
    const raw = atob(note.gds)
    const bytes = new Uint8Array(raw.length)
    for (let i=0;i<bytes.length;i++) bytes[i] = raw.charCodeAt(i)
    note.library = parseGDS(bytes)
    delete note.gds
  }
  return note.library
}

export function openLayout(parent,note,tab) {
  try {
    return new LayoutView(parent,libraryFor(note),tab)
  } catch (error) {
    const text = div('layout-empty',icon('layers',26),'Cannot preview layout',span('',error.message))
    text.tabIndex = 0
    parent.replaceChildren(text)
    return {destroy() {}, draw() {}, focus:() => text.focus(),
      inspector:() => div('inspector-section small-empty','No layers available.')}
  }
}

class LayoutView {
  constructor(parent,library,tab) {
    this.library = library
    this.state = tab.layoutState ||= {hidden:new Set()}
    const {cells,roots} = library
    const current = cells.has(this.state.cell) ? this.state.cell : roots[0] || cells.keys().next().value
    const canvas = this.canvas = el('canvas','layout-canvas')
    canvas.tabIndex = 0
    canvas.setAttribute('aria-label','GDSII layout')
    this.legend = div('layout-legend')
    this.readout = span('layout-zoom')
    const cell = current && dropdown('Layout cell',[...cells.keys()].map(key => [key,key]),current,
      key => this.select(key),'layout-cell')
    const bar = div('layout-bar',icon('layers',17),cell,div('flex-space'),
      iconButton('minus','Zoom out',() => this.zoom(.75)),
      this.readout,iconButton('plus','Zoom in',() => this.zoom(4/3)),
      iconButton('scan','Fit layout',() => this.fit()))
    this.message = div('layout-message')
    this.info = div('layout-info')
    const stage = this.stage = div('layout-stage',canvas,this.message,this.info)
    this.select(current,true)
    parent.replaceChildren(div('layout-view',bar,stage))
    this.bind()
    this.observer = new ResizeObserver(() => this.draw())
    this.observer.observe(stage)
  }

  destroy() {
    this.observer.disconnect()
    cancelAnimationFrame(this.frame)
  }

  focus() { this.canvas.focus() }
  inspector() { return this.legend }

  select(name,opening=false) {
    const scene = this.scene = layoutScene(this.library,name)
    const {left,bottom,right,top,layers,shapes,warnings} = scene
    this.message.hidden = shapes.length > 0 && !warnings.length
    this.message.textContent = warnings.join(' · ') || (name ? 'This cell has no geometry.' : 'This library is empty.')
    this.message.classList.toggle('warning',!!warnings.length)
    const {unit} = this.library
    this.info.textContent = distance((right-left)*unit)+' × '+distance((top-bottom)*unit)
    this.info.hidden = !shapes.length
    this.colors = new Map()
    const keys = [...layers.keys()].sort((a,b) => a.localeCompare(b,'en',{numeric:true}))
    const controls = []
    const render = () => {
      for (const [key,control] of controls) {
        control.setAttribute('aria-pressed',String(!this.state.hidden.has(key)))
      }
      this.draw()
    }
    for (const [i,key] of keys.entries()) {
      const color = colors[i%colors.length]
      this.colors.set(key,color)
      const swatch = span('layer-swatch',icon('check',13))
      swatch.style.setProperty('--layer-color',color)
      const control = button('Layer '+key,() => {
        const hidden = this.state.hidden
        if (hidden.has(key)) hidden.delete(key)
        else hidden.add(key)
        render()
      },'layer-row',swatch,'Layer '+key,span('layer-count',layers.get(key).toLocaleString()))
      controls.push([key,control])
    }
    const details = div('inspector-section',div('section-title','Layout details'),
      div('detail','Library',span('truncate',this.library.name || '—')),
      div('detail','Cells',span('',this.library.cells.size.toLocaleString())),
      div('detail','Elements',span('',shapes.length.toLocaleString())),
      div('detail','Database unit',span('',distance(unit))))
    const all = button('Show all layers',() => {this.state.hidden.clear();render()},'all-layers','Show all')
    this.legend.replaceChildren(div('inspector-section',
      div('section-title row','Layers',div('flex-space'),all),...controls.map(([,control]) => control)),details)
    if (!opening || name !== this.state.cell || !this.state.zoom) this.fit()
    this.state.cell = name
    this.canvas.setAttribute('aria-label','GDSII layout'+(name ? ' · '+name : ''))
    render()
  }

  fit() {
    const {left,right,top,bottom} = this.scene
    Object.assign(this.state,{zoom:1,x:(left+right)/2,y:(top+bottom)/2})
    this.draw()
  }

  scale() {
    const {left,right,top,bottom} = this.scene
    return this.state.zoom*.88*Math.min(this.stage.clientWidth/Math.max(1,right-left),
      this.stage.clientHeight/Math.max(1,top-bottom))
  }

  zoom(factor,x=0,y=0) {
    const before = this.scale()
    this.state.zoom = clamp(this.state.zoom*factor,.05,10000)
    const change = 1/before-1/this.scale()
    this.state.x += x*change
    this.state.y -= y*change
    this.draw()
  }

  bind() {
    const {canvas,state} = this
    canvas.onwheel = event => {
      event.preventDefault()
      const r = canvas.getBoundingClientRect()
      this.zoom(Math.exp(clamp(-event.deltaY*.002,-1,1)),event.clientX-r.left-r.width/2,event.clientY-r.top-r.height/2)
    }
    canvas.ondblclick = () => this.fit()
    canvas.onkeydown = event => {
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const key = event.key
      if (key === '+' || key === '=') this.zoom(4/3)
      else if (key === '-') this.zoom(.75)
      else if (key === '0' || key === 'Home') this.fit()
      else if (key.startsWith('Arrow')) {
        state.x += (key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0)*45/this.scale()
        state.y += (key === 'ArrowUp' ? 1 : key === 'ArrowDown' ? -1 : 0)*45/this.scale()
        this.draw()
      } else return
      event.preventDefault()
    }
    canvas.onpointerdown = e => {
      if (e.button !== 0 || !e.isPrimary) return
      canvas.focus()
      canvas.setPointerCapture(e.pointerId)
      const {x,y} = state
      canvas.onpointermove = move => {
        state.x = x-(move.clientX-e.clientX)/this.scale()
        state.y = y+(move.clientY-e.clientY)/this.scale()
        this.draw()
      }
    }
    canvas.onlostpointercapture = () => canvas.onpointermove = null
  }

  draw() {
    cancelAnimationFrame(this.frame)
    this.frame = requestAnimationFrame(() => this.paint())
  }

  paint() {
    const {canvas,scene,state,stage} = this
    const w = stage.clientWidth, h = stage.clientHeight, ratio = window.devicePixelRatio || 1
    if (!w || !h || !canvas.isConnected) return
    this.readout.textContent = Math.round(state.zoom*100)+'%'
    const ctx = canvas.getContext('2d')
    if (canvas.width !== Math.round(w*ratio)) canvas.width = Math.round(w*ratio)
    if (canvas.height !== Math.round(h*ratio)) canvas.height = Math.round(h*ratio)
    ctx.setTransform(ratio,0,0,ratio,0,0)
    ctx.clearRect(0,0,w,h)
    const scale = this.scale(), left = state.x-w/(2*scale), top = state.y+h/(2*scale)
    const bottom = top-h/scale, right = left+w/scale
    const x = value => (value-left)*scale, y = value => (top-value)*scale
    ctx.lineJoin = 'round'
    const labels = []
    for (const shape of scene.shapes) {
      const {key,x0,x1,y0,y1,points,kind} = shape
      if (state.hidden.has(key) || x1<left || x0>right || y1<bottom || y0>top) continue
      if (kind === 'label') {labels.push(shape);continue}
      ctx.strokeStyle = ctx.fillStyle = this.colors.get(key)
      ctx.beginPath()
      ctx.moveTo(x(points[0]),y(points[1]))
      for (let i=2;i<points.length;i+=2) ctx.lineTo(x(points[i]),y(points[i+1]))
      if (kind === 'path') {
        ctx.lineCap = shape.cap === 1 ? 'round' : shape.cap === 2 ? 'square' : 'butt'
        ctx.lineWidth = Math.max(1,shape.width*scale)
        ctx.globalAlpha = .78
      } else {
        ctx.closePath()
        ctx.globalAlpha = .42
        ctx.fill()
        ctx.lineWidth = 1
        ctx.globalAlpha = .94
      }
      ctx.stroke()
    }
    const style = getComputedStyle(canvas)
    ctx.font = '12px '+style.fontFamily
    ctx.globalAlpha = 1
    ctx.textAlign = 'center'
    ctx.lineWidth = 3
    ctx.strokeStyle = style.backgroundColor
    ctx.fillStyle = style.color
    for (const {text,points} of labels) {
      if (!text) continue
      ctx.strokeText(text,x(points[0]),y(points[1]))
      ctx.fillText(text,x(points[0]),y(points[1]))
    }
  }
}
