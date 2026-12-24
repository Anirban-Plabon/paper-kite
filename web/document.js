import {ensureSyntaxTree,syntaxTree} from '@codemirror/language'
import {highlightTree} from '@lezer/highlight'
import {request} from './bridge.js'
import {cellContent} from './cell.js'
import {context,describe,plan} from './live.js'
import {noteLookup,relativeNote,relativeURL} from './markdown.js'
import {Checkbox,CodeHeader,renderMath,sizeDiagram} from './widgets.js'
import {renderDiagram} from './diagram.js'
import {div,el,icon,span} from './ui.js'

// The editor virtualizes off-screen content. Build the complete document from
// the same render instructions, without taking a snapshot of the viewport.
function linesOf(state) {
  const model = state.field(plan)
  const rows = model.lines.map((text,i) => ({text,from:model.offsets[i],classes:[],points:[]}))
  const rowAt = pos => rows[state.doc.lineAt(pos).number-1]
  const range = (from,to,style) => {
    if (to>from) rowAt(from).points.push({at:from,start:style},{at:to,end:style})
  }
  describe(state,false,null,{
    line:(pos,name) => rowAt(pos).classes.push('md-'+name),
    mark:(from,to,name,attrs) => range(from,to,{name:'md-'+name,attrs}),
    replace(from,to,widget,block) {
      if (block) return
      range(from,to,{hidden:true,widget})
    },
    widget:(at,widget) => rowAt(at).points.push({at,widget}),
  })
  if (model.blocks.some(b => b.kind === 'code')) {
    const syntax = state.facet(context).syntax
    const tree = ensureSyntaxTree(state,state.doc.length,100) || syntaxTree(state)
    highlightTree(tree,syntax,(from,to,name) => {
      const row = rowAt(from)
      if (row.classes.includes('md-code') && to <= row.from+row.text.length) range(from,to,{name})
    })
  }
  return rows
}

function markerNode(widget) {
  if (widget instanceof CodeHeader) {
    // An empty box stands in for the copy button, so the header keeps its height.
    return span('code-actions',span('code-lang',icon('code',15),widget.block.lang || 'Plain text'),span('icon-button'))
  }
  const node = widget.toDOM()
  if (widget instanceof Checkbox) {
    node.disabled = true
    if (node.checked) node.setAttribute('checked','')
    node.removeAttribute('aria-label')
  }
  if (node.tagName === 'BUTTON') return span(node.className,...node.childNodes)
  return node
}

function paragraph(row) {
  const {text,classes,points,from} = row
  const heading = classes.find(name => /^md-h[1-6]$/.test(name))
  const node = el(heading ? heading.slice(3) : 'div',['cm-line',...classes].join(' '))
  const runs = []
  const active = new Set()
  let cursor = from
  function write(end) {
    if (end <= cursor) return
    const styles = Array.from(active)
    if (!styles.some(item => item.hidden)) {
      const leaf = document.createTextNode(text.slice(cursor-from,end-from))
      runs.push({leaf,offset:cursor})
      if (!styles.length) node.append(leaf)
      else {
        const item = span(styles.map(s => s.name).join(' '),leaf)
        for (const style of styles) {
          if (style.attrs?.['data-link']) item.dataset.link = style.attrs['data-link']
          if (style.attrs?.['data-tint']) item.dataset.tint = style.attrs['data-tint']
        }
        node.append(item)
      }
    }
    cursor = end
  }
  for (const point of points.sort((a,b) => a.at-b.at)) {
    write(point.at)
    if (point.end) active.delete(point.end)
    if (point.start) active.add(point.start)
    const widget = point.widget || point.start?.widget
    if (widget) node.append(markerNode(widget))
  }
  write(from+text.length)
  if (!node.hasChildNodes()) node.append(el('br'))
  return {node,from,runs,pageBreak:classes.includes('md-page-break'),keep:!!heading || classes.includes('md-code-top')}
}

