import {GFM, parser} from '@lezer/markdown'
import {tagTint} from './theme.js'
import {noteLookup,relativeNote,relativeURL,rebaseLink,linkTarget,scanDocument} from './markdown.js'

const inline = parser.configure(GFM)
const inlineNames = {
  Emphasis:'emphasis', StrongEmphasis:'strong', Strikethrough:'strike', InlineCode:'inline-code',
}

// Both the live editor and table cell previews consume the same Markdown ranges.
export function renderInline(block, text, editing, mark, replace, wiki) {
  const {contentStart, from, tagRanges} = block
  for (const tag of tagRanges) {
    mark(tag.from, tag.to, 'tag', {'data-tag':tag.tag,'data-tint':tagTint(tag.tag)})
  }
  if (!/[*_`~\[$=]/.test(text)) return
  const skipped = []
  const source = text.slice(contentStart)
  block.inline ??= inline.parseInline(source, from + contentStart)
  const parseNodes = nodes => {
    for (const node of nodes) {
      const kind = inline.nodeSet.types[node.type].name
      const {from:a,to:b,children} = node
      const cls = inlineNames[kind]
      const active = editing(a+1,b-1)
      if (cls && children?.length >= 2) {
        const start = children[0].to, end = children[children.length-1].from
        mark(start,end,cls)
        if (!active) { replace(a,start); replace(end,b) }
        else { mark(a,start,'syntax'); mark(end,b,'syntax') }
        if (kind === 'InlineCode') skipped.push([a,b])
        else parseNodes(children.slice(1,-1))
      } else if (kind === 'Link') {
        const url = children.find(child => inline.nodeSet.types[child.type].name === 'URL')
        if (!url) continue
        const end = children.find(child => child.from>a && inline.nodeSet.types[child.type].name === 'LinkMark')
        if (!end) continue
        skipped.push([a,b])
        const href = text.slice(url.from-from,url.to-from).replace(/^<|>$/g, '')
        mark(a+1,end.from,'link',{'data-link':href,'data-tip':href})
        if (!active) { replace(a,a+1,null,href); replace(end.from,b) }
        else { mark(a,a+1,'syntax'); mark(end.from,b,'syntax') }
      }
    }
  }
  parseNodes(block.inline)
  for (const part of source.matchAll(/(?<![\\!])\[\[([^\]\n]+)\]\]|(?<![\\$])\$([^\s$](?:[^$]*?[^\s$])?)\$(?!\$)|==((?:[^=\n]|=(?!=))+)==(?:<!-- (green|blue|pink|purple) -->)?/g)) {
    const a = from+contentStart+part.index, b = a+part[0].length
    if (skipped.some(([x,y]) => a<y && b>x)) continue
    if (part[1]) {
      const [href,alias] = part[1].split('|')
      wiki?.(a+2,href,alias)
      const start = alias ? b-2-alias.length : a+2
      mark(start,b-2,'link',{'data-link':href,'data-tip':href})
      if (!editing(a+1,b-1)) {replace(a,start,null,href); replace(b-2,b)}
    } else if (part[2]) {
      if (!editing(a+1,b-1)) replace(a,b,part[2])
    } else if (part[3].trim()) {
      const close = a+2+part[3].length
      mark(a+2,close,'highlight'+(part[4] ? ' md-highlight-'+part[4] : ''))
      if (!editing(a+1,b-1)) {replace(a,a+2); replace(close,b)}
      else mark(close+2,b,'syntax')
    }
  }
}

// Reuse the editor's inline parser so code samples, external URLs and images
// never become backlinks. One source line yields one jump target per note.
export function backlinksByNote(candidates,files,root='') {
  const index = new Map(), lookup = noteLookup(files)
  for (const [path,lines] of Object.entries(candidates)) {
    for (const [line,text] of lines) {
      const targets = new Map(), hidden = []
      const mark = (from,to,kind,attributes) => {
        if (kind !== 'link') return
        const {kind:type,path:target} = linkTarget(path,attributes['data-link'],lookup,root)
        if (type !== 'note' && type !== 'outside') return
        // A link to an outside note may leave out the extension, and its folder is not listed here.
        const names = type === 'note' || /\.(md|markdown|mdown)$/i.test(target) ? [target]
          : [target,target+'.md',target+'.markdown',target+'.mdown']
        for (const name of names) if (!targets.has(name)) targets.set(name,{from,to})
      }
      const source = text.replace(/<!--.*?-->/g,'')
      renderInline({from:0,contentStart:0,tagRanges:[]},source,() => false,mark,
        (from,to,formula) => {if (!formula) hidden.push({from,to})})
      if (!targets.size) continue
      hidden.sort((a,b) => a.from-b.from)
      const visible = (start,end) => {
        let text = ''
        for (const {from,to} of hidden) {
          if (from >= end) break
          if (to <= start) continue
          if (start < from) text += source.slice(start,from)
          start = Math.max(start,to)
        }
        return text+source.slice(start,end)
      }
      for (const [target,{from,to}] of targets) {
        if (!index.has(target)) index.set(target,[])
        const before = visible(0,from).trimStart()
        const snippet = {before:before.length > 55 ? '…'+before.slice(-52) : before,
          label:visible(from,to).slice(0,160),after:visible(to,source.length).slice(0,120)}
        index.get(target).push({path,line,snippet})
      }
    }
  }
  return index
}

export function rebasedLinks(text,oldPath,newPath,files,{merge=false,moved=null}={}) {
  if (!text.includes('](') && !(merge && text.includes('[['))) return []
  const changes = [], lookup = noteLookup(files)
  const model = scanDocument(text)
  for (const {from,to,image} of fileLinks(model)) {
    const raw = text.slice(from,to)
    const insert = rebaseLink(raw,image,oldPath,newPath,lookup,merge,moved)
    if (raw !== insert) changes.push({from,to,insert})
  }
  // Merging keeps the source file. Preserve relative wiki links and aliases
  // when the destination folder would otherwise resolve to a different note.
  if (merge && text.includes('[[')) {
    const wiki = (from,href,alias) => {
      if (!href || href.startsWith('#')) return
      const target = relativeNote(oldPath,href,lookup)
      if (!target || target === relativeNote(newPath,href,lookup)) return
      const anchor = href.includes('#') ? href.slice(href.indexOf('#')) : ''
      const insert = relativeURL(newPath,target)+anchor+(alias ? '' : '|'+href)
      changes.push({from,to:from+href.length,insert})
    }
    for (const block of model.blocks) {
      const line = model.lines[block.start]
      if (block.kind === 'line' && line.includes('[[')) {
        renderInline(block,line,() => false,() => {},() => {},wiki)
      }
    }
    changes.sort((a,b) => a.from-b.from)
  }
  return changes
}

// Return URL ranges only for destinations recognized by the Markdown parser.
// The block scan keeps examples inside code, equations and front matter untouched.
export function fileLinks(document) {
  const links = []
  function visit(nodes) {
    for (const node of nodes) {
      const kind = inline.nodeSet.types[node.type].name
      if (kind === 'InlineCode') continue
      if (kind === 'Link' || kind === 'Image') {
        const url = node.children.find(child => inline.nodeSet.types[child.type].name === 'URL')
        if (url) links.push({from:url.from,to:url.to,image:kind==='Image'})
      } else if (node.children) visit(node.children)
    }
  }
  for (const {kind,start,end} of document.blocks) {
    if (!['image','line','table'].includes(kind)) continue
    for (let i=start; i<end; i++) {
      const line = document.lines[i]
      if (line.includes('](')) visit(inline.parseInline(line,document.offsets[i]))
    }
  }
  return links
}
