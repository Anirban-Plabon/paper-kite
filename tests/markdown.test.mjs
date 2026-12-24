import test from 'node:test'
import assert from 'node:assert/strict'
import {scanDocument, changeLine, DEFAULT_TABLE, relativeNote, rebaseLink, noteLink, blockSource, imageWidth, imageParts, markEdit, highlightEdit, highlightAt, emptyHighlights, plainHighlights} from '../web/markdown.js'
import {headingNumbers, alignmentMarker, noteLookup, extraBlankLines, imageAlignment, rowSource, rowMarker, diagramWidth, diagramAlignment, itemAlignment, plainItem, alignedItem} from '../web/markdown.js'
import {tableFragment, selectedMarkdown, splitCells, parseTable, changeAxis, rectangle, selectedText, pasteCells, serializeTable, cellRanges, placeTable} from '../web/table-model.js'

test('blank line cleanup trims the note and keeps one paragraph separator', () => {
  for (const [input,expected] of [
    ['', ''], [' \n\t\n', ''], ['\nFirst\n\nSecond\n', 'First\n\nSecond'],
    ['\n\nFirst  \nNext\n \n\t\n\nLast\n\n', 'First  \nNext\n\nLast'],
    ['First\n\n\n<!-- paperkite-page-break -->\n\n\nSecond', 'First\n\n<!-- paperkite-page-break -->\n\nSecond'],
  ]) {
    let result = input
    for (const {from,to} of extraBlankLines(scanDocument(input)).reverse()) {
      result = result.slice(0,from) + result.slice(to)
    }
    assert.equal(result,expected)
    assert.deepEqual(extraBlankLines(scanDocument(result)),[])
  }
})

test('cleanup preserves blank lines in literal blocks and unfinished fences', () => {
  const text = ['---\ntitle: Note\n\n\n---', '~~~js\na\n\n\nb\n~~~',
    '```mermaid\nflowchart LR\n\n\nA --> B\n```', '$$\na\n\n\nb\n$$',
    '    indented\n\n\n    code', '```\nunfinished\n\n\n'].join('\n\n')
  assert.deepEqual(extraBlankLines(scanDocument(text)),[])
})

test('alignment does not become a heading, list label, tag or code', () => {
  assert.equal(alignmentMarker('left'),'')
  assert.equal(alignmentMarker('invalid'),'')
  for (const value of ['center','right','justify']) {
    const marker = alignmentMarker(value)
    const strings = ['# '+marker+'A **title**','- [ ] '+marker+'Work #todo','> '+marker+'Quote',marker]
    const {blocks,headings,tags} = scanDocument(strings.join('\n')+'\n~~~\n'+marker+'\n~~~')
    assert.deepEqual(blocks.map(b => b.style),['h1','task','quote','blank',undefined])
    assert.deepEqual(headings.map(h => h.name),['A title'])
    assert.deepEqual(tags,['todo'])
    assert.equal(blocks[4].align,undefined)
    for (const [i,text] of strings.entries()) {
      assert.equal(blocks[i].align,value)
      assert.equal(text.slice(blocks[i].alignStart,blocks[i].contentStart),marker)
    }
  }
})

test('indexed link targets prefer the local directory, then root and unique filenames', () => {
  const index = noteLookup(['Plan.md','Ideas/Plan.md','Ideas/Blue sky.markdown','Weekly/Log.mdown'])
  const resolve = link => relativeNote('Ideas/Today.md',link,index)
  assert.equal(resolve('plan#Heading'),'Ideas/Plan.md')
  assert.equal(resolve('../PLAN.md'),'Plan.md')
  assert.equal(resolve('/Plan'),'Plan.md')
  assert.equal(resolve('Blue%20sky'),'Ideas/Blue sky.markdown')
  assert.equal(resolve('Log'),'Weekly/Log.mdown')
  for (const bad of ['../../Plan','%xz','https://example.org/Plan.md','//Plan.md']) {
    assert.equal(resolve(bad),null)
  }
})

test('cell highlighting uses source offsets even with escaped pipes and table metadata', () => {
  const raw = 'Left | Right\n:--- | ---:\n| a\\|b | two |\n|  |   |\n<!-- paperkite-table {} -->'
  const slices = cellRanges(raw,2).map(row => row.map(({from,to}) => raw.slice(from,to)))
  assert.deepEqual(slices,[['Left |',' Right'],['| a\\|b |',' two |'],['|  |','   |']])
})

