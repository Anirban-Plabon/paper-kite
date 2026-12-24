import {EditorState, EditorSelection, Compartment, Annotation, Prec, Transaction} from '@codemirror/state'
import {EditorView, keymap, placeholder, lineNumbers, highlightActiveLine, highlightActiveLineGutter} from '@codemirror/view'
import {defaultKeymap, history, historyKeymap, indentWithTab, toggleComment} from '@codemirror/commands'
import {search, searchKeymap} from '@codemirror/search'
import {findPanel} from './find.js'
import {closeBrackets, closeBracketsKeymap} from '@codemirror/autocomplete'
import {HighlightStyle, StreamLanguage, syntaxHighlighting, indentUnit, bracketMatching} from '@codemirror/language'
import {tags as t} from '@lezer/highlight'
import {markdown, markdownLanguage, deleteMarkupBackward, insertNewlineContinueMarkupCommand} from '@codemirror/lang-markdown'
import {javascriptLanguage,typescriptLanguage,jsxLanguage,tsxLanguage} from '@codemirror/lang-javascript'
import {htmlLanguage} from '@codemirror/lang-html'
import {pythonLanguage} from '@codemirror/lang-python'
import {cssLanguage} from '@codemirror/lang-css'
import {cppLanguage} from '@codemirror/lang-cpp'
import {jsonLanguage} from '@codemirror/lang-json'
import {StandardSQL} from '@codemirror/lang-sql'
import {shell} from '@codemirror/legacy-modes/mode/shell'
import {yaml} from '@codemirror/legacy-modes/mode/yaml'
import {java} from '@codemirror/legacy-modes/mode/clike'
import {tcl} from '@codemirror/legacy-modes/mode/tcl'
import {verilog} from '@codemirror/legacy-modes/mode/verilog'
import {vhdl} from '@codemirror/legacy-modes/mode/vhdl'
import {circuitMode,analogMode,tclMode} from './circuit-modes.js'
import {fileType,isNote,formats,extension} from './file-types.js'
import {fileAccess} from './file-access.js'
import {brackets, wrapMarks, fenceTick, fenceToClose} from './pairs.js'
import {context, plan, live, source, refreshPreview} from './live.js'
import {highlightCleanup,format, currentLine, navigateSlash, pasteImage, updateSlash} from './format.js'
import {smartPaste} from './paste.js'
import {pageMarker,pageBreakEdit} from './paper-model.js'
import {pageMode} from './pages.js'

const sh = StreamLanguage.define(shell), yml = StreamLanguage.define(yaml)
const languages = {javascript:javascriptLanguage, js:javascriptLanguage, jsx:jsxLanguage, tsx:tsxLanguage,
  ts:typescriptLanguage, typescript:typescriptLanguage, python:pythonLanguage, py:pythonLanguage,
  css:cssLanguage, html:htmlLanguage, xml:htmlLanguage, json:jsonLanguage, java:StreamLanguage.define(java),
  c:cppLanguage, 'c++':cppLanguage, cpp:cppLanguage, sql:StandardSQL.language, sh, bash:sh, shell:sh, yaml:yml, yml}

const modes = {tcl:tclMode(tcl),verilog,vhdl,veriloga:analogMode(verilog)}
for (const {id,extensions} of formats) {
  if (id === 'markdown' || id === 'gds') continue
  const language = languages[id] || StreamLanguage.define(modes[id] || circuitMode(id))
  languages[id] = language
  for (const extension of extensions) languages[extension.slice(1)] = language
}
// Each format's pairs apply in its own files and in fenced blocks of that language in notes.
const pairing = Prec.high([markdownLanguage.data.of({closeBrackets:{brackets:brackets.markdown}}),
  ...Object.entries(brackets).filter(([id]) => id !== 'markdown')
    .map(([id,list]) => languages[id].data.of({closeBrackets:{brackets:list}}))])

