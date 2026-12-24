import {undoDepth,redoDepth} from '@codemirror/commands'
import {openSearchPanel} from '@codemirror/search'
import {request} from './bridge.js'
import {alignText,currentAlignment,format,goTo,toolbarItems,currentLine,blocks} from './format.js'
import {alignments,blockAt,headingNumbers} from './markdown.js'
import {clamp} from './table-model.js'
import {configureMode,redraw} from './editor.js'
import {noteDragging} from './note-drag.js'
import {highlightAt,highlightColors} from './markdown.js'
import {applyTheme,fonts,codeFonts,tagTint} from './theme.js'
import {diagramType,isUntouched} from './diagram-types.js'
import {pickDiagram} from './diagram-picker.js'
import {fileType,fileIcon,isLayout,isNote} from './file-types.js'
import {Settings} from './settings.js'
import {backlinksByNote} from './inline.js'
import {itemIcon,itemLabel} from './item-style.js'
import {popup, closePopup, popupOpen,$,$$,button,div,drag,el,icon,iconButton,keys,menu,nameOf,parentOf,rowButton,separator,
  shortcut,showError,span,titleOf,isOutside} from './ui.js'

// An open folder shows this many files at a time and scrolls to the rest.
const folderFiles = 5

const sourcePatterns = {
  python:/^\s*(?:async\s+)?(?:def|class)\s+([\w\p{L}]+)/u,
  tcl:/^\s*proc\s+(\S+)/,
  skill:/^\s*\(?\s*(?:procedure|defun|defmacro)\s*[(\s]\s*([\w!?-]+)/i,
  spice:/^\s*\.(?:subckt|model|lib|param)\s+([^\s(=]+)/i,
  spectre:/^\s*(?:inline\s+)?(?:subckt|model|section|library|parameters)\s+([^\s(=]+)/i,
  verilog:/^\s*(?:module|interface|package|class)\s+([\w$]+)/,
  veriloga:/^\s*(?:module|discipline|nature)\s+([\w$]+)/,
  vhdl:/^\s*(?:entity|architecture|package)\s+(\w+)/i,
  rules:/^\s*(?:layer\s+|rulecheck\s+)([\w.]+)/i,
  layout:/^\s*(?:layer|macro|design|pin)\s+(\S+)/i,
  tech:/^([\w]+)\s*\(/,
}

// The smallest tab is a square. TAB_GAP is --tab-gap of a crowded strip in shell.css.
const TAB_SQUARE = 30, TAB_GAP = 7, TAB_SLOT = TAB_SQUARE+TAB_GAP
function label(text) { return span('truncate',text) }
function lockMark(reason,size=13) {
  const mark = span('lock-mark',icon('lock',size))
  mark.dataset.tip = reason
  mark.setAttribute('aria-label','Locked: '+reason)
  mark.setAttribute('role','img')
  return mark
}
const alignmentIcons = {left:'text-align-start',center:'text-align-center',right:'text-align-end',justify:'text-align-justify'}
function quickAction(symbol,title,text,shortcut,run,classes='') {
  const action = button(title,run,'sidebar-action ' + classes,icon(symbol,16),span('label',text))
  action.dataset.tip = keys(title+'  '+shortcut)
  return action
}
// One half of a fused icon pair, such as New note and New folder.
const zoomLevels = [50,75,100,125,150,200,300]
function pairButton(symbol,title,shortcut,run,classes) {
  const node = button(title,run,'sidebar-action ' + classes,icon(symbol,16))
  node.dataset.tip = keys(title+'  '+shortcut)
  return node
}
function itemMenu(e) { return {left:e.clientX,right:e.clientX,top:e.clientY,bottom:e.clientY} }
function toggleClass(node, name, value) { node.classList.toggle(name,!!value) }
function setSize(name, n) { document.documentElement.style.setProperty('--'+name, n+'px') }
function kite(size) {
  const mark = icon('paper-kite',size)
  mark.setAttribute('viewBox','0 0 40 40')
  return mark
}
function measureWordmark(font,codeFont) {
  // Measure at a large size to reduce rounding when converting the P height to em.
  const ctx = document.createElement('canvas').getContext('2d')
  if (!ctx) return
  ctx.font = '650 100px ' + font
  const p = ctx.measureText('P')
  const cap = p.actualBoundingBoxAscent + p.actualBoundingBoxDescent || 73
  const paper = ctx.measureText('Paper ').width
  ctx.font = '650 100px ' + codeFont
  const brand = $('#brand').style
  brand.setProperty('--cap-ratio',cap / 100)
  brand.setProperty('--brand-ratio',1 + (paper + ctx.measureText('Kite').width) / cap)
}
function updateAppIcon() {
  const link = $('link[rel=icon]')
  if (!link) return
  const mark = kite(40)
  const palette = $('#sidebar').style
  mark.setAttribute('xmlns',mark.namespaceURI)
  mark.firstElementChild.setAttribute('fill',palette.getPropertyValue('--brand'))
  mark.lastElementChild.setAttribute('fill',palette.getPropertyValue('--brand-opposite'))
  link.href = 'data:image/svg+xml,' + encodeURIComponent(mark.outerHTML)
}
function activeGrid(view) {
  const grid = document.activeElement?.closest('.md-table')?.grid
  return grid && grid.view === view ? grid : null
}
function activePreview(view) {
  const block = document.activeElement?.closest('.preview-block.editing,.preview-block.labeling')?.preview
  return block?.view === view ? block : null
}
// The kind of diagram in the toolbar. An unknown one keeps the general name.
const diagramName = block => diagramType(block.input.value)?.name || 'Diagram'
function cellName(row,col) {
  let name = ''
  for (let n = col+1; n>0; n = Math.floor((n-1)/26)) {
    name = String.fromCharCode(65+(n-1)%26) + name
  }
  return name + (row+1)
}

export class Shell {
  constructor(workspace) {
    this.ws = workspace
    this.folded = new Set()
    this.counts = []
    noteDragging(this)
    this.paneObserver = new ResizeObserver(() => {
      cancelAnimationFrame(this.alignFrame)
      this.alignFrame = requestAnimationFrame(() => this.alignTabs())
    })
    this.paneObserver.observe($('#panes'))
    this.toolbarGrip = this.setupToolbar()
    this.splitter = div('resize-rail split-rail')
    this.splitter.onmousedown = e => {
      const rect = $('#panes').getBoundingClientRect()
      const stacked = this.stacked
      drag(e,stacked ? 'row-resize' : 'col-resize', move => {
        const ratio = stacked ? (move.clientY-rect.top)/rect.height : (move.clientX-rect.left)/rect.width
        this.ws.ratio = clamp(ratio,.27,.73)
        this.sizing()
      }, () => this.ws.remember())
    }
    for (const side of ['left','right']) {
      const rail = $('#resize-'+side)
      rail.dataset.tip = 'Drag to resize or slide toward the '+side+' edge to hide'
      rail.onpointerdown = event => {
        if (event.button !== 0 || !event.isPrimary) return
        const ws = this.ws, left = side === 'left', key = side+'Width'
        const original = ws.prefs[key], initial = $(left ? '#sidebar' : '#inspector').offsetWidth
        const min = left ? 200 : ws.settingsOpen ? 384 : 216
        const max = Math.max(min,Math.min(left ? 420 : 460,innerWidth*(left ? .36 : .42)))
        rail.classList.add('resizing')
        drag(event,'col-resize',move => {
          const width = initial + (move.clientX-event.clientX)*(left ? 1 : -1)
          ws[side] = width > Math.min(min,initial)-60
          ws.prefs[key] = ws[side] ? clamp(width,min,max) : original
          this.force = ws[side] ? side : null
          this.sizing()
        },() => {
          rail.classList.remove('resizing')
          if (ws.prefs[key] !== original) ws.setPreferences({[key]:ws.prefs[key]})
          this.topActions()
          this.revealActiveTabs()
          ws.remember()
        })
      }
    }
    window.addEventListener('resize',() => {
      if (!this.ws.ready) return
      this.force = null
      this.sizing()
      this.topActions()
      this.revealActiveTabs()
    })
    this.media = matchMedia('(prefers-color-scheme: dark)')
    this.media.addListener(() => {if (this.ws.ready) this.preferences()})
  }

  get actions() { return this.ws.actions }

  preferences(changes={}) {
    const prefs = this.ws.prefs, root = document.documentElement
    const changed = applyTheme(prefs,this.media.matches)
    if (changed) updateAppIcon()
    root.dataset.font = prefs.font
    root.dataset.width = prefs.width
    const font = fonts.find(([value]) => value === prefs.font)[2]
    const codeFont = codeFonts.find(([value]) => value === prefs.codeFont)[2]
    root.style.setProperty('--note-font',font)
    root.style.setProperty('--code-font',codeFont)
    if (!this.ws.ready || 'font' in changes || 'codeFont' in changes) measureWordmark(font,codeFont)
    root.style.setProperty('--tab-size',prefs.tabSize)
    root.style.setProperty('--text-align',prefs.textAlign)
    // Pictures (and rows), tables and diagrams without their own alignment use these defaults.
    const margins = (name,place) => {
      root.style.setProperty('--'+name+'-left',['center','right'].includes(place) ? 'auto' : '0px')
      root.style.setProperty('--'+name+'-right',place === 'center' ? 'auto' : '0px')
    }
    margins('image',prefs.imageAlign)
    margins('diagram',prefs.diagramAlign)
    root.style.setProperty('--image-justify',({center:'center',right:'flex-end'})[prefs.imageAlign] || 'flex-start')
    root.style.setProperty('--table-shift',({center:.5,right:1})[prefs.tableAlign] || 0)
    setSize('note-size',prefs.size)
    root.style.setProperty('--leading',prefs.lineHeight)
    const layoutKeys = ['size','lineHeight','font','tabSize','codeFont','textAlign','imageAlign','tableAlign','diagramAlign','paperSize','pageMargin','pageZoom','statusBar']
    if (changed || 'numberedHeadings' in changes || (prefs.pageView && layoutKeys.some(k => k in changes))) {
      for (const t of this.ws.tabs) redraw(t)
      if ('numberedHeadings' in changes && this.ws.panel === 'outline') this.inspectorBody()
    }
    if (this.ws.ready) {
      if ('name' in changes) this.footer()
      if ('extensions' in changes) this.tree()
      if ('toolbar' in changes || 'toolbarSide' in changes) {
        const focused = document.activeElement === this.toolbarGrip
        this.toolbar()
        if (focused) this.toolbarGrip.focus()
      }
      if ('autoSave' in changes) this.ws.saveWaiting()
      if (['statusBar','wordCount','autoSave'].some(key => key in changes)) this.saveState()
      if (['textAlign','imageAlign','tableAlign','diagramAlign'].some(key => key in changes)) this.updateToolbar()
      const modeKeys = ['pageView','lineNumbers','noteLineNumbers','wrap','highlightLine','tabSize','spellcheck','autoPair']
      if (modeKeys.some(key => key in changes)) for (const t of this.ws.tabs) configureMode(t)
      if (modeKeys.some(key => key in changes)) this.edges()
      if ('pageView' in changes) {
        this.toolbar()
        this.saveState()
      }
      this.settings?.refresh()
      this.sizing()
      if (['name','rightWidth','pageView','navigationButtons','favoriteButton','modeButton','pageViewButton',
        'exportButton','findButton','splitButton','colorModeButton','cleanupButton','theme','toolbarSide']
        .some(key => key in changes) || changed) this.topActions()
      for (const p of this.ws.panes) p.active?.view?.requestMeasure()
      for (const element of $$('#panes .md-table')) element.grid.growAll()
      for (const element of $$('#panes .preview-block.editing')) element.preview.resize()
    }
  }

  render() {
    this.layout()
    this.primary()
    this.footer()
    this.refresh()
  }

  refresh() {
    this.sizing()
    this.tree()
    this.topActions()
    this.tabs()
    this.toolbar()
    this.inspector()
    this.saveState()
    for (const p of this.ws.panes) {
      toggleClass(p.node,'active',p === this.ws.pane)
      this.banner(p)
    }
    const ws = this.ws
    ws.native.title(ws.single ? nameOf(ws.active?.path || ws.single.name)
      : [ws.active && titleOf(ws.active.path),ws.name].filter(Boolean).join(' — '))
  }

  // A strip above a locked note in the vault. Outside notes say the same in the status bar.
  banner(p) {
    const ws = this.ws, t = p.active
    const old = Array.from(p.node.children).find(node => node.classList.contains('note-banner'))
    const lock = t && !isOutside(t.path) && !ws.notes.get(t.path)?.denied && ws.hardLock(t.path)
    toggleClass(p.node,'with-banner',lock)
    if (!lock) {
      old?.remove()
      return
    }
    const actions = []
    // A read-only vault has nothing to allow, so it shows no button at all.
    if (!ws.readOnly) {
      const allow = button('Allow editing',null,'btn small allow-editing',icon('lock-open',14),'Allow editing')
      allow.disabled = true
      allow.dataset.tip = 'Locked · ' + lock
      actions.push(allow)
    }
    const strip = div('note-banner locked',div('banner-text',icon('lock',15),
      span('banner-kind','Locked'),span('banner-reason truncate',lock)),div('banner-actions',...actions))
    strip.setAttribute('role','note')
    if (old) old.replaceWith(strip)
    else p.node.prepend(strip)
  }

  // With no line numbers or toolbar at the left, a thin strip joins the editor to the tab bar's edge.
  edges() {
    const toolbar = $('#toolbar')
    const covered = !toolbar.hidden && toolbar.dataset.side !== 'right'
    for (const p of this.ws.panes) {
      toggleClass(p.node,'edge-strip',!covered && !p.active?.view?.dom.querySelector('.cm-gutters'))
    }
    // Beside a strip, the editor runs up behind the bar's rounded corner.
    const {panes} = this.ws, paged = p => this.ws.paged(p.active)
    toggleClass($('#panes'),'meets-bar',panes[0].node.classList.contains('edge-strip'))
    toggleClass($('#panes'),'first-paged',paged(panes[0]))
    toggleClass($('#panes'),'last-paged',paged(this.stacked ? panes[0] : panes[panes.length-1]))
  }

  layout() {
    const ws = this.ws
    const parent = $('#panes')
    const nodes = []
    for (const p of ws.panes) {
      if (nodes.length) nodes.push(this.splitter)
      nodes.push(p.node)
      p.node.onmousedown = () => ws.activate(p)
      p.node.onfocusin = () => ws.activate(p)
      if (!p.tabs.length && ws.single) {
        const image = kite(62)
        image.classList.add('empty-logo')
        p.node.replaceChildren(div('empty-editor',image,el('h1','',ws.single.name),
          div('empty-action-list',
            rowButton('file-text','Reopen note',() => ws.open(ws.single.name)),
            rowButton('folder-open','Open folder as vault',() => ws.switch(null,ws.single.folder)))))
      } else if (!p.tabs.length) {
        const image = kite(62)
        image.classList.add('empty-logo')
        const empty = div('empty-editor',image,el('h1','','What will you write?'),
          div('empty-action-list',
            rowButton('square-pen','New note',() => this.actions.create(false),shortcut('Ctrl+N')),
            rowButton('search','Search notes',() => this.actions.search(),shortcut('Ctrl+K')),
            rowButton('folder-open','Open vault',() => ws.switch(),shortcut('Ctrl+O'))))
        p.node.replaceChildren(empty)
      }
    }
    for (const node of Array.from(parent.children)) if (!nodes.includes(node)) node.remove()
    nodes.forEach((node,i) => {
      if (parent.children[i] !== node) parent.insertBefore(node,parent.children[i] || null)
    })
    this.sizing()
  }

  sizing() {
    const ws = this.ws, root = $('#workspace')
    const split = ws.panes.length === 2
    const settings = ws.settingsOpen
    const min = split ? 668 : 492
    const rail = innerWidth < 600 ? 48 : 58
    const available = innerWidth - parseFloat(getComputedStyle(root).paddingRight)
    const l = clamp(ws.prefs.leftWidth,200,Math.min(420,Math.max(210,innerWidth-64)))
    const r = clamp(ws.prefs.rightWidth,settings ? 384 : 216,Math.min(460,Math.max(384,innerWidth-60)))
    const preferRight = this.force === 'right' || (ws.panel === 'settings' && this.force !== 'left')
    let left = !ws.single && ws.left && (available-l-rail >= min || this.force === 'left')
    let right = ws.right && (available-r-rail >= min || preferRight)
    if (left && right && available-l-r < min) {
      if (preferRight) left = false
      else right = false
    }
    const overlayLeft = left && available-l-rail < 355
    const overlayRight = right && available-r-rail < (split ? 490 : 312)
    const inspectorWidth = overlayRight ? Math.min(r,available-rail) : r
    this.left = left
    this.right = right
    setSize('left-size',ws.single ? 12 : left ? l : rail)
    toggleClass(root,'single',ws.single)
    toggleClass(root,'read-only-vault',ws.readOnly)
    setSize('right-size',right ? r : rail)
    toggleClass(root,'rail',!left)
    toggleClass(root,'right-rail',!right)
    toggleClass(root,'overlay-left',overlayLeft)
    toggleClass(root,'overlay-right',overlayRight)
    toggleClass($('#sidebar'),'narrow',l < 250)
    toggleClass($('#inspector'),'narrow',inspectorWidth < 344)
    toggleClass($('#inspector'),'compact-tabs',inspectorWidth < 244)
    toggleClass(root,'settings-open',ws.panel === 'settings')
    toggleClass($('#inspector'),'has-settings',settings)
    for (const [side,expanded,name] of [['left',left,'sidebar'],['right',right,'note sidebar']]) {
      const button = $('#toggle-'+side)
      if (!button || button.getAttribute('aria-expanded') === String(expanded)) continue
      button.setAttribute('aria-controls',side === 'left' ? 'sidebar' : 'inspector')
      const text = (expanded ? 'Hide ' : 'Show ') + name
      button.setAttribute('aria-label',text)
      button.setAttribute('aria-expanded',String(expanded))
      button.dataset.tip = text
      button.replaceChildren(icon('panel-'+side+(expanded ? '-close' : '-open'),18))
    }
    toggleClass(root,'split',split)
    const width = $('#panes').clientWidth
    this.stacked = width < 560
    toggleClass(root,'stacked',split && this.stacked)
    const limit = Math.min(.5,this.stacked ? 145/$('#panes').clientHeight : 310/width)
    root.style.setProperty('--split', (100 * clamp(ws.ratio,limit,1-limit))+'%')
    const mainWidth = $('#main').clientWidth
    for (const n of [900,830,805,770,715,680,590,475,385]) toggleClass(root,'under-'+n,mainWidth<n)
    this.alignTabs()
  }

  alignTabs() {
    const bounds = $('#panes').getBoundingClientRect()
    for (const rail of $$('#resize-left, #resize-right')) {
      const parent = rail.parentElement.getBoundingClientRect()
      rail.style.top = Math.max(0,bounds.top-parent.top)+'px'
      rail.style.bottom = Math.max(0,parent.bottom-bounds.bottom)+'px'
    }
    if (this.ws.panes.length===2 && !this.stacked) {
      const edge = this.ws.panes[0].node.getBoundingClientRect().right
      const offset = $('#tab-groups').getBoundingClientRect().left
      setSize('tab-split',edge-offset)
    }
  }

  toggle(side) {
    this.force = this[side] ? null : side
    this.ws[side] = !this[side]
    this.sizing()
    this.topActions()
    this.revealActiveTabs()
    this.ws.remember()
  }

  primary() {
    const logo = kite(32)
    logo.classList.add('logo')
    const collapse = iconButton('panel-left-close','Hide sidebar',() => this.toggle('left'))
    collapse.id = 'toggle-left'
    const right = iconButton('panel-right-close','Hide note sidebar',() => this.toggle('right'),'inspector-close')
    right.id = 'toggle-right'
    $('#right-toggle').replaceChildren(right)
    const wordmark = span('wordmark','Paper ',span('wordmark-kite','Kite'))
    $('#brand').replaceChildren(logo,wordmark,collapse)
    // A search box beside a fused New note and New folder pair.
    const search = button('Search notes',() => this.actions.search(),'sidebar-action search-button',
      icon('search',15),span('label','Search'),el('kbd','search-key','Ctrl K'))
    search.dataset.tip = keys('Search notes  Ctrl+K')
    $('#primary').replaceChildren(div('primary-row',search,div('split-button',
      pairButton('file-plus','New note','Ctrl+N',() => this.actions.create(false),'new-note'),
      pairButton('folder-plus','New folder','Ctrl+Shift+N',() => this.actions.create(true),'new-folder'))))
    if (this.ws.readOnly) for (const node of $$('#primary .new-note, #primary .new-folder')) {
      node.disabled = true
      node.dataset.tip = this.ws.readOnly
    }
  }

  footer() {
    const {prefs} = this.ws
    // The vault box mirrors the search box, with the vault's name in place of the label.
    const vaultName = this.ws.root.split(/[\\/]/).filter(Boolean).pop() || 'Vault'
    const vault = button('Current vault',(e,t) => this.actions.vaultMenu(t),'sidebar-action vault-choice',
      icon('folder-open',15),span('label truncate',vaultName),icon('chevrons-up-down',13))
    $('#utilities').replaceChildren(div('primary-row',vault,div('split-button',
      pairButton('terminal','Command palette','Ctrl+Shift+P',() => this.actions.palette(),'palette-button'),
      pairButton('settings','Settings','Ctrl+,',() => this.actions.settings(),'show-settings'))))
    $('.vault-choice').dataset.vaultRoot = ''
    $('.vault-choice').dataset.tip = this.ws.root
    const initials = prefs.name.trim().split(/\s+/).slice(0,2).map(s => Array.from(s)[0]).join('').toUpperCase()
    $('#profile').replaceChildren(button('Edit profile',() => this.actions.settings(true),'account',
      span('avatar',initials),div('profile-text',div('profile-name truncate',prefs.name),
        div('profile-caption','Local profile')),icon('chevrons-up-down',15)))
    $('.account').dataset.tip = 'Edit profile'
  }

  section(key, name, actions, children) {
    const open = !this.folded.has(key)
    const collapse = button((open ? 'Collapse ' : 'Expand ') + key,() => {
      if (open) this.folded.add(key)
      else this.folded.delete(key)
      this.tree()
    },'tree-section-title',icon(open?'chevron-down':'chevron-right',14),label(name))
    collapse.setAttribute('aria-expanded',String(open))
    return div('tree-section',div('tree-heading',collapse,...actions), open && div('tree-content',...children))
  }

  childrenOf(folder) {
    const ws = this.ws
    const map = new Map()
    const entries = ws.virtual ? [{path:'Welcome to Paper Kite.md',folder:false,virtual:true},...ws.entries] : ws.entries
    for (const entry of entries) {
      const parent = parentOf(entry.path)
      if (!map.has(parent)) map.set(parent,[])
      map.get(parent).push(entry)
    }
    const visit = (parent, level) => {
      const rows = [], files = []
      for (const entry of map.get(parent) || []) {
        (entry.folder ? rows : files).push(this.treeRow(entry,level))
        if (entry.folder && ws.expanded.has(entry.path)) rows.push(...visit(entry.path,level+1))
      }
      // The vault root scrolls with the sidebar, so only folders are capped.
      return rows.concat(parent && files.length > folderFiles ? this.fileScroller(parent,files,level) : files)
    }
    return visit(folder,folder ? folder.split('/').length : 0)
  }

  // A long folder's files in a scrolling box, with dots in the sixth place while more follow.
  fileScroller(folder, files, level) {
    const box = div('tree-files',...files)
    box.dataset.folder = folder
    box.style.setProperty('--shown',folderFiles)
    const more = button('Show more files',() => box.scrollBy({top:box.clientHeight,behavior:'smooth'}),
      'tree-more',icon('ellipsis',16))
    more.style.setProperty('--indent',Math.min(9,level)*15+'px')
    const count = () => {
      const left = Math.round((box.scrollHeight-box.clientHeight-box.scrollTop) / (box.scrollHeight/files.length))
      more.style.visibility = left > 0 ? '' : 'hidden'
      more.dataset.tip = left === 1 ? '1 more file' : left + ' more files'
    }
    more.dataset.tip = files.length-folderFiles === 1 ? '1 more file' : files.length-folderFiles + ' more files'
    box.onscroll = count
    return [box,more]
  }

  tree() {
    const ws = this.ws, container = $('#navigation')
    // A link's look depends on whether its note exists.
    const files = ws.files.join('\n')
    if (this.linkedFiles !== files) {
      this.linkedFiles = files
      for (const t of ws.tabs) if (!t.layout) redraw(t)
    }
    const scroll = container.scrollTop
    const scrolled = new Map($$('.tree-files',container).map(box => [box.dataset.folder,box.scrollTop]))
    const favorites = []
    if (ws.favorites.length) {
      const rows = ws.favorites.map(path => this.treeRow({path,folder:false,virtual:ws.notes.get(path)?.virtual},0,true))
      favorites.push(this.section('favorites','Favorites',[],rows))
    }
    const rows = this.childrenOf('')
    if (!rows.length && !ws.readOnly) rows.push(button('Create your first note',() => this.actions.create(false,''),'empty-tree','Create your first note'))
    const add = iconButton('plus','New note in vault root',() => this.actions.create(false,''),'small',16)
    if (ws.readOnly) {
      add.disabled = true
      add.dataset.tip = ws.readOnly
    }
    const actions = [
      add,
      iconButton('chevrons-down-up','Collapse all folders',() => {
        ws.expanded.clear()
        ws.selectedFolder = null
        this.tree()
        ws.remember()
      },'small',15),
    ]
    const heading = this.section('files','Files',actions,rows)
    heading.firstChild.dataset.vaultRoot = ''
    const count = ws.files.length
    const badge = span('note-count',count.toLocaleString())
    badge.hidden = count === 0
    badge.dataset.tip = count === 1 ? '1 file' : count.toLocaleString() + ' files'
    heading.firstChild.firstChild.append(badge)
    for (const path of ws.picked) if (!ws.files.includes(path)) ws.picked.delete(path)
    const picked = [...ws.picked]
    const bar = picked.length ? div('pick-bar',span('truncate',picked.length+' selected'),
      iconButton('files','Open selected in tabs',() => ws.openAll(picked),'small',15),
      iconButton('folder-input','Move selected to folder…',() => this.actions.move(picked),'small',15),
      iconButton('x','Clear selection',() => ws.pick([]),'small',15)) : null
    if (bar && ws.readOnly) bar.children[2].disabled = true
    const notice = ws.readOnly ? div('read-only-notice',icon('lock',14),span('','Read-only vault')) : null
    if (notice) notice.dataset.tip = ws.readOnly
    container.replaceChildren(...[notice,bar].filter(Boolean),...favorites,heading)
    if (this.settings?.prefs === ws.prefs) this.settings.updateCounts()
    for (const box of $$('.tree-files',container)) box.scrollTop = scrolled.get(box.dataset.folder) || 0
    container.scrollTop = scroll
    container.oncontextmenu = event => {
      event.preventDefault()
      if (event.target.closest('.tree-row')) return
      this.actions.fileMenu(itemMenu(event),'',true)
    }
    container.onkeydown = event => {
      if (event.key !== 'Escape' || !ws.picked.size) return
      event.preventDefault()
      ws.pick([])
    }
    container.onclick = e => {
      if (e.target === container) {ws.selectedFolder = ''; this.tree()}
    }
  }

  // Ctrl+click adds or removes one file; Shift+click takes everything from the last one clicked.
  togglePick(path, range=false) {
    const ws = this.ws, anchor = ws.pickAnchor
    const paths = $$('#navigation .tree-row[draggable=true]').map(row => row.dataset.path)
    const picked = new Set(ws.picked)
    const start = paths.lastIndexOf(anchor), end = paths.lastIndexOf(path)
    if (range && start >= 0 && end >= 0) {
      picked.clear()
      for (const item of paths.slice(Math.min(start,end),Math.max(start,end)+1)) picked.add(item)
    } else {
      // The note just opened by a plain click counts as the first of the selection.
      if (!picked.size && anchor !== path && anchor === ws.active?.path && paths.includes(anchor)) picked.add(anchor)
      if (!picked.delete(path)) picked.add(path)
      ws.pickAnchor = path
    }
    ws.pick(paths.filter(item => picked.has(item)))
    $$('#navigation .tree-row').filter(row => row.dataset.path === path).pop()?.firstChild.focus({preventScroll:true})
  }

  treeRow(entry, level, favorite=false) {
    const ws = this.ws
    const {path,folder} = entry
    const open = folder && ws.expanded.has(path)
    const selected = !folder && ws.active?.path === path
    const name = folder || ws.prefs.extensions ? nameOf(path) : titleOf(path)
    const symbol = folder ? (open ? 'folder-open':'folder') : favorite ? 'star' : entry.virtual ? 'book-open' : fileIcon(path)
    const line = div('tree-row')
    line.style.setProperty('--indent',Math.min(9,level)*15+'px')
    line.dataset.path = path
    const row = button(name,event => {
      if (folder) {
        if (open) ws.expanded.delete(path)
        else ws.expanded.add(path)
        ws.selectedFolder = open ? parentOf(path) : path
        this.tree()
        ws.remember()
      } else if (!entry.virtual && (event.ctrlKey || event.metaKey || event.shiftKey)) this.togglePick(path,event.shiftKey)
      else {
        ws.picked.clear()
        ws.pickAnchor = path
        ws.open(path)
      }
    },'tree-item',folder && icon(open?'chevron-down':'chevron-right',13),itemIcon(ws.styles.get(path),symbol),
    itemLabel(ws.styles.get(path),name))
    row.dataset.tip = path
    if (folder) row.setAttribute('aria-expanded',String(!!open))
    if (selected) row.setAttribute('aria-current','page')
    toggleClass(line,'current',selected)
    toggleClass(line,'picked',!folder && ws.picked.has(path))
    if (!folder && ws.picked.has(path)) row.setAttribute('aria-selected','true')
    toggleClass(line,'folder',folder)
    toggleClass(line,'chosen',folder && ws.selectedFolder === path)
    toggleClass(line,'nested',level>0)
    const lock = entry.denied || entry.lock
    toggleClass(line,'locked',lock)
    toggleClass(line,'denied',entry.denied)
    if (lock) row.append(lockMark(entry.denied ? entry.denied : 'Locked · ' + entry.lock))
    line.append(row)
    if (!entry.virtual) {
      line.draggable = !folder
      line.append(iconButton('ellipsis','Options for ' + name,(e,t) =>
        this.actions.fileMenu(t,path,folder),'tree-options small',16))
      line.oncontextmenu = e => {
        e.preventDefault()
        this.actions.fileMenu(itemMenu(e),path,folder)
      }
      row.onauxclick = e => {if (e.button === 1 && !folder) ws.split(path)}
    }
    return line
  }

  topActions() {
    const ws = this.ws
    const back = iconButton('arrow-left','Go back',() => ws.navigate(true),'history',16)
    const forward = iconButton('arrow-right','Go forward',() => ws.navigate(false),'history',16)
    back.disabled = !ws.back.length
    forward.disabled = !ws.forward.length
    $('#navigation-actions').replaceChildren(...(ws.prefs.navigationButtons ? [back,forward] : []))
    toggleClass($('.show-settings'),'active',this.right && ws.panel === 'settings')
    const actions = []
    if (ws.current) {
      if (ws.prefs.favoriteButton) {
        const favorite = ws.favorites.includes(ws.current.path)
        actions.push(iconButton('star',favorite ? 'Remove from favorites':'Add to favorites',
          () => {ws.favorite(ws.current.path);this.topActions()},'top-star ' + (favorite ? 'starred':''),17))
      }
      if (ws.markdown && ws.prefs.modeButton) {
        const source = ws.active.source
        const mode = iconButton('code',source ? 'Show live preview' : 'Show Markdown source',() => ws.mode(),'mode-tool',17)
        mode.setAttribute('aria-pressed',String(source))
        mode.dataset.tip = keys((source ? 'Show live preview' : 'Show Markdown source')+'  Ctrl+Shift+M')
        actions.push(mode)
      }
      if (ws.markdown && ws.prefs.pageViewButton) {
        const page = iconButton(...this.actions.pageCommand(),'page-tool')
        page.setAttribute('aria-pressed',String(ws.prefs.pageView && !ws.active.source))
        actions.push(page)
      }
      if (ws.markdown && ws.prefs.exportButton) {
        actions.push(iconButton('download','Export note',(e,t) => this.actions.exportMenu(t),'export-tool'))
      }
      if (ws.view && ws.markdown && ws.writable && ws.prefs.cleanupButton) {
        const [symbol,label] = toolbarItems('cleanup')
        actions.push(iconButton(symbol,label,() => format(ws.view,'cleanup'),'cleanup-tool',17))
      }
      if (ws.view && ws.prefs.findButton) {
        const name = ws.markdown ? 'Find in note' : 'Find in file'
        const find = iconButton('text-search',name,() => openSearchPanel(ws.view),'find-tool',17)
        find.dataset.tip = keys(name+'  Ctrl+F')
        actions.push(find)
      }
      const split = ws.panes.length > 1
      // A split view keeps its button so it can always be merged.
      if (split || ws.prefs.splitButton) actions.push(iconButton(this.stacked ? 'rows-2' : 'columns-2', split ? 'Merge split panes' : 'Split editor',
        () => split ? ws.merge() : ws.split(), split ? 'split-tool active' : 'split-tool',17))
    }
    if (ws.prefs.colorModeButton) {
      // Cycle in the same order as Settings → Appearance → Color mode.
      const modes = [['light','Light','sun'],['dark','Dark','moon'],['system','System','monitor']]
      const at = Math.max(0,modes.findIndex(([id]) => id === ws.prefs.theme))
      const [,name,symbol] = modes[at], [nextId,nextName] = modes[(at+1) % modes.length]
      const mode = iconButton(symbol,'Color mode: '+name,() => {
        ws.setPreferences({theme:nextId})
        this.preferences({theme:nextId})
        ws.remember()
        $('#workspace-actions .color-mode-tool')?.focus()
      },'color-mode-tool',17)
      mode.dataset.tip = 'Color mode: '+name+' · click for '+nextName
      mode.dataset.mode = ws.prefs.theme
      actions.push(mode)
    }
    actions.push(iconButton('ellipsis','More actions',(e,t) => this.actions.noteMenu(t),'',19))
    $('#workspace-actions').replaceChildren(...actions)
    this.alignTabs()
  }

  tabs() {
    const ws = this.ws
    const parent = $('#tab-groups')
    const saved = $$('.tab-strip',parent).map(strip => strip.scrollLeft)
    const groups = ws.panes.map((p,i) => {
      const strip = div('tab-strip')
      strip.setAttribute('role','tablist')
      strip.onwheel = e => {
        if (!e.deltaY) return
        e.preventDefault()
        // Move by whole tabs, so none is left half visible.
        strip.wheel = (strip.wheel || 0)+e.deltaY
        const steps = Math.trunc(strip.wheel/TAB_SLOT)
        strip.wheel -= steps*TAB_SLOT
        strip.scrollLeft += steps*TAB_SLOT
      }
      const tabs = p.tabs.map(t => {
        const caption = titleOf(t.path)
        const doc = ws.notes.get(t.path)
        const symbol = isOutside(t.path) ? 'external-link' : isLayout(t.path) ? 'layers' : t.source ? 'file-code-2':'file-text'
        const open = button(caption,() => ws.open(t.path,{target:p}),'tab-open',
          itemIcon(ws.styles.get(t.path),symbol,15),itemLabel(ws.styles.get(t.path),caption))
        const lock = ws.hardLock(t.path)
        if (lock) open.append(lockMark(doc?.denied ? lock : 'Locked · ' + lock,12))
        open.setAttribute('role','tab')
        open.setAttribute('aria-selected',String(p.active===t))
        open.dataset.tip = t.path
        let entered = 0
        const close = iconButton('x','Close ' + caption,event => {
          // A tap, or a click this soon, was aimed at the icon before the close button took its place.
          const aimed = item.classList.contains('compact') && event.detail && (!entered || performance.now()-entered < 300)
          return aimed ? ws.open(t.path,{target:p}) : ws.closeTab(p,t)
        },'tab-close',14)
        const item = div('tab',open,close)
        item.onmouseenter = () => { entered = performance.now() }
        // Pressed on the icon, released on the close button that replaced it: the tab gets the click.
        item.onclick = event => { if (event.target === item) ws.open(t.path,{target:p}) }
        item.dataset.path = t.path
        item.draggable = true
        item.ondragstart = event => {
          this.dragging = {p,t}
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData('application/x-paperkite-tab', t.path)
          item.classList.add('moving')
        }
        item.ondragend = () => {
          this.dragging = null
          item.classList.remove('moving')
          this.clearTabTarget()
        }
        toggleClass(item,'selected',p.active===t)
        toggleClass(item,'dirty',doc?.dirty)
        item.onauxclick = e => {if (e.button===1) ws.closeTab(p,t)}
        item.oncontextmenu = e => {
          e.preventDefault()
          this.actions.tabMenu(itemMenu(e),p,t)
        }
        return item
      })
      strip.append(...tabs)
      const group = div('tab-group',strip,iconButton('plus','New tab',() => {
        ws.activate(p)
        this.actions.newTab()
      },'new-tab',17),iconButton('chevron-down','All open notes',(event,target) => {
        menu(target,p.tabs.map(t => [isOutside(t.path) ? 'external-link' : fileIcon(t.path),titleOf(t.path),
          () => ws.open(t.path,{target:p}),null,p.active === t ? 'selected-option' : '']),'right')
      },'all-tabs',16))
      toggleClass(group,'active',p === ws.pane)
      group.ondragover = event => {
        if (!this.dragging) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        this.clearTabTarget()
        const hit = event.target.closest('.tab')
        const rect = hit?.getBoundingClientRect()
        const before = hit && event.clientX < rect.left+rect.width/2
        const target = hit || tabs[tabs.length-1]
        target?.classList.add(before ? 'drop-before' : 'drop-after')
        this.dragging.slot = hit ? tabs.indexOf(hit) + (before ? 0 : 1) : tabs.length
      }
      group.ondragleave = event => {
        if (!group.contains(event.relatedTarget)) this.clearTabTarget()
      }
      group.ondrop = event => {
        if (!this.dragging) return
        event.preventDefault()
        const {p:original,t,slot} = this.dragging
        this.dragging = null
        ws.moveTab(original,t,p,slot ?? p.tabs.length)
      }
      return group
    })
    // One note on its own shows where it lives in place of a single tab.
    if (ws.single && ws.tabs.length <= 1) {
      const name = ws.active?.path || ws.single.name
      const crumbs = div('single-crumbs',icon('folder',15),span('single-folder truncate',ws.single.display || ws.single.folder),
        icon('chevron-right',13),span('single-name truncate',nameOf(name)))
      crumbs.dataset.tip = ws.single.path
      const lock = ws.hardLock(name)
      if (lock) crumbs.append(lockMark('Locked · ' + lock))
      parent.replaceChildren(div('single-bar',crumbs,button('Open folder as vault',() => ws.switch(null,ws.single.folder),
        'btn small open-folder',icon('folder-open',14),'Open folder as vault')))
      return
    }
    parent.replaceChildren(...groups)
    $$('.tab-strip',parent).forEach((strip,i) => {
      this.fitTabs(strip)
      strip.scrollLeft = saved[i] || 0
    })
    // Fit on the next frame: resizing tabs inside the callback would notify observers again.
    this.tabObserver ??= new ResizeObserver(() => {
      cancelAnimationFrame(this.tabFrame)
      this.tabFrame = requestAnimationFrame(() => {
        const resized = $$('#tab-groups .tab-group').filter(group => group.fitted !== group.clientWidth)
        for (const group of resized) this.fitTabs(group.firstChild)
        if (resized.length) this.revealActiveTabs()
      })
    })
    this.tabObserver.disconnect()
    for (const group of groups) this.tabObserver.observe(group)
  }

  // Tabs keep their natural width while they fit. After that the widest shrink first, all to the
  // same width, down to a square with only the icon. The open note's tab keeps its name.
  fitTabs(strip) {
    const group = strip.parentElement, tabs = Array.from(strip.children)
    const add = group.querySelector('.new-tab'), list = group.querySelector('.all-tabs')
    const iconOnly = 58
    group.fitted = group.clientWidth
    strip.classList.remove('crowded')
    strip.style.width = ''
    list.hidden = true
    for (const tab of tabs) {
      tab.classList.remove('compact','clipped')
      tab.style.width = ''
    }
    if (!tabs.length) return
    const style = getComputedStyle(group)
    const outer = node => node.offsetWidth+parseFloat(getComputedStyle(node).marginLeft)
    let room = group.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight)-outer(add)
    const natural = tabs.map(tab => tab.getBoundingClientRect().width)
    const last = tabs[tabs.length-1].getBoundingClientRect(), first = tabs[0].getBoundingClientRect()
    if (last.right-first.left > room+.5) {
      strip.classList.add('crowded')
      let named = 140
      const width = (i,cap) => Math.min(natural[i],tabs[i].classList.contains('selected') ? Math.max(cap,named) : cap)
      const free = room-TAB_GAP*(tabs.length-1)
      const fits = cap => tabs.reduce((sum,_,i) => sum+width(i,cap),0) <= free
      let low = TAB_SQUARE, high = Math.max(...natural)
      // The open tab is as wide as three squares with their gaps when space runs out.
      if (!fits(low)) named = 3*TAB_SLOT-TAB_GAP
      if (!fits(low)) {
        // Some tabs must scroll out of view. Show whole ones only, and offer the full list.
        list.hidden = false
        room -= outer(list)
        strip.style.width = Math.max(3,Math.floor((room+TAB_GAP)/TAB_SLOT))*TAB_SLOT-TAB_GAP+'px'
      } else for (let step=0; step<12; step++) {
        const cap = (low+high)/2
        if (fits(cap)) low = cap
        else high = cap
      }
      tabs.forEach((tab,i) => {
        const size = Math.floor(width(i,low))
        tab.style.width = size+'px'
        toggleClass(tab,'compact',size < iconOnly)
      })
    }
    // A name that does not fit fades out instead of ending in dots.
    const labels = tabs.map(tab => tab.querySelector('.label'))
    const clipped = labels.map(label => label.scrollWidth > label.clientWidth)
    tabs.forEach((tab,i) => toggleClass(tab,'clipped',clipped[i]))
  }

  clearTabTarget() {
    for (const node of $$('.drop-before,.drop-after')) node.classList.remove('drop-before','drop-after')
  }

  revealActiveTabs() {
    for (const current of $$('.tab.selected')) {
      current.scrollIntoView({block:'nearest',inline:'nearest'})
    }
  }

  revealTab() {
    this.revealActiveTabs()
    this.revealNote(this.ws.active?.path)
  }

  revealNote(path) {
    const row = $$('#navigation .tree-row').reverse().find(node => node.dataset.path === path)
    row?.scrollIntoView({block:'nearest',inline:'nearest'})
  }

  toolbar() {
    const ws = this.ws, toolbar = $('#toolbar')
    const old = this.toolbarGrid
    if (old && old.root.isConnected) old.root.prepend(old.actions)
    this.toolbarGrid = null
    this.toolbarPreview = null
    toolbar.replaceChildren(this.toolbarGrip)
    toolbar.hidden = !ws.prefs.toolbar || !ws.view || !ws.markdown || !ws.writable
    this.positionToolbar()
    this.edges()
    if (toolbar.hidden) return
    const grid = this.toolbarGrid = activeGrid(ws.view)
    toggleClass(toolbar,'editing-table',grid)
    toolbar.onmousedown = event => event.preventDefault()
    const control = (id,cls='') => {
      const [symbol,title,tip] = toolbarItems(id)
      const node = iconButton(symbol,title,() => format(ws.view,id),'tool ' + cls,17)
      node.dataset.tip = tip
      node.dataset.action = id
      return node
    }
    const history = div('row undo-group',control('undo'),control('redo'),separator())
    const block = this.toolbarPreview = activePreview(ws.view)
    if (block) {
      const [,symbol,title] = blocks.find(([id]) => id === block.kind)
      if (block.kind === 'mermaid') {
        const type = button('Diagram type',(event,target) => this.changeDiagram(block,target),
          'tool diagram-type',icon(symbol,16),span('type-name',diagramName(block)),icon('chevron-down',14))
        type.dataset.tip = 'Diagram type'
        type.setAttribute('aria-haspopup','menu')
        toolbar.append(history,type)
      } else toolbar.append(div('active-block',icon(symbol,16),title))
      toolbar.append(div('flex-space'))
      if (block.kind === 'mermaid') {
        const value = currentAlignment(ws.view.state)
        const place = button('Diagram alignment',(event,target) => menu(target,['left','center','right'].map(option =>
          [alignmentIcons[option],'Align '+option,() => alignText(ws.view,option),null,option === value ? 'selected-option' : '']
        ),'left'),'tool alignment',icon(alignmentIcons[value] || 'text-align-center'),icon('chevron-down',13))
        place.dataset.tip = 'Diagram alignment'
        toolbar.append(place,separator())
      }
      toolbar.append(
        button('Copy source',() => block.copySource().catch(showError),'tool copy-block',
          icon('copy',15),span('insert-label','Copy source')),separator(),
        iconButton('trash-2','Remove block',() => block.remove(),'tool',16))
      this.updateToolbar()
      return
    }
    const options = (target, list) => menu(target,list.map(([id,symbol,title]) =>
      [symbol,title,() => format(ws.view,id)]),'left')
    const type = button(grid ? 'Table menu' : 'Block type',(e,t) => grid ? grid.options(t) :
      options(t,blocks.filter(([id]) => id === 'text' || /^h\d/.test(id))),
      'tool block-type',icon('pilcrow',16),span('type-name','Text'),icon('chevron-down',14))
    toolbar.append(history,type,separator(),control('bold'),control('italic'),control('strike','strike-tool'),
      control('inline'),this.highlighter())
    if (grid) {
      toolbar.append(control('link'),separator(),grid.actions,separator(),control('copy','copy-note'),div('flex-space'))
    } else {
      const alignment = button('Text alignment',(event,target) => menu(target,alignments.map(value =>
        [alignmentIcons[value],value === 'justify' ? 'Justify' : 'Align '+value,
          () => alignText(ws.view,value),null,value === currentAlignment(ws.view.state) ? 'selected-option' : '']
      ),'left'),'tool alignment',icon('text-align-start'),icon('chevron-down',13))
      alignment.dataset.tip = 'Text alignment'
      toolbar.append(separator(),alignment,control('bullet'),control('number','number-tool'),
        control('task'),control('quote','quote-tool'),control('callout','callout-tool'),
        control('divider','divider-tool'),separator(),control('link'),
        control('image','image-tool'),control('table','table-tool'),separator(),control('copy','copy-note'),div('flex-space'),
        button('Insert',(e,t) => options(t,blocks.filter(([id]) => id !== 'text' && !/^h\d/.test(id))),
          'tool insert',icon('plus',16),span('insert-label','Insert'),icon('chevron-down',13)))
      toolbar.lastChild.dataset.tip = 'Insert'
      toolbar.lastChild.setAttribute('aria-haspopup','menu')
    }
    this.updateToolbar()
  }

  async changeDiagram(block, target) {
    const current = diagramType(block.input.value)
    const type = await pickDiagram(target,{current,
      title:isUntouched(block.input.value) ? 'Diagram type' : 'New diagram below'})
    if (type && block.root.isConnected) block.useType(type)
    else if (block.labels?.session) block.labels.session.input.focus({preventScroll:true})
    else if (block.root.classList.contains('editing')) block.input.focus({preventScroll:true})
  }

  // A click applies the last color used. Pointing at the button offers the others.
  highlighter() {
    const ws = this.ws
    let panel = null, timer
    const apply = color => {
      closePopup()
      format(ws.view,'highlight',color)
      if (color === ws.prefs.highlightColor) return
      ws.setPreferences({highlightColor:color})
      for (const node of $$('#toolbar .highlight-tool')) node.dataset.color = color
      ws.remember()
    }
    const node = iconButton('highlighter','Highlight',() => apply(ws.prefs.highlightColor),'tool highlight-tool',17)
    const close = () => {
      clearTimeout(timer)
      timer = setTimeout(() => { if (panel) closePopup() },240)
    }
    const show = focus => {
      if (popupOpen() || !node.isConnected || !ws.view) return
      const {state} = ws.view, {from,to} = state.selection.main, line = state.doc.lineAt(from)
      const current = !activeGrid(ws.view) && highlightAt(line.text,from-line.from,to-line.from)?.color
      panel = div('color-strips',...highlightColors.map(color => {
        const name = color[0].toUpperCase()+color.slice(1)
        const strip = button(name+' highlight',() => apply(color),'color-strip '+color,color === current && icon('check',14))
        strip.dataset.tip = color === current ? 'Remove '+color : name
        strip.setAttribute('role','menuitemradio')
        strip.setAttribute('aria-checked',String(color === current))
        return strip
      }))
      panel.setAttribute('role','menu')
      panel.setAttribute('aria-label','Highlight color')
      // Keep the editor's selection while a color is chosen.
      panel.onmousedown = event => event.preventDefault()
      panel.onmouseenter = () => clearTimeout(timer)
      panel.onmouseleave = close
      panel.onkeydown = event => {
        const step = {ArrowDown:1,ArrowUp:-1}[event.key]
        if (!step) return
        event.preventDefault()
        const strips = Array.from(panel.children)
        strips[(strips.indexOf(document.activeElement)+step+strips.length) % strips.length].focus()
      }
      popup(panel,node,'left',() => panel = null)
      if (focus) panel.firstChild.focus()
    }
    delete node.dataset.tip
    node.dataset.action = 'highlight'
    node.dataset.color = ws.prefs.highlightColor
    node.setAttribute('aria-haspopup','menu')
    node.onmouseenter = event => {
      clearTimeout(timer)
      if (!event.buttons) timer = setTimeout(() => show(false),120)
    }
    node.onmouseleave = close
    node.onkeydown = event => {
      if (event.key !== 'ArrowDown') return
      event.preventDefault()
      event.stopPropagation()
      show(true)
    }
    return node
  }

  updateToolbar() {
    const {view} = this.ws
    if (!view || $('#toolbar').hidden) return
    const state = view.state
    const preview = activePreview(view)
    // A menu of the diagram's own tools takes the focus only while it is open.
    if (!preview && this.toolbarPreview?.root.isConnected && popupOpen()) return
    if (preview !== this.toolbarPreview) return this.toolbar()
    if (preview) {
      if (preview.kind !== 'mermaid') return
      $('#toolbar .type-name').textContent = diagramName(preview)
      $('#toolbar [data-action=undo]').disabled = !undoDepth(state)
      $('#toolbar [data-action=redo]').disabled = !redoDepth(state)
      return
    }
    const grid = activeGrid(view)
    if (grid !== this.toolbarGrid || (grid && !$('#toolbar').contains(grid.actions))) {
      return this.toolbar()
    }
    const current = grid ? 'table' : currentLine(state)
    const alignment = $('.alignment')
    if (alignment && !grid) {
      const value = currentAlignment(state)
      if (alignment.dataset.value !== value) {
        alignment.dataset.value = value
        alignment.firstChild.replaceWith(icon(alignmentIcons[value]))
        alignment.dataset.tip = 'Text alignment · '+value
      }
      alignment.disabled = ['math','code','frontmatter','rule'].includes(current) && state.selection.main.empty
    }
    const name = blocks.find(item => item[0] === current)?.[2] || 'Text'
    $('.type-name').textContent = ({task:'To-do',bullet:'List',number:'List',mermaid:'Diagram',code:'Code'})[current] || name
    const {from,to} = state.selection.main
    const delimiters = {bold:'**',italic:'*',strike:'~~',inline:'`',highlight:'=='}
    for (const btn of $$('#toolbar [data-action]')) {
      const id = btn.dataset.action
      if (id === 'undo') btn.disabled = !undoDepth(state)
      if (id === 'redo') btn.disabled = !redoDepth(state)
      const d = delimiters[id]
      const marked = !grid && d && from>=d.length && state.sliceDoc(from-d.length,from) === d &&
        state.sliceDoc(to,to+d.length) === d
      toggleClass(btn,'active', current === id || (current === 'rule' && id === 'divider') || marked)
    }
  }

  showPanel(id,profile=false) {
    const ws = this.ws
    if (id === 'settings' && !ws.settingsOpen) {
      ws.settingsOpen = true
      this.settingsScroll = 0
      this.previousPanel = ws.panel
      this.previousRight = ws.right
      this.previousForce = this.force
    }
    if (ws.panel === 'settings') this.settingsScroll = $('#inspector-body').scrollTop
    if (id !== 'settings') {
      this.previousPanel = id
      this.previousRight = true
      this.previousForce = 'right'
    }
    ws.panel = id
    ws.right = true
    this.force = 'right'
    this.sizing()
    this.topActions()
    this.inspector()
    this.revealTab()
    if (id === 'tags') this.loadTags()
    if (profile) this.settings.focusProfile()
    else {
      $('#inspector-body').scrollTop = id === 'settings' ? this.settingsScroll || 0 : 0
      $('#inspector-tabs [aria-pressed=true]').focus({preventScroll:true})
    }
    ws.remember()
  }

  closeSettings() {
    const ws = this.ws
    ws.settingsOpen = false
    if (ws.panel === 'settings') {
      ws.panel = this.previousPanel || 'outline'
      ws.right = this.previousRight !== false
      this.force = this.previousForce
    }
    this.sizing()
    this.topActions()
    this.inspector()
    this.revealTab()
    ws.view?.focus()
    ws.remember()
  }

  inspector() {
    const ws = this.ws
    const outline = ws.active?.layout && !ws.active.layout.denied ? ['outline','layers','Layers'] : ['outline','table-of-contents','Outline']
    const panels = ws.single ? [outline] : [outline,['tags','tags','Tags'],['backlinks','link-2','Backlinks']]
    const tabs = panels.map(([id,symbol,title]) => {
      const item = button(title,() => this.showPanel(id),'inspector-tab',icon(symbol,15),span('',title))
      item.setAttribute('aria-pressed',String(ws.panel===id))
      item.dataset.panel = id
      item.dataset.tip = title
      return item
    })
    let settings = null
    if (ws.settingsOpen) {
      const item = button('Settings',() => this.actions.settings(),'inspector-tab',icon('settings',15),span('','Settings'))
      item.setAttribute('aria-pressed',String(ws.panel === 'settings'))
      item.dataset.panel = 'settings'
      item.dataset.tip = 'Settings'
      settings = div('settings-tab' + (ws.panel === 'settings' ? ' active' : ''),item,
        iconButton('x','Close settings',() => this.closeSettings(),'small',15))
    }
    // The note panels sit together in one outlined group; Settings keeps its own tab beside it.
    $('#inspector-tabs').replaceChildren(div('panel-tabs',div('panel-group',...tabs),settings))
    this.inspectorBody()
  }

  inspectorBody() {
    const ws = this.ws
    const content = $('#inspector-body')
    if (ws.panel === 'settings') {
      if (this.settings?.prefs !== ws.prefs) this.settings = new Settings(this)
      if (content.firstChild !== this.settings.root) content.replaceChildren(this.settings.root)
      this.settings.refresh()
      return
    }
    const scroll = content.scrollTop
    const data = ws.outline
    const noteTags = data?.tags || []
    const chips = noteTags.map(tag => {
      const chip = button('Search #' + tag, () => this.actions.search('',tag),'tag-chip',
        icon('hash',12),label(tag))
      chip.dataset.tint = tagTint(tag)
      return chip
    })
    if (data && ws.writable) chips.push(iconButton('plus','Add tag',() => this.actions.addTag(),'add-tag',14))
    const tags = div('inspector-section note-tags',
      div('section-title','Note tags'),div('chip-list',...chips))
    const nodes = []
    if (ws.panel === 'backlinks') {
      const matches = this.backlinks?.get(ws.current?.path) || []
      const list = div('inspector-section backlinks',div('section-title',
        'Links to this note' + (matches.length ? ' · ' + matches.length : '')))
      if (!ws.current) list.append(div('small-empty','Open a note to see its backlinks.'))
      else if (!this.backlinks) {
        list.append(div('small-empty','Finding links…'))
        this.loadBacklinks()
      } else if (!matches.length) {
        list.append(isOutside(ws.current.path)
          ? div('small-empty','No backlinks yet. Link to this note from another note with Insert → Link.')
          : div('small-empty','No backlinks yet. Link to this note from another note with ',
            el('code','','[['+titleOf(ws.current.path)+']]'),'.'))
      } else {
        for (const {path,line,snippet} of matches) {
          const style = ws.styles.get(path)
          const outside = isOutside(path)
          const row = button('Open '+path+' at line '+line,
            () => outside ? ws.openOutside(path,{line}).catch(showError) : ws.open(path,{line}),'backlink',
            div('row',itemIcon(style,outside ? 'external-link' : 'file-text',14),itemLabel(style,titleOf(path)),span('backlink-line','L'+line)),
            div('backlink-snippet',snippet.before,span('backlink-match',snippet.label),snippet.after))
          row.dataset.tip = path
          list.append(row)
        }
      }
      const folder = isOutside(ws.current?.path) && parentOf(ws.current.path)
      if (folder && this.backlinks && !this.trustedFolders.includes(folder)) {
        const {path} = ws.current
        list.append(div('backlink-scope',div('small-empty','Other notes in this outside folder are not searched.'),
          button('Include this folder',async () => {
            try {
              await request('grant',{path,folder:true})
              this.settings?.loadTrusted?.()
              this.tagsChanged()
            } catch (error) { showError(error) }
          },'btn small include-folder',icon('folder-open',14),'Include this folder')))
        list.lastChild.lastChild.dataset.tip = 'Search ' + folder + '. Its notes then open read-only without asking.'
      }
      nodes.push(list)
    } else if (ws.panel === 'outline' && ws.active?.layout) {
      nodes.push(ws.active.layout.inspector())
    } else if (ws.panel === 'outline' && ws.view && !ws.markdown) {
      nodes.push(this.sourceOutline(),this.details())
    } else if (ws.panel === 'outline') {
      const rows = []
      const headings = data?.headings || []
      if (headings.length) {
        const min = Math.min(...headings.map(h => h.level))
        const numbers = ws.prefs.numberedHeadings && headingNumbers(headings)
        for (const heading of headings) {
          const number = numbers && numbers.get(heading.position)
          const title = number ? number+' '+heading.name : heading.name
          const item = button(title,() => {
            const line = ws.view.state.doc.line(heading.line)
            const offset = line.text.match(/^#{1,6}\s+/)?.[0].length || 0
            goTo(ws.view,heading.position+offset)
            this.highlight(heading.position+offset)
          },'outline-entry',label(title))
          item.dataset.pos = heading.position
          item.style.setProperty('--depth',(heading.level-min)*13+'px')
          item.dataset.tip = title
          rows.push(item)
        }
      } else rows.push(div('small-empty',data ? 'Use headings to build an outline.' : 'Open a note to see its headings.'))
      nodes.push(div('inspector-section outline-section',div('section-title','On this page'),
        div('outline-rows',...rows)))
      if (data) nodes.push(tags,this.details())
    } else {
      if (data) nodes.push(tags)
      const list = this.counts.map(({tag,count}) => {
        const item = rowButton('hash',tag,() => this.actions.search('',tag),span('tag-count',String(count)),'tag-entry')
        item.dataset.tint = tagTint(tag)
        return item
      })
      if (!list.length) list.push(div('small-empty','Type # followed by a word to tag a note.'))
      nodes.push(div('inspector-section all-tags',div('section-title','Vault tags'),...list))
    }
    content.replaceChildren(...nodes)
    content.scrollTop = scroll
    this.stats()
    this.highlight(ws.view?.state.selection.main.head || 0)
  }

  sourceOutline() {
    const {view,current} = this.ws
    const type = fileType(current.path)
    const pattern = sourcePatterns[type.id]
    const list = div('outline-rows')
    if (pattern) {
      const {doc} = view.state
      for (let n=1;n<=doc.lines && list.childElementCount<500;n++) {
        const line = doc.line(n)
        const match = pattern.exec(line.text)
        if (!match) continue
        const item = button(match[1],() => goTo(view,line.from,true),'outline-entry',label(match[1]))
        item.dataset.pos = line.from
        item.style.setProperty('--depth','0px')
        list.append(item)
      }
    }
    return div('inspector-section outline-section',div('section-title',type.name),
      list.childElementCount ? list : div('small-empty','No symbols to show.'))
  }

  details() {
    const row = (name,text,id) => {
      const value = span('detail-value',text)
      value.id = id
      return div('detail',span('',name),value)
    }
    const markdown = this.ws.markdown
    return div('inspector-section details',div('section-title',markdown ? 'Note details' : 'File details'),
      row('Lines','—','lines'),markdown && row('Words','—','words'),row('Characters','—','characters'),
      markdown && row('Reading time','—','reading'),
      row('Last edited','—','modified'))
  }

  stats() {
    const note = this.ws.current
    if (!this.ws.view || !note) return
    const words = $('#words'), counter = $('#word-count')
    if (words || counter) {
      const text = note.text.replace(/<!--.*?-->/g,'').replace(/\]\([^)]+\)/g,']')
      const count = (text.match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’\-][\p{L}\p{M}\p{N}]+)*/gu) || []).length
      if (counter) counter.textContent = count.toLocaleString() + (count === 1 ? ' word' : ' words')
      if (words) {
        words.textContent = count.toLocaleString()
        $('#reading').textContent = count ? Math.ceil(count/220)+' min' : '0 min'
      }
    }
    if (!$('#lines')) return
    $('#lines').textContent = this.ws.view.state.doc.lines.toLocaleString()
    $('#characters').textContent = Array.from(note.text).length.toLocaleString()
    const date = note.modified && new Date(note.modified)
    $('#modified').textContent = !date ? 'Draft' : (date.toDateString() === new Date().toDateString()
      ? date.toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})
      : date.toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}))
  }

  highlight(pos) {
    const rows = $$('.outline-entry')
    let current = rows[0]
    for (const row of rows) if (Number(row.dataset.pos) <= pos) current = row
    for (const row of rows) toggleClass(row,'active',row===current)
  }

  scroll(view) {
    const y = view.scrollDOM.scrollTop
    if (view !== this.ws.view) return
    const line = view.lineBlockAtHeight(Math.max(0,y - view.documentPadding.top + 42))
    this.highlight(line.from)
    this.ws.remember()
  }

  cursor(view) {
    cancelAnimationFrame(this.cursorFrame)
    this.cursorFrame = requestAnimationFrame(() => {
      if (view !== this.ws.view || !this.ws.ready) return
      this.highlight(activeGrid(view)?.from ?? view.state.selection.main.head)
      this.updateToolbar()
      this.position()
    })
  }

  position() {
    const view = this.ws.view
    const current = $('#caret')
    if (!view || !current) return
    const lines = view.state.doc.lines
    $('#line-count').textContent = lines.toLocaleString() + (lines === 1 ? ' line' : ' lines')
    const block = activePreview(view)
    if (block) {
      const offset = block.raw.includes('\n') ? block.raw.indexOf('\n')+1 : block.raw.indexOf('$$')+2
      const pos = view.posAtDOM(block.root) + offset + block.caret
      const line = view.state.doc.lineAt(Math.min(view.state.doc.length,pos))
      current.textContent = 'Ln ' + line.number + ', Col ' + (pos-line.from+1)
      return
    }
    const grid = activeGrid(view)
    if (grid) {
      const {top,bottom,left,right} = grid.range
      const start = cellName(top,left)
      current.textContent = grid.multiple ? start + ' – ' + cellName(bottom,right) : 'Cell ' + start
      return
    }
    const {head} = view.state.selection.main
    const line = view.state.doc.lineAt(head)
    const blocks = this.ws.outline?.blocks
    const lineBlock = blocks?.[blockAt(blocks,line.number-1)]
    const column = head-line.from
    const hidden = !this.ws.active.source && lineBlock?.kind === 'line' && lineBlock.align
      ? clamp(column-lineBlock.alignStart,0,lineBlock.contentStart-lineBlock.alignStart) : 0
    current.textContent = 'Ln ' + line.number + ', Col ' + (column-hidden+1)
  }

  changed(note,wasDirty) {
    if (!wasDirty) this.saveState(false)
    if (note !== this.ws.current) return
    clearTimeout(this.changeTimer)
    this.changeTimer = setTimeout(() => {
      if (note !== this.ws.current) return
      if (this.ws.panel === 'settings') this.stats()
      else this.inspectorBody()
    },170)
  }

  positionToolbar() {
    const toolbar = $('#toolbar'), side = this.ws.prefs.toolbarSide
    toggleClass($('#main'),'toolbar-right',!toolbar.hidden && side === 'right')
    toolbar.dataset.side = side
    toolbar.setAttribute('aria-orientation',side === 'top' ? 'horizontal' : 'vertical')
    toolbar.scrollTop = toolbar.scrollLeft = 0
  }

  setupToolbar() {
    const toolbar = $('#toolbar'), main = $('#main')
    const sides = ['top','left','right']
    const targets = sides.map(side => div('dock-target '+side))
    const docks = div('toolbar-docks',...targets)
    docks.setAttribute('aria-hidden','true')
    const preview = div('dock-preview',...['grip-vertical','undo-2','redo-2','ellipsis']
      .map(symbol => span('dock-icon',icon(symbol,16))))
    docks.append(preview)
    docks.hidden = true
    main.append(docks)
    const dock = toolbarSide => {
      this.ws.setPreferences({toolbarSide})
      this.preferences({toolbarSide})
      this.ws.remember()
    }
    let moved = false
    const grip = iconButton('grip-vertical','Move formatting toolbar',event => {
      if (!moved || !event.detail) dock(sides[(sides.indexOf(toolbar.dataset.side)+1)%sides.length])
      moved = false
    },'toolbar-grip',16)
    grip.dataset.tip = 'Drag to the top, left or right, or click to cycle positions'
    grip.onkeydown = e => {
      const side = {ArrowLeft:'left',ArrowRight:'right',ArrowUp:'top'}[e.key]
      if (!side) return
      e.preventDefault()
      dock(side)
    }
    grip.onpointerdown = event => {
      if (event.button !== 0 || !event.isPrimary) return
      event.preventDefault()
      moved = false
      const area = main.getBoundingClientRect(), start = toolbar.getBoundingClientRect()
      const thickness = Math.min(start.width,start.height)
      // The box starts behind the tab bar; its content starts below.
      const top = area.top+parseFloat(getComputedStyle(main).paddingTop)
      const side = e => {
        const x = e.clientX-area.left, y = e.clientY-top
        if (y <= thickness) return 'top'
        return x < area.width/2 ? 'left' : 'right'
      }
      const move = e => {
        if (!moved && Math.hypot(e.clientX-event.clientX,e.clientY-event.clientY) < 4) return
        if (!moved) {
          moved = true
          docks.hidden = false
          main.classList.add('docking')
        }
        const destination = side(e)
        targets.forEach((target,i) => toggleClass(target,'active',sides[i] === destination))
        toggleClass(preview,'vertical',destination !== 'top')
        const offset = preview.firstChild.offsetLeft + preview.firstChild.offsetWidth/2
        const x = clamp(e.clientX-area.left-offset,0,Math.max(0,docks.clientWidth-preview.offsetWidth))
        const y = clamp(e.clientY-top-offset,0,Math.max(0,docks.clientHeight-preview.offsetHeight))
        preview.style.transform = 'translate3d('+x+'px,'+y+'px,0)'
      }
      const finish = e => {
        document.removeEventListener('pointermove',move,true)
        document.removeEventListener('pointerup',finish,true)
        document.removeEventListener('pointercancel',finish,true)
        window.removeEventListener('blur',finish)
        docks.hidden = true
        main.classList.remove('docking')
        if (moved && e.type === 'pointerup') dock(side(e))
      }
      document.addEventListener('pointermove',move,true)
      document.addEventListener('pointerup',finish,true)
      document.addEventListener('pointercancel',finish,true)
      window.addEventListener('blur',finish)
    }
    return grip
  }

  saveState(count=true) {
    const ws = this.ws
    const note = ws.current
    for (const item of $$('.tab')) toggleClass(item,'dirty',ws.notes.get(item.dataset.path)?.dirty)
    const status = $('#status')
    const outside = !!note && isOutside(note.path)
    // An outside note is only identified, and unlocked for editing, here.
    status.hidden = !note || (!ws.prefs.statusBar && !outside)
    if (!note) return
    const {dirty,error,saving,virtual,path} = note
    const parent = parentOf(path)
    const crumbs = outside ? span('crumbs outside-crumbs',icon('external-link',14),
      label(parentOf(path) || '/'),icon('chevron-right',12),label(nameOf(path))) : button('Reveal current note',() => {
      if (!this.left) this.toggle('left')
      ws.reveal(path)
      this.folded.delete('files')
      this.tree()
      this.revealTab()
    },'crumbs',icon('folder',14),label(parent || ws.name),icon('chevron-right',12),label(titleOf(path)))
    crumbs.dataset.tip = outside ? path : ws.root + '/' + path
    if (ws.single && !outside) {
      crumbs.onclick = null
      crumbs.replaceChildren(icon('folder',14),
        label(ws.single.display || ws.single.folder),icon('chevron-right',12),label(nameOf(path)))
    }
    const chips = []
    const lock = ws.hardLock(path)
    if (ws.single) chips.push(span('status-chip single-chip',icon('file-text',13),'Single note'))
    const editing = outside && !lock && ws.grants.get(path) === 'edit'
    if (outside) chips.push(span('status-chip outside-chip',icon('external-link',13),
      'Outside vault' + (lock || note.denied ? '' : editing ? ' · Editing' : ' · Read-only')))
    if (ws.readOnly && !outside) chips.push(span('status-chip lock-chip',icon('lock',13),'Read-only vault'))
    else if (lock) chips.push(span('status-chip lock-chip',icon('lock',13),note.denied ? 'No access' : outside ? 'Locked · ' + lock : 'Locked'))
    for (const chip of chips) if (chip.classList.contains('lock-chip')) chip.dataset.tip = lock || ws.readOnly
    if (outside && !note.denied) {
      const action = (name,symbol,cls,run,tip) => {
        const node = button(name,run,'status-action '+cls,icon(symbol,14),span('action-label',name))
        node.dataset.tip = tip
        chips.push(node)
      }
      if (!editing && !lock) action('Allow editing','lock-open','allow-editing',
        () => ws.allowEditing(path).catch(showError),'Allow editing until Paper Kite closes')
      action('Open folder as vault','folder-open','open-folder',() => ws.switch(null,parentOf(path)),'Open folder as vault')
    }
    if (note.denied) {
      status.replaceChildren(crumbs,div('flex-space'),...chips)
      return
    }
    if (isLayout(path)) {
      status.replaceChildren(crumbs,div('flex-space'),...(outside ? chips : []),span('file-mode',icon('layers',14),'GDSII · Read-only'))
      return
    }
    const pending = dirty || saving || error
    const {autoSave} = ws.prefs
    // Without autosave a note can stay unsaved for a while, so its dot does not blink.
    const mark = virtual && !pending ? icon('book-open',14)
      : span('save-dot' + (pending ? ' pending' : '') + (autoSave || saving || error ? '' : ' still'))
    const saveLabel = ws.markdown ? 'Save note' : 'Save file'
    const saved = button(error ? 'Resolve save problem' : saveLabel,() => ws.save(note,true),
      'save-indicator' + (error ? ' problem' : ''),mark,
      error ? 'Unsaved' : saving ? 'Saving…' : dirty ? (autoSave ? 'Editing' : 'Unsaved') : virtual ? 'Guide' : 'Saved')
    saved.dataset.tip = error?.message || (virtual ? 'Save guide to this vault' : keys(saveLabel+'  Ctrl+S'))
    if (!ws.writable && !error) {
      saved.disabled = true
      saved.textContent = saved.dataset.tip = 'Read-only'
      saved.setAttribute('aria-label','Read-only')
    }
    const mode = ws.markdown ? button('Toggle Markdown source',() => ws.mode(),'view-mode',
      icon(ws.active.source?'code':ws.prefs.pageView?'book-open':'pencil-line',14),
      ws.active.source?'Source':ws.prefs.pageView?'Page view':'Live preview')
      : span('file-mode',icon('file-code-2',14),fileType(path).name)
    if (ws.markdown) mode.dataset.tip = keys('Toggle Markdown source  Ctrl+Shift+M')
    const caret = span('caret')
    caret.id = 'caret'
    const lines = span('line-count')
    lines.id = 'line-count'
    const words = span('line-count')
    words.id = 'word-count'
    const zoomTo = percent => {
      ws.zoom(ws.active,percent)
      ws.view?.focus()
    }
    const reset = button('Reset zoom',() => zoomTo(100),'',icon('rotate-ccw',13))
    reset.id = 'zoom-reset'
    reset.dataset.tip = keys('Reset zoom  Ctrl+0')
    const level = button('Zoom level',() => {
      const at = zoomLevels.indexOf(ws.zoomOf(ws.active))
      const panel = menu(level,zoomLevels.map(n => [null,n+'%',() => zoomTo(n)]),'left','zoom-menu',
        at < 0 ? zoomLevels.indexOf(100) : at)
      panel.setAttribute('aria-label','Zoom level')
      Array.from(panel.children).forEach((item,i) => {
        item.setAttribute('role','menuitemradio')
        item.setAttribute('aria-checked',String(i === at))
        if (i === at) item.append(icon('check',15))
      })
    })
    level.id = 'zoom-level'
    level.dataset.tip = 'Zoom level'
    level.setAttribute('aria-haspopup','menu')
    const fit = button('Fit page',() => {
      ws.fitPage()
      ws.view?.focus()
    },'fit-page',icon('fullscreen',14))
    fit.dataset.tip = 'Fit the whole page in the pane'
    const zoom = div('zoom-group',reset,level,ws.paged(ws.active) && fit)
    status.replaceChildren(crumbs,div('flex-space'),...chips,zoom,...(ws.prefs.wordCount && ws.markdown ? [words] : []),lines,
      // The chip already says that an outside note is read-only.
      ...(outside && !ws.writable && !error ? [] : [saved]),caret,mode)
    this.zoomState()
    this.position()
    if (count) this.stats()
  }

  // The reset button shows only while the note is zoomed.
  zoomState() {
    const reset = $('#zoom-reset')
    if (!reset) return
    const percent = this.ws.zoomOf(this.ws.active)
    reset.hidden = percent === 100
    $('#zoom-level').textContent = percent+'%'
  }

  tagsChanged() {
    clearTimeout(this.tagTimer)
    this.backlinks = this.pendingLinks = null
    if (this.ws.panel === 'tags') this.tagTimer = setTimeout(() => this.loadTags(),180)
    if (this.ws.panel === 'backlinks') this.tagTimer = setTimeout(() => this.loadBacklinks(),180)
  }

  async loadBacklinks() {
    if (this.pendingLinks || this.backlinks) return
    const ws = this.ws
    const pending = this.pendingLinks = Promise.all([request('link_lines'),request('trusted')])
    try {
      const [lines,trusted] = await pending
      if (pending !== this.pendingLinks) return
      this.trustedFolders = trusted
      this.backlinks = backlinksByNote(lines,ws.files,ws.root)
    } catch (error) {
      if (pending !== this.pendingLinks) return
      this.trustedFolders = []
      this.backlinks = new Map()
      showError(error)
    }
    this.pendingLinks = null
    if (ws.panel === 'backlinks') this.inspectorBody()
  }

  async loadTags() {
    const epoch = this.ws.epoch
    try {
      const counts = await request('tags')
      if (epoch !== this.ws.epoch) return
      this.counts = counts
      if (this.ws.panel === 'tags') this.inspectorBody()
    } catch (error) { showError(error) }
  }
}

