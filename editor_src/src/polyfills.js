// Functions missing from QtWebEngine 5.15.2 (Chrome 83). esbuild lowers syntax but does not add
// missing built-ins, so they are defined here before any library code runs.
/* eslint-disable no-extend-native */
function define(obj, name, fn) {
  if (!(name in obj)) Object.defineProperty(obj, name, { value: fn, writable: true, configurable: true });
}
function at(n) {
  n = Math.trunc(n) || 0;
  if (n < 0) n += this.length;
  return n < 0 || n >= this.length ? undefined : this[n];
}
define(Array.prototype, "at", at);
define(String.prototype, "at", at);
for (const T of [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array,
                 Uint32Array, Float32Array, Float64Array]) define(T.prototype, "at", at);
define(Object, "hasOwn", (o, k) => Object.prototype.hasOwnProperty.call(o, k));
define(String.prototype, "replaceAll", function (search, replacement) {
  if (search instanceof RegExp) {
    if (!search.global) throw new TypeError("replaceAll must be called with a global RegExp");
    return String(this).replace(search, replacement);
  }
  const escaped = String(search).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return String(this).replace(new RegExp(escaped, "g"), replacement);
});
define(Array.prototype, "findLast", function (fn, self) {
  for (let i = this.length - 1; i >= 0; i--) if (fn.call(self, this[i], i, this)) return this[i];
  return undefined;
});
define(Array.prototype, "findLastIndex", function (fn, self) {
  for (let i = this.length - 1; i >= 0; i--) if (fn.call(self, this[i], i, this)) return i;
  return -1;
});
// used by Mermaid (Chrome 97 / 98 built-ins)
function findLast(fn, self) {
  for (let i = this.length - 1; i >= 0; i--) if (fn.call(self, this[i], i, this)) return this[i];
  return undefined;
}
function findLastIndex(fn, self) {
  for (let i = this.length - 1; i >= 0; i--) if (fn.call(self, this[i], i, this)) return i;
  return -1;
}
define(Array.prototype, "findLast", findLast);
define(Array.prototype, "findLastIndex", findLastIndex);
if (typeof globalThis.structuredClone !== "function") {
  globalThis.structuredClone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
}