const syntax = HighlightStyle.define([
  {tag:[t.keyword,t.operatorKeyword,t.modifier,t.controlKeyword],class:'syn-keyword'},
  {tag:[t.string,t.special(t.string),t.regexp],class:'syn-string'},
  {tag:[t.number,t.bool,t.atom,t.null],class:'syn-number'},
  {tag:[t.comment,t.lineComment,t.blockComment],class:'syn-comment'},
  {tag:[t.function(t.variableName),t.function(t.propertyName),t.definition(t.variableName),t.typeName,t.className],class:'syn-function'},
  {tag:[t.propertyName,t.tagName,t.attributeName],class:'syn-property'},
  {tag:[t.heading,t.strong],class:'syn-heading'},
  {tag:[t.link,t.url],class:'syn-link'},
  {tag:[t.processingInstruction,t.meta,t.contentSeparator],class:'syn-marker'},
])

const mirror = Annotation.define()
const mode = new Compartment()
function modeOf({path,source:raw,prefs,locked}) {
  const note = isNote(path)
  const pages = !raw && prefs.pageView
  const numbers = !pages && (raw ? prefs.lineNumbers : prefs.noteLineNumbers)
  const readOnly = !!locked || fileAccess(prefs,fileType(path).id,extension(path)) !== 'edit'
  return [
    EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly),
    readOnly ? [
      EditorView.contentAttributes.of({tabindex:'0','aria-readonly':'true'}),
      EditorState.changeFilter.of(tr => !tr.docChanged),
    ] : [],
    raw ? source : live, pages ? pageMode : [],
    EditorState.tabSize.of(prefs.tabSize), indentUnit.of(' '.repeat(prefs.tabSize)),
    EditorView.contentAttributes.of({spellcheck:String(note && !raw && prefs.spellcheck)}),
    pages || prefs.wrap ? EditorView.lineWrapping : [],
    numbers ? lineNumbers() : [],
    prefs.highlightLine ? highlightActiveLine() : [],
    prefs.highlightLine && numbers ? highlightActiveLineGutter() : [],
    prefs.autoPair && !readOnly ? [closeBrackets(), keymap.of(closeBracketsKeymap),
      note ? [Prec.high(markdownPairs), keymap.of([{key:'Enter',run:closeFence}])] : []] : [],
  ]
}

const verbatim = ['code','mermaid','math','frontmatter']
// Markdown marks wrap a selection, and a fence's third backtick is typed alone.
const markdownPairs = EditorView.inputHandler.of((view,from,to,text) => {
  const {state} = view, main = state.selection.main
  if (view.compositionStarted || from !== main.from || to !== main.to) return false
  if (text === '`' && state.selection.ranges.length === 1 && main.empty &&
      fenceTick(state.sliceDoc(state.doc.lineAt(from).from,from))) {
    view.dispatch({changes:{from,insert:text},selection:{anchor:from+1},scrollIntoView:true,userEvent:'input.type'})
    return true
  }
  if (!wrapMarks.includes(text) || verbatim.includes(currentLine(state)) ||
      state.selection.ranges.some(r => r.empty || state.doc.lineAt(r.from).number !== state.doc.lineAt(r.to).number)) return false
  view.dispatch(state.changeByRange(r => ({changes:[{from:r.from,insert:text},{from:r.to,insert:text}],
    range:EditorSelection.range(r.anchor+1,r.head+1)})),{scrollIntoView:true,userEvent:'input.type'})
  return true
})

// Enter at the end of an opening ``` ~~~ or $$ fence adds the matching closer.
function closeFence(view) {
  const {state} = view, {head,empty} = state.selection.main
  const line = state.doc.lineAt(head)
  if (!empty || state.selection.ranges.length > 1 || head !== line.to) return false
  const close = fenceToClose(state.doc.toJSON(),line.number-1)
  if (close == null) return false
  const indent = close.match(/^\s*/)[0]
  view.dispatch({changes:{from:head,insert:'\n'+indent+'\n'+close},selection:{anchor:head+1+indent.length},
    scrollIntoView:true,userEvent:'input'})
  return true
}
const run = id => view => format(view,id)

