import icons from 'kite-icons'
import {clamp} from './table-model.js'

export const $ = (selector, root = document) => root.querySelector(selector)
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector))
export const nameOf = path => path.split('/').pop()
export const titleOf = path => nameOf(path).replace(/\.(md|markdown|mdown)$/i, '')
export const parentOf = path => path.split('/').slice(0, -1).join('/')
// Vault names are relative. An absolute name is a file outside the vault.
export const isOutside = path => /^(?:\/|[A-Za-z]:\/)/.test(path || '')
export const isMac = /Mac/.test(navigator.platform)
export const keys = binding => isMac ? binding.replace(/Ctrl/g, '⌘').replace(/Alt/g, '⌥') : binding

export function el(tag, className = '', ...content) {
  const node = document.createElement(tag)
  if (className) node.className = className
  node.append(...content.filter(c => c !== null && c !== undefined && c !== false))
  return node
}
export const div = (classes, ...items) => el('div', classes, ...items)
export const span = (classes, ...items) => el('span', classes, ...items)

export function icon(name, size = 17) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', size)
  svg.setAttribute('height', size)
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('class', 'icon i-' + name)
  // Only trusted compile-time Lucide paths are inserted as markup.
  svg.innerHTML = icons[name] || icons.circle
  return svg
}

export function button(label, action, classes = '', ...items) {
  const node = el('button', classes, ...items)
  node.type = 'button'
  node.setAttribute('aria-label', label)
  if (action) node.onclick = event => action(event, node)
  return node
}

export function iconButton(name, label, action, classes = '', size = 17) {
  const node = button(label, action, 'icon-button ' + classes, icon(name, size))
  node.dataset.tip = label
  return node
}

export function field(placeholder, value = '', className = 'field') {
  const node = el('input', className)
  node.placeholder = placeholder
  node.setAttribute('aria-label', placeholder)
  node.value = value
  node.spellcheck = false
  node.autocomplete = 'off'
  return node
}

export function rowButton(name, label, action, trailing, classes = '') {
  return button(label, action, 'row-button ' + classes,
    name && icon(name), span('label truncate', label), trailing)
}

export const separator = () => div('separator')
export const shortcut = text => el('kbd', '', keys(text))
export const divider = () => div('menu-divider')

let timer, hovered
export function hideTip() {
  clearTimeout(timer)
  hovered = null
  $('#tooltip').hidden = true
}

document.addEventListener('mouseover', event => {
  const owner = event.target.closest('[data-tip]')
  if (owner && owner === hovered) return
  hideTip()
  if (!owner || event.buttons) return
  hovered = owner
  timer = setTimeout(() => {
    if (!owner.isConnected) return
    const tip = $('#tooltip')
    tip.textContent = owner.dataset.tip
    tip.hidden = false
    const rect = owner.getBoundingClientRect()
    const x = clamp((rect.left + rect.right - tip.offsetWidth) / 2, 7, innerWidth - tip.offsetWidth - 7)
    const y = rect.bottom + 8 + tip.offsetHeight < innerHeight ? rect.bottom + 8 : rect.top - tip.offsetHeight - 8
    tip.style.left = x + 'px'
    tip.style.top = y + 'px'
  }, 520)
})
document.addEventListener('mouseout', e => {
  if (hovered && !hovered.contains(e.relatedTarget)) hideTip()
})
for (const type of ['keydown','mousedown','scroll','wheel']) document.addEventListener(type, hideTip, true)

let floating = null
let dialog = null
export const modalOpen = () => !!dialog
export const popupOpen = () => !!floating
export function closePopup() {
  if (!floating) return
  const old = floating
  floating = null
  old.observer.disconnect()
  old.panel.remove()
  old.target.removeAttribute?.('aria-expanded')
  old.onClose?.()
  hideTip()
}

export function position(panel, target, align = 'left') {
  const r = target.getBoundingClientRect ? target.getBoundingClientRect() : target
  const bar = target.closest?.('#workspace-actions')?.closest('#topbar')
  const gap = bar ? 8 : 5, edge = 8
  const start = (bar ? bar.getBoundingClientRect().bottom : r.bottom) + gap
  const above = r.top - gap - edge, below = innerHeight - start - edge
  // The menu may be taller than either side of its anchor. Scroll on the
  // roomier side instead of clamping the menu on top of the button.
  const up = !bar && below < panel.scrollHeight + 2 && above > below
  panel.style.setProperty('--popup-room', Math.max(0,up ? above : below) + 'px')
  const width = panel.offsetWidth
  panel.style.left = clamp(align === 'right' ? r.right-width : r.left, edge, innerWidth-width-edge) + 'px'
  panel.style.top = (up ? r.top - gap - panel.offsetHeight : start) + 'px'
}

