import {openSearchPanel} from '@codemirror/search'
import {request} from './bridge.js'
import {extension, fileIcon, fileType, isLayout, isNote} from './file-types.js'
import {alignText,blocks,format,toolbarItems} from './format.js'
import {alignments} from './markdown.js'
import {customizeItem} from './item-style.js'
import {exportNote} from './export.js'
import {button,closeModal,div,dropdown,el,field,formDialog,icon,menu,modal,modalOpen,
  nameOf,parentOf,setListNavigation,shortcut,span,titleOf,toast,isOutside,$} from './ui.js'

const copyName = path => isNote(path) ? titleOf(path)+' copy'
  : nameOf(path).slice(0,-extension(path).length)+' copy'+extension(path)

const labelled = (name,node) => el('label','form-label',name,node)
const message = text => el('p','dialog-message',text)

export class Actions {
  constructor(ws) {
    this.ws = ws
    document.addEventListener('keydown',e => this.key(e),true)
  }

  // Creating files needs a writable vault. Explain instead of opening a form that would fail.
  refuseCreate() {
    const ws = this.ws
    if (ws.single) {
      toast('Open the folder as a vault to create notes.',() => ws.switch(null,ws.single.folder),'Open folder')
      return true
    }
    if (ws.readOnly) {
      toast(ws.readOnly,null,'','error')
      return true
    }
    return false
  }

  create(folder, parent=this.ws.directory, copy) {
    const ws = this.ws
    if (this.refuseCreate()) return
    const name = field(folder ? 'Folder name' : 'Note name',copy ? copyName(copy.path) : '')
    const directories = [['',ws.name + '  /'],...ws.folders.map(path => [path,path])]
    const location = dropdown('Location',directories,parent)
    const title = copy ? (isNote(copy.path) ? 'Duplicate note' : 'Duplicate file') : folder ? 'New folder' : 'New note'
    const confirm = copy ? 'Duplicate' : folder ? 'Create folder' : 'Create note'
    if (!folder && !copy) name.placeholder = 'Note name or filename with extension'
    name.required = true
    const content = [labelled('Name',name),labelled('Location',location)]
    formDialog(title,content,confirm,() => ws.create(location.value,name.value,folder,copy?.text))
  }

  rename(path,folder) {
    // Files show their extension, since changing it changes the file's type.
    const name = field('Name',nameOf(path))
    name.required = true
    // A name without a supported extension keeps the current one, so "v1.2" stays a note.
    const target = () => {
      const value = name.value.trim()
      return folder || !value || fileType(value) ? value : value+extension(path)
    }
    const hint = message('')
    hint.classList.add('rename-hint')
    hint.setAttribute('aria-live','polite')
    name.oninput = () => {
      hint.textContent = target() === name.value.trim() ? '' : 'Saves as '+target()
      hint.hidden = !hint.textContent
    }
    name.oninput()
    formDialog(folder ? 'Rename folder' : isNote(path) ? 'Rename note' : 'Rename file',[labelled('Name',name),hint],'Rename',() => {
      const to = target()
      if (folder || fileType(to) === fileType(path)) return this.ws.rename(path,to)
      if (isLayout(to) || isLayout(path)) throw Error('A GDSII layout cannot be renamed to or from a text format.')
      this.convert(path,to)
    })
  }

  // Changing the type changes how the file opens, so ask before doing it.
  convert(path,name) {
    const type = fileType(name).name
    formDialog('Convert to '+type+'?',[
      message('“'+nameOf(path)+'” is a '+fileType(path).name+' file. Renaming it to “'+name+'” makes it a '+type+' file. Its text stays the same.'),
    ],'Convert',() => this.ws.rename(path,name)).querySelector('.btn.primary').focus()
  }

  // Unsaved, outside and single notes have no vault name to change.
  canRename(path) {
    const ws = this.ws
    return !ws.single && !isOutside(path) && !ws.notes.get(path)?.virtual
  }

  mergeNote(source) {
    const ws = this.ws
    const files = ws.files.filter(path => isNote(path) && path !== ws.current.path)
    if (!files.length) return toast('Create a second note to merge.',() => this.create(false),'New note')
    const note = dropdown('Source note',files.map(path => [path,path]),source || files[0])
    const position = dropdown('Position',[['end','End of note'],['start','Start of note']],'end')
    const separator = dropdown('Separator',[['space','Blank line'],['rule','Horizontal rule']],'space')
    formDialog('Merge into “' + titleOf(ws.current.path) + '”',[
      labelled('Source note',note),labelled('Position',position),labelled('Separator',separator),
      message('The original note stays in its folder. You can undo the merge in the editor.'),
    ],'Merge notes',() => ws.mergeNote(note.value,position.value,separator.value === 'rule'))
  }