function exitEmptyQuote(view) {
  const {state} = view
  const {head,empty} = state.selection.main
  const line = state.doc.lineAt(head)
  if (!empty || !/^>\s*(?:\[![\w-]+\]\s*)?$/.test(line.text) ||
      !['quote','callout'].includes(currentLine(state))) return false
  const previous = line.number > 1 && state.doc.line(line.number - 1).text.startsWith('>')
  const insert = previous ? '\n' : ''
  view.dispatch({changes:{from:line.from,to:line.to,insert},selection:{anchor:line.from+insert.length},
    userEvent:'input',scrollIntoView:true})
  return true
}

function pageKey(view,action) {
  const {state} = view
  const prefs = state.facet(context).prefs
  if (!view.dom.classList.contains('page-mode') || state.readOnly ||
      state.selection.ranges.length !== 1 || !state.selection.main.empty) return false
  const pos = state.selection.main.head
  const line = state.doc.lineAt(pos)
  if (action === 'remove') {
    if (pos !== line.from || line.number === 1) return false
    const previous = state.doc.line(line.number-1)
    if (previous.text !== pageMarker) return false
    view.dispatch({changes:{from:previous.from,to:pos},scrollIntoView:true,userEvent:'delete.backward'})
    return true
  }
  if (action === 'empty' && !prefs.enterPageBreak) return false
  const kind = currentLine(state)
  if (verbatim.includes(kind) || kind === 'table' || kind === 'image') return false
  const edit = pageBreakEdit({text:line.text,from:line.from,hasNext:line.to < state.doc.length},pos,action === 'empty')
  if (!edit) return false
  view.dispatch({...edit,scrollIntoView:true,userEvent:'input.pagebreak'})
  return true
}

const keys = [
  {key:'Mod-Enter',run:view => pageKey(view,'break')},
  {key:'Enter',run:view => pageKey(view,'empty')},
  {key:'Backspace',run:view => pageKey(view,'remove')},
  {key:'Mod-b',run:run('bold')}, {key:'Mod-i',run:run('italic')},
  {key:'Mod-e',run:run('inline')}, {key:'Mod-Shift-x',run:run('strike')},
  {key:'Mod-l',run:run('link')},
  ...[1,2,3,4,5,6].map(n => ({key:'Mod-Alt-'+n,run:run('h'+n)})),
  {key:'Enter', run:exitEmptyQuote},
  {key:'Enter', run:insertNewlineContinueMarkupCommand({nonTightLists:false})},
  {key:'Backspace',run:deleteMarkupBackward},
]

