// Zoom is for viewing only. The whole editor of a note is scaled, as page view scales its
// sheets, so text, tables, pictures and diagrams keep their proportions and saved sizes.
const LIMITS = [50,300], STEP = 10
// One notch of a mouse wheel. Touchpads send many smaller movements that add up to it.
const NOTCH = 30

export function zoomStep(percent, steps) {
  // A page fitted to its pane can sit between two steps, or below the lowest.
  const from = steps > 0 ? Math.floor(percent/STEP) : Math.ceil(percent/STEP)
  const next = Math.min(LIMITS[1],Math.max(LIMITS[0],(from+steps)*STEP))
  return (next-percent)*steps > 0 ? next : percent
}

// Whole steps in a wheel event, and the movement left over for the next one.
export function wheelSteps(delta, rest=0) {
  if (!delta) return [0,rest]
  if (Math.abs(delta) >= NOTCH) return [-Math.sign(delta),0]
  const sum = rest*delta < 0 ? delta : rest+delta
  return Math.abs(sum) < NOTCH ? [0,sum] : [-Math.sign(sum),0]
}

const anchors = new WeakMap()

// What is under a point of the note, or in the middle of its pane.
function anchorAt(view, point) {
  const box = view.scrollDOM.getBoundingClientRect()
  const {x,y} = point || {x:box.left+box.width/2,y:box.top+box.height/2}
  const known = anchors.get(view)
  // Steps in quick succession hold on to the same place, so rounding cannot add up.
  if (known && known.x === x && known.y === y && performance.now()-known.time < 500) return known
  const text = view.contentDOM.getBoundingClientRect()
  const block = view.lineBlockAtHeight(y-view.documentTop)
  return {x,y,from:block.from,down:(y-view.documentTop-block.top)/(block.height || 1),
    across:(x-text.left)/(text.width || 1)}
}

export function showZoom(view, percent=100, point=null) {
  const {dom,scrollDOM} = view
  if ((Number(dom.dataset.zoom) || 100) === percent) return
  const anchor = dom.isConnected && scrollDOM.clientHeight ? anchorAt(view,point) : null
  if (percent === 100) {
    delete dom.dataset.zoom
    dom.style.removeProperty('--note-zoom')
  } else {
    dom.dataset.zoom = percent
    dom.style.setProperty('--note-zoom',percent/100)
  }
  if (!anchor) return view.requestMeasure()
  anchor.time = performance.now()
  anchors.set(view,anchor)
  // Lines wrap anew, and CodeMirror measures those that come into view in the next frames.
  const hold = left => view.requestMeasure({
    key:hold,
    read() {
      if (anchors.get(view) !== anchor) return null
      const block = view.lineBlockAt(Math.min(anchor.from,view.state.doc.length))
      const text = view.contentDOM.getBoundingClientRect()
      return {x:text.left+anchor.across*text.width-anchor.x,
        y:view.documentTop+block.top+anchor.down*block.height-anchor.y}
    },
    write(shift) {
      if (!shift) return
      scrollDOM.scrollLeft += shift.x/view.scaleX
      scrollDOM.scrollTop += shift.y/view.scaleY
      if (left) requestAnimationFrame(() => { if (dom.isConnected) hold(left-1) })
    },
  })
  hold(2)
}

// Scroll a page to the top of its pane, in place of what the last zoom held on to.
export function showPage(view, page, gap) {
  anchors.delete(view)
  const align = left => view.requestMeasure({
    key:align,
    read() {
      const node = !anchors.has(view) && page()
      return node && node.getBoundingClientRect().top-view.scrollDOM.getBoundingClientRect().top-gap*view.scaleY
    },
    write(shift) {
      if (typeof shift !== 'number') return
      view.scrollDOM.scrollTop += shift/view.scaleY
      if (left) requestAnimationFrame(() => { if (view.dom.isConnected) align(left-1) })
    },
  })
  align(2)
}

// Ctrl+scroll zooms the note under the pointer. Elsewhere it does nothing, rather than let
// the web view resize the whole window. A layout zooms by itself.
export function wheelZoom(ws, isMac) {
  let rest = 0, last = null
  document.addEventListener('wheel',event => {
    if (!event.ctrlKey && !(isMac && event.metaKey)) return
    event.preventDefault()
    const pane = ws.panes.find(p => p.node.contains(event.target))
    if (pane?.active?.layout) return
    event.stopPropagation()
    const view = pane?.active?.view
    if (!view?.scrollDOM.contains(event.target)) return
    const [steps,left] = wheelSteps(event.deltaY,last === view ? rest : 0)
    last = view
    rest = left
    if (!steps) return
    ws.zoom(pane.active,zoomStep(ws.zoomOf(pane.active),steps),{x:event.clientX,y:event.clientY})
  },{passive:false,capture:true})
}