test('table alignment, literal pipes, widths and heights survive Markdown round trips', () => {
  const markdown = '| Stage | Name | Status |\n| :--- | :---: | ---: |\n| 1 | a\\|b | Done |'
  const data = parseTable(markdown.split('\n'), 0).data
  assert.deepEqual(data.rows[1], ['1','a|b','Done'])
  assert.equal(serializeTable(data), markdown)
  data.widths[1] = 130
  data.heights[0] = 90
  const saved = serializeTable(data)
  assert.deepEqual(parseTable(saved.split('\n'), 0).data, data)
  assert.equal(scanDocument(saved).blocks.length, 1)
  assert.deepEqual(splitCells('left | right'), ['left', 'right'])
  assert.deepEqual(splitCells('a|b\\\\|'), ['a','b\\'])
  assert.deepEqual(splitCells('a|b\\|'), ['a','b|'])
  assert.equal(parseTable(['a | b', 'x | y'], 0), null)
})

test('format and unformat selections in paragraphs and cells', () => {
  const edit = (text,start,end,delimiter) => {
    const result = markEdit((a,b) => text.slice(a,b),start,end,delimiter)
    let value = text
    if (result.insert != null) value = text.slice(0,result.from) + result.insert + text.slice(result.to)
    return [value,result.anchor,result.head]
  }
  const bold = edit('a word',2,6,'**')
  assert.deepEqual(bold,['a **word**',4,8])
  assert.deepEqual(edit(...bold,'**'),['a word',2,6])
  assert.deepEqual(edit('**word**',0,8,'**'),['word',0,4])
  assert.deepEqual(edit('',0,0,'~~'),['~~~~',2,2])
  assert.deepEqual(edit('~~text~~',6,6,'~~'),['~~text~~',8,8])
})

test('move, add and remove update layout along with cells', () => {
  const data = parseTable(DEFAULT_TABLE.split('\n'), 0).data
  data.rows[1][1] = 'here'
  data.widths[1] = 120
  data.heights[1] = 80
  changeAxis(data, 'row', 1, 'move', 2)
  changeAxis(data, 'column', 1, 'move', 0)
  assert.equal(data.rows[2][0], 'here')
  assert.equal(data.widths[0], 120)
  assert.equal(data.heights[2], 80)
  changeAxis(data, 'row', 1, 'add')
  changeAxis(data, 'column', 0, 'add')
  assert.equal(data.rows[3][1], 'here')
  for (let i=0; i<5; i++) changeAxis(data, 'column', 0, 'delete')
  assert.equal(data.rows[0].length, 1)
  assert.equal(changeAxis(data, 'column', 0, 'move', -1), false)
})

test('rectangular table selection copies TSV and supports growing on paste', () => {
  const data = parseTable(DEFAULT_TABLE.split('\n'), 0).data
  const start = {row: 2, col: 1}
  const end = pasteCells(data, start, 'a\tb\tc\r\nd\te\tf\r\n')
  assert.deepEqual(end, {row: 3, col: 3})
  assert.equal(selectedText(data, rectangle(end, start)), 'a\tb\tc\nd\te\tf')
  assert.equal(data.heights.length, data.rows.length)
  assert.equal(data.widths.length, data.rows[0].length)
})

test('outline and tags exclude code and math, recognize front matter', () => {
  const md = '---\ntags: [travel, hills]\n---\n# Day 1\n#work/trips\n```py\n# not a heading #skip\n```\n$$\n#ignore\n$$\n## Ideas\n#work/trips\n> [!tip] Good\n> Next\n- [x] yes'
  const plan = scanDocument(md)
  assert.deepEqual(plan.tags, ['travel','hills','work/trips'])
  assert.deepEqual(plan.headings.map(h => h.name), ['Day 1','Ideas'])
  assert.equal(plan.blocks.at(-2).style, 'callout')
  assert.equal(plan.blocks.at(-1).checked, true)
  for (const block of plan.blocks) {
    assert.equal(md.slice(block.from, block.to), plan.lines.slice(block.start, block.end).join('\n'))
  }
})

test('renders block kinds and resizes images without losing titles', () => {
  const raw = '![Alps](<My Pictures/view.jpg> "Dawn")'
  const sized = imageWidth(raw, 270)
  assert.equal(imageParts(sized).width, 270)
  assert.equal(imageWidth(sized, 0), raw)
  const plan = scanDocument([raw, '$$x^2$$','```mermaid','graph LR','```','---'].join('\n'))
  assert.deepEqual(plan.blocks.map(b => b.kind), ['image','math','mermaid','rule'])
})

