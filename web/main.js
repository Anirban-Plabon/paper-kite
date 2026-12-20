import './compat.js'
import {connect,request} from './bridge.js'
import {Workspace} from './workspace.js'
import {Shell} from './shell.js'
import {Actions} from './actions.js'
import {$,showError,div} from './ui.js'

window.addEventListener('unhandledrejection', event => {
  console.error(event.reason?.stack || event.reason)
  showError(event.reason)
})

async function start() {
  const native = await connect()
  const workspace = new Workspace(native)
  workspace.ui = new Shell(workspace)
  workspace.actions = new Actions(workspace)
  window.paperKiteClose = () => workspace.finish()
  // Measure the toolbar, editor and tables with the same faces used for painting.
  const [vault] = await Promise.all([request('start'),
    document.fonts.load('16px Inter').catch(() => {}),
    document.fonts.load('italic 16px Inter').catch(() => {})])
  $('#workspace').hidden = false
  await workspace.init(vault)
  $('#starting').remove()
  workspace.ui.revealTab()
  native.activated.connect(() => workspace.refresh().catch(showError))
  if (native.browser) {
    document.addEventListener('visibilitychange',() => {
      if (!document.hidden || !workspace.ready || workspace.busy) return
      workspace.flush().catch(showError)
      workspace.remember(true).catch(showError)
    })
    window.addEventListener('beforeunload',event => {
      if (![...workspace.notes.values()].some(note => note.dirty || note.saving)) return
      event.preventDefault()
      event.returnValue = ''
    })
  }
  native.loaded()
}

start().catch(error => {
  console.error(error.stack || error)
  $('#workspace').hidden = true
  $('#starting').replaceChildren(div('startup-error','Could not open this vault.',div('',error.message)))
})