function tableBlock(block) {
  const {align,rows,widths,heights} = block.data
  const cols = el('colgroup')
  const table = el('table','grid',cols)
  const sum = widths.reduce((n,w) => n+(w||100),0)
  for (const width of widths) {
    const col = el('col')
    col.style.width = 100*(width||100)/sum+'%'
    cols.append(col)
  }
  rows.forEach((values,r) => {
    const tr = el('tr')
    tr.style.height = (heights[r] || 38)+'px'
    for (const [i,value] of values.entries()) {
      const content = cellContent(value) || div('cell-preview',value)
      content.style.textAlign = align[i] || 'left'
      tr.append(el(r ? 'td' : 'th','',content))
    }
    table.append(tr)
  })
  const node = div('md-table',div('grid-scroll',div('grid-surface',table)))
  if (block.align) node.dataset.place = block.align
  return node
}

async function row(block,path) {
  const list = div('media-row')
  list.dataset.count = block.items.length
  for (const item of block.items) list.append(div('media-cell',await figure(item,path)))
  const node = div('media-row-block',list)
  if (block.align) node.dataset.place = block.align
  return node
}

async function figure(block,path) {
  if (block.kind === 'row') return row(block,path)
  const node = div('preview-block md-'+block.kind)
  if (block.align) node.dataset.place = block.align
  try {
    if (block.kind === 'image') {
      const img = el('img')
      img.alt = block.alt
      if (block.title) img.title = block.title
      const picture = div('picture',img)
      if (block.width) picture.style.width = block.width+'px'
      node.append(picture)
      img.src = await request('image',{note:path,url:block.url})
      await img.decode()
    } else {
      const content = div('preview-content')
      const inner = div('')
      if (!block.body.trim()) inner.append(span('empty-block',block.kind === 'math' ? 'Empty equation' : 'Empty diagram'))
      else if (block.kind === 'mermaid') {
        inner.append(await renderDiagram(block.body))
        const svg = inner.querySelector('svg')
        if (svg) sizeDiagram(svg,block.width)
      }
      else renderMath(inner,block.body)
      content.append(inner)
      node.append(content)
    }
  } catch {
    const fallback = block.kind === 'image' ? block.alt || 'Image unavailable' : block.body
    node.replaceChildren(div('preview-error',fallback))
  }
  return node
}

export async function renderDocument(state,cache=new Map()) {
  const {blocks} = state.field(plan)
  const path = state.facet(context).path()
  const lines = linesOf(state), items = [], pending = []
  const used = new Set()
  for (const block of blocks) {
    const {kind,from,to,start,end} = block
    if (kind === 'table') items.push({node:tableBlock(block),from,table:true})
    else if (['mermaid','math','image','row'].includes(kind)) {
      const item = {from,figure:true}
      items.push(item)
      const key = JSON.stringify([path,document.documentElement.dataset.tones,state.sliceDoc(from,to)])
      if (!cache.has(key)) cache.set(key,figure(block,path))
      used.add(key)
      pending.push(cache.get(key).then(node => {item.node = node.cloneNode(true)}))
    } else {
      for (let i=start;i<end;i++) items.push(paragraph(lines[i]))
    }
  }
  for (const key of cache.keys()) if (!used.has(key)) cache.delete(key)
  await Promise.all(pending)
  return items
}

// Only known local notes, document fragments and explicit web destinations
// become anchors. User-authored HTML was inserted as text by paragraph().
export function publishLinks(root,path,files) {
  const lookup = noteLookup(files)
  const slug = text => text.toLowerCase().trim().replace(/\s+/g,'-')
  for (const heading of root.querySelectorAll('h1,h2,h3,h4,h5,h6')) heading.id = slug(heading.textContent)
  for (const node of root.querySelectorAll('[data-link]')) {
    const raw = node.dataset.link
    delete node.dataset.link
    let url
    if (/^(https?:\/\/|mailto:)/i.test(raw)) url = raw
    else {
      const target = relativeNote(path,raw,lookup)
      if (!target) continue
      let fragment = ''
      if (raw.includes('#')) {
        try { fragment = '#'+encodeURIComponent(slug(decodeURIComponent(raw.split('#')[1]))) }
        catch { continue }
      }
      url = (target === path && fragment ? '' : relativeURL(path,target))+fragment
    }
    const a = el('a',node.className,...node.childNodes)
    a.setAttribute('href',url)
    a.rel = 'noreferrer noopener'
    node.replaceWith(a)
  }
}
