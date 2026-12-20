import test from 'node:test'
import assert from 'node:assert/strict'
import {pageGeometry,paginate,pageBreakEdit,pageMarker,sheetHeights} from '../web/paper-model.js'

test('live sheets retain the gutter when offscreen line estimates change', () => {
  const paper = pageGeometry({paperSize:'a4',pageMargin:20})
  const {height,stride,gap} = paper
  const tops = Array.from({length:7},(_,i) => i*stride)
  for (const drift of [-25.5,0,43.25]) {
    tops[6] = 6*stride+drift
    const heights = sheetHeights(tops,paper)
    assert.equal(heights[6],height)
    for (let i=0;i<6;i++) assert.equal(tops[i+1] - (tops[i]+heights[i]),gap)
  }
  // A table continuation has no separate page widget.
  assert.deepEqual(sheetHeights([0,null,2*stride],paper),[height,height,height])
})

test('paper sizes share the same printable rectangle for screen and PDF', () => {
  const settings = {paperSize:'letter',pageMargin:25}
  const letter = pageGeometry(settings)
  assert.equal(letter.width,816)
  assert.equal(letter.height,1056)
  assert.equal(letter.bodyWidth,letter.width-2*letter.margin)
  assert.equal(letter.bodyHeight,letter.height-2*letter.margin)
  assert.equal(letter.stride,letter.height+letter.gap)
  for (const [paperSize,w,h] of [['a4',210,297],['a5',148,210],['legal',215.9,355.6]]) {
    const paper = pageGeometry({...settings,paperSize})
    assert.deepEqual([paper.mmWidth,paper.mmHeight],[w,h])
    assert.ok(paper.width <= w*96/25.4 && paper.height <= h*96/25.4)
  }
})

test('a heading stays with its first paragraph, with all page gaps accounted for', () => {
  const blocks = [{from:0,height:68},{from:1,keep:true,height:20},{from:2,height:50},
    {from:3,height:30},{from:4,height:20}]
  const {pages,breaks} = paginate(blocks,{bodyHeight:100,stride:140})
  assert.deepEqual(pages.map(page => page.map(b => [b.from,b.y])),[
    [[0,0]],[[1,0],[2,20],[3,70]],[[4,0]],
  ])
  assert.deepEqual(breaks.map(b => [b.from,b.height]),[[1,72],[4,40]])
})

test('table rows, soft lines and blank lines retain their source positions across sheets', () => {
  const paper = {bodyHeight:100,stride:120}
  const units = [{from:0,height:50},{from:0,row:1,height:52},{from:8,height:48},
    {from:70,inline:true,height:48}]
  const {pages,breaks} = paginate(units,paper)
  assert.deepEqual(pages.flat().map(({y,...unit}) => unit),units)
  assert.equal(breaks[0].row,1)
  assert.equal(breaks[1].inline,true)
  assert.equal(breaks[1].height,20)
  assert.deepEqual(paginate([],paper).pages,[[]])
  const lines = Array.from({length:23},(_,i) => ({from:i,height:10}))
  assert.deepEqual(paginate(lines,paper).pages.map(p => p.length),[10,10,3])
})

test('Enter reuses an empty line and the shortcut splits body text without losing characters', () => {
  const body = {from:0,text:'FirstSecond',hasNext:false}
  assert.equal(pageBreakEdit(body,5,true),null)
  for (const [text,line,pos] of [
    ['FirstSecond',body,5],
    ['First\nSecond',{from:0,text:'First',hasNext:true},5],
    ['First\n\nSecond',{from:6,text:'',hasNext:true},6],
  ]) {
    const {changes:{from,to,insert},selection} = pageBreakEdit(line,pos,!line.text)
    const result = text.slice(0,from)+insert+text.slice(to)
    assert.equal(result,'First\n'+pageMarker+'\nSecond')
    assert.equal(result.slice(selection.anchor),'Second')
  }
  assert.equal(pageBreakEdit({from:0,text:'',hasNext:false},0,true).changes.insert,pageMarker+'\n')
})

test('manual breaks reserve the remaining page and never print their markers', () => {
  const units = [{from:0,height:40},{from:2,marker:true,height:0},{from:32,marker:true,height:0},
    {from:62,height:10}]
  const {pages,breaks} = paginate(units,{bodyHeight:100,stride:140})
  assert.deepEqual(pages.map(page => page.map(u => [u.from,u.y])),[[[0,0]],[],[[62,0]]])
  assert.deepEqual(breaks.map(b => [b.from,b.height]),[[32,100],[62,140]])
})

test('short fenced code stays together, long listings can span pages', () => {
  const listing = [20,20,20].map((height,i) => ({height,from:i+1,code:true,codeStart:i===0,keep:i===0}))
  const units = [{height:55,from:0},...listing]
  assert.deepEqual(paginate(units,{bodyHeight:100,stride:140}).pages.map(p => p.length),[1,3])
  const headed = [units[0],{height:15,keep:true,from:1},...listing]
  assert.deepEqual(paginate(headed,{bodyHeight:100,stride:140}).pages.map(p => p.length),[1,4])
  assert.deepEqual(paginate(listing,{bodyHeight:45,stride:85}).pages.map(p => p.length),[2,1])
})