test('internal links respect the folder structure', () => {
  const files = ['Trip.md','Days/Trip.md','Plans/A B.md']
  assert.equal(relativeNote('Days/Log.md','Trip',files), files[1])
  assert.equal(relativeNote('Days/Log.md','../Plans/A%20B.md', files), files[2])
  assert.equal(relativeNote('Days/Log.md','../../Trip',files), null)
})

test('unicode tag offsets and table tags match the vault index', () => {
  const sample = '#বাংলা/আমার #cafe\u0301 #İdeas #۱۲۳\n' +
    '~~~python\n~~~python\n#hidden\n~~~\n$$#skip$$\n' +
    '| Day | Theme |\n| --- | --- |\n| 1 | #Ocean |'
  const plan = scanDocument(sample)
  assert.deepEqual(plan.tags, ['বাংলা/আমার','cafe\u0301','i\u0307deas','ocean'])
  const range = plan.blocks[0].tagRanges[2]
  assert.equal(sample.slice(range.from,range.to),'#İdeas')
})

test('the incremental scan preserves all positions and headings around a table', () => {
  const text = ['# Intro','Short',DEFAULT_TABLE,'# Next','#home','> [!tip] Note','End'].join('\n')
  const before = scanDocument(text)
  for (const replacement of ['Some longer text','## Subtitle','- [x] done','','a']) {
    const changed = changeLine(before,1,replacement)
    assert.equal(changed.edited,1)
    delete changed.edited
    for (const block of changed.blocks) if (block.inline === null) delete block.inline
    assert.deepEqual(changed, scanDocument(text.replace('Short',replacement)))
  }
  assert.equal(changeLine(before,1,'> Quote'), null)
  assert.equal(changeLine(before,1,'#work'), null)
  assert.equal(changeLine(before,2,'Cell | cell'), null)
})


test('tree drops encode vault names and move only local paths', () => {
  const old = 'Notes/Plan.md', target = 'Archive/May/Plan.md'
  const files = [old,'Notes/A (1).md','Map.md']
  const rebase = (url,image=false) => rebaseLink(url,image,old,target,files)
  assert.equal(noteLink(old,'Tasks/[Next] (a).md'),'[\\[Next\\] (a)](../Tasks/%5BNext%5D%20%28a%29.md)')
  assert.equal(rebase('<A (1).md>'),'<../../Notes/A%20%281%29.md>')
  assert.equal(rebase('../Map.md#north'),'../../Map.md#north')
  assert.equal(rebase('assets/pin%201.png',true),'../../Notes/assets/pin%201.png')
  // A link that climbs above the vault keeps pointing at the same outside file.
  assert.equal(rebase('../../escape.md'),'../../../escape.md')
  assert.equal(rebase('../../Other/My%20plan.md#goals'),'../../../Other/My%20plan.md#goals')
  assert.equal(rebase('../../escape.md',true),'../../escape.md')
  for (const url of ['https://test.local/image.png','data:image/png;base64,AAA','#top',
    'missing.md','/Map.md','bad%ZZ','unknown.svg','../../folder']) {
    assert.equal(rebase(url),url)
    assert.equal(rebase(url,true),url)
  }
})

test('inline block edits preserve fence styles and stay parseable', () => {
  for (const [raw,body,kind] of [
    ['$$x$$','x+y','math'],
    ['$$x$$','','math'],
    ['$$x$$','x\n+y','math'],
    ['~~~latex\nx\n~~~','y','math'],
    ['```mermaid\ngraph TD\n```','graph TD\n```\nA --> B','mermaid'],
    ['$$\nx\n$$','a\n$$\nb','math'],
  ]) {
    const next = scanDocument(blockSource(raw,body))
    assert.equal(next.blocks.length,1)
    assert.equal(next.blocks[0].kind,kind)
    assert.equal(next.blocks[0].body,body)
  }
  assert.equal(blockSource('  $$x$$  ','y'),'  $$y$$  ')
  assert.equal(blockSource('~~~latex\nx\n~~~','y'),'~~~latex\ny\n~~~')
})

