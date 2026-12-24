import {insert} from './format.js'
import {isNote} from './file-types.js'
import {noteLink} from './markdown.js'
import {$, div, hideTip, parentOf, showError, titleOf} from './ui.js'

// A private in-memory drag identifies this vault. Never turn arbitrary text or
// files dropped by another application into a filesystem operation.
export function noteDragging(ui) {
  const ws = ui.ws
  const workspace = $('#workspace')
  let drag, highlight, timer

  function clearTarget() {
    clearTimeout(timer)
    if (highlight) {
      highlight.classList.remove('note-target')
      delete highlight.dataset.dropHint
    }
    highlight = null
  }

  function finish() {
    clearTarget()
    drag?.row.classList.remove('drag-source')
    workspace.classList.remove('dragging-note')
    if (drag?.expanded) {ui.tree(); ws.remember()}
    drag = null
  }

  workspace.addEventListener('dragstart', event => {
    if (drag) finish()
    const row = event.target.closest('.tree-row[draggable=true]')
    if (!row || ws.busy) return
    const path = row.dataset.path
    hideTip()
    // Dragging a selected file takes the whole selection along.
    const paths = ws.picked.has(path) ? [...ws.picked] : [path]
    drag = {path,paths,row,epoch:ws.epoch,what:paths.length > 1 ? paths.length+' files' : titleOf(path)}
    if (paths.length > 1) {
      const badge = div('drag-badge',drag.what)
      document.body.append(badge)
      event.dataTransfer.setDragImage(badge,-12,-8)
      setTimeout(() => badge.remove())
    }
    event.dataTransfer.effectAllowed = 'all'
    event.dataTransfer.setData('application/x-paperkite-note',path)
    row.classList.add('drag-source')
    row.addEventListener('dragend',finish,{once:true})
    workspace.classList.add('dragging-note')
  })
  document.addEventListener('dragleave', event => {
    if (highlight && !highlight.contains(event.relatedTarget)) clearTarget()
  },true)

  function destination(event) {
    const {path,paths,what} = drag
    const node = event.target.closest('.pane,.tab-group')
    if (node) {
      const pane = node.matches('.pane') ? ws.panes.find(p => p.node === node)
        : ws.panes[Array.from(node.parentNode.children).indexOf(node)]
      if (!pane) return
      const view = isNote(pane.active?.path) && pane.active.view
      if (view && event.altKey && node === pane.node) {
        return {node,hint:(paths.length > 1 ? 'Insert links to ' : 'Insert link to ') + what, action:() => {
          ws.activate(pane)
          const pos = view.posAtCoords({x:event.clientX,y:event.clientY}) ?? view.state.selection.main.head
          const link = paths.map(path => noteLink(pane.active.path,path)).join(', ')
          insert(view,pos,pos,link,pos+link.length)
        }}
      }
      return {node,hint:'Open ' + what + (view && node === pane.node ? '  ·  Alt to link' : ''),
        action:() => paths.length > 1 ? ws.openAll(paths,pane) : ws.open(path,{target:pane})}
    }
    const folder = event.target.closest('.tree-row.folder')
    const root = event.target.closest('[data-vault-root]')
    if (!folder && !root && event.target !== $('#navigation')) return
    const parent = folder?.dataset.path || ''
    if (paths.every(path => parentOf(path) === parent)) return
    return {node:folder || root || $('.vault-choice'),parent,action:() => ws.move(paths,parent).catch(showError)}
  }

  function accept(event) {
    if (!drag) return
    if (!event.dataTransfer.types.includes('application/x-paperkite-note')) return finish()
    // Capture before CodeMirror can interpret the drag as a text drop.
    event.stopPropagation()
    event.preventDefault()
    const dest = drag.epoch === ws.epoch && !ws.busy && destination(event)
    event.dataTransfer.dropEffect = !dest ? 'none' : dest.parent != null ? 'move' : 'copy'
    if (event.type === 'drop') {
      finish()
      if (dest) dest.action()
      return
    }
    if (highlight === dest?.node) {
      if (dest?.hint) highlight.dataset.dropHint = dest.hint
      return
    }
    clearTarget()
    if (!dest) return
    highlight = dest.node
    highlight.classList.add('note-target')
    if (dest.hint) highlight.dataset.dropHint = dest.hint
    if (dest.parent && !ws.expanded.has(dest.parent)) {
      timer = setTimeout(() => {
        // Preserve the source element until dragend, including in Chromium.
        const children = ui.childrenOf(dest.parent)
        if (!children.length) return
        ws.expanded.add(dest.parent)
        drag.expanded = true
        highlight.after(...children)
        const item = $('.tree-item',highlight)
        item.setAttribute('aria-expanded','true')
        item.firstChild.style.transform = 'rotate(90deg)'
      },600)
    }
  }
  workspace.addEventListener('dragover',accept,true)
  workspace.addEventListener('drop',accept,true)
}
