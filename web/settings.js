import {button, div, dropdown, el, field, icon, iconButton, nameOf, parentOf, span, toast, showError} from './ui.js'
import {defaults, fonts, codeFonts, isHex, pageZooms, accents, complement, foreground, editorColors} from './theme.js'
import {formats, fileIcon, extension} from './file-types.js'
import {fileAccess,toggleAccess,isFileSetting} from './file-access.js'
import {request} from './bridge.js'

function segment(name,...children) {
  return el('section','settings-section',el('h3','settings-heading',name),div('settings-content',...children))
}

function row(name,control) {
  return div('setting-row',span('setting-label',name),control)
}

const files = count => count+(count === 1 ? ' file' : ' files')

// Extra words a row answers to in search, such as a choice's full name.
function searchable(item,words) {
  item.dataset.search = words
  return item
}

export class Settings {
  constructor(ui) {
    this.ui = ui
    this.ws = ui.ws
    this.prefs = this.ws.prefs
    this.sync = []
    this.openFormats = new Set()
    this.sections = [
      ['General',div('settings-page',...this.general())],
      ['Appearance',div('settings-page',...this.appearance())],
      ['Editor',div('settings-page',...this.editor())],
      ['Files',div('settings-page',this.files())],
    ]
    this.nav = div('setting-choices settings-nav')
    this.nav.setAttribute('role','group')
    this.nav.setAttribute('aria-label','Settings sections')
    for (const [name,page] of this.sections) {
      page.setAttribute('aria-label',name)
      this.nav.append(button(name,() => this.show(name),'setting-choice',name))
    }
    const input = this.search = field('Search settings','','settings-query')
    input.oninput = () => { this.filter(); this.refresh() }
    this.clear = iconButton('x','Clear search',() => this.clearSearch(),'small',15)
    const search = div('settings-search',icon('search',16),input,this.clear)
    const bar = div('settings-bar',search,this.nav)
    this.scope = this.scopePicker()
    this.empty = div('settings-empty','No matching settings')
    this.empty.setAttribute('role','status')
    this.root = div('settings-panel',bar,this.scope,...this.sections.map(([,page]) => page),this.empty)
    const groups = this.root.querySelectorAll('.setting-choices')
    const observer = new ResizeObserver(entries => {
      for (const {target} of entries) this.slide(target)
    })
    for (const group of groups) observer.observe(group)
    this.sync.push(() => { for (const group of groups) this.slide(group) })
    this.show('General')
    this.updateCounts()
    this.refresh()
  }

  slide(group) {
    const selected = group.querySelector('[aria-pressed=true]')
    if (!selected || !selected.offsetWidth) {
      group.style.removeProperty('--choice-width')
      return
    }
    group.style.setProperty('--choice-left',selected.offsetLeft+'px')
    group.style.setProperty('--choice-width',selected.offsetWidth+'px')
  }

  scopePicker() {
    const group = div('setting-choices scope-picker')
    group.setAttribute('role','group')
    group.setAttribute('aria-label','Apply to')
    for (const [name,local] of [['All vaults',false],['This vault',true]]) {
      const item = button(name,() => {
        this.ws.localScope = local
        this.refresh()
        this.ws.remember()
      },'setting-choice',name)
      group.append(item)
      this.sync.push(() => item.setAttribute('aria-pressed',String(this.ws.localScope === local)))
    }
    return div('settings-scope',span('','Apply to'),group)
  }

  show(section) {
    if (section === 'General') this.loadTrusted()
    this.section = section
    this.search.value = ''
    if (section === 'Files') this.countTypes()
    this.refresh()
    this.filter()
  }

  clearSearch() {
    this.show(this.section)
    this.search.focus()
  }

