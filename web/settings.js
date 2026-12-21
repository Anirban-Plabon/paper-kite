import {button, div, dropdown, el, field, icon, iconButton, span, toast, showError} from './ui.js'
import {defaults, fonts, codeFonts, isHex, pageZooms, accents, complement, foreground, editorColors} from './theme.js'
import {formats, fileIcon} from './file-types.js'
import {fileAccess,toggleAccess,isFileSetting} from './file-access.js'
import {request} from './bridge.js'

function segment(name,...children) {
  return el('section','settings-section',el('h3','settings-heading',name),div('settings-content',...children))
}

function row(name,control) {
  return div('setting-row',span('setting-label',name),control)
}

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
      ['Privacy',div('settings-page',this.privacy())],
    ]
    this.nav = div('setting-choices settings-nav')
    this.nav.setAttribute('role','group')
    this.nav.setAttribute('aria-label','Settings sections')
    for (const [name,page] of this.sections) {
      page.setAttribute('aria-label',name)
      this.nav.append(button(name,() => this.show(name),'setting-choice',name))
    }
    const input = this.search = field('Search settings','','settings-query')
    input.oninput = () => this.filter()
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
    if (section === 'Privacy') this.loadTrusted()
    this.section = section
    this.search.value = ''
    this.filter()
  }

  clearSearch() {
    this.show(this.section)
    this.search.focus()
  }

  filter() {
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
          control.hidden = !!query && !terms.every(term => text.includes(term))
          if (!control.hidden) match = true
        }
        section.hidden = !match
        if (match) visible = true
      }
      page.hidden = query ? !visible : !selected
      if (!page.hidden) found = true
    })
    this.slide(this.nav)
    // Allowed folders always belong to this vault, so the scope picker does not apply.
    this.scope.hidden = !found || (!query && this.section === 'Privacy')
    this.empty.hidden = found
    if (this.root.parentNode) this.root.parentNode.scrollTop = 0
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
        row('Text alignment',this.choices('Text alignment','textAlign',[['left','Left','text-align-start'],
          ['center','Center','text-align-center'],['right','Right','text-align-end'],['justify','Justify','text-align-justify']],true)),
        ...[['Pictures','Picture alignment','imageAlign'],['Tables','Table alignment','tableAlign'],
          ['Diagrams','Diagram alignment','diagramAlign']].map(([name,label,key]) => row(name,this.choices(label,key,
          [['left','Left','text-align-start'],['center','Center','text-align-center'],['right','Right','text-align-end']],true))),
        this.toggle('Show line numbers','noteLineNumbers'),
        this.toggle('Highlight current line','highlightLine')),
      segment('Writing',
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
  files() {
    let pending = false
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

    const cell = (label,id,extensions) => ['read','write'].map(permission => {
      const name = (permission === 'read' ? 'Read ' : 'Write ')+label
      const item = button(name,() => {
        // Grant to every extension unless all already have it; Write implies Read.
        const modes = extensions.map(ext => fileAccess(this.prefs,id,ext))
        const grant = !modes.every(mode => has(mode,permission))
        const changes = extensions.map((ext,i) => [ext,toggleAccess(modes[i],permission,grant)])
          .filter(([,mode],i) => mode !== modes[i])
        if (changes.length) apply(() => this.ws.changeExtensions(changes))
      },'access-cell')
      item.setAttribute('role','checkbox')
      this.sync.push(() => {
        const count = extensions.filter(ext => has(fileAccess(this.prefs,id,ext),permission)).length
        item.setAttribute('aria-checked',count === extensions.length ? 'true' : count ? 'mixed' : 'false')
        item.disabled = pending || (permission === 'write' && id === 'gds')
        item.dataset.tip = id === 'gds' && permission === 'write' ? 'GDSII files are viewer only' : name
      })
      return item
    })

    const groups = formats.map(({id,name,extensions}) => {
      const toggle = button(name+' extensions',() => {
        if (this.openFormats.has(id)) this.openFormats.delete(id)
        else this.openFormats.add(id)
        this.refresh()
      },'file-format-label',icon('chevron-right',14),icon(fileIcon('file'+extensions[0]),16),
        span('truncate',name),span('extension-count',String(extensions.length)))
      const rows = div('extension-rows',...extensions.map(ext =>
        div('access-row extension-row',el('code','',ext),...cell(ext+' files',id,[ext]))))
      rows.id = 'extensions-'+id
      toggle.setAttribute('aria-controls',rows.id)
      const group = div('file-format',div('access-row',toggle,...cell('all '+name+' files',id,extensions)),rows)
      this.sync.push(() => {
        const open = this.openFormats.has(id)
        toggle.setAttribute('aria-expanded',String(open))
        group.classList.toggle('open',open)
      })
      return group
    })
    return el('section','settings-section',
      el('h3','settings-heading access-row access-heading',span('','Supported files'),span('',' Read '),span('',' Write ')),
      div('settings-content',...groups))
  }

  // Folders whose outside notes open read-only without asking, for this vault only.
  privacy() {
    const section = segment('Always allowed folders')
    const content = section.lastChild
    let task = 0
    this.loadTrusted = async () => {
      const id = ++task
      let folders
      try { folders = await request('trusted') } catch (error) { return showError(error) }
      if (id !== task) return
      const rows = folders.map(folder => {
        const remove = iconButton('x','Stop allowing '+folder,async () => {
          try {
            await request('untrust',{folder})
            toast('Notes in '+folder+' will ask again before they open.')
          } catch (error) { showError(error) }
          this.loadTrusted()
        },'small untrust',15)
        const item = div('setting-row trusted-folder',icon('folder',15),span('setting-label truncate',folder),remove)
        item.dataset.tip = folder
        return item
      })
      const help = div('setting-row trusted-help',span('setting-help',
        'Notes in these folders open read-only without asking, in this vault only. Editing still needs your permission each session.'))
      content.replaceChildren(help,...rows.length ? rows : [div('setting-row trusted-empty',
        span('setting-help','No folders are always allowed. A note outside this vault asks before it opens.'))])
      this.filter()
    }
    content.append(div('setting-row trusted-empty',span('setting-help','Loading…')))
    return section
  }

  focusProfile() {
    this.show('General')
    this.name.focus({preventScroll:true})
    this.name.select()
    this.name.scrollIntoView({block:'center'})
  }
}