export function createEditor(parent, note, tab, hooks, prefs) {
  tab.prefs = prefs
  const markdownFile = isNote(note.path)
  const type = fileType(note.path)
  if (!markdownFile) tab.source = true
  let plainPaste = false
  const state = tab.state || EditorState.create({
    doc:note.text, selection:{anchor:Math.min(tab.cursor || 0,note.text.length)},
    extensions:[
      context.of({path:() => note.path, link:hooks.link, tag:hooks.tag, cursor:hooks.cursor, refit:hooks.refit,
        target:hooks.target, notes:hooks.notes, allows:hooks.allows, files:hooks.files, root:hooks.root, prefs, syntax}),
      mode.of(modeOf(tab)), history(),
      markdownFile ? [plan, markdown({base:markdownLanguage, addKeymap:false, completeHTMLTags:false,
        codeLanguages:info => languages[info.split(/\s+/)[0].toLowerCase()] || null})]
        : [languages[type.id],bracketMatching(),EditorView.editorAttributes.of({class:'code-file','data-language':type.id})],
      syntaxHighlighting(syntax), search({top:true,createPanel:findPanel}), pairing,
      markdownFile ? highlightCleanup : [],
      markdownFile ? placeholder("Start writing, or type '/' for commands") : [],
      EditorView.contentAttributes.of({'aria-label':type.name+' editor'}),
      markdownFile ? Prec.highest(EditorView.domEventHandlers({
        keydown(event,view) {
          plainPaste = event.shiftKey && event.key.toLowerCase() === 'v'
          return navigateSlash(event,view)
        },
        keyup() { plainPaste = false },
        paste(event,view) {
          if (view.state.readOnly) return false
          if (pasteImage(view,event)) return true
          if (plainPaste || !prefs.smartPaste || tab.source || ['code','mermaid','math','frontmatter'].includes(currentLine(view.state))) return false
          return smartPaste(view,event)
        },
        drop:(event,view) => pasteImage(view,event),
        click(event) {
          const target = event.target.closest('[data-link], [data-tag]')
          if (!target || event.altKey || !window.getSelection()?.isCollapsed) return false
          if (target.dataset.link) hooks.link(target.dataset.link)
          else if (target.dataset.tag) hooks.tag(target.dataset.tag)
          return true
        },
      })) : [],
      keymap.of([...(markdownFile ? keys : [{key:'Mod-/',run:toggleComment}]), ...searchKeymap, ...historyKeymap, ...defaultKeymap, indentWithTab]),
      EditorView.updateListener.of(update => {
        tab.cursor = update.state.selection.main.head
        if (update.docChanged && !update.transactions.some(tr => tr.annotation(mirror))) {
          hooks.edit(update)
        }
        if (markdownFile) updateSlash(update)
        if (update.selectionSet || update.docChanged || update.focusChanged) hooks.cursor(update.view)
      }),
    ],
  })
  const view = new EditorView({state,parent})
  tab.state = null
  tab.view = view
  for (const event of ['focusin','focusout','keyup','click']) {
    view.dom.addEventListener(event,e => {
      if (e.target.closest('.block-input,.label-input')) hooks.cursor(view)
    })
  }
  view.contentDOM.addEventListener('click',event => {
    // Wait until CodeMirror has placed the caret. Closing the previous block
    // on mousedown would move the target before the browser resolves the click.
    for (const block of view.contentDOM.querySelectorAll('.preview-block.editing')) {
      if (!block.contains(event.target)) block.preview.close()
    }
  })
  view.scrollDOM.addEventListener('scroll', () => {
    tab.scroll = view.scrollDOM.scrollTop
    hooks.scroll(view)
  })
  if (tab.scroll) requestAnimationFrame(() => {
    if (view.dom.isConnected) view.scrollDOM.scrollTop = tab.scroll
  })
  return view
}

export function setMode(tab, isSource) {
  if (!isNote(tab.path)) return
  tab.source = isSource
  configureMode(tab)
  tab.view.focus()
}

export function configureMode(tab) {
  if (!tab.prefs) return
  const spec = {effects:mode.reconfigure(modeOf(tab))}
  if (tab.view) tab.view.dispatch(spec)
  else if (tab.state) tab.state = tab.state.update(spec).state
}

export function detach(tab) {
  if (tab?.layout) {
    tab.layout.destroy()
    tab.layout = null
  }
  if (!tab?.view) return
  tab.scroll = tab.view.scrollDOM.scrollTop
  tab.view.contentDOM.blur()
  tab.state = tab.view.state
  tab.view.destroy()
  tab.view = null
}

export function synchronize(tab, changes) {
  const spec = {changes,annotations:[mirror.of(true),Transaction.addToHistory.of(false)]}
  if (tab.view) tab.view.dispatch(spec)
  else if (tab.state) tab.state = tab.state.update(spec).state
}

export function redraw(tab) {
  if (tab.layout) tab.layout.draw()
  if (!isNote(tab.path)) return
  const spec = {effects:refreshPreview.of(true)}
  if (tab.view) tab.view.dispatch(spec)
  else if (tab.state) tab.state = tab.state.update(spec).state
}