  move(paths) {
    const ws = this.ws
    paths = [].concat(paths)
    const [path] = paths, many = paths.length > 1
    const folders = [['',ws.name + '  /'], ...ws.folders.map(folder => [folder,folder])]
    const options = folders.filter(([name]) => paths.some(path => name !== parentOf(path)))
    if (!options.length) return toast('Create a folder first.',() => this.create(true,''),'New folder')
    const location = dropdown('Destination',options,options[0][0])
    formDialog(many ? 'Move ' + paths.length + ' files' : 'Move “' + titleOf(path) + '”',[labelled('Destination',location)],
      many ? 'Move files' : isNote(path) ? 'Move note' : 'Move file',() => ws.move(paths,location.value))
  }

  trash(path,folder) {
    const title = folder ? nameOf(path) : titleOf(path)
    const text = folder ? 'The entire folder and all its contents will move to .paperkite-trash in this vault.'
      : 'The file will move to .paperkite-trash in this vault. You can undo this action.'
    formDialog('Move “' + title + '” to trash?', [message(text)],'Move to trash',
      () => this.ws.trash(path), {danger:true})
  }

  problem(note) {
    const ws = this.ws
    if (!note.error || ws.notes.get(note.path) !== note) return
    if (modalOpen()) {
      toast(note.error.message,() => this.problem(note),'Review','error')
      return
    }
    const missing = note.error.code === 'missing'
    const panel = modal('Changes haven’t been saved','conflict')
    const actions = div('modal-footer conflict-actions')
    const copy = () => {
      const name = field('Copy name',copyName(note.path))
      const folders = [['',ws.name + '  /'],...ws.folders.map(path => [path,path])]
      const parent = ws.folders.includes(parentOf(note.path)) ? parentOf(note.path) : ''
      const location = dropdown('Location',folders,parent)
      formDialog('Save a copy',[labelled('Name',name),labelled('Location',location)],'Save copy',
        () => ws.saveCopy(note,name.value,location.value))
    }
    const discard = () => {
      const abandon = async () => {
        if (missing) {
          note.dirty = false
          await ws.drop(note.path)
        } else await ws.reload(note,true)
      }
      formDialog('Discard unsaved changes?',[message(missing ? 'This will close the unsaved note.' :
        'The file on disk will replace the current editor contents.')],
        missing ? 'Discard changes':'Reload from disk',abandon,{danger:true})
    }
    if (!['conflict','missing','locked'].includes(note.error.code)) {
      actions.append(button('Retry',() => {closeModal();ws.save(note,true)},'btn secondary','Retry'))
    }
    actions.append(button('Discard changes',discard,'btn quiet danger',missing?'Discard':'Reload from disk'),
      button('Save a copy',copy,'btn primary','Save a copy'))
    panel.append(div('modal-form',message(nameOf(note.path)+' — '+note.error.message),actions))
    $('.primary',actions).focus()
  }

  // Resolves to 'save', 'discard' or, when the dialog is dismissed, false.
  unsaved(notes) {
    return new Promise(resolve => {
      let answer = false
      const panel = modal('Save your changes?','unsaved',() => resolve(answer))
      const choose = value => () => {answer = value;closeModal()}
      const names = notes.slice(0,5).map(note => '“'+nameOf(note.path)+'”').join(', ')
        + (notes.length > 5 ? ' and '+(notes.length-5)+' more' : '')
      const save = button('Save',choose('save'),'btn primary','Save')
      panel.append(div('modal-form',message(names+(notes.length > 1 ? ' have' : ' has')+' unsaved changes.'),
        div('modal-footer',button('Cancel',closeModal,'btn secondary','Cancel'),
          button('Don’t save',choose('discard'),'btn quiet danger','Don’t save'),save)))
      save.focus()
    })
  }

  // Every menu for a file offers this; a layout has no text to copy.
  copyCommand(path) {
    return isLayout(path) || this.ws.access(path) === 'off' ? []
      : [['clipboard-copy',isNote(path) ? 'Copy whole note' : 'Copy whole file',() => this.ws.copyAll(path)]]
  }

