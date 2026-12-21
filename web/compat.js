// Qt 5.15.2 ships Chromium 83. Limit these shims to the embedded editor document.

// Chromium 83 ignores gap in flex boxes (it came in Chromium 84). Mark the page so the
// stylesheets can space those rows with margins instead.
{
  const probe = document.createElement('div')
  probe.style.cssText = 'display:flex;flex-direction:column;row-gap:1px;position:absolute;visibility:hidden'
  probe.append(document.createElement('div'), document.createElement('div'))
  document.documentElement.append(probe)
  if (probe.scrollHeight !== 1) document.documentElement.classList.add('no-flex-gap')
  probe.remove()
}
if (!Element.prototype.replaceChildren) Element.prototype.replaceChildren = function(...nodes) {
  this.textContent = ''
  this.append(...nodes)
}
for (const prototype of [Array.prototype, String.prototype, Uint8Array.prototype]) {
  if (!prototype.at) Object.defineProperty(prototype, 'at', {
    value(index) { return this[index < 0 ? this.length + index : index] }, configurable:true,
  })
}
if (!Object.hasOwn) Object.hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
if (!String.prototype.replaceAll) String.prototype.replaceAll = function(value, replacement) {
  if (value instanceof RegExp) return this.replace(value, replacement)
  return this.replace(new RegExp(String(value).replace(/[.*+?^${}/()|[\]\\]/g,'\\$&'), 'g'), replacement)
}
if (!window.structuredClone) window.structuredClone = function clone(value, seen = new Map()) {
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return seen.get(value)
  const result = Array.isArray(value) ? [] : {}
  seen.set(value, result)
  for (const [key, item] of Object.entries(value)) {
    if (key !== '__proto__') result[key] = clone(item, seen)
  }
  return result
}