  filter(top=true) {
    const query = this.search.value.trim().toLowerCase()
    const terms = query.split(/\s+/)
    this.clear.hidden = !this.search.value
    this.root.classList.toggle('searching',!!query)
    let found = false
    this.sections.forEach(([name,page],index) => {
      const selected = name === this.section && !query
      this.nav.children[index].setAttribute('aria-pressed',String(selected))
      let visible = false
      for (const section of page.children) {
        const title = name+' '+section.firstChild.textContent
        let match = false
        for (const control of section.lastChild.children) {
          const text = (title+' '+control.textContent+' '+(control.dataset.search || '')).toLowerCase()
          control.hidden = query ? !terms.every(term => text.includes(term)) : control.classList.contains('absent')
          if (!control.hidden) match = true
        }
        section.hidden = !match
        if (match) visible = true
      }
      page.hidden = query ? !visible : !selected
      if (!page.hidden) found = true
    })
    this.slide(this.nav)
    this.scope.hidden = !found
    this.empty.hidden = found
    if (top && this.root.parentNode) this.root.parentNode.scrollTop = 0
  }

  refresh() {
    for (const sync of this.sync) sync()
  }

  change(values) {
    if (values.pageView && this.ws.active?.source) this.ws.mode()
    this.ws.setPreferences(values)
    this.ui.preferences(values)
    this.ws.remember()
  }

  choices(name,key,options,iconsOnly = false) {
    const group = div('setting-choices ' + key + (iconsOnly ? ' icon-choices' : ''))
    group.setAttribute('role','group')
    group.setAttribute('aria-label',name)
    for (const [value,label,symbol,detail] of options) {
      const item = button(detail ? label+', '+detail : label,() => this.change({[key]:value}),'setting-choice',
        symbol && icon(symbol,14),span('choice-label',label))
      item.dataset.value = value
      if (detail) item.dataset.tip = detail
      else if (iconsOnly) item.dataset.tip = label
      this.sync.push(() => item.setAttribute('aria-pressed',String(this.prefs[key] === value)))
      group.append(item)
    }
    return group
  }

  stepper(name,key,min,max,step=1) {
    const input = field(name,'',key === 'size' ? 'step-value font-size' : 'step-value')
    input.type = 'number'
    Object.assign(input,{min,max,step})
    const valid = n => Number.isFinite(n) && n >= min && n <= max && (step < 1 || Number.isInteger(n))
    const update = n => {
      n = Number(n.toFixed(2))
      if (valid(n) && n !== this.prefs[key]) this.change({[key]:n})
    }
    const down = iconButton('minus','Decrease '+name.toLowerCase(),() => update(this.prefs[key]-step),'',14)
    const up = iconButton('plus','Increase '+name.toLowerCase(),() => update(this.prefs[key]+step),'',14)
    input.oninput = () => update(input.valueAsNumber)
    input.onblur = () => input.value = this.prefs[key]
    input.onkeydown = e => {if (e.key === 'Enter') input.blur()}
    this.sync.push(() => {
      if (input !== document.activeElement) input.value = this.prefs[key]
      down.disabled = this.prefs[key] <= min
      up.disabled = this.prefs[key] >= max
    })
    return row(name,div('setting-stepper',down,input,up))
  }

  dropdown(name,key,choices,label=name) {
    const select = dropdown(label,choices,this.prefs[key],value => this.change({[key]:value}),'setting-select')
    this.sync.push(() => select.setValue(this.prefs[key]))
    const item = row(name,select)
    item.dataset.search = choices.map(option => option[1]).join(' ')
    return item
  }

  // A short visible name can take a fuller spoken label, so it isn't confused with the control it shows.
  toggle(name,key,label=name) {
    const item = button(label,() => this.change({[key]:!this.prefs[key]}),'setting-row toggle-setting',
      span('setting-label',name),span('setting-switch'))
    item.setAttribute('role','switch')
    this.sync.push(() => item.setAttribute('aria-checked',String(this.prefs[key])))
    return item
  }

  // One row that unfolds to show its specific settings. A search shows them without a click.
  expander(name,rows,onOpen) {
    const count = span('extension-count')
    count.hidden = true
    const body = div('expander-rows',...rows)
    body.id = 'expander-'+name.toLowerCase().replace(/\W+/g,'-')
    const toggle = button(name,() => {
      const open = group.classList.toggle('open')
      toggle.setAttribute('aria-expanded',String(open))
      if (open) onOpen?.()
    },'setting-row expander-toggle',span('setting-label',name,count),icon('chevron-down',15))
    toggle.setAttribute('aria-expanded','false')
    toggle.setAttribute('aria-controls',body.id)
    const group = div('expander',toggle,body)
    group.setRows = (rows,total) => {
      body.replaceChildren(...rows)
      count.textContent = total
      count.hidden = !total
    }
    return group
  }