  pickedMenu(target) {
    const ws = this.ws, paths = [...ws.picked]
    menu(target,[
      ['files','Open ' + paths.length + ' files in tabs',() => ws.openAll(paths)],
      ['folder-input','Move ' + paths.length + ' files to folder…',ws.readOnly ? null : () => this.move(paths)],
      null,['x','Clear selection',() => ws.pick([]),'Esc'],
    ],'left')
  }

  fileMenu(target,path,folder) {
    const ws = this.ws
    if (!folder && ws.picked.size > 1 && ws.picked.has(path)) return this.pickedMenu(target)
    const fav = ws.favorites.includes(path)
    // Locked files and read-only vaults keep their names and places.
    const fixed = ws.readOnly || ws.hardLock(path)
    const unless = action => fixed ? null : action
    const options = folder ? [
      ['file-plus','New note',unless(() => this.create(false,path))],
      ['folder-plus','New folder',unless(() => this.create(true,path))],
      ...(path ? [['search','Search in folder',() => this.search('','',path)]] : []),
    ] : [
      [fileIcon(path),isNote(path) ? 'Open note' : 'Open file',() => ws.open(path)],
      ['columns-2','Open in split',() => ws.split(path)],
      ['star',fav?'Remove from favorites':'Add to favorites',() => {ws.favorite(path);ws.ui.topActions()}],
      ...this.copyCommand(path),
      ...(ws.access(path) === 'edit' ? [['copy','Duplicate',async () => this.create(false,parentOf(path),await ws.load(path))]] : []),
      ['folder-input','Move to folder…',unless(() => this.move(path))],
      ['square-check',ws.picked.has(path) ? 'Deselect' : 'Select',() => ws.ui.togglePick(path)],
    ]
    if (!folder && isNote(path) && ws.markdown && ws.writable && path !== ws.current.path) {
      options.push(['merge','Merge into current note…',() => this.mergeNote(path)])
    }
    if (path) options.push(null,
      ['paintbrush','Icon and color…',() => customizeItem(ws,path,folder)],
      ['pencil','Rename',unless(() => this.rename(path,folder))],
      ['clipboard','Copy relative path',() => {ws.native.copy(path);toast('Path copied')}],
      null,['trash-2','Move to trash',unless(() => this.trash(path,folder)),'','danger'])
    else options.push(null,['refresh-cw','Refresh vault',() => ws.refresh(true)])
    const panel = menu(target,options,'left')
    if (fixed) panel.prepend(div('menu-label lock-label',icon('lock',13),span('truncate','Locked · '+fixed)))
  }

  // Resolves true when the person agrees to create the missing note of a single-note launch.
  createPrompt(single) {
    return new Promise(resolve => {
      let answered = false
      const finish = value => {
        if (answered) return
        answered = true
        resolve(value)
      }
      const panel = modal('Create this note?','create-note-dialog',() => finish(false))
      const create = button('Create',() => {
        finish(true)
        closeModal()
      },'btn primary create-note','Create')
      panel.append(div('modal-form',message(single.name + ' doesn’t exist. Are you sure you want to create it?'),
        div('outside-path',icon('folder',15),span('',single.display || single.folder)),
        div('modal-footer',button('Cancel',closeModal,'btn secondary','Cancel'),create)))
      create.focus()
    })
  }

  // Ask before reading a note outside the vault. Resolves {edit, folder}, or null to cancel.
  outsidePrompt(found) {
    return new Promise(resolve => {
      let answered = false
      const finish = value => {
        if (answered) return
        answered = true
        resolve(value)
      }
      const panel = modal('Open a note outside this vault?','outside-dialog',() => finish(null))
      const box = el('input','outside-trust')
      box.type = 'checkbox'
      const trust = el('label','check-row',box,span('','Always allow this folder'))
      trust.dataset.tip = found.folder
      const answer = edit => () => {
        finish({edit,folder:box.checked})
        closeModal()
      }
      const readOnly = button('Open read-only',answer(false),'btn primary open-read-only','Open read-only')
      const editing = button('Open and allow editing',answer(true),'btn secondary open-editing','Open and allow editing')
      const note = found.lock
        ? div('outside-lock',icon('lock',14),span('','Locked · ' + found.lock + '. It can only open read-only.'))
        : message('Read-only keeps the file unchanged. You can allow editing later from the note.')
      if (found.lock) {
        editing.disabled = true
        editing.dataset.tip = 'Locked · ' + found.lock
      }
      const path = div('outside-path',icon('external-link',15),span('',found.outside))
      panel.append(div('modal-form',path,note,trust,
        div('modal-footer',button('Cancel',closeModal,'btn quiet','Cancel'),editing,readOnly)))
      readOnly.focus()
    })
  }

