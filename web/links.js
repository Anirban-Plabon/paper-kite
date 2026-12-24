import {request} from './bridge.js'
import {relativeURL} from './markdown.js'
import {fileIcon} from './file-types.js'
import {button,div,el,field,formDialog,icon,isOutside,nameOf,parentOf,setListNavigation,titleOf} from './ui.js'

// Best matches first: the start of a title, then the start of a word, then anywhere in the path.
export function rankNotes(notes, query, limit=40) {
  const text = query.trim().toLowerCase(), words = text.split(/\s+/)
  const score = ({path}) => {
    const title = path.split('/').pop().toLowerCase()
    if (title.startsWith(text)) return 0
    const at = title.indexOf(text)
    return at < 0 ? 3 : /[\s_-]/.test(title[at-1]) ? 1 : 2
  }
  return notes.filter(({path}) => words.every(word => path.toLowerCase().includes(word)))
    .map(note => ({note,rank:score(note)}))
    .sort((a,b) => a.rank-b.rank || (b.note.modified || 0)-(a.note.modified || 0))
    .slice(0,limit).map(({note}) => note)
}

// A relative URL from one note to another. Only the server knows how to cross the vault's edge.
export async function linkURL(doc, target) {
  const note = doc.path()
  if (!isOutside(note) && !isOutside(target)) return relativeURL(note,target)
  const {url} = await request('link_path',{note,target:isOutside(target) ? target : doc.root()+'/'+target})
  return url
}

export const linkLabel = path => titleOf(path).replace(/[\[\]]/g,'\\$&')

const isPath = text => /^(?:~?\/|~$|\.\.?(?:\/|$)|[A-Za-z]:[\\/])/.test(text)

// Pick a note by name, walk through folders, or enter any address. place(text,url) inserts it.
export function linkDialog(doc, {text:selected='',start='',place}) {
  const note = doc.path()
  const folder = (isOutside(note) ? parentOf(note) : [doc.root(),parentOf(note)].filter(Boolean).join('/'))+'/'
  const notes = doc.notes()
  const query = field('Find a note, or type a path or web address',start || (notes.length ? '' : folder))
  const text = field('Text to show',selected)
  const heading = div('menu-label truncate')
  const list = div('link-list')
  let items = [], index = 0, chosen = null, task = 0, ready

  const row = item => {
    const node = button(item.title,() => {
      chosen = item
      form.requestSubmit()
    },'choice result',icon(item.icon,16),div('result-text',div('truncate',item.title),
      item.detail && div('result-sub truncate',item.detail)))
    if (item.tip) node.dataset.tip = item.tip
    return node
  }
  const show = (title,next,first=0) => {
    items = next
    heading.textContent = title
    list.replaceChildren(...items.map(row))
    if (!items.length) list.append(div('no-results','No matching notes'))
    index = Math.min(first,Math.max(0,items.length-1))
    setListNavigation(list,query,i => index = i,index)
    const move = query.onkeydown
    query.onkeydown = event => {
      // Enter goes through the form, which waits for a folder that is still loading.
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault()
        form.requestSubmit()
      } else move(event)
    }
  }
  const enter = path => {
    query.value = path.replace(/\/$/,'')+'/'
    query.focus()
    ready = refresh()
    return false
  }
  const refresh = async () => {
    const id = ++task
    const typed = query.value.trim()
    const hash = typed.indexOf('#')
    const search = hash < 0 ? typed : typed.slice(0,hash)
    const anchor = hash < 0 ? '' : '#'+encodeURIComponent(typed.slice(hash+1))
    const link = path => async () => place(text.value || linkLabel(path),await linkURL(doc,path)+anchor)
    const raw = {icon:'link',title:'Link to “'+typed+'”',detail:'Use this address as typed',
      run:() => place(text.value || typed,typed.replace(/ /g,'%20'))}
    if (/^(?:https?:\/\/|mailto:|www\.)/i.test(typed)) {
      const url = /^www\./i.test(typed) ? 'https://'+typed : typed
      return show('Web address',[{icon:'globe',title:url,run:() => place(text.value || typed,url.replace(/ /g,'%20'))}])
    }
    if (isPath(search)) {
      let found
      try { found = await request('list_folder',{note,path:search}) } catch (error) {
        if (id === task) show(error.message,[raw])
        return
      }
      if (id !== task) return
      const up = found.parent ? [{icon:'arrow-up',title:'..',detail:'Up to '+(nameOf(found.parent) || '/'),run:() => enter(found.parent)}] : []
      return show(found.display,[...up,...found.entries.filter(entry => entry.folder || doc.allows(entry.path)).map(entry => entry.folder
        ? {icon:'folder',title:entry.name,run:() => enter(entry.path)}
        : {icon:fileIcon(entry.path),title:entry.name,tip:entry.path,run:link(entry.path)})],up.length)
    }
    const matches = rankNotes(notes,search).map(({path}) => ({icon:isOutside(path) ? 'external-link' : fileIcon(path),
      title:titleOf(path),detail:parentOf(path) || doc.root().split(/[\\/]/).pop(),tip:path,run:link(path)}))
    show(typed ? 'Matching notes' : 'Recent notes',typed ? [...matches,raw] : matches)
  }

  const panel = formDialog('Insert link',[
    el('label','form-label','Link to',query),div('link-results',heading,list),
    el('label','form-label','Text',text),
  ],'Insert link',async () => {
    const picked = chosen
    chosen = null
    if (!picked) await ready
    const item = picked || items[index]
    if (!item) throw Error('Choose a note, or enter a web address or path.')
    return item.run()
  },{classes:'link-dialog'})
  const form = panel.querySelector('form')
  panel.querySelector('.modal-footer').prepend(button('Browse folders',() => enter(folder),'btn quiet browse-folders',
    icon('folder-open',15),'Browse folders'))
  text.placeholder = 'Same as the note’s name'
  query.oninput = () => { ready = refresh() }
  query.setSelectionRange(query.value.length,query.value.length)
  ready = refresh()
  return panel
}
