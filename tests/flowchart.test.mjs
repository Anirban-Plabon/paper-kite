import test from 'node:test'
import assert from 'node:assert/strict'
import {scanFlowchart, labelText, setLabel} from '../web/flowchart.js'
import {diagramTypes, diagramType, isUntouched, matchTypes} from '../web/diagram-types.js'

const texts = source => Object.fromEntries(Array.from(scanFlowchart(source).labels,([key,label]) => [key,labelText(label)]))
const rename = (source,key,text) => setLabel(source,scanFlowchart(source).labels.get(key),text)

test('flowchart labels are found in every shape', () => {
  const shapes = {A:'[Box]',B:'(Round)',C:'([Pill])',D:'[[Sub]]',E:'[(Data)]',F:'((Circle))',G:'>Flag]',H:'{Choice}',
    I:'{{Hexagon}}',J:'[/Lean/]',K:'[\\Back\\]',L:'[/Trap\\]',M:'(((Double)))'}
  const source = 'flowchart TD\n' + Object.entries(shapes).map(([id,shape]) => '  '+id+shape).join('\n')
  assert.deepEqual(Object.values(texts(source)),['Box','Round','Pill','Sub','Data','Circle','Flag','Choice','Hexagon','Lean','Back','Trap','Double'])
})

test('arrows keep their order, ends and labels', () => {
  const {edges} = scanFlowchart('graph LR\n  A & B -->|yes| C & D\n  C -- maybe so --> E\n  E == "no (never)" ==> F\n  F -. soon .-> G\n  G\n    --> H --- I; I x--x J ~~~ K')
  assert.deepEqual(edges.map(e => e.start+e.end),['AC','AD','BC','BD','CE','EF','FG','GH','HI','IJ','JK'])
  assert.deepEqual(edges.map(e => e.label && labelText(e.label)),
    ['yes','yes','yes','yes','maybe so','no (never)','soon',undefined,undefined,undefined,undefined])
})

test('comments, settings, styles and groups are read around', () => {
  const source = ['---','title: Plan','---','%%{init: {"theme":"dark"}}%%','%% A note','flowchart LR','  direction TB','  subgraph one[First step]',
    '    a:::big --> b["Two<br>lines"]','    subgraph My own group','      c','    end','  end','  subgraph two','    d','  end',
    '  one --> two','  style a fill:#fff','  classDef big font-size:20px'].join('\n')
  assert.deepEqual(texts(source),{'node:a':'a','node:b':'Two\nlines','node:c':'c','node:d':'d',
    'group:subGraph0':'My own group','group:one':'First step','group:two':'two'})
})

test('notation that is not understood leaves the diagram to its source', () => {
  for (const source of ['sequenceDiagram\n A->>B: Hi','flowchart LR\n A@{ shape: rect }','flowchart LR\n A[open','flowchart LR\n A -->',
    'flowchart LR\n subgraph x\n A','flowchart LR\n A e1@--> B','flowchart LR\n A B','']) assert.equal(scanFlowchart(source),null,source)
})

test('renaming a box keeps its name, arrows and everything around it', () => {
  const source = 'flowchart LR\n  %% keep me\n  Idea --> Draft   -->  Idea\n'
  assert.equal(rename(source,'node:Idea','New plan'),'flowchart LR\n  %% keep me\n  Idea[New plan] --> Draft   -->  Idea\n')
  assert.equal(rename(source,'node:Idea','Idea'),source)
  assert.equal(rename('graph TD\n A:::big --> B','node:A','x y'),'graph TD\n A[x y]:::big --> B')
  // The last text given to a box is the one shown.
  assert.equal(rename('graph TD\n A[one] --> B\n A[two]','node:A','three'),'graph TD\n A[one] --> B\n A[three]')
})

test('text that Mermaid would misread is quoted', () => {
  const source = 'flowchart LR\n  A[Idea]'
  for (const [typed,written] of [['a (b)','"a (b)"'],['say "hi"','"say #quot;hi#quot;"'],['one\ntwo','"one<br>two"'],
    ['a --> b','"a --> b"'],['','" "'],['#35; x','"#35;35; x"'],['C# 100%','"C# 100%"'],['Привет, 你好','Привет, 你好'],['/path/','"/path/"'],
    ['`x','"#96;x"'],['don\'t','don\'t'],['C:\\new','"C:#92;new"']]) {
    const next = rename(source,'node:A',typed)
    assert.equal(next,'flowchart LR\n  A[' + written + ']')
    assert.equal(texts(next)['node:A'],typed.trim())
  }
  assert.equal(rename('flowchart LR\n A["Idea"]','node:A','Plan'),'flowchart LR\n A["Plan"]')
  assert.equal(rename('flowchart LR\n A["`**b**`"]','node:A','**c**\nd'),'flowchart LR\n A["`**c**\nd`"]')
})

test('an arrow label can be changed or removed', () => {
  const source = 'flowchart LR\n A -->|yes| B\n B <-- no --> C'
  assert.equal(rename(source,'edge:0','maybe'),'flowchart LR\n A -->|maybe| B\n B <-- no --> C')
  assert.equal(rename(source,'edge:0',''),'flowchart LR\n A --> B\n B <-- no --> C')
  assert.equal(rename(source,'edge:1',' '),'flowchart LR\n A -->|yes| B\n B <--> C')
  assert.equal(rename(source,'edge:1','a--b'),'flowchart LR\n A -->|yes| B\n B <-- "a--b" --> C')
})

test('renaming a group keeps the name its arrows use', () => {
  const group = title => 'flowchart LR\n subgraph ' + title + '\n A\n end'
  assert.equal(rename(group('one'),'group:one','Step one'),group('one[Step one]'))
  assert.equal(rename(group('one[First]'),'group:one','Second'),group('one[Second]'))
  assert.equal(rename(group('"one"'),'group:one','Two words'),group('one["Two words"]'))
  assert.equal(rename(group('My group'),'group:subGraph0','Your group'),group('"Your group"'))
  assert.equal(rename(group('My group'),'group:subGraph0','Group'),group('subGraph0["Group"]'))
})

test('the type of a diagram is read from its first line', () => {
  for (const type of diagramTypes) {
    assert.equal(diagramType(type.sample),type)
    assert.ok(isUntouched(type.sample+'\n'))
  }
  assert.equal(diagramType('---\ntitle: x\n---\n%%{init: {}}%%\n%% note\ngraph TD\nA').id,'flowchart')
  assert.equal(diagramType('nothing known'),undefined)
  assert.ok(isUntouched(' '))
  assert.equal(isUntouched('flowchart LR\n A'),false)
})

test('a slash command finds diagram types once two letters are typed', () => {
  assert.deepEqual(matchTypes('s'),[])
  assert.deepEqual(matchTypes('seq').map(t => t.id),['sequence'])
  assert.deepEqual(matchTypes('git').map(t => t.id),['git'])
  assert.equal(matchTypes('diagram').length,diagramTypes.length)
  assert.deepEqual(matchTypes('mermaid'),[])
})
