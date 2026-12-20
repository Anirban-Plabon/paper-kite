// A format is either disabled, readable, or editable. Editing needs a readable document.
export const accessKey = id => 'fileAccess.' + id

// Each extension can override its format, e.g. .lib read-only while .sp stays editable.
export const extensionKey = ext => 'fileExtension' + ext.toLowerCase()
export const isFileSetting = key => key.startsWith('fileAccess.') || key.startsWith('fileExtension.')

export function fileAccess(prefs,id,ext) {
  if (!id) return 'off'
  let mode = prefs[accessKey(id)]
  const own = ext ? prefs[extensionKey(ext)] : undefined
  if (own === false) return 'off'
  if (['off','read','edit'].includes(own)) mode = own
  if (mode === 'off') return 'off'
  return id === 'gds' || mode === 'read' ? 'read' : 'edit'
}

export function toggleAccess(mode,permission,checked) {
  if (permission === 'write') return checked ? 'edit' : 'read'
  return checked ? (mode === 'edit' ? 'edit' : 'read') : 'off'
}