  chooseVault() {
    const path = field('Folder path',this.ws.root)
    path.required = true
    formDialog('Open vault',[
      labelled('Folder path',path),
      message('Enter an existing folder on the computer running Paper Kite. In WSL, use the Linux path.'),
    ],'Open vault',() => {
      if (!path.value.trim()) throw Error('Enter a folder path.')
      return this.ws.switch(null,path.value.trim())
    })
  }

  vaultMenu(target) {
    const ws = this.ws
    const options = [['folder-open','Open vault…',() => ws.switch(),'Ctrl+O'],
      ['refresh-cw','Refresh vault',() => ws.refresh(true),'F5']]
    if (ws.recent.length) options.push(null,
      ...ws.recent.map(({name,path}) => ['vault',name,() => ws.switch(path)]))
    const panel = menu(target,options,'left')
    panel.prepend(div('menu-label truncate',ws.root))
    const choices = Array.from(panel.querySelectorAll('.choice'))
    ws.recent.forEach((item,i) => choices[i+2].dataset.tip = item.path)
  }

  tabMenu(target,p,t) {
    const ws = this.ws
    const otherPane = ws.panes.find(other => other !== p)
    menu(target,[
      ['columns-2','Open in other pane',() => {ws.activate(p);ws.split(t.path)}],
      ...(otherPane ? [[otherPane===ws.panes[0]?'arrow-left':'arrow-right','Move to other pane',
        () => ws.moveTab(p,t,otherPane,otherPane.tabs.length)]] : []),
      ...(isNote(t.path) ? [['code',t.source ? 'Show live preview':'Show Markdown source',
        () => ws.open(t.path,{target:p,source:!t.source})]] : []),
      ...this.copyCommand(t.path),
      ...(this.canRename(t.path) ? [['pencil','Rename',ws.hardLock(t.path) ? null : () => this.rename(t.path,false),
        t === ws.active ? 'F2' : '']] : []),
      null,
      ['x','Close tab',() => ws.closeTab(p,t),'Ctrl+W'],
      ['files','Close other tabs',p.tabs.length>1 ? async () => {
        if (!await ws.flush()) return
        for (const other of [...p.tabs]) if (other !== t && await ws.closeTab(p,other) === false) return
      } : null],
      ...(ws.panes.length>1 ? [['columns-2','Merge panes',() => ws.merge()]] : []),
    ],'left')
  }

  fileCommands(compact=false) {
    const ws = this.ws, doc = ws.current
    if (!ws.view) return []
    const label = (short,full) => compact ? short : full
    const kind = ws.markdown ? 'note' : 'file'
    const commands = [
      ...(ws.writable ? [['check',label('Save','Save '+kind),() => ws.save(doc,true),'Ctrl+S']] : []),
      ['search',label('Find','Find in '+kind),() => openSearchPanel(ws.view),'Ctrl+F'],
      ...this.copyCommand(doc.path),
    ]
    if (ws.markdown) commands.push(
      ['code',ws.active.source ? label('Live preview','Show live preview') :
        label('Markdown source','Show Markdown source'),() => ws.mode(),'Ctrl+Shift+M'],
      this.pageCommand(),
      ...(ws.paged(ws.active) ? [['fullscreen',label('Fit page','Fit page in the pane'),() => ws.fitPage()]] : []),
      ['link-2',label('Backlinks','Show backlinks'),() => ws.ui.showPanel('backlinks')])
    if (ws.markdown && ws.writable) {
      const [symbol,title] = toolbarItems('cleanup')
      commands.push([symbol,label('Trim blank lines',title),() => format(ws.view,'cleanup')],
        ['merge',label('Merge note','Merge note…'),() => this.mergeNote()])
    }
    return commands
  }

