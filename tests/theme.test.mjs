import test from 'node:test'
import assert from 'node:assert/strict'
import {accents, fonts, preferences, defaults, accentColors, contrast, foreground} from '../web/theme.js'

test('the twelve swatches pair vertically with soft neutrals on the right', () => {
  const colors = accents.map(([,color]) => color)
  assert.equal(colors.length,12)
  assert.equal(new Set(colors).size,12)
  assert.ok(colors.includes(defaults.accentColor))
  assert.deepEqual([colors[5],colors[11]],['#202020','#dfdfdf'])
  for (const color of colors) assert.ok(contrast(color,foreground(color)) >= 4.5)
  for (let column=0;column<6;column++) {
    const top = colors[column], bottom = colors[column+6]
    for (const offset of [1,3,5]) {
      // Each half-intensity channel rounds up to 128 on both sides of the wheel.
      const sum = parseInt(top.slice(offset,offset+2),16) + parseInt(bottom.slice(offset,offset+2),16)
      assert.ok(sum === 255 || sum === 256,top+' / '+bottom)
    }
  }
  assert.equal(preferences({accentColor:'#b84c35'}).accentColor,'#b84c35')
})

test('writing settings migrate, validate their choices and retire the compact tree', () => {
  const prefs = preferences({font:'missing',paperSize:'x',pageMargin:500,statusSide:'left',toolbarSide:'bottom',compact:true})
  assert.deepEqual(prefs,preferences({}))
  assert.ok(prefs.smartPaste)
  assert.equal(prefs.pageView,false)
  assert.equal(prefs.enterPageBreak,false)
  assert.ok(fonts.length >= 10)
  for (const [font] of fonts) assert.equal(preferences({font}).font,font)
  assert.equal(prefs.toolbarSide,'top')
  const custom = {toolbarSide:'left',paperSize:'letter',pageMargin:25,pageView:true,enterPageBreak:true,smartPaste:false}
  assert.deepEqual(preferences(custom),{...prefs,...custom})
})

test('an existing profile gets new display defaults without losing preferences', () => {
  const saved = {name:'Ari',theme:'dark',font:'mono',size:19,toolbar:false}
  const prefs = preferences(saved)
  assert.deepEqual(prefs,{...defaults,...saved})
  assert.equal(preferences({accentColor:'red'}).accentColor,defaults.accentColor)
  assert.equal(preferences({accentColor:'#AB12CD'}).accentColor,'#ab12cd')
  assert.equal(preferences({theme:'unknown'}).theme,'light')
  assert.deepEqual(preferences({size:120,width:'x',lineHeight:null,numberedHeadings:'off'}),preferences({}))
})

test('legacy colors migrate to one accent without resetting the workspace', () => {
  const old = {inkColor:'#19483F',paperColor:'#FDFBF5',paletteVersion:2,name:'Ari',
    theme:'dark',size:18,leftWidth:281,rightWidth:425}
  const upgraded = preferences(old)
  assert.equal(upgraded.accentColor,'#19483f')
  assert.equal(preferences({inkColor:'#d6e7ea'}).accentColor,defaults.accentColor)
  assert.equal(preferences({...old,accentColor:'#123456'}).accentColor,'#123456')
  for (const key of ['inkColor','paperColor','paletteVersion']) assert.ok(!(key in upgraded))
  for (const key of ['name','theme','size','leftWidth','rightWidth']) assert.equal(upgraded[key],old[key])
  assert.deepEqual(preferences(upgraded),upgraded)
})

test('accent presets and extreme colors keep neutral pages and legible controls', () => {
  for (const [name,color] of [...accents,...['#ffffff','#000000','#767676','#ffa51c'].map(c => [c,c])]) {
    for (const dark of [false,true]) {
      const colors = accentColors(color,dark)
      assert.match(colors.backdrop,/^#[0-9a-f]{6}$/)
      assert.equal(colors.backdrop,colors.sidebar.base)
      assert.ok(contrast(colors.choiceInk,colors.choice)>=4.5)
      assert.equal(colors.page.base,dark ? '#191c22' : '#ffffff')
      for (const part of [colors.page,colors.sidebar]) {
        for (const key of ['ink','body','muted','soft','accent']) {
          assert.ok(contrast(part[key],part.base)>=4.5,name+' '+key)
        }
        assert.ok(contrast(part['accent-ink'],part['accent-soft'])>=4.5)
        assert.ok(contrast(part['on-accent'],part.accent)>=4.5)
        assert.ok(contrast(part.icon,part.base)>=3)
      }
    }
  }
})

test('the logo uses exact swatch pairs and custom colors in both modes', () => {
  const pairs = accents.map(([,color],i) => [color,accents[(i+6)%12][1]])
  const custom = [
    ['#ffffff','#000000'], ['#000000','#ffffff'], ['#767676','#898989'],
    ['#602040','#206040'], ['#e0a0c0','#a0e0c0'],
  ]
  for (const [color,opposite] of [...pairs,...custom]) {
    for (const dark of [false,true]) {
      const {page,sidebar} = accentColors(color,dark)
      for (const palette of [page,sidebar]) {
        assert.equal(palette.brand,color)
        assert.equal(palette['brand-opposite'],opposite)
      }
    }
  }
})

test('a saved opposite color overrides only the small square until reset', () => {
  const {accentColor,oppositeColor} = preferences({accentColor:'#0080ff',oppositeColor:'#FA256B'})
  assert.equal(oppositeColor,'#fa256b')
  assert.equal(preferences({oppositeColor:'invalid'}).oppositeColor,'')
  for (const dark of [false,true]) {
    const custom = accentColors(accentColor,dark,oppositeColor)
    const automatic = accentColors(accentColor,dark,defaults.oppositeColor)
    for (const part of ['page','sidebar']) {
      assert.equal(automatic[part]['brand-opposite'],'#ff8000')
      assert.deepEqual(custom[part],{...automatic[part],'brand-opposite':oppositeColor})
    }
  }
})

test('light and dark editor colors, independent fonts and line controls persist',() => {
  const saved = {editorLight:'#fff1dd',editorDark:'#101418',codeFont:'courier',size:22,
    textAlign:'center',lineHeight:1.65,tabSize:2,wrap:false,noteLineNumbers:true,highlightLine:true,wordCount:true}
  assert.deepEqual(preferences(saved),{...preferences({}),...saved})
  assert.deepEqual(preferences({editorLight:'bogus',editorDark:12,codeFont:'unknown',lineHeight:8,tabSize:0,
    textAlign:'position',noteLineNumbers:'yes',wrap:null,wordCount:1}),preferences({}))
})

test('the workspace frame stays a near-neutral gray for every accent', () => {
  const spread = hex => {
    const c = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16))
    return Math.max(...c) - Math.min(...c)
  }
  for (const [name,color] of accents) {
    for (const dark of [false,true]) {
      const {backdrop,backdropEnd} = accentColors(color,dark)
      assert.ok(spread(backdrop) <= 18 && spread(backdropEnd) <= 18, name)
    }
  }
})
