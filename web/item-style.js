import {isHex} from './theme.js'
import {button,div,el,formDialog,icon,iconButton,nameOf,span,titleOf} from './ui.js'

const symbols = [
  'file-text','folder','folder-heart','notebook','book-open','library','bookmark','sticky-note',
  'star','heart','lightbulb','circle-check','calendar-days','clock','tags','list-checks',
  'briefcase','graduation-cap','flask-conical','rocket','leaf','flower','coffee','image',
  'code','terminal','network','sigma','music','map-pin','globe','flag',
]
const colors = [
  ['Red','#d54c55'],['Orange','#df782d'],['Gold','#be8b18'],['Green','#20996b'],
  ['Teal','#118b99'],['Blue','#4085d5'],['Violet','#8966cd'],['Pink','#d5528c'],
]

function itemStyle(symbol,color,tint) {
  return color && tint === true ? {symbol,color,colorName:true} : {symbol,color}
}

export function loadStyles(saved,entries) {
  const map = new Map()
  for (const {path} of entries) {
    const style = saved?.[path]
    if (!style) continue
    const symbol = symbols.includes(style.symbol) ? style.symbol : ''
    const color = isHex(style.color) ? style.color : ''
    if (symbol || color) map.set(path,itemStyle(symbol,color,style.colorName))
  }
  return map
}

export function itemLabel(style,text) {
  const node = span('label truncate',text)
  if (style?.colorName) node.style.color = style.color
  return node
}

export function itemIcon(style,fallback,size=16) {
  const node = icon(style?.symbol || fallback,size)
  if (style?.color) node.style.color = style.color
  return node
}

export function customizeItem(ws,path,folder) {
  const fallback = folder ? 'folder' : 'file-text'
  const name = folder ? nameOf(path) : titleOf(path)
  let {symbol='',color='',colorName:tint=false} = ws.styles.get(path) || {}
  const preview = div('style-preview')
  const icons = div('icon-options'), swatches = div('color-options')
  const well = el('input','color-well')
  well.type = 'color'
  well.setAttribute('aria-label','Custom icon color')
  const nameColor = button('Also color the name',() => {
    tint = !tint
    refresh()
  },'setting-row name-color',span('setting-label','Also color the name'),span('setting-switch'))
  nameColor.setAttribute('role','switch')
  const refresh = () => {
    preview.replaceChildren(itemIcon({symbol,color},fallback,23),itemLabel({color,colorName:tint},name))
    nameColor.disabled = !color
    nameColor.setAttribute('aria-checked',String(!!color && tint))
    for (const entry of icons.children) {
      entry.setAttribute('aria-pressed',String((symbol || fallback) === entry.dataset.symbol))
    }
    for (const entry of swatches.children) {
      entry.setAttribute('aria-pressed',String(color === entry.dataset.color))
    }
    well.value = color || '#6873cf'
  }
  for (const key of symbols) {
    const name = key[0].toUpperCase()+key.slice(1).replaceAll('-',' ')
    const choice = iconButton(key,name,() => {symbol = key === fallback ? '' : key;refresh()},'item-symbol',18)
    choice.dataset.symbol = key
    icons.append(choice)
  }
  for (const [name,hex] of colors) {
    const swatch = button(name,() => {color = hex;refresh()},'item-color',icon('check',14))
    swatch.dataset.tip = name
    swatch.dataset.color = hex
    swatch.style.backgroundColor = hex
    swatches.append(swatch)
  }
  well.oninput = () => {color = well.value; refresh()}
  const reset = button('Reset icon and color',() => {
    symbol = color = ''
    tint = false
    refresh()
  },'reset-item',icon('rotate-ccw',14),'Reset icon and color')
  formDialog('Icon and color',[
    preview,div('form-label','Icon'),icons,div('form-label','Color'),div('swatch-row',swatches,well),nameColor,reset,
  ],'Apply',() => {
    if (symbol || color) ws.styles.set(path,itemStyle(symbol,color,tint))
    else ws.styles.delete(path)
    ws.ui.tree()
    ws.ui.tabs()
    if (ws.panel === 'backlinks') ws.ui.inspectorBody()
    ws.remember()
  },{classes:'style-dialog'})
  refresh()
  icons.querySelector('[aria-pressed=true]').focus({preventScroll:true})
}
