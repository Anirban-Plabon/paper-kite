import {request} from './bridge.js'
import {createEditor, detach, redraw, setMode, synchronize, configureMode} from './editor.js'
import {copyText,goTo,insert} from './format.js'
import {linkTarget,noteLookup,relativeNote} from './markdown.js'
import {rebasedLinks} from './inline.js'
import {plan} from './live.js'
import {fitPage,pageFit} from './pages.js'
import {fileType,isNote,isLayout,formats,extension} from './file-types.js'
import {fileAccess,accessKey,extensionKey} from './file-access.js'
import {openLayout} from './layout-view.js'
import {showZoom,wheelZoom} from './zoom.js'
import {welcome} from './welcome.js'
import {preferences} from './theme.js'
import {loadStyles} from './item-style.js'
import {isMac, keys, div, icon, showError, toast, parentOf, nameOf, closePopup, modalOpen, isOutside} from './ui.js'

const STARTER = 'Welcome to Paper Kite.md'
const pane = () => ({tabs:[],active:null, node:div('pane')})
const tab = (path, fields={}) => ({path, source:!isNote(path) || !!fields.source,
  cursor:Number(fields.cursor)||0,scroll:Number(fields.scroll)||0})
const inside = (path, root) => path === root || path.startsWith(root + '/')
// A file the person may not read keeps its tab with an explanation in place of the editor.
function deniedView(parent, note) {
  parent.replaceChildren(div('denied-view',icon('lock',28),div('denied-title','Permission denied'),
    div('denied-text','You don’t have permission to read “'+nameOf(note.path)+'”. Ask its owner, or change its permissions, then press F5.')))
  return {denied:true, focus() {}, destroy() {}, inspector: () => div('inspector-section',
    div('small-empty','This file cannot be read with your permissions.'))}
}

export class Workspace {
  constructor(native) {
    this.native = native
    this.notes = new Map()
    this.loading = new Map()
    this.entries = []
    this.picked = new Set()
    this.panes = []
    this.index = 0
    this.back = []
    this.forward = []
    this.epoch = 0
    this.busy = false
    this.ready = false
    wheelZoom(this,isMac)
  }

  get pane() { return this.panes[this.index] }
  get active() { return this.pane?.active }
  get current() { return this.notes.get(this.active?.path) }
  get view() { return this.active?.view }
  get tabs() { return this.panes.flatMap(p => p.tabs) }
  get files() { return this.entries.filter(e => !e.folder).map(e => e.path) }
  get folders() { return this.entries.filter(e => e.folder).map(e => e.path) }
  paged(t) { return !!t && this.prefs.pageView && !t.source && isNote(t.path) }
  // Zoom belongs to a tab, so the sides of a split differ even on one note. It lasts until
  // the tab closes. A page fitted to its pane has its own zoom, which only page view uses.
  zoomOf(t) { return this.paged(t) && t.fit || t?.zoom || 100 }
  zoom(t, percent, point=null) {
    closePopup()
    t.zoom = percent
    t.fit = null
    if (t.view) showZoom(t.view,percent,point)
    this.ui.zoomState()
  }
  fitPage(t=this.active) {
    if (!t?.view || !this.paged(t)) return
    t.zoom = 100
    t.fit = pageFit(t.view)
    fitPage(t.view,() => showZoom(t.view,this.zoomOf(t)))
    this.ui.zoomState()
  }
  // A fitted page follows the size of its pane. Leaving page view drops its zoom.
  refit(t, view) {
    if (t.view !== view) return
    const fit = this.paged(t) && t.fit && pageFit(view)
    if (fit && fit !== t.fit) this.fitPage(t)
    else {
      showZoom(view,this.zoomOf(t))
      this.ui.zoomState()
    }
  }
  get markdown() { return isNote(this.active?.path) }
  get writable() { return this.access(this.active?.path) === 'edit' }
  access(path) {
    const mode = fileAccess(this.prefs,fileType(path)?.id,extension(path))
    return mode === 'edit' && this.lockOf(path) ? 'read' : mode
  }
  entry(path) {
    if (this.entryIndex?.entries !== this.entries) {
      this.entryIndex = {entries:this.entries,map:new Map(this.entries.map(e => [e.path,e]))}
    }
    return this.entryIndex.map.get(path)
  }
  get lookup() {
    const {entries} = this
    if (this.names?.entries !== entries || this.names.size !== entries.length) {
      this.names = {entries,size:entries.length,...noteLookup(this.files)}
    }
    return this.names
  }
  linkTarget(note,url) {
    const target = linkTarget(note,url,this.lookup,this.root)
    // A single note's neighbours are not listed, so nothing is known to be missing.
    return this.single && target.kind === 'missing' ? {...target,kind:'outside'} : target
  }
  // Notes a link can be offered for: the vault's, and outside notes already allowed.
  linkable(from) {
    return [...this.entries.filter(e => !e.folder && !e.denied && this.access(e.path) !== 'off'),
      ...Array.from(this.grants.keys(),path => ({path}))].filter(({path}) => path !== from)
  }
  // Why a file cannot be written, or null. Locks come from the file system, never a guess.
  lockOf(path) {
    if (!path) return null
    const note = this.notes.get(path), entry = this.entry(path)
    const reason = note ? note.denied || note.lock : entry?.denied || entry?.lock
    if (reason) return reason
    if (isOutside(path)) return this.grants.get(path) === 'edit' ? null : 'Opened read-only'
    return this.readOnly || null
  }
  // A lock the person cannot lift here, unlike an outside note opened read-only.
  hardLock(path) {
    const note = this.notes.get(path), entry = this.entry(path)
    return (note ? note.denied || note.lock : entry?.denied || entry?.lock) || (!isOutside(path) && this.readOnly) || null
  }
  get outline() { return this.view?.state.field(plan,false) }
  get directory() { return this.selectedFolder ?? parentOf(this.active?.path || '') }