export function popup(panel, target, align, onClose) {
  closePopup()
  hideTip()
  panel.classList.add('popup')
  $('#layers').append(panel)
  const observer = new ResizeObserver(() => {
    if (floating?.panel !== panel) return
    if (target.nodeType && !target.isConnected) return closePopup()
    if (panel.classList.contains('dropdown-list')) panel.style.width = target.getBoundingClientRect().width+'px'
    position(panel,target,align)
  })
  floating = {panel, target, onClose, observer, origin:target.getBoundingClientRect?.()}
  target.setAttribute?.('aria-expanded','true')
  position(panel, target, align)
  observer.observe(panel)
  if (target.nodeType) observer.observe(target)
  return panel
}

// Use the same anchored list in the inspector and in dialogs. Platform
// select menus in embedded web views can open at a different display scale.
let listId = 0
export function dropdown(name, choices, value, onChange, classes = 'field') {
  const caption = span('truncate')
  const trigger = button(name,open,'dropdown ' + classes,caption,icon('chevron-down',15))
  trigger.setAttribute('role','combobox')
  trigger.setAttribute('aria-haspopup','listbox')
  trigger.setAttribute('aria-expanded','false')
  trigger.setValue = key => {
    const item = choices.find(([id]) => String(id) === String(key)) || choices[0]
    trigger.value = item[0]
    caption.textContent = item[1]
    caption.style.fontFamily = item[2] || ''
  }
  trigger.setValue(value)
  trigger.onkeydown = event => {
    if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      event.preventDefault()
      open()
    }
  }
  function open() {
    if (floating?.target === trigger) return closePopup()
    const list = div('dropdown-list')
    list.tabIndex = -1
    list.id = 'options-' + ++listId
    list.style.width = trigger.getBoundingClientRect().width + 'px'
    list.setAttribute('role','listbox')
    list.setAttribute('aria-label',name)
    trigger.setAttribute('aria-controls',list.id)
    const current = choices.findIndex(([key]) => String(key) === String(trigger.value))
    choices.forEach(([key,label,font],index) => {
      const option = button(label,() => {
        trigger.setValue(key)
        closePopup()
        onChange?.(key)
      },'choice dropdown-option',span('truncate',label),index === current && icon('check',15))
      option.id = list.id+'-'+index
      option.dataset.value = key
      option.dataset.tip = label
      if (font) option.style.fontFamily = font
      option.setAttribute('role','option')
      option.setAttribute('aria-selected', String(index === current))
      option.tabIndex = -1
      list.append(option)
    })
    popup(list,trigger,'left',() => {
      trigger.removeAttribute('aria-controls')
      trigger.setAttribute('aria-expanded','false')
      if (trigger.isConnected) trigger.focus({preventScroll:true})
    })
    setListNavigation(list,list,index => list.setAttribute('aria-activedescendant',list.id+'-'+index),current)
    list.focus({preventScroll:true})
  }
  return trigger
}

export function setListNavigation(list, node, callback, start = 0) {
  let selected = start
  const entries = $$('.choice:not(:disabled)', list)
  const highlight = index => {
    if (!entries.length) return
    entries[selected]?.classList.remove('highlight')
    selected = (index + entries.length) % entries.length
    entries[selected].classList.add('highlight')
    entries[selected].scrollIntoView({block:'nearest'})
    callback?.(selected)
  }
  highlight(start)
  entries.forEach((entry, i) => {
    entry.onmousemove = () => {
      if (selected !== i) highlight(i)
    }
  })
  let search = '', lastKey = 0
  node.onkeydown = event => {
    if (event.isComposing) return
    if (event.key === 'ArrowUp') highlight(selected - 1)
    else if (event.key === 'ArrowDown') highlight(selected + 1)
    else if (node === list && event.key === 'Home') highlight(0)
    else if (node === list && event.key === 'End') highlight(entries.length-1)
    else if (node === list && (event.key === ' ' || event.key === 'Enter')) entries[selected]?.click()
    else if (node === list && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (Date.now()-lastKey > 750) search = ''
      lastKey = Date.now()
      search += event.key.toLowerCase()
      const found = entries.findIndex(item => item.getAttribute('aria-label').toLowerCase().startsWith(search))
      if (found >= 0) highlight(found)
    }
    else if (event.key === 'Enter') entries[selected]?.click()
    else return
    event.preventDefault()
    event.stopPropagation()
  }
}

export function menu(target, options, align = 'right', className = '', start = 0) {
  const panel = div(('menu ' + className).trim())
  panel.tabIndex = -1
  panel.setAttribute('role', 'menu')
  for (const option of options) {
    if (!option) {panel.append(divider()); continue}
    const [name, label, action, hint, style] = option
    const entry = rowButton(name, label, () => {
      closePopup()
      action?.()
    }, hint ? shortcut(hint) : null, 'choice ' + (style || ''))
    entry.disabled = !action
    entry.setAttribute('role', 'menuitem')
    panel.append(entry)
  }
  popup(panel, target, align)
  setListNavigation(panel, panel, null, start)
  panel.focus({preventScroll:true})
  return panel
}

