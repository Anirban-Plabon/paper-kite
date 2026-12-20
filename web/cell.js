import {renderInline} from './inline.js'
import {inlineTags} from './markdown.js'
import {Marker} from './widgets.js'
import {div,span} from './ui.js'

// A real textarea handles editing, IME and selection. Unfocused cells can show
// the same inline Markdown as a paragraph without interpreting arbitrary HTML.
export function previewCell(input, hooks) {
  const text = input.value
  if (input.nextElementSibling?.classList.contains('cell-preview')) input.nextElementSibling.remove()
  input.classList.remove('formatted')
  const preview = cellContent(text,hooks)
  if (!preview) return
  preview.style.textAlign = input.style.textAlign
  preview.setAttribute('aria-hidden','true')
  input.classList.add('formatted')
  input.after(preview)
}

export function cellContent(text,hooks) {
  if (!text || !/[*_`~\[$=#<]/.test(text)) return

  const points = []
  const range = (from,to,style) => {
    if (from < to) points.push({at:from,start:style},{at:to,end:style})
  }
  const mark = (from,to,name,attrs) => range(from,to,{name,attrs})
  const hide = (from,to,formula) => range(from,to,{hidden:true,formula})
  renderInline({from:0,contentStart:0,tagRanges:inlineTags(text)},text,() => false,mark,hide)
  if (!points.length && !/<br\s*\/?>/i.test(text)) return
  const preview = div('cell-preview')
  const apply = (value,styles) => {
    if (!value || styles.some(s => s.hidden)) return
    const plain = styles.some(s => s.name === 'inline-code') ? value : value.replace(/<br\s*\/?>/gi,'\n')
    if (!styles.length) { preview.append(plain); return }
    const node = span(styles.map(s => 'md-' + s.name).join(' '),plain)
    const attrs = styles.find(s => s.attrs)?.attrs
    if (attrs) {
      const link = attrs['data-link']
      if (attrs['data-tint']) node.dataset.tint = attrs['data-tint']
      node.dataset.tip = link || '#' + attrs['data-tag']
      if (link) node.dataset.link = link
      if (hooks) node.onmousedown = event => {
        if (event.altKey || event.shiftKey || event.button !== 0) return
        event.preventDefault()
        event.stopPropagation()
        if (link) hooks.link(link)
        else hooks.tag(attrs['data-tag'])
      }
    }
    preview.append(node)
  }
  let cursor = 0
  const live = new Set()
  for (const {at,start,end} of points.sort((a,b) => a.at-b.at)) {
    if (at !== cursor) apply(text.slice(cursor,at),[...live])
    if (start) live.add(start)
    if (end) live.delete(end)
    if (start?.formula) preview.append(new Marker('formula',start.formula).toDOM())
    cursor = at
  }
  apply(text.slice(cursor),[...live])
  return preview
}