test('section numbers reset at parents and skip fenced code and smaller headings', () => {
  const doc = scanDocument('# Part\n## A\n### X\n#### Aside\n### Y\n~~~\n# sample\n~~~\n## B\nNext\n====\n### Skip')
  assert.deepEqual([...headingNumbers(doc.headings).values()],['1','1.1','1.1.1','1.1.2','1.2','2','2.1.1'])
  const edited = changeLine(doc,1,'# New')
  assert.deepEqual([...headingNumbers(edited.headings).values()],['1','2','2.1.1','2.1.2','2.2','3','3.1.1'])
})

test('partial document copies preserve just the selected cells and surrounding text', () => {
  const text = 'Intro\n\n| A | B |\n| --- | ---: |\n| x | y |\n| z | w |\n\nEnd'
  const {blocks} = scanDocument(text)
  const copy = (from,to) => selectedMarkdown(text,blocks,from,to)
  assert.equal(copy(0,text.length),text)
  assert.equal(copy(0,text.indexOf(' B')), 'Intro\n\n| A |\n| --- |')
  assert.equal(copy(0,text.indexOf(' y')), 'Intro\n\n| A | B |\n| --- | ---: |\n| x |  |')
  assert.equal(copy(text.indexOf(' y'),text.length),'|  | y |\n| --- | ---: |\n| z | w |\n\nEnd')
  const data = blocks.find(b => b.kind === 'table').data
  assert.equal(tableFragment(data,{top:1,bottom:2,left:1,right:1}),'| y |\n| ---: |\n| w |')
  assert.equal(copy(text.indexOf(' x'),text.indexOf(' y')),'| x |\n| --- |')
})

test('pictures keep their alignment after the image', () => {
  const raw = '![Coast|320](assets/coast.jpg "Shore") <!-- paperkite-align center -->'
  const parts = imageParts(raw)
  assert.equal(parts.align, 'center')
  assert.equal(parts.width, 320)
  assert.equal(parts.title, 'Shore')
  assert.equal(imageWidth(raw, 0), '![Coast](assets/coast.jpg "Shore") <!-- paperkite-align center -->')
  assert.equal(imageAlignment(raw, 'left'), '![Coast|320](assets/coast.jpg "Shore")')
  assert.equal(imageAlignment('![a](b.png)', 'right'), '![a](b.png) <!-- paperkite-align right -->')
  const [block] = scanDocument(raw).blocks
  assert.equal(block.kind, 'image')
  assert.equal(block.align, 'center')
})

test('rows hold up to three pictures and diagrams', () => {
  const text = ['Intro', rowSource(['![a](a.png)', '```mermaid\nflowchart LR\n  A --> B\n```', '![b](b.png)'], 'center'), 'After'].join('\n')
  const {blocks} = scanDocument(text)
  assert.deepEqual(blocks.map(b => b.kind), ['line', 'row', 'line'])
  const row = blocks[1]
  assert.equal(row.align, 'center')
  assert.deepEqual(row.items.map(i => i.kind), ['image', 'mermaid', 'image'])
  assert.equal(text.slice(row.items[1].from, row.items[1].to), '```mermaid\nflowchart LR\n  A --> B\n```')
  assert.equal(row.items[1].body, 'flowchart LR\n  A --> B')
  assert.equal(text.slice(row.items[2].from, row.items[2].to), '![b](b.png)')
  assert.equal(rowMarker(), '<!-- paperkite-row -->')
  // An unclosed row or other content inside leaves ordinary lines.
  for (const broken of ['<!-- paperkite-row -->\n![a](a.png)', '<!-- paperkite-row -->\ntext\n<!-- /paperkite-row -->']) {
    assert.ok(!scanDocument(broken).blocks.some(b => b.kind === 'row'))
  }
  assert.equal(changeLine(scanDocument('x\n<!-- /paperkite-row -->'), 0, '<!-- paperkite-row -->'), null)
})

test('table placement lives in the metadata comment', () => {
  const lines = ['| A | B |', '|---|:-:|', '| 1 | 2 |']
  const table = parseTable(lines, 0)
  assert.equal(table.data.place, undefined)
  const placed = placeTable(lines.join('\n'), table.data, 'center')
  assert.equal(placed, lines.join('\n') + '\n<!-- paperkite-table {"widths":[0,0],"heights":[0,0],"place":"center"} -->')
  const again = parseTable(placed.split('\n'), 0)
  assert.equal(again.end, 4)
  assert.equal(again.data.place, 'center')
  assert.equal(scanDocument(placed).blocks[0].align, 'center')
  assert.equal(serializeTable(again.data).split('\n').pop(), '<!-- paperkite-table {"widths":[0,0],"heights":[0,0],"place":"center"} -->')
  assert.equal(placeTable(placed, again.data, ''), lines.join('\n'))
})

