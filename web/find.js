import {EditorSelection} from '@codemirror/state'
import {EditorView, runScopeHandlers} from '@codemirror/view'
import {SearchQuery, closeSearchPanel, findNext, findPrevious, getSearchQuery, replaceAll, replaceNext,
  selectMatches, setSearchQuery} from '@codemirror/search'
import {button, div, el, icon, iconButton, keys, span} from './ui.js'

// Counting stops here so a short query in a long file stays responsive.
const LIMIT = 999
// The replace row stays open or closed for the rest of the session.
let replaceOpen = false

// A compact floating find box in place of CodeMirror's form-style search panel.
// It drives the standard search state, so Ctrl+F, F3, highlights and Escape keep working.
export function findPanel(view) {
  return new FindPanel(view)
}

class FindPanel {
  constructor(view) {
    this.view = view
    this.query = getSearchQuery(view.state)
    this.frame = 0
    const writable = !view.state.readOnly

    this.searchField = this.input('Find','search')
    this.searchField.setAttribute('main-field','true')
    this.replaceField = this.input('Replace','replace')

    this.caseToggle = this.option('case-sensitive','Match case','Alt+C','caseSensitive')
    this.wordToggle = this.option('whole-word','Match whole word','Alt+W','wholeWord')
    this.regexToggle = this.option('regex','Use regular expression','Alt+R','regexp')

    this.count = span('find-count')
    this.count.setAttribute('aria-live','off')
    const previous = this.action('arrow-up','Previous match','Shift+Enter',() => findPrevious(view))
    const next = this.action('arrow-down','Next match','Enter',() => findNext(view))
    const all = this.action('text-cursor','Select all matches','Alt+Enter',() => {
      selectMatches(view)
      view.focus()
    })
    const close = this.action('x','Close','Escape',() => closeSearchPanel(view))

    this.expand = button('Toggle replace',() => this.showReplace(!replaceOpen,true),'icon-button find-expand',
      icon('chevron-right',14))
    this.expand.dataset.tip = 'Toggle replace'
    this.expand.hidden = !writable

    const box = div('find-field',icon('search',16),this.searchField,
      div('find-options',this.caseToggle,this.wordToggle,this.regexToggle))
    const replaceBox = div('find-field find-replace-field',this.replaceField)
    this.replaceRow = div('find-row find-replace',replaceBox,
      this.action('replace','Replace','Enter',() => replaceNext(view)),
      this.action('replace-all','Replace all','Ctrl+Alt+Enter',() => replaceAll(view)))

    this.dom = div('cm-search find-box',this.expand,
      div('find-rows',div('find-row',box,this.count,previous,next,all,close),writable && this.replaceRow))
    this.dom.setAttribute('role','search')
    this.dom.setAttribute('aria-label','Find in file')
    this.dom.addEventListener('keydown',event => this.keydown(event))
    this.dom.addEventListener('mousedown',event => {
      // Clicking the card's background keeps the caret in the text field.
      if (event.target === this.dom || event.target.classList.contains('find-rows')) event.preventDefault()
    })

    this.setQuery(this.query)
    this.showReplace(writable && (replaceOpen || !!this.query.replace),false)
  }

  input(placeholder,name) {
    const node = el('input','find-input')
    node.name = name
    node.placeholder = placeholder
    node.setAttribute('aria-label',placeholder)
    node.spellcheck = false
    node.autocomplete = 'off'
    node.addEventListener('input',() => this.commit(name === 'search'))
    return node
  }

  option(symbol,label,binding,key) {
    const node = iconButton(symbol,label,() => {
      node.setAttribute('aria-pressed',String(node.getAttribute('aria-pressed') !== 'true'))
      this.commit(true)
      this.searchField.focus()
    },'find-option',15)
    node.dataset.key = key
    node.dataset.tip = keys(label+'  '+binding)
    node.setAttribute('aria-pressed','false')
    node.tabIndex = -1
    return node
  }

  action(symbol,label,binding,run) {
    const node = iconButton(symbol,label,run,'find-action',15)
    node.dataset.tip = keys(label+'  '+binding)
    return node
  }

