// Where each label of a Mermaid flowchart sits in its source. Mermaid's own parser gives the
// boxes, arrows and groups but not their positions. This reads the common notation and gives
// up (null) on anything else, so an unusual diagram stays editable as source only.
const ID = /[\p{L}\p{N}_](?:[\p{L}\p{N}_]|\.(?![->.])|-(?![->.=]))*/uy
const LINK = /[xo<]?(?:--+[-xo>]|==+[=xo>]|-?\.+-[xo>]?|~~~+)/y
const LINK_START = /[xo<]?(--|==|-\.)/y
const LINK_END = {'--':/--+[-xo>]/g, '==':/==+[=xo>]/g, '-.':/-?\.+-[xo>]?/g}
const HEADER = /(?:flowchart|graph)(?:[ \t]+(?:TB|TD|BT|RL|LR))?[ \t]*(?=[;\n]|$)/y
const FRONTMATTER = /\s*---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n|$)/y
const DIRECTIVE = /%%\{[\s\S]*?\}%%/y
const STYLE = /(?:style|linkStyle|classDef|class|click)[ \t][^\n]*/y
const SHAPES = [['(((',')))'],['((','))'],['([','])'],['[[',']]'],['[(',')]'],['[/','/]','\\]'],['[\\','\\]','/]'],
  ['{{','}}'],['{','}'],['[',']'],['(',')'],['>',']']]
