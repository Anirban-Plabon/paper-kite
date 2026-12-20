import formats from '../paperkite/static/file-types.json'

// The vault reads the same extension list that is bundled into the offline editor.
export {formats}
const byExtension = new Map(formats.flatMap(type => type.extensions.map(ext => [ext,type])))
export const extension = path => path?.match(/\.[^./]+$/)?.[0] || ''
export const fileType = path => byExtension.get(extension(path).toLowerCase())
export const isNote = path => fileType(path)?.id === 'markdown'
export const isLayout = path => fileType(path)?.id === 'gds'
export const fileIcon = path => isNote(path) ? 'file-text' : isLayout(path) ? 'layers' : 'file-code-2'
