const azure = '#0080ff'
// Each column is a pair, with the neutral shades on the right.
export const accents = [
  ['Yellow','#ffff00'], ['Orange','#ff8000'], ['Red','#ff0000'],
  ['Magenta','#ff00ff'], ['Violet','#8000ff'], ['Charcoal','#202020'],
  ['Blue','#0000ff'], ['Azure',azure], ['Cyan','#00ffff'],
  ['Green','#00ff00'], ['Chartreuse','#80ff00'], ['Pearl','#dfdfdf'],
]

// Font stacks stay local on both the desktop and browser. The same stacks
// are used by the picker, the live note and the exported document.
export const fonts = [
  ['sans','Inter','Inter, sans-serif'],
  ['system','System UI','system-ui, sans-serif'],
  ['arial','Arial','Arial, "Liberation Sans", Arimo, sans-serif'],
  ['humanist','Calibri','Calibri, Carlito, "Segoe UI", sans-serif'],
  ['verdana','Verdana','Verdana, "DejaVu Sans", sans-serif'],
  ['serif','Georgia','Georgia, "Noto Serif", "DejaVu Serif", serif'],
  ['garamond','Garamond','Garamond, "EB Garamond", "Iowan Old Style", serif'],
  ['charter','Charter','Charter, "Bitstream Charter", Cambria, Caladea, serif'],
  ['times','Times New Roman','"Times New Roman", "Liberation Serif", Times, serif'],
  ['mono','Monospace','"SFMono-Regular", Consolas, "Liberation Mono", monospace'],
  ['courier','Courier New','"Courier New", Courier, "Nimbus Mono PS", monospace'],
  ['code','Code','"JetBrains Mono", Menlo, "DejaVu Sans Mono", monospace'],
]

export const pageZooms = [['fit','Automatic'],['sheet','Whole page'],[.75,'75%'],[1,'100%'],[1.25,'125%'],[1.5,'150%']]

export const codeFonts = fonts.filter(([key]) => ['mono','code','courier'].includes(key)).concat([
  ['consolas','Consolas','Consolas, "Liberation Mono", monospace'],
  ['menlo','Menlo','Menlo, Monaco, "DejaVu Sans Mono", monospace'],
  ['source','Source Code Pro','"Source Code Pro", "Cascadia Mono", monospace'],
])
export const editorColors = {
  light:[['White','#ffffff'],['Pearl','#f4f5f7'],['Linen','#fcf7ee'],['Sage','#eff6ef'],['Ice','#eef5fc'],['Lilac','#f6f2fc']],
  dark:[['Charcoal','#191c22'],['Graphite','#232426'],['Mocha','#29231f'],['Forest','#192723'],['Midnight','#142033'],['Plum','#261f30']],
}

export const defaults = {
  theme:'light', accentColor:azure, oppositeColor:'', numberedHeadings:false,
  editorLight:editorColors.light[0][1], editorDark:editorColors.dark[0][1],
  codeFont:'mono', highlightColor:'yellow', tabSize:4, wrap:true, highlightLine:false, noteLineNumbers:false,
  spellcheck:false, wordCount:false, textAlign:'left', imageAlign:'center', tableAlign:'center', diagramAlign:'center',
  size:16, font:'sans', width:'comfortable', lineHeight:1.7, leftWidth:258, rightWidth:254,
  navigationButtons:true, favoriteButton:true, modeButton:false, pageViewButton:true, exportButton:true,
  findButton:false, splitButton:true, colorModeButton:false, cleanupButton:true,
  toolbar:true, statusBar:true, toolbarSide:'top', lineNumbers:true, extensions:false,
  autoSave:false, smartPaste:true, autoPair:true, pageView:false, enterPageBreak:false, paperSize:'a4', pageMargin:20, pageZoom:'fit',
}

export const isHex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)

// Give a tag the same color across notes, cells and the inspector, independent of order.
const tagTints = ['lilac','mint','peach','sky','butter','periwinkle']
export function tagTint(tag) {
  let hash = 2166136261
  for (const c of tag.toLowerCase()) hash = Math.imul(hash ^ c.codePointAt(0),16777619)
  return tagTints[(hash >>> 0) % tagTints.length]
}