  general() {
    const name = this.name = field('Profile name',this.prefs.name,'field profile-input')
    name.maxLength = 48
    name.oninput = () => {
      if (name.value.trim()) this.change({name:name.value.trim()})
    }
    name.onblur = () => name.value = this.prefs.name
    name.onkeydown = event => {if (event.key === 'Enter') name.blur()}
    this.sync.push(() => {if (name !== document.activeElement) name.value = this.prefs.name})
    const vault = button('Copy vault path',async () => {
      await this.ws.native.copy(this.ws.root)
      toast('Vault path copied')
    },'vault-label',span('truncate',this.ws.name),icon('copy',14))
    vault.dataset.tip = this.ws.root
    const totals = span('vault-count')
    this.updateCounts = () => {
      const files = this.ws.files.length, folders = this.ws.folders.length
      totals.textContent = files + (files === 1 ? ' file' : ' files') + '  ·  '
        + folders + (folders === 1 ? ' folder' : ' folders')
      this.countTypes()
    }
    const reset = button('Reset display preferences',() => {
      if (this.ws.localScope) {
        const display = [...this.ws.localPrefs].filter(key => !isFileSetting(key))
        const values = Object.fromEntries(display.map(key => [key,this.ws.sharedPrefs[key]]))
        for (const key of display) this.ws.localPrefs.delete(key)
        Object.assign(this.prefs,values)
        this.ui.preferences(values)
        this.ws.remember()
        toast('This vault now uses the shared settings.')
      } else {
        this.change(defaults)
        toast('Restored default display settings.')
      }
    },'restore-settings',icon('rotate-ccw',14),span(''))
    this.sync.push(() => reset.lastChild.textContent = this.ws.localScope ? 'Use shared settings' : 'Reset display preferences')
    return [
      segment('Profile',row('Display name',name),row('Vault',vault),row('Contents',totals)),
      segment('Workspace',this.toggle('File extensions','extensions'),this.toggle('Formatting toolbar','toolbar'),
        row('Toolbar position',this.choices('Toolbar position','toolbarSide',
          [['left','Left'],['top','Top'],['right','Right']])),
        this.toggle('Status bar','statusBar'),this.toggle('Word count','wordCount')),
      segment('Tab bar buttons',...[
        ['Back and forward','navigationButtons','Back and forward buttons'],
        ['Favorite','favoriteButton'],['Mode','modeButton'],['Page view','pageViewButton'],
        ['Export','exportButton'],['Find','findButton'],['Split','splitButton'],
        ['Color mode','colorModeButton'],['Clean up','cleanupButton','Remove extra blank lines button'],
      ].map(([name,key,label=name+' button']) => this.toggle(name,key,label))),
      segment('Privacy',...this.privacy()),
      segment('Reset',reset),
    ]
  }

