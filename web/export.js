import {request,inBrowser} from './bridge.js'
import {layoutDocument,printSheets} from './pages.js'
import {publishLinks,renderDocument} from './document.js'
import {pageGeometry} from './paper-model.js'
import {div,el,toast,titleOf} from './ui.js'

async function fontData(names) {
  if (!inBrowser()) return request('fonts',{names})
  const data = {}
  await Promise.all(names.map(async name => {
    const response = await fetch('fonts/'+name)
    if (!response.ok) throw Error('Could not load '+name)
    const blob = await response.blob()
    data[name] = await new Promise((resolve,reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result.split(',')[1])
      reader.onerror = () => reject(Error('Could not read '+name))
      reader.readAsDataURL(blob)
    })
  }))
  return data
}

async function styles(content) {
  const math = !!content.querySelector('.katex')
  const rules = []
  for (const sheet of document.styleSheets) {
    const filename = sheet.href?.split('/').pop()
    if (!['shell.css','editor.css','paper.css',...(math ? ['katex.css'] : [])].includes(filename)) continue
    for (const rule of sheet.cssRules) {
      if (filename === 'shell.css' && !/^(?:@font-face|:root|\.icon |\.icon-button |.*\[data-tint=)/.test(rule.cssText)) continue
      if (filename === 'editor.css' && /#workspace|#toolbar|\.cm-search|\.cm-panel|\.grid-actions/.test(rule.cssText)) continue
      rules.push(rule.cssText)
    }
  }
  const css = rules.join('\n')
  const urls = /url\(["']?(?:[^)"']*\/)?([\w.-]+\.woff2)["']?\)/g
  const names = [...new Set(Array.from(css.matchAll(urls),m => m[1]))]
  const data = await fontData(names)
  return css.replace(urls,(_,name) => 'url("data:font/woff2;base64,'+data[name]+'")')
}

async function htmlDocument(state,prefs,path,files) {
  const paper = pageGeometry(prefs)
  const content = div('cm-content paper-text')
  for (const {node} of await renderDocument(state)) content.append(node)
  publishLinks(content,path,files)
  const doc = document.implementation.createHTMLDocument(titleOf(path))
  const root = doc.documentElement
  root.lang = document.documentElement.lang
  root.dataset.theme = document.documentElement.dataset.theme
  root.style.cssText = document.documentElement.style.cssText
  const charset = doc.createElement('meta')
  charset.setAttribute('charset','utf-8')
  const viewport = doc.createElement('meta')
  viewport.name = 'viewport'
  viewport.content = 'width=device-width, initial-scale=1'
  const policy = doc.createElement('meta')
  policy.httpEquiv = 'Content-Security-Policy'
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; base-uri 'none'; form-action 'none'"
  doc.head.prepend(charset,policy,viewport)
  const style = doc.createElement('style')
  style.textContent = await styles(content)+'\n'+
    '*{box-sizing:border-box}body{margin:0;background:var(--base);padding:5vw;overflow-wrap:anywhere}'+
    '.paper-document .paper-text{max-width:100%;margin:0 auto}'+
    '.md-link{color:var(--accent-ink)}.md-table{overflow:auto}.grid{min-width:0}'+
    '.icon{vertical-align:middle}.task-box{font:inherit;padding:0;opacity:1}'+
    '.paper-document .picture img,.paper-document .preview-content svg{max-height:none}'
  doc.head.append(style)
  doc.body.className = 'note-surface paper-document'
  doc.body.style.setProperty('--paper-bodyWidth',paper.bodyWidth+'px')
  doc.body.append(content)
  return '<!doctype html>\n'+root.outerHTML
}

function download(title,kind,text) {
  const type = kind === 'html' ? 'text/html' : 'text/markdown'
  const url = URL.createObjectURL(new Blob([text],{type:type+';charset=utf-8'}))
  const a = el('a')
  a.href = url
  a.download = title+'.'+kind
  document.body.append(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url),60000)
}

async function pdf(layout,title,paper) {
  const sheets = printSheets(layout)
  const style = el('style')
  style.textContent = '@page { size: '+layout.paper.mmWidth+'mm '+layout.paper.mmHeight+'mm; margin: 0 }'
  document.head.append(style)
  document.body.append(sheets)
  const oldTitle = document.title
  document.title = title
  document.body.classList.add('exporting')
  document.documentElement.classList.add('exporting')
  try {
    await Promise.all(Array.from(sheets.querySelectorAll('img'),img => img.decode().catch(() => {})))
    await document.fonts.ready
    if (inBrowser()) {
      window.print()
      return
    }
    return await request('export',{title,kind:'pdf',paper})
  } finally {
    document.documentElement.classList.remove('exporting')
    document.body.classList.remove('exporting')
    document.title = oldTitle
    sheets.remove()
    style.remove()
  }
}

export function exportNote(ws,kind) {
  if (!ws.current || ws.exporting || ws.busy) return
  ws.exporting = prepareExport(ws,kind).finally(() => {ws.exporting = null})
  return ws.exporting
}

async function prepareExport(ws,kind) {
  const {path,text} = ws.current, title = titleOf(path), state = ws.view.state
  const prefs = {...ws.prefs}, files = ws.files
  const epoch = ws.epoch
  let completed = false
  const pending = setTimeout(() => toast('Preparing '+title+'…'),400)
  try {
    let body = text
    if (kind === 'pdf') {
      const layout = await layoutDocument(state,prefs)
      if (ws.epoch !== epoch) throw Error('The vault changed during export.')
      completed = await pdf(layout,title,prefs.paperSize)
    } else {
      if (kind === 'html') body = await htmlDocument(state,prefs,path,files)
      if (ws.epoch !== epoch) throw Error('The vault changed during export.')
      if (inBrowser()) download(title,kind,body)
      else completed = await request('export',{title,kind,text:body})
    }
    if (completed) toast('Exported '+title+'.'+kind)
  } finally {
    clearTimeout(pending)
  }
}