const BRACKETS = /["[\](){}|]/

export function scanFlowchart(source) {
  let pos = 0
  const nodes = new Map(), edges = [], groups = [], open = []
  const take = pattern => {
    pattern.lastIndex = pos
    const match = pattern.exec(source)
    if (match) pos += match[0].length
    return match
  }
  const blanks = () => take(/[ \t]*/y)

  // The text up to one of `closers`, with or without quotes.
  const text = closers => {
    const start = pos
    if (source[pos] === '"') {
      const end = source.indexOf('"',pos+1)
      if (end < 0) return null
      const close = closers.find(value => source.startsWith(value,end+1))
      if (!close) return null
      pos = end+1+close.length
      return {from:start,to:end+1,raw:source.slice(start+1,end),quoted:true}
    }
    const ends = closers.map(value => source.indexOf(value,pos)).filter(at => at >= 0)
    if (!ends.length) return null
    const end = Math.min(...ends), raw = source.slice(start,end)
    if (!raw.trim() || BRACKETS.test(raw)) return null
    pos = end + closers.find(value => source.startsWith(value,end)).length
    return {from:start,to:end,raw}
  }

  const node = () => {
    const id = take(ID)?.[0]
    if (!id) return null
    let label = {kind:'node',id,from:pos,to:pos,raw:id,bare:true}
    // Mermaid's newer A@{ shape: … } notation and shapes with properties stay source only.
    if (source[pos] === '@' || source.startsWith('[|',pos) || source.startsWith('(-',pos)) return null
    const shape = SHAPES.find(([value]) => source.startsWith(value,pos))
    if (shape) {
      pos += shape[0].length
      const found = text(shape.slice(1))
      if (!found) return null
      label = {kind:'node',id,...found}
    }
    if (source.startsWith(':::',pos) && !take(/:::[\w-]+/y)) return null
    // The last text given to a box is the one shown.
    if (!label.bare || !nodes.has(id)) nodes.set(id,label)
    return id
  }

  const nodeGroup = () => {
    const ids = []
    do {
      blanks()
      const id = node()
      if (!id) return null
      ids.push(id)
    } while (take(/[ \t]+&(?=[ \t])/y))
    return ids
  }

  // An arrow, which may start on the next line. False when there is none, null when it is unreadable.
  const link = () => {
    const before = pos
    take(/\s*/y)
    const start = pos
    if (take(LINK)) {
      const end = pos
      blanks()
      if (source[pos] !== '|') { pos = end; return {} }
      pos++
      const label = text(['|'])
      return label && {label:{kind:'edge',...label,without:{from:end,to:pos,insert:''}}}
    }
    const opening = take(LINK_START)
    if (!opening) { pos = before; return false }
    blanks()
    const pattern = LINK_END[opening[1]]
    let label
    if (source[pos] === '"') {
      const end = source.indexOf('"',pos+1)
      if (end < 0) return null
      label = {from:pos,to:end+1,raw:source.slice(pos+1,end),quoted:true}
      pos = end+1
      blanks()
      pattern.lastIndex = pos
      if (pattern.exec(source)?.index !== pos) return null
    }
    pattern.lastIndex = pos
    const close = pattern.exec(source)
    if (!close) return null
    if (!label) {
      const raw = source.slice(pos,close.index).replace(/\s+$/,'')
      if (!raw || BRACKETS.test(raw) || raw.includes('\n')) return null
      label = {from:pos,to:pos+raw.length,raw}
    }
    pos = close.index+close[0].length
    const head = /^[xo<]/.test(opening[0]) ? opening[0][0] : ''
    return {label:{kind:'edge',...label,without:{from:start,to:pos,insert:head+close[0]}}}
  }

  const chain = () => {
    let from = nodeGroup()
    if (!from) return false
    for (;;) {
      const arrow = link()
      if (arrow === null) return false
      if (!arrow) return true
      take(/\s*/y)
      const to = nodeGroup()
      if (!to) return false
      for (const start of from) for (const end of to) edges.push({start,end,label:arrow.label})
      from = to
    }
  }

  const subgraph = () => {
    const start = pos, id = take(ID)?.[0]
    if (id) {
      const end = pos
      blanks()
      if (source[pos] === '[') {
        pos++
        const label = text([']'])
        if (!label) return false
        open.push({id,label:{kind:'group',...label}})
        return true
      }
      if (/[;\n]/.test(source[pos] || '\n')) {
        open.push({id,label:{kind:'group',from:end,to:end,raw:id,bare:true}})
        return true
      }
      pos = start
    }
    // A title of several words. Mermaid then numbers the group itself.
    const title = take(/"([^"\n]+)"|[\p{L}\p{N}_][\p{L}\p{N}_ .-]*/uy)
    if (!title) return false
    const quoted = title[1] !== undefined, raw = quoted ? title[1] : title[0].replace(/\s+$/,'')
    open.push({id:/\s/.test(raw) ? null : raw,
      label:{kind:'group',from:start,to:quoted ? pos : start+raw.length,raw,quoted,title:true}})
    return true
  }

  take(FRONTMATTER)
  for (;;) {
    take(/\s*/y)
    if (take(DIRECTIVE)) continue
    if (!take(/%%[^\n]*/y)) break
  }
  if (!take(HEADER)) return null
  while (pos < source.length) {
    if (take(/[\s;]+/y) || take(DIRECTIVE) || take(/%%[^\n]*/y) || take(STYLE)) continue
    if (take(/subgraph[ \t]+/y)) { if (!subgraph()) return null }
    else if (take(/end(?=[\s;]|$)/y)) {
      const group = open.pop()
      if (!group) return null
      groups.push({...group,id:group.id ?? 'subGraph'+groups.length})
    } else if (!take(/direction[ \t]+(?:TB|TD|BT|RL|LR)(?=[\s;]|$)/y) && !chain()) return null
    blanks()
    if (pos < source.length && !/[;\n]/.test(source[pos])) return null
  }
  if (open.length) return null
  const labels = new Map()
  for (const group of groups) nodes.delete(group.id)
  for (const [id,label] of nodes) labels.set('node:'+id,label)
  edges.forEach(({label},i) => { if (label) labels.set('edge:'+i,label) })
  for (const {id,label} of groups) labels.set('group:'+id,{...label,id})
  return {nodes,edges,groups,labels}
}

const named = {quot:'"',lt:'<',gt:'>',amp:'&'}
const isMarkdown = ({raw,quoted}) => quoted && /^`[\s\S]*`$/.test(raw)

// Mermaid writes a character as #quot; or #35; inside a label.
export function decodeEntities(text) {
  return text.replace(/#(?:(quot|lt|gt|amp)|(\d{1,6}));/g,(raw,name,code) =>
    name ? named[name] : code <= 0x10ffff ? String.fromCodePoint(code) : raw)
}

