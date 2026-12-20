// Qt 5.15.2 ships Chromium 83. Limit these shims to the embedded editor document.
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