  async init(vault) {
    this.epoch++
    this.ready = false
    clearTimeout(this.timer)
    for (const note of this.notes.values()) clearTimeout(note.timer)
    this.ui.counts = []
    this.ui.backlinks = this.ui.pendingLinks = null
    clearTimeout(this.ui.tagTimer)
    this.ui.folded.clear()
    for (const p of this.panes) detach(p.active)
    this.notes.clear()
    this.loading.clear()
    this.back = []
    this.forward = []
    this.selectedFolder = null
    this.picked = new Set()
    this.pickAnchor = null
    this.root = vault.root
    this.name = vault.name
    this.recent = vault.recent
    this.entries = vault.entries
    this.readOnly = vault.readOnly || null
    this.single = vault.single || null
    this.grants = new Map()
    const ungranted = []
    const {session} = vault
    this.sharedPrefs = preferences(vault.preferences)
    for (const {id} of formats) this.sharedPrefs[accessKey(id)] = fileAccess(this.sharedPrefs,id)
    this.prefs = preferences({...this.sharedPrefs,...session.overrides})
    this.localPrefs = new Set(Object.keys(session.overrides || {}).filter(k => Object.hasOwn(this.sharedPrefs,k)))
    this.localScope = session.localScope === true
    const files = new Set(this.files)
    this.virtual = !this.single && !this.readOnly && files.size === 0 && this.access(STARTER) !== 'off'
    if (this.virtual) {
      files.add(STARTER)
      this.notes.set(STARTER,{path:STARTER,virtual:true,text:keys(welcome),dirty:false})
    }
    this.favorites = (session.favorites || []).filter(p => files.has(p))
    this.styles = loadStyles(session.styles,this.entries)
    this.expanded = new Set(session.expanded || [])
    this.left = session.left !== false
    this.right = session.right !== false
    this.panel = [...(this.single ? [] : ['tags','backlinks']),'settings'].includes(session.panel) ? session.panel : 'outline'
    this.settingsOpen = this.panel === 'settings' || session.settingsOpen === true
    this.ui.force = null
    this.ui.settingsScroll = 0
    this.ui.previousPanel = this.panel === 'settings' ? 'outline' : this.panel
    this.ui.previousRight = this.right
    this.ui.previousForce = null
    this.ratio = session.ratio || .5
    this.panes = (session.panes || []).slice(0,2).map(saved => {
      const p = pane()
      p.tabs = saved.tabs.filter(t => (files.has(t.path) || isOutside(t.path)) && this.access(t.path) !== 'off').map(t => tab(t.path,t))
      p.active = p.tabs.find(t => t.path === saved.active) || p.tabs[0]
      return p
    }).filter(p => p.tabs.length)
    if (!this.panes.length) {
      const recent = this.entries.filter(e => !e.folder && this.access(e.path) !== 'off').sort((a,b) => b.modified-a.modified)
      const first = this.virtual ? STARTER : (recent.find(e => isNote(e.path)) || recent[0])?.path
      this.panes = [pane()]
      if (first) {
        this.panes[0].active = tab(first)
        this.panes[0].tabs.push(this.panes[0].active)
      }
    }
    this.index = this.panes[session.index] ? session.index : 0
    this.ui.preferences()
    for (const p of this.panes) {
      while (p.active) {
        try {
          const doc = await this.load(p.active.path)
          this.mount(p,p.active,doc)
          break
        } catch (error) {
          // Outside notes need the person's permission again in every session.
          if (error.code === 'grant' || error.code === 'missing' && isOutside(p.active.path)) {
            if (error.code === 'grant') ungranted.push(p.active.path)
          } else showError(error)
          p.tabs = p.tabs.filter(t => t !== p.active)
          p.active = p.tabs[0]
        }
      }
    }
    this.reveal(this.active?.path)
    this.ready = true
    this.ui.render()
    this.ui.tagsChanged()
    this.remember()
    // Background outside tabs are checked when they are opened.
    if (ungranted.length) {
      const paths = [...new Set(ungranted)]
      toast((paths.length === 1 ? nameOf(paths[0]) + ' is' : paths.length + ' notes are') +
        ' outside this vault and need your permission again.',async () => {
        for (const path of paths) await this.openOutside(path).catch(showError)
      },'Ask again')
    }
  }

  reveal(path) {
    while (path && path.includes('/')) {
      path = parentOf(path)
      this.expanded.add(path)
    }
  }

  async load(path) {
    if (this.access(path) === 'off') throw Error('Opening this file type is disabled in Settings → Files.')
    if (this.notes.has(path)) return this.notes.get(path)
    if (!this.loading.has(path)) {
      const epoch = this.epoch
      const pending = request('read',{path}).catch(error => {
        if (error.code !== 'denied') throw error
        return {path,text:'',revision:null,denied:error.message}
      }).then(data => {
        if (epoch !== this.epoch) throw Error('The vault has changed.')
        if (this.access(path) === 'off') throw Error('Opening this file type is disabled in Settings → Files.')
        const doc = {...data,dirty:false}
        this.notes.set(path,doc)
        return doc
      }).finally(() => this.loading.delete(path))
      this.loading.set(path,pending)
    }
    return this.loading.get(path)
  }