test('diagram width lives in the fence info string', () => {
  const raw = '```mermaid\nflowchart LR\n  A --> B\n```'
  const sized = diagramWidth(raw, 320)
  assert.equal(sized.split('\n')[0], '```mermaid width=320')
  assert.equal(diagramWidth(sized, 0), raw)
  assert.equal(diagramWidth(sized, 180).split('\n')[0], '```mermaid width=180')
  const [block] = scanDocument(sized).blocks
  assert.equal(block.kind, 'mermaid')
  assert.equal(block.width, 320)
  assert.equal(block.body, 'flowchart LR\n  A --> B')
  const row = scanDocument(rowSource(['![a](a.png)', sized])).blocks[0]
  assert.equal(row.kind, 'row')
  assert.equal(row.items[1].width, 320)
})

test('diagram alignment lives in the fence info string', () => {
  const raw = '```mermaid width=300\nflowchart LR\n  A --> B\n```'
  const placed = diagramAlignment(raw, 'right')
  assert.equal(placed.split('\n')[0], '```mermaid width=300 align=right')
  const [block] = scanDocument(placed).blocks
  assert.deepEqual([block.kind, block.width, block.align], ['mermaid', 300, 'right'])
  assert.equal(diagramAlignment(placed, ''), raw)
  assert.equal(itemAlignment(placed), 'right')
  assert.equal(plainItem(placed), raw)
  assert.equal(alignedItem('![a](a.png)', 'left'), '![a](a.png) <!-- paperkite-align left -->')
  assert.equal(scanDocument('```mermaid\nA\n```').blocks[0].align, undefined)
})

test('highlights take a color, change it and lose it again', () => {
  const apply = (text,from,to,color) => {
    const edit = highlightEdit(text,from,to,color)
    if (edit.insert == null) return [text,edit.anchor,edit.head]
    return [text.slice(0,edit.from)+edit.insert+text.slice(edit.to),edit.anchor,edit.head]
  }
  const [green,a,b] = apply('one two three',4,7,'green')
  assert.equal(green,'one ==two==<!-- green --> three')
  assert.equal(green.slice(a,b),'two')
  assert.equal(highlightAt(green,a,b).color,'green')
  const [yellow,c,d] = apply(green,a,b,'yellow')
  assert.equal(yellow,'one ==two== three')
  assert.equal(yellow.slice(c,d),'two')
  assert.deepEqual(apply(yellow,c,d,'yellow'),['one two three',4,7])
  // A caret inside recolors the whole highlight; at its end the same color steps out.
  assert.equal(apply(green,8,8,'blue')[0],'one ==two==<!-- blue --> three')
  assert.equal(apply(green,9,9,'green')[1],green.indexOf(' three'))
  // Highlighting over an existing highlight never nests them.
  assert.equal(apply('a ==b== c',0,9,'pink')[0],'==a b c==<!-- pink -->')
  assert.equal(apply('',0,0,'purple')[0],'====<!-- purple -->')
  // Blank selections stay as they are, an equals sign is text, and a cut through a mark takes it all.
  assert.deepEqual(apply('a   b',1,4,'pink'),['a   b',1,4])
  assert.equal(apply('x = 10',0,6,'pink')[0],'==x = 10==<!-- pink -->')
  assert.equal(apply('==x = 10==<!-- pink -->',2,8,'pink')[0],'x = 10')
  assert.equal(apply('a ==b c== d',7,11,'green')[0],'a ==b c d==<!-- green -->')
  assert.deepEqual(emptyHighlights('a ==  ==<!-- blue --> ==b=='),[{from:2,to:21,insert:'  '}])
  assert.equal(plainHighlights('==One==<!-- pink --> two'),'One two')
})

test('links between files that move together follow both files', () => {
  const files = noteLookup(['A.md','B.md','sub/C.md','D.md'])
  const moved = new Map([['A.md','new/A.md'],['B.md','new/B.md'],['sub/C.md','new/C.md']])
  const rebase = url => rebaseLink(url,false,'A.md','new/A.md',files,false,moved)
  assert.equal(rebase('./B.md#x'),'./B.md#x')
  assert.equal(rebase('sub/C.md'),'C.md')
  assert.equal(rebase('D.md'),'../D.md')
})