  colorField(name,read,write) {
    const well = el('input','color-well')
    well.type = 'color'
    well.setAttribute('aria-label',name+' color')
    const text = field(name+' hex code','','hex-value')
    text.maxLength = 7
    text.autocapitalize = 'off'
    text.onfocus = () => text.select()
    well.onchange = well.oninput = () => {
      if (well.value !== read()) write(well.value)
    }
    text.oninput = () => {
      const color = '#' + text.value.trim().replace(/^#/,'').toLowerCase()
      text.setAttribute('aria-invalid',String(!isHex(color)))
      if (isHex(color)) write(color)
    }
    text.onblur = () => {
      text.value = read().toUpperCase()
      text.removeAttribute('aria-invalid')
    }
    text.onkeydown = event => {if (event.key === 'Enter') text.blur()}
    this.sync.push(() => {
      const selected = read()
      if (well.value !== selected) well.value = selected
      if (text !== document.activeElement) text.value = selected.toUpperCase()
    })
    return div('color-pair',well,text)
  }

  colors(name,getKey,getPalette) {
    const group = div('accent-grid')
    group.setAttribute('role','group')
    group.setAttribute('aria-label',name+' colors')
    const accent = name === 'Accent'
    const setColor = color => this.change({[getKey()]:color})
    const custom = this.colorField(name,() => this.prefs[getKey()],setColor)
    const picker = div('color-picker',group)
    if (accent) {
      const opposite = this.colorField('Opposite',
        () => this.prefs.oppositeColor || complement(this.prefs.accentColor),
        color => this.change({oppositeColor:color}))
      const reset = iconButton('rotate-ccw','Restore automatic opposite color',
        () => this.change({oppositeColor:''}),'reset-opposite',14)
      this.sync.push(() => reset.hidden = !this.prefs.oppositeColor)
      picker.append(div('accent-fields',
        div('',div('color-label','Custom color'),custom),
        div('',div('color-label','Opposite color',reset),opposite)))
    } else picker.append(row('Custom color',custom))
    let palette
    this.sync.push(() => {
      const selected = this.prefs[getKey()]
      if (palette !== getPalette()) {
        palette = getPalette()
        group.replaceChildren(...palette.map(([label,color]) => {
          const item = button(label,() => accent ? this.change({accentColor:color,oppositeColor:''}) : setColor(color),
            accent ? 'accent-option' : 'editor-option',icon('check',16))
          item.style.backgroundColor = color
          if (accent) item.style.color = foreground(color)
          item.dataset.value = color
          item.dataset.tip = label
          return item
        }))
        picker.dataset.search = 'hex '+palette.map(([name]) => name).join(' ')
      }
      for (const item of group.children) item.setAttribute('aria-pressed',String(selected === item.dataset.value))
    })
    return picker
  }

  appearance() {
    const mode = () => document.documentElement.dataset.theme
    return [segment('Color mode',this.choices('Appearance','theme',[
      ['light','Light','sun'],['dark','Dark','moon'],['system','System','monitor']])),
    segment('Accent color',this.colors('Accent',() => 'accentColor',() => accents)),
    segment('Editor color',this.colors('Editor',() => mode() === 'dark' ? 'editorDark' : 'editorLight',
      () => editorColors[mode()]))]
  }

  editor() {
    return [
      segment('Font',
        this.dropdown('Font family','font',fonts,'Editor font'),
        this.stepper('Font size (px)','size',12,32),
        this.stepper('Line height','lineHeight',1.2,2.5,.05),
        this.dropdown('Code font','codeFont',codeFonts)),
      segment('Layout',
        this.toggle('Wrap long lines','wrap'),
        searchable(row('Text width',this.choices('Text width','width',
          [['comfortable','Normal',null,'Comfortable'],['wide','Wide'],['full','Full',null,'Full width']])),'comfortable'),
        this.expander('Alignment',[row('Text',this.choices('Text alignment','textAlign',[['left','Left','text-align-start'],
          ['center','Center','text-align-center'],['right','Right','text-align-end'],['justify','Justify','text-align-justify']],true)),
        ...[['Pictures','Picture alignment','imageAlign'],['Tables','Table alignment','tableAlign'],
          ['Diagrams','Diagram alignment','diagramAlign']].map(([name,label,key]) => row(name,this.choices(label,key,
          [['left','Left','text-align-start'],['center','Center','text-align-center'],['right','Right','text-align-end']],true)))]),
        this.toggle('Show line numbers','noteLineNumbers'),
        this.toggle('Highlight current line','highlightLine')),
      segment('Writing',
        searchable(this.toggle('Autosave','autoSave'),'auto save saving'),
        this.toggle('Numbered headings','numberedHeadings'),
        this.toggle('Check spelling','spellcheck'),
        this.toggle('Smart paste','smartPaste'),
        searchable(this.toggle('Auto-close pairs','autoPair','Auto-close brackets and quotes'),'brackets quotes')),
      segment('Source & code',this.toggle('Source line numbers','lineNumbers'),this.stepper('Tab size','tabSize',1,8)),
      segment('Page view',this.toggle('Page view','pageView'),
        searchable(this.toggle('Page break on Enter','enterPageBreak','Enter on an empty line starts a new page'),
          'enter on an empty line starts a new page'),
        this.dropdown('Page zoom','pageZoom',pageZooms),
        this.dropdown('Paper size','paperSize',[['a4','A4'],['letter','US Letter'],['a5','A5'],['legal','US Legal']]),
        searchable(row('Margins',this.choices('Margins','pageMargin',
          [[12,'Narrow',null,'12 mm'],[20,'Normal',null,'20 mm'],[25,'Wide',null,'25 mm']])),'12 mm 20 mm 25 mm'))
    ]
  }

  // A grid of Read and Write cells: one row per extension, plus a row per format
  // that sets all of its extensions at once and shows whether they agree.
  // It lists the types found in this vault; the rest are a click, or a search, away.
  files() {
    let pending = false, types = new Map(), all = false
    // Where the disk itself refuses every file of a type, no setting here can allow it.
    const refused = (ext,permission) => {
      const found = types.get(ext)
      return !!found && found[permission === 'write' ? 'locked' : 'denied'] === found.count
    }
    const apply = async change => {
      pending = true
      try {
        const done = change()
        this.refresh()
        await done
      } catch (error) { showError(error) }
      finally { pending = false; this.refresh() }
    }
    const has = (mode,permission) => permission === 'write' ? mode === 'edit' : mode !== 'off'

    const cell = (label,id,every) => ['read','write'].map(permission => {
      const shown = () => every.length === 1 || all || this.search?.value.trim() ? every : every.filter(ext => types.has(ext))
      const open = () => shown().filter(ext => !refused(ext,permission))
      const name = (permission === 'read' ? 'Read ' : 'Write ')+label
      const item = button(name,() => {
        // Grant to every extension unless all already have it; Write implies Read.
        const extensions = open()
        const modes = extensions.map(ext => fileAccess(this.prefs,id,ext))
        const grant = !modes.every(mode => has(mode,permission))
        const changes = extensions.map((ext,i) => [ext,toggleAccess(modes[i],permission,grant)])
          .filter(([,mode],i) => mode !== modes[i])
        if (changes.length) apply(() => this.ws.changeExtensions(changes))
      },'access-cell')
      item.setAttribute('role','checkbox')
      this.sync.push(() => {
        const extensions = open(), blocked = !extensions.length && shown().length > 0
        const count = extensions.filter(ext => has(fileAccess(this.prefs,id,ext),permission)).length
        item.setAttribute('aria-checked',count && count === shown().length ? 'true' : count ? 'mixed' : 'false')
        item.disabled = pending || blocked || (permission === 'write' && id === 'gds')
        item.dataset.tip = id === 'gds' && permission === 'write' ? 'GDSII files are viewer only'
          : blocked ? (permission === 'write' ? 'These files are read-only on disk' : 'You have no permission to read these files') : name
      })
      return item
    })

    const groups = formats.map(({id,name,extensions}) => {
      const count = span('extension-count')
      const toggle = button(name+' extensions',() => {
        if (this.openFormats.has(id)) this.openFormats.delete(id)
        else this.openFormats.add(id)
        this.refresh()
      },'file-format-label',icon('chevron-right',14),icon(fileIcon('file'+extensions[0]),16),
        span('truncate',name),count)
      const rows = div('extension-rows',...extensions.map(ext => {
        const note = span('extension-note')
        const row = div('access-row extension-row',div('extension-name',el('code','',ext),note),...cell(ext+' files',id,[ext]))
        this.sync.push(() => {
          const found = types.get(ext)
          row.classList.toggle('absent',!found && !all)
          note.replaceChildren(...!found ? [] : [span('',files(found.count)),
            ...found.locked ? [icon('lock',11),span('',found.locked === found.count ? 'read-only' : found.locked+' read-only')] : []])
          if (found?.locked) note.dataset.tip = [...found.reasons].join(', ')
          else delete note.dataset.tip
        })
        return row
      }))
      rows.id = 'extensions-'+id
      toggle.setAttribute('aria-controls',rows.id)
      const group = div('file-format',div('access-row',toggle,...cell('all '+name+' files',id,extensions)),rows)
      this.sync.push(() => {
        const open = this.openFormats.has(id)
        toggle.setAttribute('aria-expanded',String(open))
        group.classList.toggle('open',open)
        const total = extensions.reduce((sum,ext) => sum+(types.get(ext)?.count || 0),0)
        group.classList.toggle('absent',!total && !all)
        count.textContent = total
        count.hidden = !total
        count.dataset.tip = files(total)+' in this vault'
      })
      return group
    })

    const none = div('setting-row absent',span('setting-help','No supported files in this vault yet.'))
    const more = button('Show other file types',() => {
      all = !all
      this.refresh()
      this.filter(false)
    },'setting-row more-types',span('setting-help'),icon('chevron-down',14))
    const title = span('')
    this.sync.push(() => {
      title.textContent = all ? 'All supported files' : 'Files in this vault'
      const others = formats.filter(type => !type.extensions.every(ext => types.has(ext))).length
      none.classList.toggle('absent',all || types.size > 0)
      more.classList.toggle('absent',!others)
      more.classList.toggle('open',all)
      more.firstChild.textContent = all ? 'Show only types in this vault' : 'Show other file types'
      more.setAttribute('aria-expanded',String(all))
    })
    this.countTypes = () => {
      types = new Map()
      for (const entry of this.ws.entries) {
        if (entry.folder) continue
        const ext = extension(entry.path).toLowerCase()
        const found = types.get(ext) || {count:0,locked:0,denied:0,reasons:new Set()}
        types.set(ext,found)
        found.count++
        if (entry.denied) found.denied++
        const reason = this.ws.hardLock(entry.path)
        if (reason) {
          found.locked++
          found.reasons.add(reason)
        }
      }
      if (this.section !== 'Files') return
      this.refresh()
      this.filter(false)
    }
    return el('section','settings-section file-types',
      el('h3','settings-heading access-row access-heading',title,span('',' Read '),span('',' Write ')),
      div('settings-content',none,...groups,more))
  }

  // What notes outside this vault may do: the rule, then the folders and notes allowed so far.
  privacy() {
    const value = (name,text) => div('setting-row',span('setting-label',name),span('setting-value',text))
    const place = (symbol,path,access,remove) => {
      const item = div('setting-row allowed-item',icon(symbol,16),
        div('allowed-name',div('truncate',nameOf(path) || path),div('allowed-path truncate',parentOf(path) || '/')),
        span('access-badge'+(access === 'edit' ? ' can-edit' : ''),access === 'edit' ? 'Can edit' : 'Read-only'),remove)
      item.dataset.tip = path
      return item
    }
    const empty = (text,classes='') => div('setting-row '+classes,span('setting-help',text))
    const rules = this.expander('Notes outside this vault',[
      value('Open a note','Asks first'),
      value('From an allowed folder','Opens read-only'),
      value('Edit a note','Asks each session')])
    const folders = this.expander('Always allowed folders',[empty('Loading…')],() => this.loadTrusted())
    const opened = this.expander('Allowed this session',[],() => this.loadTrusted())
    let task = 0
    this.loadTrusted = async () => {
      const id = ++task
      const notes = [...this.ws.grants].sort(([a],[b]) => a.localeCompare(b))
      opened.setRows(notes.length ? notes.map(([path,access]) => {
        const item = place('file-text',path,access)
        item.classList.add('allowed-note')
        return item
      }) : [empty('No outside notes opened yet.')],notes.length)
      let trusted
      try { trusted = await request('trusted') } catch (error) { return showError(error) }
      if (id !== task) return
      folders.setRows(trusted.length ? trusted.map(folder => {
        const item = place('folder',folder,'read',iconButton('x','Stop allowing '+folder,async () => {
          try {
            await request('untrust',{folder})
            toast('Notes in '+folder+' will ask again before they open.')
          } catch (error) { showError(error) }
          this.loadTrusted()
        },'small untrust',15))
        item.classList.add('trusted-folder')
        return item
      }) : [empty('None. To add one, tick “Always allow this folder” when you open an outside note.','trusted-empty')],trusted.length)
      this.filter(false)
    }
    return [rules,folders,opened]
  }

  focusProfile() {
    this.show('General')
    this.name.focus({preventScroll:true})
    this.name.select()
    this.name.scrollIntoView({block:'center'})
  }
}