// A label as people read and type it.
export function labelText(label) {
  const raw = isMarkdown(label) ? label.raw.slice(1,-1) : label.raw.replace(/\\n/g,'\n')
  return decodeEntities(raw.trim().replace(/<br\s*\/?>/gi,'\n'))
}

function encode(text) {
  return text.replace(/#(?=\w+;)/g,'#35;').replace(/"/g,'#quot;').replace(/\\(?=n)/g,'#92;')
    .replace(/\r?\n/g,'<br>')
}

// Letters, digits and light punctuation need no quotes, unless they could be read as an arrow.
const plain = value => /^[\p{L}\p{N}_](?:[\p{L}\p{N}_ .,:?!'%+*-]*[\p{L}\p{N}_.,:?!'%+*])?$/u.test(value) &&
  !/--|-\.|\.-/.test(value)

// The source with the text of one label changed and everything else as it was.
export function setLabel(source, label, text) {
  if (text === labelText(label)) return source
  const put = (from,to,insert) => source.slice(0,from) + insert + source.slice(to)
  if (label.kind === 'edge' && !text.trim()) return put(label.without.from,label.without.to,label.without.insert)
  let value = encode(text.trim() ? text : ' ')
  if (isMarkdown(label)) return put(label.from,label.to,'"`' + value.replace(/<br>/g,'\n').replace(/`/g,'#96;') + '`"')
  // A leading backtick would turn the label into a Markdown string.
  value = value.replace(/^`/,'#96;')
  const quoted = label.quoted || !plain(value) ? '"' + value + '"' : value
  if (label.bare) return put(label.from,label.to,'[' + quoted + ']')
  // A one-word title is also the name of its group. Keep the name that arrows and styles use.
  if (label.title && (!/\s/.test(label.raw) || !/\s/.test(value))) return put(label.from,label.to,label.id + '["' + value + '"]')
  if (label.title) return put(label.from,label.to,'"' + value + '"')
  return put(label.from,label.to,quoted)
}

// What Mermaid's parser found, in a form that can be compared.
export function flowchartShape(db) {
  const groups = db.getSubGraphs().map(({id,title,nodes}) => ({id,text:title,nodes:[...nodes]}))
  const names = new Set(groups.map(group => group.id))
  return {
    nodes:[...db.getVertices().values()].filter(({id}) => !names.has(id)).map(({id,text,type}) => ({id,text,type})),
    edges:db.getEdges().map(({id,start,end,text,type,stroke,length}) => ({id,start,end,text,type,stroke,length})),
    groups,
  }
}

// Whether the positions found here belong to what Mermaid draws.
export function agrees(scan, shape) {
  // Escapes and markup are rewritten by the parser. Compare the labels it leaves alone.
  const same = (label,text) => /[#<>&\\`\n]/.test(label.raw) || label.raw.trim() === text.trim()
  return scan.nodes.size === shape.nodes.length && scan.edges.length === shape.edges.length &&
    scan.groups.length === shape.groups.length &&
    shape.nodes.every(({id,text}) => scan.nodes.has(id) && same(scan.nodes.get(id),text)) &&
    shape.edges.every(({start,end,text},i) => {
      const edge = scan.edges[i]
      return edge.start === start && edge.end === end && (edge.label ? same(edge.label,text) : !text)
    }) &&
    shape.groups.every(({id,text},i) => scan.groups[i].id === id && same(scan.groups[i].label,text))
}

// Whether an edit changed one label and nothing else.
export function onlyLabelChanged(before, after, key) {
  const target = before.scan.labels.get(key)
  const outline = ({scan,shape}) => JSON.stringify([
    shape.nodes.map(node => key === 'node:'+node.id ? [node.id] : node),
    // Arrows written with & share one label. Compare them against the original's.
    shape.edges.map((edge,i) => target.kind === 'edge' && before.scan.edges[i]?.label === target
      ? {...edge,text:''} : edge),
    shape.groups.map(group => key === 'group:'+group.id ? {...group,text:''} : group),
    scan.edges.length,
  ])
  return outline(before) === outline(after)
}