  pressed(node) { return node.getAttribute('aria-pressed') === 'true' }

  showReplace(open,focus) {
    if (!this.view.state.readOnly) replaceOpen = open
    this.replaceRow.hidden = !open
    this.expand.setAttribute('aria-expanded',String(open))
    this.dom.classList.toggle('replacing',open)
    if (focus) (open ? this.replaceField : this.searchField).focus()
  }

  commit(jump) {
    const query = new SearchQuery({
      search:this.searchField.value,
      replace:this.replaceField.value,
      caseSensitive:this.pressed(this.caseToggle),
      wholeWord:this.pressed(this.wordToggle),
      regexp:this.pressed(this.regexToggle),
    })
    if (query.eq(this.query)) return
    this.query = query
    const effects = [setSearchQuery.of(query)]
    const spec = {effects}
    // While typing, select the first match from the caret onward, as browsers do.
    if (jump && query.valid) {
      const match = this.first(query)
      if (match) {
        spec.selection = EditorSelection.single(match.from,match.to)
        effects.push(EditorView.scrollIntoView(match.from,{y:'center'}))
      }
    }
    this.view.dispatch(spec)
  }

  first(query) {
    const {state} = this.view
    const origin = state.selection.main.from
    const after = query.getCursor(state,origin).next()
    if (!after.done) return after.value
    const before = query.getCursor(state,0,origin).next()
    return before.done ? null : before.value
  }

  keydown(event) {
    const view = this.view
    if (runScopeHandlers(view,event,'search-panel')) {
      event.preventDefault()
      return
    }
    // Use the physical key: on macOS, Option+C types a character instead of "c".
    const toggle = {KeyC:this.caseToggle,KeyW:this.wordToggle,KeyR:this.regexToggle}[event.code]
    if (toggle && event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault()
      toggle.click()
      return
    }
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (event.target === this.replaceField) {
      ;((event.ctrlKey || event.metaKey) && event.altKey ? replaceAll : replaceNext)(view)
    } else if (event.altKey) {
      selectMatches(view)
      view.focus()
    } else (event.shiftKey ? findPrevious : findNext)(view)
  }

  setQuery(query) {
    this.query = query
    if (this.searchField.value !== query.search) this.searchField.value = query.search
    if (this.replaceField.value !== query.replace) this.replaceField.value = query.replace
    this.caseToggle.setAttribute('aria-pressed',String(query.caseSensitive))
    this.wordToggle.setAttribute('aria-pressed',String(query.wholeWord))
    this.regexToggle.setAttribute('aria-pressed',String(query.regexp))
    this.schedule()
  }

  update(update) {
    let changed = false
    for (const tr of update.transactions) for (const effect of tr.effects) {
      if (effect.is(setSearchQuery) && !effect.value.eq(this.query)) {
        this.setQuery(effect.value)
        changed = true
      }
    }
    if (!changed && (update.docChanged || update.selectionSet)) this.schedule()
  }

  // Count after the update settles; a burst of edits or caret moves recounts once.
  schedule() {
    cancelAnimationFrame(this.frame)
    this.frame = requestAnimationFrame(() => this.recount())
  }

  recount() {
    const {state} = this.view
    const query = this.query
    let text = '', status = ''
    if (query.search && !query.valid) {
      text = 'Invalid pattern'
      status = 'invalid'
    } else if (query.search) {
      const {from,to} = state.selection.main
      const cursor = query.getCursor(state)
      let total = 0, current = 0
      for (let step = cursor.next(); !step.done && total < LIMIT; step = cursor.next()) {
        total++
        if (step.value.from === from && step.value.to === to) current = total
      }
      const more = total >= LIMIT && !cursor.next().done
      const shown = more ? LIMIT+'+' : String(total)
      if (!total) {
        text = 'No results'
        status = 'empty'
      } else text = current ? current+' of '+shown : shown+(total === 1 && !more ? ' match' : ' matches')
    }
    this.count.textContent = text
    this.dom.dataset.status = status
  }

  mount() {
    this.searchField.select()
  }

  destroy() {
    cancelAnimationFrame(this.frame)
  }

  get top() { return true }
}