  mount(p, t, note) {
    if (p.active !== t) detach(p.active)
    p.active = t
    if (t.view || t.layout) return
    p.node.replaceChildren()
    if (note.denied) {
      t.layout = deniedView(p.node,note)
      return
    }
    t.locked = !!this.lockOf(t.path)
    if (isLayout(t.path)) {
      t.layout = openLayout(p.node,note,t)
      return
    }
    const view = createEditor(p.node,note,t,{
      edit:update => this.edit(note,t,update),
      cursor:view => { if (this.view === view) this.ui.cursor(view) },
      scroll:view => { if (this.view === view) this.ui.scroll(view) },
      link:url => this.followLink(url),
      target:url => this.linkTarget(note.path,url),
      notes:() => this.linkable(note.path),
      allows:path => this.access(path) !== 'off',
      files:() => this.lookup,
      root:() => this.root.replace(/\\/g,'/').replace(/\/$/,''),
      tag:value => this.actions.search('',value),
      refit:view => this.refit(t,view),
    },this.prefs)
    showZoom(view,this.zoomOf(t))
  }

  activate(p) {
    const index = this.panes.indexOf(p)
    if (index < 0 || this.index === index) return
    this.index = index
    this.selectedFolder = null
    this.reveal(this.active?.path)
    this.ui.refresh()
    this.remember()
  }

  async open(path, {target=this.pane, history=true, line, focus=false, source:raw} = {}) {
    if (!path || !this.panes.includes(target)) return
    const token = target.request = (target.request || 0) + 1
    try {
      const note = await this.load(path)
      if (token !== target.request || !this.panes.includes(target) || this.access(path) === 'off') return
      if (history && this.active && this.active.path !== path) {
        this.back.push(this.active.path)
        this.forward = []
      }
      this.index = this.panes.indexOf(target)
      let t = target.tabs.find(item => item.path === path)
      if (!t) {
        t = tab(path,{source:raw})
        target.tabs.push(t)
      }
      this.mount(target,t,note)
      if (raw != null && t.source !== raw) setMode(t,raw)
      this.selectedFolder = null
      this.reveal(path)
      this.ui.refresh()
      this.ui.revealTab()
      if (line && t.view) goTo(t.view,t.view.state.doc.line(Math.min(t.view.state.doc.lines,line)).from,true)
      else if (focus) (t.view || t.layout).focus()
      this.remember()
    } catch (error) {
      if (error.code === 'grant' && isOutside(path)) {
        // A remembered outside tab from an earlier session: ask again before reading it.
        for (const p of this.panes) {
          const stale = p.tabs.find(t => t.path === path)
          if (stale && !stale.view && !stale.layout) p.tabs.splice(p.tabs.indexOf(stale),1)
        }
        this.ui.tabs()
        return this.openOutside(path).catch(showError)
      }
      showError(error)
    }
  }

