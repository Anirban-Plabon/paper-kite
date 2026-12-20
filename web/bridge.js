let vault
let sequence = 0
const pending = new Map()

function connectBrowser() {
  const key = 'paperkite-session'
  let token = location.hash.slice(1)
  try {
    if (token) {
      sessionStorage.setItem(key,token)
      history.replaceState(null,'',location.pathname)
    } else token = sessionStorage.getItem(key)
  } catch { /* Storage is optional if the launch link includes a token. */ }
  if (!token) throw Error('Open the full Paper Kite link printed in your terminal.')
  let root
  async function invoke(action,args) {
    if (action === 'open_url') {
      const url = new URL(args.url)
      if (['http:','https:'].includes(url.protocol) && window.confirm('Open this link?\n\n'+url.href)) {
        window.open(url.href,'_blank','noopener,noreferrer')
      }
      return
    }
    const body = JSON.stringify({action,args,root})
    let response
    try {
      response = await fetch('/api',{
        method:'POST', body, headers:{'Content-Type':'application/json','X-Paper-Kite':token},
        referrerPolicy:'same-origin', credentials:'omit', mode:'same-origin',
        keepalive:document.hidden && body.length<12000,
      })
    } catch {
      throw Error('Cannot reach Paper Kite. Keep the terminal running while you edit.')
    }
    if (response.status === 403) throw Error('Open the current Paper Kite link from your terminal.')
    if (response.status === 413) throw Error('This note or image is too large to save.')
    if (!response.ok) throw Error('The local editor could not complete this action.')
    const value = await response.json()
    if (!value.ok) throw Object.assign(Error(value.message),{code:value.code})
    if (action === 'start' || action === 'switch') root = value.data.root
    return value.data
  }
  return {
    browser:true, invoke,
    title: title => {document.title = title ? title + ' · Paper Kite' : 'Paper Kite'},
    activated:{connect: fn => window.addEventListener('focus',fn)},
    copy: text => navigator.clipboard.writeText(text),
    loaded:() => {},
    finish:() => window.close(),
  }
}

export function connect() {
  return new Promise((resolve, reject) => {
    if (location.protocol === 'http:') {
      vault = connectBrowser()
      resolve(vault)
      return
    }
    if (!window.qt || !window.QWebChannel) {
      reject(Error('Open Paper Kite from the terminal with paperkite.'))
      return
    }
    new window.QWebChannel(window.qt.webChannelTransport, channel => {
      vault = channel.objects.vault
      vault.result.connect((id, raw) => {
        const request = pending.get(id)
        if (!request) return
        pending.delete(id)
        const response = JSON.parse(raw)
        if (response.ok) request.resolve(response.data)
        else request.reject(Object.assign(Error(response.message), {code: response.code}))
      })
      resolve(vault)
    })
  })
}

export function request(action, args = {}) {
  if (vault.browser) return vault.invoke(action,args)
  return new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, {resolve, reject})
    vault.request(id, action, JSON.stringify(args))
  })
}

export const copy = text => vault.copy(text)
export const inBrowser = () => !!vault?.browser

