import {diagramTypes} from './diagram-types.js'
import {loadMermaid} from './diagram.js'
import {button, closePopup, div, popup} from './ui.js'

const COLUMNS = 3

function thumbnail(type) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg','svg')
  svg.setAttribute('viewBox','0 0 72 44')
  svg.setAttribute('aria-hidden','true')
  svg.setAttribute('class','diagram-art')
  // Only the drawings bundled in diagram-types.js are inserted as markup.
  svg.innerHTML = type.art
  return svg
}

// Ask for a kind of diagram beside `target`, an element or a rectangle. Resolves to the type,
// or to null when the list is closed without a choice.
export function pickDiagram(target, {title='New diagram', current} = {}) {
  loadMermaid().catch(() => {})
  return new Promise(resolve => {
    let picked = null
    const entries = diagramTypes.map(type => {
      const entry = button(type.name,() => { picked = type; closePopup() },
        'diagram-choice' + (type === current ? ' current' : ''),
        thumbnail(type),div('choice-title',type.name),div('choice-description',type.hint))
      entry.setAttribute('role','menuitem')
      entry.tabIndex = -1
      return entry
    })
    let selected = Math.max(0,diagramTypes.indexOf(current))
    const highlight = index => {
      entries[selected].classList.remove('highlight')
      selected = index
      entries[selected].classList.add('highlight')
      entries[selected].scrollIntoView({block:'nearest'})
    }
    entries.forEach((entry,i) => entry.onmousemove = () => { if (selected !== i) highlight(i) })
    const panel = div('diagram-picker',div('menu-label',title),div('diagram-grid',...entries))
    panel.tabIndex = -1
    panel.setAttribute('role','menu')
    panel.setAttribute('aria-label',title)
    panel.onkeydown = event => {
      const {key} = event
      const step = {ArrowLeft:-1,ArrowRight:1,ArrowUp:-COLUMNS,ArrowDown:COLUMNS}[key]
      if (step) { if (entries[selected+step]) highlight(selected+step) }
      else if (key === 'Home') highlight(0)
      else if (key === 'End') highlight(entries.length-1)
      else if (key === 'Enter' || key === ' ') entries[selected].click()
      else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const found = diagramTypes.findIndex(type => type.name.toLowerCase().startsWith(key.toLowerCase()))
        if (found >= 0) highlight(found)
      } else return
      event.preventDefault()
      event.stopPropagation()
    }
    popup(panel,target,'left',() => resolve(picked))
    highlight(selected)
    panel.focus({preventScroll:true})
  })
}
