import {isolateHistory} from '@codemirror/commands'
import {serializeTable} from './table-model.js'
import {blockSource,FENCE,scanDocument} from './markdown.js'

const ignored = 'script,style,template,noscript,iframe,object,embed,svg,canvas,button,select,textarea,nav,form,head,meta,link,[hidden],[aria-hidden=true]'
const rich = 'p,h1,h2,h3,h4,h5,h6,b,strong,em,i,del,s,strike,mark,a,ul,ol,pre,code,blockquote,table,br,hr,.katex,math,'+
  'span[style*="font-weight" i],span[style*="font-style" i],span[style*="line-through" i]'
const breakLine = '\n'
const surround = text => text ? '\n\n'+text+'\n\n' : ''
const wrap = (value,mark) => value.trim() ? value.replace(/^(\s*)([\s\S]*?)(\s*)$/,(_,a,b,c) =>
  a+mark+b+mark+c) : value

// Read the clipboard as an inert template. Only strings produced by this
// allowlist enter the document, never HTML, script, media or event handlers.
export function fromHTML(html) {
  const template = document.createElement('template')
  template.innerHTML = html
  const root = template.content
  if (!root.querySelector(rich)) return ''
  const snippets = []
  // Keep indentation and repeated newlines inside fenced code while cleaning
  // up the extra blank lines introduced by nested block elements.
  function verbatim(value) {
    snippets.push(value)
    return '\u0001'+(snippets.length-1)+'\u0002'
  }
  const normalize = text => text.replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim()
  const children = (node,depth) => Array.from(node.childNodes,child => read(child,depth+1)).join('')
  const list = (node,depth) => {
    let counter = Number(node.getAttribute('start') || 1)
    const lines = []
    for (const item of node.children) {
      if (item.tagName !== 'LI') continue
      const checkbox = item.querySelector('input[type=checkbox]')
      const task = checkbox?.closest('li') === item
      const prefix = task ? (checkbox.checked ? '- [x] ' : '- [ ] ') :
        node.tagName === 'OL' ? (counter++)+'. ' : '- '
      const value = normalize(children(item,depth)).replace(/\n{2,}/g,'\n')
      lines.push(prefix+value.replace(/\n/g,'\n'+' '.repeat(prefix.length)))
    }
    return surround(lines.join('\n'))
  }
  const table = (node,depth) => {
    const rows = Array.from(node.rows,row => Array.from(row.cells,cell =>
      node.classList.contains('paperkite-cells') ? cell.textContent :
        normalize(children(cell,depth)).replace(/\n+/g,'<br>')))
    const width = rows.reduce((max,row) => Math.max(max,row.length),0)
    if (!width || width*rows.length > 20000) return surround(rows.map(r => r.join('\t')).join('\n'))
    const align = Array.from({length:width},(_,i) => {
      const cell = node.rows[0].cells[i]
      const value = cell?.style.textAlign || cell?.getAttribute('align')
      return ['left','center','right'].includes(value) ? value : ''
    })
    for (const row of rows) while (row.length < width) row.push('')
    return surround(serializeTable({rows,align,widths:[],heights:[]}))
  }
  function read(node,depth) {
    if (node.nodeType === Node.TEXT_NODE) return node.data.replace(/[\u0001\u0002]/g,'').replace(/[\s\u00a0]+/g,' ')
    if (node.nodeType !== Node.ELEMENT_NODE || node.matches(ignored) || depth>100 ||
        node.style?.display === 'none' || node.style?.visibility === 'hidden') return ''
    const tag = node.tagName.toLowerCase()
    if (node.matches('.katex-display,.katex,math')) {
      const tex = node.querySelector('annotation[encoding="application/x-tex"]')?.textContent
      if (tex) return node.matches('.katex-display,[display=block]') ? surround('$$\n'+tex+'\n$$') : '$'+tex+'$'
    }
    if (tag === 'pre') {
      const code = node.querySelector('code') || node
      const name = code.dataset.language || node.dataset.language ||
        (code.className+' '+node.className).match(/\b(?:language|lang)-([\w+.#-]+)/)?.[1] || ''
      const lang = /^[a-z0-9_+.#-]+$/i.test(name) ? name : ''
      const clone = code.cloneNode(true)
      for (const ui of clone.querySelectorAll(ignored)) ui.remove()
      for (const br of clone.querySelectorAll('br')) br.replaceWith(breakLine)
      for (const line of clone.querySelectorAll('div,.line')) {
        if (line.nextSibling && !line.textContent.endsWith('\n') &&
            !line.nextSibling.textContent.startsWith('\n')) line.append(breakLine)
      }
      const body = clone.textContent.replace(/\r\n?/g,'\n').replace(/\n$/,'')
      return surround(verbatim(blockSource(FENCE+lang+'\n\n'+FENCE,body)))
    }
    if (tag === 'code') {
      const body = node.textContent
      const marks = '`'.repeat((body.match(/`+/g) || []).reduce((n,run) => Math.max(n,run.length+1),1))
      const pad = body.startsWith('`') || body.endsWith('`') ? ' ' : ''
      return marks+pad+body+pad+marks
    }
    if (tag === 'br') return breakLine
    if (tag === 'hr') return surround('---')
    if (tag === 'img') return node.getAttribute('alt') || ''
    if (tag === 'table') return table(node,depth)
    if (tag === 'ol' || tag === 'ul') return list(node,depth)
    const text = children(node,depth)
    if (/^h[1-6]$/.test(tag)) return surround('#'.repeat(+tag[1])+' '+normalize(text))
    if (tag === 'blockquote') return surround(normalize(text).split('\n').map(s => '> '+s).join('\n'))
    if (tag === 'a') {
      const url = (node.getAttribute('href') || '').trim()
      if (!/^(?:https?:\/\/|mailto:|#)/i.test(url) || /[\u0000-\u001f]/.test(url)) return text
      const target = url.replace(/ /g,'%20').replace(/\(/g,'%28').replace(/\)/g,'%29')
      return '['+(text.trim() || url).replace(/[\[\]]/g,'\\$&')+']('+target+')'
    }
    if (['p','div','section','article','li','main','figure','figcaption'].includes(tag)) return surround(normalize(text))
    if (tag === 'strong' || tag === 'b') return wrap(text,'**')
    if (tag === 'em' || tag === 'i') return wrap(text,'*')
    if (['del','strike','s'].includes(tag)) return wrap(text,'~~')
    if (tag === 'mark') return wrap(text,'==')
    if (tag === 'span') {
      // Browsers and document editors often supply styled spans in place of
      // semantic emphasis tags when copying a selection.
      let styled = text
      const style = node.style
      if (style.fontWeight === 'bold' || Number(style.fontWeight) >= 600) styled = wrap(styled,'**')
      if (style.fontStyle === 'italic') styled = wrap(styled,'*')
      if (style.textDecorationLine.includes('line-through')) styled = wrap(styled,'~~')
      return styled
    }
    return text
  }
  return normalize(children(root,0)).replace(/\u0001(\d+)\u0002/g,(_,i) => snippets[i] || '')
}

export function smartPaste(view,event) {
  const data = event.clipboardData
  if (!data) return false
  const plain = data.getData('text/plain').replace(/\r\n?/g,'\n')
  const markdown = data.getData('text/markdown')
  const html = data.getData('text/html')
  // Prefer explicit Markdown. Spreadsheet selections can also be a plain
  // tab-separated rectangle without an HTML clipboard representation.
  const formatted = html.includes('paperkite-cells') || html && !/^(?:#{1,6} |`{3,}|~{3,}|\s*[-*] \[[xX ]\] |\|?.+\|\s*:?-{3,})/m.test(plain)
  let text = markdown || (formatted && fromHTML(html)) || plain
  if (!text) return false
  text = text.replace(/\r\n?/g,'\n')
  if (!markdown && text === plain && text.includes('\t')) {
    const rows = text.replace(/\n$/,'').split('\n').map(line => line.split('\t'))
    const width = rows[0].length
    if (width > 1 && rows[0][0].trim() && rows.length*width <= 20000 && rows.every(row => row.length === width)) {
      text = serializeTable({rows,align:Array(width).fill(''),widths:[],heights:[]})
    }
  }
  if (text.includes('|')) {
    const {blocks} = scanDocument(text)
    const {from,to} = view.state.selection.main
    const doc = view.state.doc
    if (blocks[0]?.kind === 'table') {
      const line = doc.lineAt(from)
      if (from > line.from) text = '\n\n'+text
      else if (line.number > 1 && doc.line(line.number-1).text.includes('|')) text = '\n'+text
    }
    // Leave the cursor outside the table so live preview renders it immediately.
    if (blocks.at(-1)?.kind === 'table') text += to < doc.lineAt(to).to ? '\n\n' : '\n'
  }
  if (text === plain) return false
  event.preventDefault()
  view.dispatch({...view.state.replaceSelection(text),userEvent:'input.paste',scrollIntoView:true,
    annotations:isolateHistory.of('full')})
  return true
}