export function preferences(saved) {
  const prefs = {...defaults,...saved}
  delete prefs.compact
  delete prefs.themeButton
  if (!fonts.some(([id]) => id === prefs.font)) prefs.font = defaults.font
  if (!codeFonts.some(([id]) => id === prefs.codeFont)) prefs.codeFont = defaults.codeFont
  for (const key of ['editorLight','editorDark','oppositeColor']) {
    prefs[key] = isHex(prefs[key]) ? prefs[key].toLowerCase() : defaults[key]
  }
  for (const [key,value] of Object.entries(defaults)) {
    if (typeof value === 'boolean' && typeof prefs[key] !== 'boolean') prefs[key] = value
  }
  if (!['yellow','green','blue','pink','purple'].includes(prefs.highlightColor)) prefs.highlightColor = defaults.highlightColor
  if (!['left','center','right','justify'].includes(prefs.textAlign)) prefs.textAlign = defaults.textAlign
  // One shared setting came first. Carry it to each of the three that replaced it.
  for (const key of ['imageAlign','tableAlign','diagramAlign']) {
    if (saved?.[key] == null && ['left','center','right'].includes(saved?.blockAlign)) prefs[key] = saved.blockAlign
    if (!['left','center','right'].includes(prefs[key])) prefs[key] = defaults[key]
  }
  delete prefs.blockAlign
  if (!Number.isInteger(prefs.tabSize) || prefs.tabSize < 1 || prefs.tabSize > 8) prefs.tabSize = defaults.tabSize
  if (!['a4','letter','a5','legal'].includes(prefs.paperSize)) prefs.paperSize = defaults.paperSize
  if (![12,20,25].includes(prefs.pageMargin)) prefs.pageMargin = defaults.pageMargin
  if (!pageZooms.some(([zoom]) => zoom === prefs.pageZoom)) prefs.pageZoom = defaults.pageZoom
  delete prefs.statusSide
  if (!['top','left','right'].includes(prefs.toolbarSide)) prefs.toolbarSide = defaults.toolbarSide
  // Carry custom sidebar colors forward, leaving the old default on the new blue accent.
  if (!saved?.accentColor && isHex(saved?.inkColor) && saved.inkColor.toLowerCase() !== '#d6e7ea') {
    prefs.accentColor = saved.inkColor
  }
  for (const key of ['inkColor','paperColor','paletteVersion']) delete prefs[key]
  prefs.accentColor = isHex(prefs.accentColor) ? prefs.accentColor.toLowerCase() : defaults.accentColor
  if (!['comfortable','wide','full'].includes(prefs.width)) prefs.width = defaults.width
  if (!Number.isFinite(prefs.lineHeight) || prefs.lineHeight < 1.2 || prefs.lineHeight > 2.5) prefs.lineHeight = defaults.lineHeight
  if (!Number.isInteger(prefs.size) || prefs.size < 12 || prefs.size > 32) prefs.size = defaults.size
  if (!['light','system','dark'].includes(prefs.theme)) prefs.theme = 'light'
  if (typeof prefs.name !== 'string' || !prefs.name.trim()) prefs.name = 'Writer'
  return prefs
}

const rgb = color => [1,3,5].map(i => parseInt(color.slice(i,i+2),16))
const hex = channels => '#' + channels.map(c => c.toString(16).padStart(2,'0')).join('')
function mix(a,b,amount) {
  const to = rgb(b)
  return hex(rgb(a).map((value,i) => Math.round(value*(1-amount) + to[i]*amount)))
}
function luminance(color) {
  const [r,g,b] = rgb(color).map(c => c/255).map(c => c <= .04045 ? c/12.92 : ((c+.055)/1.055)**2.4)
  return .2126*r + .7152*g + .0722*b
}
export function contrast(a,b) {
  const x = luminance(a), y = luminance(b)
  return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)
}
export const foreground = base => luminance(base) > .179 ? '#000000' : '#ffffff'

// Keep control labels legible for arbitrary custom accents.
function readable(color, background, ratio=4.6) {
  if (contrast(color,background) >= ratio) return color
  const end = foreground(background)
  let lo = 0, hi = 1
  for (let i=0;i<8;i++) {
    const mid = (lo+hi)/2
    if (contrast(mix(color,end,mid),background) >= ratio) hi = mid
    else lo = mid
  }
  return mix(color,end,hi)
}

