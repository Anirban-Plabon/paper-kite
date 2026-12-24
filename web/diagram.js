import DOMPurify from 'dompurify'
import {agrees, flowchartShape, scanFlowchart} from './flowchart.js'
import {el} from './ui.js'

let loader
let count = 0

export function loadMermaid() {
  if (!loader) loader = new Promise((resolve, reject) => {
    const script = el('script')
    script.src = 'mermaid.js'
    script.onload = () => window.mermaid ? resolve(window.mermaid) : reject(Error('Mermaid could not start.'))
    script.onerror = () => reject(Error('The offline diagram library could not be loaded.'))
    document.head.append(script)
  })
  return loader
}

// Mermaid keeps the title and settings of the diagram it is reading in one place.
// Take turns, so that reading one diagram cannot disturb the drawing of another.
let queue = Promise.resolve()
function inTurn(work) {
  const result = queue.then(work)
  queue = result.catch(() => {})
  return result
}

// Without HTML labels Mermaid draws these escapes as they are written.
function unescapeText(root) {
  const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode
    if (!node.data.includes('&') || !node.parentElement?.closest('text')) continue
    node.data = node.data.replace(/&quot;/g,'"').replace(/&#(\d{1,6});/g,(raw,code) =>
      code <= 0x10ffff ? String.fromCodePoint(code) : raw)
  }
}

export async function renderDiagram(source) {
  const lib = await loadMermaid()
  const root = document.documentElement
  const styles = getComputedStyle(root)
  const color = token => styles.getPropertyValue('--' + token).trim()
  const {svg} = await inTurn(() => {
    lib.initialize({startOnLoad:false, securityLevel:'strict', htmlLabels:false,
      suppressErrorRendering:true, maxTextSize:50000, fontFamily:'Inter, sans-serif',
      theme:'base',
      themeVariables:{darkMode:root.style.colorScheme === 'dark', background:color('base'),
        primaryColor:color('sky-bg'),primaryTextColor:color('ink'),
        primaryBorderColor:color('accent-line'),lineColor:color('soft'),
        secondaryColor:color('lilac-bg'),tertiaryColor:color('butter-bg'),
        textColor:color('ink'),edgeLabelBackground:color('base'),fontFamily:'Inter, sans-serif'}})
    return lib.render('kiteGraph' + ++count, source)
  })
  // Drop external links and interactive hooks even when enabled in diagram source.
  const fragment = DOMPurify.sanitize(svg, {USE_PROFILES:{svg:true,svgFilters:true},
    ADD_TAGS:['style'], FORBID_TAGS:['a','foreignObject','image','script','use'], RETURN_DOM_FRAGMENT:true})
  unescapeText(fragment)
  return fragment
}

// The labels of a flowchart and what Mermaid makes of them, or null when the two do not
// agree. Such a diagram is edited as source only.
export async function readFlowchart(source) {
  const scan = scanFlowchart(source)
  if (!scan) return null
  const lib = await loadMermaid()
  try {
    const {db} = await inTurn(() => lib.mermaidAPI.getDiagramFromText(source))
    const shape = flowchartShape(db)
    return agrees(scan,shape) ? {source,scan,shape} : null
  } catch { return null }
}