  noteMenu(target) {
    const ws = this.ws, doc = ws.current
    const options = ws.single || ws.readOnly ? [] : [['file-plus','New note',() => this.create(false),'Ctrl+N']]
    if (doc) {
      options.push(...this.fileCommands(true))
      if (!ws.prefs.splitButton && ws.panes.length < 2) options.push(['columns-2','Split editor',() => ws.split()])
      if (ws.markdown) options.push(['download','Export note',() => this.exportMenu(target)])
      if (ws.single) options.push(null,['folder-open','Open folder as vault',() => ws.switch(null,ws.single.folder)])
      else if (isOutside(doc.path)) options.push(null,['folder-open','Open its folder as vault',() => ws.switch(null,parentOf(doc.path))])
      else if (!doc.virtual) {
        const unless = action => ws.readOnly || ws.hardLock(doc.path) ? null : action
        options.push(null,
          ['paintbrush','Icon and color',() => customizeItem(ws,doc.path,false)],
          ['pencil','Rename',unless(() => this.rename(doc.path,false)),'F2'])
        if (ws.writable) options.push(['copy','Duplicate',() => this.create(false,parentOf(doc.path),doc)])
        options.push(['folder-input','Move to folder',unless(() => this.move(doc.path))],
          ['trash-2','Move to trash',unless(() => this.trash(doc.path,false)),'','danger'])
      }
    }
    if (ws.markdown && ws.writable) options.push(null,['type',ws.prefs.toolbar ? 'Hide toolbar' : 'Show toolbar',() => {
      ws.setPreferences({toolbar:!ws.prefs.toolbar})
      ws.ui.render()
      ws.remember()
    }])
    options.push(['terminal','Command palette',() => this.palette(),'Ctrl+Shift+P'],
      ['settings','Settings',() => this.settings(),'Ctrl+,'])
    const panel = menu(target,options,'right','note-menu')
    for (const entry of panel.querySelectorAll('[role=menuitem]')) {
      entry.dataset.tip = entry.getAttribute('aria-label')
    }
  }