export function complement(color) {
  // Use the exact paired swatch, including the wheel's rounded half-intensity channels.
  const index = accents.findIndex(([,value]) => value === color)
  if (index >= 0) return accents[(index + 6) % accents.length][1]
  const channels = rgb(color)
  const low = Math.min(...channels), high = Math.max(...channels)
  // Rotate custom hues by 180°. Grays have no hue, so invert their lightness.
  return hex(channels.map(c => low === high ? 255 - c : low + high - c))
}

function tones(base, color, opposite, nav=false) {
  const fg = foreground(base), night = fg === '#ffffff'
  const text = night ? '#f3f5f8' : '#171d26'
  const tint = amount => mix(base,text,amount)
  const accent = readable(color,base,4.6)
  const accentTint = amount => mix(base,accent,amount)
  const soft = accentTint(nav ? .17 : night ? .15 : .115)
  return {
    base, ink:text, body:readable(tint(.94),base,8),
    soft:readable(tint(nav ? .9 : .83),base,6.5), muted:readable(tint(nav ? .75 : .69),base,5.8),
    faint:readable(tint(nav ? .64 : .53),base,4), icon:readable(tint(nav ? .8 : .72),base,4.5),
    line:tint(nav ? .18 : .14), hairline:tint(.15), stroke:tint(nav ? .29 : .22),
    surface:tint(night ? .048 : .036), panel:tint(night ? .032 : .022),
    // Workspace chrome around the white editor and tab bar, a shade or two deeper than the page.
    chrome:night ? mix(base,'#000000',.32) : tint(.06),
    // The right sidebar body sits lighter than the chrome.
    aside:night ? mix(base,'#000000',.12) : tint(.012),
    raised:night ? tint(.08) : mix(base,'#ffffff',.64),
    hover:tint(nav ? .10 : .065), down:tint(.14), checked:tint(.5),
    brand:color, 'brand-opposite':opposite,
    accent, 'on-accent':foreground(accent),
    'accent-ink':readable(accent,soft), 'accent-hover':mix(accent,fg,.14),
    'accent-soft':soft, 'accent-faint':accentTint(night ? .085 : .065),
    'accent-line':accentTint(night ? .47 : .34), selection:accentTint(night ? .28 : .23),
  }
}

export function accentColors(color,dark,oppositeColor) {
  const base = dark ? '#191c22' : '#ffffff'
  const opposite = oppositeColor || complement(color)
  const page = tones(base,color,opposite)
  // The workspace frame is a neutral gray with only a hint of the accent, so color
  // stays a signal for links, selection and primary actions instead of a wash.
  const backdrop = mix(dark ? '#14171d' : '#eff1f3',color,.035)
  const backdropEnd = dark ? mix('#14171d',color,.03) : mix('#f4f5f7',color,.02)
  const sidebar = tones(backdrop,color,opposite,true)
  const choice = mix(backdrop,color,.22)
  return {page,sidebar,backdrop,backdropEnd,choice,choiceInk:readable(sidebar.ink,choice)}
}

export function applyTheme({theme,accentColor,oppositeColor,editorLight,editorDark},systemDark) {
  const dark = theme === 'system' ? systemDark : theme === 'dark'
  const root = document.documentElement
  const editor = dark ? editorDark : editorLight
  const signature = [accentColor,oppositeColor,dark,editor].join('-')
  if (root.dataset.tones === signature) return false
  const {page,sidebar,backdrop,backdropEnd,choice,choiceInk} = accentColors(accentColor,dark,oppositeColor)
  function apply(node,values) {
    for (const [name,value] of Object.entries(values)) node.style.setProperty('--'+name,value)
  }
  root.dataset.tones = signature
  root.dataset.theme = dark ? 'dark' : 'light'
  root.dataset.accent = accentColor
  root.style.colorScheme = root.dataset.theme
  apply(root,{...page,'workspace-accent':page.accent,'page-base':page.base,backdrop,'backdrop-end':backdropEnd,
    'choice-bg':choice,'choice-ink':choiceInk})
  apply(document.getElementById('sidebar'),sidebar)
  const panes = document.getElementById('panes')
  apply(panes,tones(editor,accentColor,page['brand-opposite']))
  panes.dataset.theme = foreground(editor) === '#ffffff' ? 'dark' : 'light'
  return true
}