document.addEventListener('mousedown', e => {
  document.body.classList.remove('keyboard')
  if (floating && !floating.panel.contains(e.target) &&
      !e.target.closest('.dropdown[aria-expanded=true]')) closePopup()
}, true)
window.addEventListener('resize', closePopup)
document.addEventListener('scroll', event => {
  const anchor = floating?.target
  if (!anchor?.nodeType || !event.target.contains?.(anchor)) return
  // Scroll events may be delivered after the click that opened the menu.
  // Close only when the anchor has actually moved since it opened.
  const rect = anchor.getBoundingClientRect()
  if (rect.top !== floating.origin.top || rect.left !== floating.origin.left) closePopup()
},true)
document.addEventListener('keydown', e => {
  if (e.key === 'Tab') document.body.classList.add('keyboard')
  if (e.key === 'Tab' && floating) closePopup()
  if (e.key === 'Escape' && (floating || dialog)) {
    e.preventDefault()
    e.stopPropagation()
    if (floating) closePopup()
    else closeModal()
  } else if (e.key === 'Tab' && dialog && !floating) {
    const focusable = $$('button:not(:disabled),input:not(:disabled),select,textarea,[tabindex="0"]', dialog.panel)
      .filter(node => node.offsetHeight > 0)
    if (!focusable.length) return
    const at = focusable.indexOf(document.activeElement)
    if (at < 0 || (at === 0 && e.shiftKey) || (at === focusable.length - 1 && !e.shiftKey)) {
      e.preventDefault()
      focusable[e.shiftKey ? focusable.length - 1 : 0].focus()
    }
  }
}, true)

export function closeModal() {
  if (!dialog) return
  closePopup()
  const old = dialog
  dialog = null
  old.cover.remove()
  if (old.previous?.isConnected && document.activeElement === document.body) old.previous.focus({preventScroll:true})
  old.onClose?.()
}

export function modal(title, classes = '', onClose) {
  closePopup()
  closeModal()
  const previous = document.activeElement
  const panel = div('modal ' + classes)
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-modal', 'true')
  panel.setAttribute('aria-label', title || 'Quick actions')
  const cover = div('modal-cover', panel)
  dialog = {cover, panel, previous, onClose}
  if (title) panel.append(div('modal-heading', el('h2', '', title),
    iconButton('x', 'Close dialog', closeModal)))
  cover.onmousedown = event => { if (event.target === cover) closeModal() }
  $('#layers').append(cover)
  hideTip()
  return panel
}

export function formDialog(title, content, submit, run, {danger, classes, cancel} = {}) {
  const panel = modal(title, classes, cancel)
  const error = div('form-error')
  const confirm = button(submit, null, danger ? 'btn destructive' : 'btn primary', submit)
  confirm.type = 'submit'
  const controls = div('modal-footer',
    button('Cancel', closeModal, 'btn secondary', 'Cancel'), confirm)
  const form = el('form', 'modal-form', ...content, error, controls)
  panel.append(form)
  form.onsubmit = async event => {
    event.preventDefault()
    if (confirm.disabled) return
    confirm.disabled = true
    try {
      const value = await run()
      if (panel.isConnected && value !== false) closeModal()
    } catch (failure) {
      // Another dialog may have taken this one's place.
      if (!panel.isConnected) throw failure
      error.textContent = failure.message
    } finally {
      confirm.disabled = false
    }
  }
  const first = $('input,textarea,select,.dropdown', form)
  if (first) { first.focus(); first.select?.() }
  else (danger ? $('button', controls) : confirm).focus()
  return panel
}

let toastTimer
export function toast(message, action, label = 'Undo', type = 'info') {
  clearTimeout(toastTimer)
  const parent = $('#announcer')
  const notice = div('toast ' + type, icon(type === 'error' ? 'circle-alert' : 'circle-check'),
    span('', message))
  if (action) notice.append(button(label, () => {notice.remove(); action()}, 'toast-action', label))
  notice.append(iconButton('x', 'Dismiss', () => notice.remove(), '', 14))
  parent.replaceChildren(notice)
  toastTimer = setTimeout(() => notice.remove(), action || type === 'error' ? 8000 : 3500)
}
export const showError = error => toast(error.message || String(error), null, '', 'error')

export function drag(event, cursor, move, finish = () => {}) {
  event.preventDefault()
  event.stopPropagation()
  document.body.classList.add('dragging')
  document.body.style.cursor = cursor
  const pointer = event.type === 'pointerdown'
  const motion = pointer ? 'pointermove' : 'mousemove'
  const end = pointer ? 'pointerup' : 'mouseup'
  const update = e => {
    if (!pointer || e.pointerId === event.pointerId) move(e)
  }
  const up = e => {
    if (pointer && e.type !== 'blur' && e.pointerId !== event.pointerId) return
    document.removeEventListener(motion, update, true)
    document.removeEventListener(end, up, true)
    if (pointer) document.removeEventListener('pointercancel', up, true)
    window.removeEventListener('blur', up)
    document.body.classList.remove('dragging')
    document.body.style.cursor = ''
    finish(e)
  }
  document.addEventListener(motion, update, true)
  document.addEventListener(end, up, true)
  if (pointer) document.addEventListener('pointercancel', up, true)
  window.addEventListener('blur', up)
}