  addTag() {
    const ws = this.ws
    const input = field('Tag name')
    formDialog('Add a tag',[labelled('Tag',input)],'Add tag',() => {
      const value = input.value.trim().replace(/^#/,'').toLowerCase()
      if (!/^[\p{L}\p{M}\p{N}_-]+(?:\/[\p{L}\p{M}\p{N}_-]+)*$/u.test(value) || /^\p{Nd}+$/u.test(value)) {
        throw Error('Use letters, numbers, underscores, hyphens or a slash.')
      }
      if (ws.outline.tags.includes(value)) throw Error('This note already has that tag.')
      const text = ws.current.text
      const pos = text.trimEnd().length
      const prefix = /(?:^|\n)#[\w\p{L}\p{M}/# -]+$/u.test(text.slice(0,pos)) && !/(^|\n)# /.test(text.slice(text.lastIndexOf('\n',pos-1)+1,pos)) ? ' ' : pos ? '\n\n' : ''
      ws.view.dispatch({changes:{from:pos,insert:prefix+'#'+value},userEvent:'input'})
    })
  }

  settings(profile=false) {
    this.ws.ui.showPanel('settings',profile)
  }

  togglePages() {
    const ws = this.ws
    if (!ws.markdown) return
    const pageView = ws.active.source || !ws.prefs.pageView
    if (ws.active.source) ws.mode()
    ws.setPreferences({pageView})
    ws.ui.preferences({pageView})
    ws.view.focus()
    ws.remember()
  }

  pageCommand() {
    const ws = this.ws
    return ['book-open',ws.prefs.pageView && !ws.active.source ? 'Continuous view' : 'Page view',() => this.togglePages()]
  }

  exports() {
    return [['printer','PDF','pdf'],['code-xml','HTML','html'],['file-text','Markdown','md']].map(
      ([symbol,name,kind]) => [symbol,'Export as '+name,() => exportNote(this.ws,kind)])
  }

  exportMenu(target) {
    const panel = menu(target,this.exports())
    if (this.ws.native.browser) panel.append(div('menu-label','For PDF, choose “Save as PDF” in the print dialog.'))
  }

  commands() {
    const ws = this.ws
    const commands = [
      ['file-plus','New note',() => this.create(false),'Ctrl+N'],
      ['folder-plus','New folder',() => this.create(true),'Ctrl+Shift+N'],
      ['search','Search notes',() => this.search(),'Ctrl+K'],
      ['folder-open','Open vault',() => ws.switch(),'Ctrl+O'],
      ['refresh-cw','Refresh vault',() => ws.refresh(true),'F5'],
    ]
    if (ws.current) {
      const doc = ws.current
      commands.push(['columns-2',ws.panes.length===1?'Split editor':'Merge panes',() =>
        ws.panes.length===1 ? ws.split() : ws.merge(),'Ctrl+\\'],
        ...this.fileCommands(),
        ...(ws.markdown ? this.exports() : []),
        ...(ws.markdown && ws.writable ? [['hash','Add tag',() => this.addTag()]] : []),
        ['star',ws.favorites.includes(doc.path)?'Remove from favorites':'Add to favorites',() => {
          ws.favorite(doc.path);ws.ui.topActions()
        }],
        ['x','Close tab',() => ws.closeTab(ws.pane,ws.active),'Ctrl+W'])
      if (!doc.virtual && !ws.single && !isOutside(doc.path)) commands.push(['paintbrush',ws.markdown ? 'Change note icon and color' : 'Change file icon and color',() => customizeItem(ws,doc.path,false)],
        ['pencil',ws.markdown ? 'Rename note' : 'Rename file',() => this.rename(doc.path,false),'F2'],
        ['folder-input','Move to folder…',() => this.move(doc.path)])
    }
    commands.push(['panel-left-'+(ws.ui.left ? 'close' : 'open'),'Toggle sidebar',() => ws.ui.toggle('left'),'Ctrl+Shift+L'],
      ['panel-right-'+(ws.ui.right ? 'close' : 'open'),'Toggle note sidebar',() => ws.ui.toggle('right'),'Ctrl+Shift+R'],
      ['settings','Settings',() => this.settings(),'Ctrl+,'])
    if (ws.markdown && ws.writable) commands.push(...alignments.map(value =>
      [value === 'justify' ? 'text-align-justify' : 'align-'+value,
        value === 'justify' ? 'Justify text' : 'Align '+value,() => alignText(ws.view,value)]),
      ...blocks.map(([id,symbol,text]) => [symbol,'Insert '+text,()=>format(ws.view,id)]))
    return commands
  }

  palette() { this.quick('command') }
  search(query='',tag='',folder='') { this.quick('search',query,tag,folder) }
  newTab() { this.quick('tab') }

  // A folder limits the search to the files inside it and its subfolders.
  quick(kind,query='',tag='',folder='') {
    const ws = this.ws
    let task = 0, timer
    const command = kind === 'command', tab = kind === 'tab'
    const prompt = command ? 'Type a command…' : tab ? 'Open or create a note…' :
      tag ? 'Search in #' + tag + '…' : folder ? 'Search in ' + nameOf(folder) + '…' : 'Search filenames and contents…'
    const panel = modal('','quick',() => {clearTimeout(timer); task++})
    const input = field(prompt,query,'quick-input')
    const list = div('quick-list')
    panel.append(div('quick-field',icon(command ? 'terminal':'search',20),input,
      button('Close',closeModal,'quiet',shortcut('Esc'))),list,
      div('quick-footer',icon('arrow-up',13),icon('arrow-down',13),'Navigate',
        icon('corner-down-left',14),'Select'))
    const run = action => {closeModal();action()}
    const render = (items, heading) => {
      list.replaceChildren(div('menu-label', heading))
      for (const [symbol,title,action,hint,description] of items) {
        const row = button(title,() => run(action),'choice result',icon(symbol,17),
          div('result-text',div('truncate',title),description && div('result-sub truncate',description)),
          hint && shortcut(hint))
        list.append(row)
      }
      if (!items.length) list.append(div('no-results',command ? 'No matching commands' : 'No matching files'))
      setListNavigation(list,input)
      list.scrollTop = 0
    }
    const refresh = async () => {
      clearTimeout(timer)
      const id = ++task
      const text = input.value.trim()
      if (command) {
        const options = this.commands().filter(([,title]) =>
          text.toLowerCase().split(/\s+/).every(word => title.toLowerCase().includes(word)))
        render(options,'Commands')
        return
      }
      let matches = [], chooseFirst = false
      if (!tag && !text) {
        matches = ws.entries.filter(e => !e.folder && (!folder || e.path.startsWith(folder+'/')))
          .sort((a,b) => b.modified-a.modified).slice(0,30)
      } else {
        // Don't open a stale selection if Enter is pressed while disk search is pending.
        list.replaceChildren(div('menu-label','Searching…'))
        input.onkeydown = event => {
          if (event.key === 'Enter' && !event.isComposing) {
            event.preventDefault()
            chooseFirst = true
          }
        }
        try {
          await new Promise(resolve => timer = setTimeout(resolve,110))
          if (id !== task) return
          await ws.flush()
          if (id !== task) return
          matches = await request('search',{query:text,tag,folder})
        } catch (error) {
          if (id === task) list.replaceChildren(div('no-results',error.message))
          return
        }
      }
      if (id !== task) return
      matches = matches.filter(({path}) => ws.access(path) !== 'off')
      const choices = matches.map(({path,line,snippet}) => [fileIcon(path),titleOf(path),
        () => ws.open(path,{line}),null,snippet || parentOf(path) || ws.name])
      if ((tab || (!choices.length && !tag)) && !isLayout(text)) {
        const create = ['file-plus', text ? 'Create “'+text+'”':'New note',
          () => text ? ws.create(folder || ws.directory,text) : this.create(false)]
        if (!text) choices.unshift(create)
        else choices.push(create)
      }
      render(choices,tag ? '#' + tag : (text ? 'Search results' : 'Recent files') + (folder ? ' in ' + folder : ''))
      if (chooseFirst && matches.length) $('.choice',list)?.click()
    }
    input.oninput = refresh
    input.focus()
    refresh()
  }

  key(event) {
    if (!this.ws.ready || this.ws.busy || event.isComposing || event.defaultPrevented) return
    const ws = this.ws
    const mod = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()
    if (modalOpen()) return
    let action
    const mark = event.shiftKey ? (key==='x' && 'strike') : ({b:'bold',i:'italic',e:'inline',l:'link'})[key]
    if (mod && !event.altKey && mark && event.target.closest('.md-table')) {
      action = () => format(ws.view,mark)
    } else if (mod && !event.altKey && ['z','y'].includes(key) && ws.view &&
        !event.target.closest('input, textarea, select, .md-table')) {
      action = () => format(ws.view, event.shiftKey || key==='y' ? 'redo' : 'undo')
    } else if (!mod) {
      if (key === 'escape' && event.target.matches('.settings-search input') && event.target.value) {
        action = () => ws.ui.settings.clearSearch()
      } else if (key === 'escape' && ws.panel === 'settings' && ws.ui.right &&
          event.target.closest('#inspector, .show-settings, .account')) {
        action = () => ws.ui.closeSettings()
      }
      if (key === 'f2' && ws.current && this.canRename(ws.current.path) &&
        !ws.hardLock(ws.current.path)) action = () => this.rename(ws.current.path,false)
      if (key === 'f5') action = () => ws.refresh(true)
    } else if (event.shiftKey) {
      action = ({
        p:() => this.palette(),n:() => this.create(true),m:() => ws.mode(),
        l:() => ws.ui.toggle('left'), r:() => ws.ui.toggle('right'),
        f:() => this.search(),tab:() => this.cycle(-1),
      })[key]
    } else if (!event.altKey) {
      action = ({
        n:() => this.create(false),t:() => this.newTab(),o:() => ws.switch(),
        // A single note has no vault to search, so these find text in the note.
        k:() => ws.single ? ws.view && openSearchPanel(ws.view) : this.search(),
        p:() => ws.single ? ws.view && openSearchPanel(ws.view) : this.search(),s:() => ws.save(ws.current,true),
        w:() => ws.panel === 'settings' && ws.ui.right && event.target.closest('#inspector, .show-settings, .account')
          ? ws.ui.closeSettings() : ws.closeTab(ws.pane,ws.active),',':() => this.settings(),
        '\\':() => ws.panes.length>1 ? ws.merge() : ws.split(),tab:() => this.cycle(1),
        f:() => ws.view && openSearchPanel(ws.view),
        0:ws.view && ws.zoomOf(ws.active) !== 100 && (() => ws.zoom(ws.active,100)),
      })[key]
      if (/^[1-9]$/.test(key) && ws.pane.tabs[+key-1]) {
        action = () => ws.open(ws.pane.tabs[+key-1].path,{focus:true})
      }
    }
    if (!action && event.altKey && ['arrowleft','arrowright'].includes(key)) action = () => ws.navigate(key === 'arrowleft')
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    action()
  }

  cycle(direction) {
    const {tabs,active} = this.ws.pane
    if (tabs.length) this.ws.open(tabs[(tabs.indexOf(active)+direction+tabs.length)%tabs.length].path,{focus:true})
  }
}