  async followLink(url) {
    if (/^https?:\/\//i.test(url)) return request('open_url',{url})
    const from = this.active.path
    let target = !isOutside(from) && !/^file:/i.test(url) && relativeNote(from, url, this.files)
    if (!target) {
      let found
      try {
        found = await request('resolve_link',{note:from,url})
      } catch (error) {
        if (error.code === 'missing') return toast(this.single ? 'Could not find that note.' : 'Could not find that note in this vault.',
          this.single ? null : () => this.actions.search(url),'Search')
        return showError(error)
      }
      if (found.path) target = found.path
      else if (!await this.allowOutside(found)) return
      else target = found.outside
    }
    await this.open(target)
    const anchor = url.split('#')[1]
    if (anchor && this.outline) {
      const slug = text => text.toLowerCase().trim().replace(/\s+/g,'-')
      const match = this.outline.headings.find(h => slug(h.name) === slug(decodeURIComponent(anchor)))
      if (match) goTo(this.view,match.position+match.level+1)
    }
  }

  // Ask before opening a note outside the vault. Returns true once it may be read.
  async allowOutside(found) {
    if (found.granted) {
      if (!this.grants.has(found.outside) || found.granted === 'edit') this.grants.set(found.outside,found.granted)
      return true
    }
    const answer = await this.actions.outsidePrompt(found)
    if (!answer) return false
    const result = await request('grant',{path:found.outside,edit:answer.edit,folder:answer.folder})
    this.grants.set(result.path,result.granted)
    this.ui.tagsChanged()
    this.ui.settings?.loadTrusted()
    return true
  }

  async openOutside(path,options) {
    const found = await request('resolve_link',{note:path,url:'file://'+encodeURI(path.replace(/^([A-Za-z]:)/,'/$1')).replace(/#/g,'%23').replace(/\?/g,'%3F')})
    if (found.path) return this.open(found.path)
    if (await this.allowOutside(found)) await this.open(found.outside,options)
  }

  async allowEditing(path) {
    const result = await request('grant',{path,edit:true})
    this.grants.set(result.path,result.granted)
    const note = this.notes.get(path)
    if (note) note.lock = null
    this.updateLocks()
    this.ui.settings?.loadTrusted()
    toast('You can now edit ' + nameOf(path) + ' until Paper Kite closes.')
  }

  // Reconfigure open editors after a lock appears or clears.
  updateLocks() {
    for (const p of this.panes) for (const t of p.tabs) {
      if (t.layout || !t.prefs) continue
      const locked = !!this.lockOf(t.path)
      if (t.locked === locked) continue
      t.locked = locked
      configureMode(t)
    }
    this.ui.refresh()
  }

  navigate(reverse) {
    const source = reverse ? this.back : this.forward
    const dest = reverse ? this.forward : this.back
    if (!source.length) return
    if (this.active) dest.push(this.active.path)
    this.open(source.pop(),{history:false})
  }

  // Copy a file's text, with changes that are not saved yet. It need not be open.
  async copyAll(path) {
    try {
      const {text,denied} = this.notes.get(path) || await request('read',{path})
      if (denied) throw Error(denied)
      await copyText(text,isNote(path) ? 'note' : 'file')
    } catch (error) { showError(error) }
  }

  // Files chosen together in the tree, in the order they are shown.
  pick(paths) {
    this.picked = new Set(paths)
    this.ui.tree()
  }

  // Add several files as tabs and show the last one. The others load when they are chosen.
  async openAll(paths,target=this.pane) {
    const allowed = paths.filter(path => this.access(path) !== 'off')
    if (!allowed.length) return toast('Enable these file types in Settings → Files.')
    for (const path of allowed.slice(0,-1)) {
      if (!target.tabs.some(t => t.path === path)) target.tabs.push(tab(path))
    }
    this.picked.clear()
    await this.open(allowed[allowed.length-1],{target})
  }

  async split(path=this.active?.path) {
    if (!path) return
    if (this.access(path) === 'off') return toast('Enable this file type in Settings → Files.')
    await this.load(path)
    if (this.panes.length === 1) {
      this.panes.push(pane())
      this.ui.layout()
    }
    await this.open(path,{target:this.panes[1-this.index],history:false})
  }

  async moveTab(source,t,target,slot) {
    const start = source.tabs.indexOf(t)
    if (start < 0 || !this.panes.includes(target)) return
    if (source === target) {
      source.tabs.splice(start,1)
      source.tabs.splice(slot > start ? slot-1 : slot,0,t)
      this.ui.tabs()
      this.ui.revealTab()
      this.remember()
      return
    }
    const note = await this.load(t.path)
    if (this.prefs.autoSave && note.dirty && !await this.save(note)) return
    if (!target.tabs.some(other => other.path === t.path)) {
      // Preserve the tab's editor state and undo history across the move.
      detach(t)
      target.tabs.splice(slot,0,t)
    }
    await this.closeTab(source,t)
    await this.open(t.path,{target,history:false,focus:true})
  }

  // Returns false when unsaved changes keep the tab open.
  async closeTab(p,t) {
    if (!t || !p.tabs.includes(t)) return
    const note = this.notes.get(t.path)
    const last = this.tabs.filter(other => other.path === t.path).length === 1
    if (note?.dirty && this.prefs.autoSave && !await this.save(note)) return false
    if (note && last && !await this.settle([note])) return false
    const index = p.tabs.indexOf(t)
    if (index < 0) return
    if (note?.dirty && last) {
      note.dirty = false
      if (note.virtual) note.text = keys(welcome)
    }
    p.tabs.splice(index,1)
    if (p.active === t) {
      detach(t)
      p.active = null
      if (p.tabs.length) {
        const next = p.tabs[Math.min(index,p.tabs.length-1)]
        await this.open(next.path,{target:p,history:false})
      }
    }
    if (!p.tabs.length && this.panes.length > 1) {
      this.panes.splice(this.panes.indexOf(p),1)
      this.index = 0
    }
    if (!this.tabs.some(other => other.path === t.path) && !note?.virtual) this.notes.delete(t.path)
    this.ui.render()
    this.remember()
  }

  async merge() {
    if (this.panes.length < 2) return
    const current = this.pane
    const other = this.panes[1-this.index]
    detach(other.active)
    for (const t of other.tabs) {
      if (!current.tabs.some(item => item.path === t.path)) current.tabs.push(t)
    }
    this.panes = [current]
    this.index = 0
    this.ui.render()
    this.remember()
  }

  async mergeNote(path,placement,divider) {
    const view = this.view, target = this.current
    if (!this.writable) throw Error('Enable writing in Settings → Files before merging.')
    if (!target || !this.markdown || !isNote(path) || path === target.path || !this.files.includes(path)) throw Error('Choose another note.')
    if (!await this.flush()) return false
    const source = this.notes.get(path)
    const {text} = source?.dirty ? source : await request('read',{path})
    if (this.view !== view || !view.dom.isConnected) throw Error('The destination changed. Reopen Merge note.')
    if (!text.trim()) throw Error('The selected note is empty.')
    const edits = rebasedLinks(text,path,target.path,this.files,{merge:true})
    let content = '', offset = 0
    for (const change of edits) {
      content += text.slice(offset,change.from)+change.insert
      offset = change.to
    }
    content += text.slice(offset)
    const first = this.outline.blocks[0]
    const start = first.kind === 'frontmatter' ? Math.min(target.text.length,first.to+1) : 0
    const at = placement === 'start' ? start : target.text.length
    const before = target.text.slice(0,at), after = target.text.slice(at)
    const join = (a,b,rule) => {
      if (!a || !b) return ''
      const left = a.endsWith('\n\n') ? 0 : a.endsWith('\n') ? 1 : 2
      const right = b.startsWith('\n\n') ? 0 : b.startsWith('\n') ? 1 : 2
      return rule ? '\n'.repeat(left)+'---'+'\n'.repeat(right) : '\n'.repeat(Math.max(0,left+right-2))
    }
    const added = join(before,content,divider && placement === 'end')+content+
      join(content,after,divider && placement === 'start')
    if (new TextEncoder().encode(target.text+added).length > 16*1024*1024) {
      throw Error('The combined note would exceed 16 MB.')
    }
    insert(view,at,at,added,at+added.length)
    toast('Merged '+nameOf(path)+'. The original is unchanged.')
  }

  mode() {
    if (!this.view || !this.markdown) return
    setMode(this.active,!this.active.source)
    this.ui.refresh()
    this.remember()
  }

  edit(note,t,update) {
    const wasDirty = note.dirty
    note.text = update.state.doc.toString()
    note.dirty = true
    for (const other of this.tabs) {
      if (other !== t && other.path === note.path) synchronize(other,update.changes)
    }
    clearTimeout(note.timer)
    if (this.prefs.autoSave && !note.error) note.timer = setTimeout(() => this.save(note),500)
    this.ui.changed(note,wasDirty)
  }

  async save(note=this.current,explicit=false) {
    if (!note || isLayout(note.path)) return true
    if (note.denied) return true
    if (this.access(note.path) !== 'edit') {
      // A lock that appears while typing keeps the edits in memory until saved elsewhere.
      if (note.dirty && this.lockOf(note.path) && !note.error) {
        note.error = Object.assign(Error(this.lockOf(note.path)+'. Save a copy to keep your edits.'),{code:'locked'})
        this.actions.problem(note)
      }
      return !note.dirty
    }
    if (this.notes.get(note.path) !== note) return false
    while (note.saving) {
      await note.saving
      if (note.error) return false
    }
    if (this.notes.get(note.path) !== note) return false
    if (note.error && (!explicit || ['conflict','missing'].includes(note.error.code))) {
      this.actions.problem(note)
      return false
    }
    if (!note.dirty && !(explicit && note.virtual)) return true
    clearTimeout(note.timer)
    note.error = null
    const {path,text,revision,virtual} = note
    const pending = virtual ? request('create',{parent:'',name:path,text}) : request('save',{path,text,revision})
    note.saving = pending.then(result => {
      note.revision = result.revision
      note.modified = result.modified
      if (result.lock !== undefined) note.lock = result.lock
      note.dirty = note.text !== text
      if (virtual) {
        this.virtual = false
        note.virtual = false
        this.entries.push({path, folder:false, modified:result.modified})
        this.ui.tree()
      }
      const file = this.entries.find(e => e.path === path)
      if (file) file.modified = result.modified
      this.ui.tagsChanged()
    }).catch(error => {
      note.dirty = true
      note.error = error
      if (error.code === 'locked' && !isOutside(path)) {
        // The file system refused the write. Show the lock instead of retrying.
        note.lock = error.message.replace(/^“[^”]*” is locked: /,'').replace(/\. Save a copy.*$/,'')
        this.updateLocks()
      }
      this.actions.problem(note)
    }).finally(() => {
      note.saving = null
      this.ui.saveState()
    })
    this.ui.saveState()
    await note.saving
    if (note.dirty && !note.error && this.prefs.autoSave) return this.save(note)
    return !note.error && !note.dirty
  }

  // Save pending edits before an action. Without autosave, only the files and folders
  // the action changes are saved; other notes keep their unsaved edits.
  async flush(paths=[]) {
    for (const note of this.notes.values()) {
      if (!this.prefs.autoSave && !paths.some(path => inside(note.path,path))) await note.saving
      else if ((note.dirty || note.saving) && !await this.save(note)) return false
    }
    return true
  }

  // Turning autosave on also saves the edits already waiting.
  saveWaiting() {
    if (!this.prefs.autoSave) return
    for (const note of this.notes.values()) if (note.dirty && !note.error) this.save(note)
  }

  // Without autosave, ask before closing would lose edits. False means stay here.
  async settle(notes=[...this.notes.values()]) {
    if (this.prefs.autoSave) return true
    for (const note of notes) await note.saving
    const unsaved = notes.filter(note => note.dirty)
    if (!unsaved.length) return true
    const answer = await this.actions.unsaved(unsaved)
    if (answer === 'save') {
      for (const note of unsaved) if (!await this.save(note,true)) return false
    }
    return answer
  }

  // Takes [extension, mode] pairs; extensions that share a mode change together.
  async changeExtensions(changes) {
    for (const mode of new Set(changes.map(([,m]) => m))) {
      const set = new Set(changes.filter(([,m]) => m === mode).map(([ext]) => ext.toLowerCase()))
      await this.restrict(path => set.has(extension(path).toLowerCase()),
        Object.fromEntries([...set].map(ext => [extensionKey(ext),mode])),mode)
    }
  }

  async restrict(matches,changes,mode) {
    const epoch = this.epoch
    if (mode !== 'edit') {
      for (const note of this.notes.values()) {
        if (this.prefs.autoSave && matches(note.path) && (note.dirty || note.saving) && !await this.save(note)) return
      }
      if (this.epoch !== epoch) return
      if ([...this.notes.values()].some(n => matches(n.path) && (n.dirty || n.saving))) {
        throw Error('Finish saving your changes before changing file access.')
      }
    }
    this.setPreferences(changes)
    if (mode === 'off') {
      for (const p of [...this.panes]) {
        // Remove background tabs first so closing the active one only opens an allowed file.
        const closing = p.tabs.filter(t => matches(t.path) && t !== p.active)
        if (p.active && matches(p.active.path)) closing.push(p.active)
        for (const t of closing) await this.closeTab(p,t)
      }
      this.back = this.back.filter(path => !matches(path))
      this.forward = this.forward.filter(path => !matches(path))
    } else {
      for (const p of this.panes) for (const t of p.tabs) {
        if (!matches(t.path) || isLayout(t.path)) continue
        // Recreate embedded widgets with the new access while retaining editor history.
        detach(t)
        configureMode(t)
        if (p.active === t) this.mount(p,t,this.notes.get(t.path))
      }
    }
    this.ui.refresh()
    this.remember()
  }

  // Keep the effective object stable because open editors read it directly.
  setPreferences(changes) {
    Object.assign(this.prefs,changes)
    for (const key of Object.keys(changes)) {
      if (this.localScope) this.localPrefs.add(key)
      else {
        this.localPrefs.delete(key)
        this.sharedPrefs[key] = changes[key]
      }
    }
  }

  session() {
    return {panes:this.panes.map(p => ({
      tabs:p.tabs.map(({path,cursor,scroll,source}) => ({path,cursor,scroll,source})),
      active:p.active?.path,
    })),index:this.index,ratio:this.ratio,expanded:[...this.expanded],favorites:this.favorites,
      localScope:this.localScope,overrides:Object.fromEntries([...this.localPrefs].map(key => [key,this.prefs[key]])),
      left:this.left,right:this.right,panel:this.panel,settingsOpen:this.settingsOpen,styles:Object.fromEntries(this.styles)}
  }

  remember(now=false) {
    if (!this.ready) return
    clearTimeout(this.timer)
    if (!now) {
      this.timer = setTimeout(() => this.remember(true).catch(showError),500)
      return
    }
    return request('remember',{session:this.session(),preferences:this.sharedPrefs})
  }

  async switch(recent,directory) {
    if (this.busy) return
    if (this.exporting) await this.exporting.catch(showError)
    if (this.native.browser && !recent && !directory) return this.actions.chooseVault()
    closePopup()
    document.activeElement?.blur()
    if (!await this.settle() || this.busy) return
    this.busy = true
    document.body.classList.add('switching')
    try {
      if (!await this.flush()) return
      await this.remember(true)
      const data = await request('switch',{recent,directory})
      if (data) await this.init(data)
    } finally {
      document.body.classList.remove('switching')
      this.busy = false
    }
  }

  async finish() {
    if (this.moving) await this.moving.catch(showError)
    if (this.exporting) await this.exporting.catch(showError)
    if (this.busy) return
    closePopup()
    document.activeElement?.blur()
    const answer = await this.settle()
    if (!answer || this.busy) return
    this.busy = true
    document.body.classList.add('switching')
    try {
      if (!await this.flush()) return
      if (answer === 'discard') for (const note of this.notes.values()) note.dirty = false
      await this.remember(true)
      this.ready = false
      clearTimeout(this.timer)
      this.native.finish()
    } catch (error) {
      showError(error)
      if (![...this.notes.values()].some(n => n.dirty)) this.native.finish()
    } finally {
      document.body.classList.remove('switching')
      this.busy = false
    }
  }

  checkGuideName(parent,name) {
    if (!parent && this.virtual && [STARTER, STARTER.slice(0,-3)].includes(name.trim())) {
      throw Error('This name is used by the welcome guide. Choose another name.')
    }
  }

  async create(parent,name,folder=false,text) {
    this.checkGuideName(parent,name)
    if (!folder) this.checkNewFile(name)
    const data = await request('create',{parent,name,folder,text})
    this.entries = await request('tree')
    if (folder) {
      this.reveal(data.path)
      this.expanded.add(data.path)
      this.selectedFolder = data.path
      this.ui.tree()
      this.remember()
    } else {
      this.notes.set(data.path,{...data,dirty:false})
      await this.open(data.path,{focus:true})
      if (!text && this.view) goTo(this.view,this.view.state.doc.length)
      this.ui.tagsChanged()
    }
    return data.path
  }

  checkNewFile(name) {
    if (this.readOnly) throw Error(this.readOnly)
    if (this.single) throw Error('Open the folder as a vault to create files.')
    const path = fileType(name.trim()) ? name.trim() : STARTER
    if (this.access(path) !== 'edit') {
      throw Error('Writing '+extension(path).toLowerCase()+' files is disabled in Settings → Files.')
    }
  }

  favorite(path) {
    if (this.favorites.includes(path)) this.favorites = this.favorites.filter(p => p !== path)
    else this.favorites.push(path)
    this.ui.tree()
    this.ui.saveState()
    this.remember()
  }

  async rename(path, name) {
    if (this.files.includes(path) && fileType(name.trim()) && this.access(name.trim()) === 'off') {
      throw Error('Enable the destination file type in Settings → Files.')
    }
    this.checkGuideName(parentOf(path),name)
    if (!await this.flush([path])) throw Error('Some changes could not be saved, so nothing was renamed.')
    const result = await request('rename',{path,name})
    if (path === result.path) return
    this.remap(path,result.path)
    this.entries = await request('tree')
    this.ui.tagsChanged()
    this.ui.refresh()
    this.remember()
  }

  // Move one file or several into a folder. Either all of them move or none does.
  move(paths, parent) {
    return this.relocate([].concat(paths).map(path => ({path,parent})))
  }

  async relocate(items, undoing=false) {
    items = items.filter(({path,parent}) => parentOf(path) !== parent)
    if (this.busy || !items.length) return
    const files = this.files, moved = new Map()
    for (const {path,parent} of items) {
      const name = nameOf(path), target = (parent ? parent + '/' : '') + name
      if (!files.includes(path)) throw Error('Choose a saved note to move.')
      this.checkGuideName(parent,name)
      if (this.access(path) === 'off') throw Error('Enable this file type in Settings → Files.')
      if (this.notes.has(target)) throw Error('A note with this name is already open in that folder.')
      if (items.length > 1) {
        const lock = this.hardLock(path)
        if (lock) throw Error('“' + name + '” is locked: ' + lock + '. Nothing was moved.')
        if (files.includes(target) || [...moved.values()].includes(target)) {
          throw Error('“' + name + '” would be there twice. Nothing was moved.')
        }
      }
      moved.set(path,target)
    }
    this.busy = true
    document.activeElement?.blur()
    document.body.classList.add('moving-note')
    try {
      this.moving = this.moveFiles(items,files,moved,undoing)
      await this.moving
    } finally {
      this.moving = null
      document.body.classList.remove('moving-note')
      this.busy = false
    }
  }

  async moveFiles(items,files,moved,undoing) {
    if (!await this.flush(items.map(({path}) => path))) return
    const done = []
    try {
      for (const item of items) done.push(await this.moveFile(item,files,moved))
    } catch (error) {
      if (!done.length) throw error
      const back = new Map(done.map(({path,parent}) => [path,(parent ? parent + '/' : '') + nameOf(path)]))
      const stuck = []
      for (const item of done.reverse()) {
        try { await this.moveFile(item,[...moved.values()],back) } catch { stuck.push(nameOf(item.path)) }
      }
      await this.showMoved([])
      throw Error(error.message + (stuck.length ? ' Already moved: ' + stuck.join(', ') + '.' : ' Nothing was moved.'))
    }
    this.picked.clear()
    await this.showMoved(done.map(({path}) => path))
    const epoch = this.epoch, {parent} = items[0]
    const undo = () => { if (epoch === this.epoch) this.relocate(done,true).catch(showError) }
    const what = items.length === 1 ? nameOf(items[0].path) : items.length + ' files'
    toast(undoing && items.length > 1 ? 'Moved ' + what + ' back' : 'Moved ' + what + ' to ' + (parent || this.name),undoing ? null : undo)
  }

  // Returns the item that moves the file back again.
  async moveFile({path,parent,undo},files,moved) {
    const target = moved.get(path)
    const note = this.notes.get(path) || await request('read',{path})
    const {text='',revision} = note
    // An immediate undo can restore the precise original spelling of every
    // destination. If the user has typed since then, rebase the current text.
    const restore = undo?.revision === revision
    const changes = !isNote(path) ? [] : restore ? undo.changes : rebasedLinks(text,path,target,files,{moved})
    if (changes.length && this.access(path) !== 'edit') throw Error('Updating links requires write access in Settings → Files.')
    const inverse = []
    let offset = 0, updated = ''
    for (const {from,to,insert} of changes) {
      updated += text.slice(offset,from)
      inverse.push({from:updated.length,to:updated.length+insert.length,insert:text.slice(from,to)})
      updated += insert
      offset = to
    }
    updated += text.slice(offset)
    const result = await request('move',{path,parent,revision,text:changes.length ? updated : undefined})
    const doc = this.notes.get(path)
    if (doc) {
      Object.assign(doc,{text:updated,revision:result.revision,modified:result.modified})
      if (changes.length) for (const t of this.tabs) if (t.path === path) synchronize(t,changes)
    }
    this.remap(path,result.path)
    return {path:result.path,parent:parentOf(path),undo:{revision:result.revision,changes:inverse}}
  }

  async showMoved(paths) {
    this.selectedFolder = null
    for (const path of paths) this.reveal(path)
    this.ui.folded.delete('files')
    this.entries = await request('tree')
    this.ui.refresh()
    if (paths.length) this.ui.revealNote(paths[paths.length-1])
    this.ui.tagsChanged()
    this.remember()
  }

  remap(oldPath,newPath) {
    const update = path => path && inside(path,oldPath) ? newPath + path.slice(oldPath.length) : path
    for (const [path, note] of [...this.notes]) {
      if (!inside(path,oldPath)) continue
      this.notes.delete(path)
      note.path = update(path)
      this.notes.set(note.path,note)
    }
    for (const t of this.tabs) {
      if (!inside(t.path,oldPath)) continue
      const before = fileType(t.path)
      t.path = update(t.path)
      if (fileType(t.path) === before) redraw(t)
      else {
        const p = this.panes.find(p => p.active === t)
        detach(t)
        t.source = !isNote(t.path)
        t.state = null
        if (p) this.mount(p,t,this.notes.get(t.path))
      }
    }
    this.expanded = new Set([...this.expanded].map(update))
    this.styles = new Map([...this.styles].map(([path,style]) => [update(path),style]))
    this.favorites = this.favorites.map(update)
    this.back = this.back.map(update)
    this.forward = this.forward.map(update)
    this.selectedFolder = update(this.selectedFolder)
    this.picked = new Set([...this.picked].map(update))
  }

  async drop(path) {
    const stillThere = p => !inside(p,path)
    this.entries = this.entries.filter(e => stillThere(e.path))
    this.favorites = this.favorites.filter(stillThere)
    for (const key of this.styles.keys()) if (!stillThere(key)) this.styles.delete(key)
    this.expanded = new Set([...this.expanded].filter(stillThere))
    this.back = this.back.filter(stillThere)
    this.forward = this.forward.filter(stillThere)
    if (this.selectedFolder && !stillThere(this.selectedFolder)) this.selectedFolder = null
    for (const p of [...this.panes]) {
      for (const t of [...p.tabs]) if (!stillThere(t.path)) await this.closeTab(p,t)
    }
    for (const key of this.notes.keys()) if (!stillThere(key)) this.notes.delete(key)
    this.ui.render()
    this.ui.tagsChanged()
    this.remember()
  }

  async trash(path) {
    if (!await this.flush([path])) return
    const {token} = await request('trash',{path})
    const styles = [...this.styles].filter(([key]) => inside(key,path))
    await this.drop(path)
    const epoch = this.epoch
    toast('Moved to vault trash',async () => {
      if (this.epoch !== epoch) return
      await request('restore',{token})
      for (const [key,style] of styles) this.styles.set(key,style)
      this.entries = await request('tree')
      if (this.files.includes(path)) await this.open(path)
      this.ui.refresh()
      this.ui.tagsChanged()
      this.remember()
    })
  }

  async reload(note,discard=false) {
    const revision = note.revision
    const before = note.text
    const data = await request('read',{path:note.path})
    if (this.notes.get(data.path) !== note || note.saving || note.revision !== revision) return false
    if (note.text !== before || (note.dirty && !discard)) {
      note.error = Object.assign(Error('The file changed outside Paper Kite.'),{code:'conflict'})
      this.actions.problem(note)
      return false
    }
    clearTimeout(note.timer)
    Object.assign(note,data,{dirty:false,error:null,denied:null})
    for (const p of this.panes) {
      for (const t of p.tabs) {
        if (t.path !== note.path) continue
        detach(t)
        t.state = null
        if (t === p.active) this.mount(p,t,note)
      }
    }
    this.ui.refresh()
    this.ui.tagsChanged()
    return true
  }

  async saveCopy(note,name,parent=parentOf(note.path)) {
    this.checkNewFile(name)
    this.checkGuideName(parent,name)
    const data = await request('create',{parent,name,text:note.text})
    this.remap(note.path,data.path)
    clearTimeout(note.timer)
    Object.assign(note,data,{dirty:false,virtual:false,error:null})
    this.virtual = !!this.notes.get(STARTER)?.virtual
    this.entries = await request('tree')
    this.ui.refresh()
    this.ui.tagsChanged()
    this.remember()
    toast('Saved a copy as ' + nameOf(data.path))
  }

  async refresh(manual=false) {
    if (!this.ready || this.busy || this.checking || (!manual && modalOpen())) return
    this.checking = true
    const epoch = this.epoch
    try {
      const entries = await request('tree')
      const paths = [...this.notes.values()].filter(n => !n.virtual && !n.saving).map(n => n.path)
      const revisions = paths.length ? await request('check',{paths}) : {}
      if (epoch !== this.epoch || this.busy) return
      const lockedBefore = new Map(this.tabs.map(t => [t.path,!!this.lockOf(t.path)]))
      this.entries = entries
      for (const [path,state] of Object.entries(revisions)) {
        const note = this.notes.get(path)
        if (!note || note.saving) continue
        const {revision} = state
        if (note.denied) {
          // Permission was granted outside Paper Kite: show the file now.
          if (revision && await this.reload(note,true)) toast('You can now read ' + nameOf(path))
          continue
        }
        note.lock = state.lock
        if (state.denied && !revision && !note.error) {
          if (note.dirty) {
            note.error = Object.assign(Error(state.denied),{code:'missing'})
            this.actions.problem(note)
          } else {
            note.denied = state.denied
            for (const p of this.panes) for (const t of p.tabs) {
              if (t.path !== path) continue
              detach(t)
              t.state = null
              if (t === p.active) this.mount(p,t,note)
            }
          }
          continue
        }
        if (revision === note.revision || note.error) continue
        if (isLayout(path) && !revision) {
          await this.drop(path)
          toast(nameOf(path)+' is no longer available.')
        } else if (note.dirty || !revision) {
          note.error = Object.assign(Error(revision ? 'The file changed outside Paper Kite.' :
            'The file was moved or deleted.'),{code:revision ? 'conflict':'missing'})
          note.dirty = true
          this.actions.problem(note)
        } else {
          if (await this.reload(note)) toast('Reloaded ' + nameOf(path) + ' from disk')
        }
      }
      if (this.tabs.some(t => lockedBefore.get(t.path) !== !!this.lockOf(t.path))) this.updateLocks()
      else this.ui.tree()
      this.ui.tagsChanged()
      if (manual) toast(this.single ? 'Note refreshed' : 'Vault refreshed')
    } finally { this.checking = false }
  }
}

