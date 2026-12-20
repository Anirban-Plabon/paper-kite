import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {brackets, wrapMarks, closingFence, fenceTick, fenceToClose} from '../web/pairs.js'
import {preferences} from '../web/theme.js'

const types = JSON.parse(readFileSync(new URL('../paperkite/static/file-types.json',import.meta.url)))

test('every editable format except Python pairs brackets, and quotes only where they close', () => {
  // Python brings its own pairs, including triple quotes. GDSII is view-only.
  const own = types.map(t => t.id).filter(id => !['python','gds'].includes(id))
  assert.deepEqual(Object.keys(brackets).sort(),own.sort())
  for (const [id,list] of Object.entries(brackets)) {
    assert.ok(list.includes('(') && list.includes('"'),id)
    assert.equal(list.includes("'"),['spice','spectre','vhdl'].includes(id),id)
  }
  assert.ok(brackets.markdown.includes('`') && brackets.markdown.includes('['))
  for (const mark of ['*','_','~','=','$']) assert.ok(wrapMarks.includes(mark))
  assert.equal(preferences({}).autoPair,true)
  assert.equal(preferences({autoPair:'yes'}).autoPair,true)
  assert.equal(preferences({autoPair:false}).autoPair,false)
})

test('opening fences name their closer, keeping indentation', () => {
  assert.equal(closingFence('```python'),'```')
  assert.equal(closingFence('  ````md title'),'  ````')
  assert.equal(closingFence('~~~ js `x`'),'~~~')
  assert.equal(closingFence('$$'),'$$')
  assert.equal(closingFence('  $$  '),'  $$')
  for (const text of ['```js `x`','    ```','text ```','$$x$$','``','$']) assert.equal(closingFence(text),null,text)
  assert.ok(fenceTick('``') && fenceTick('   ```'))
  assert.ok(!fenceTick('a ``') && !fenceTick('`') && !fenceTick('    ``'))
})

test('Enter closes a new fence but keeps a closer that is already there', () => {
  const close = (text,line) => fenceToClose(text.split('\n'),line)
  assert.equal(close('```py',0),'```')
  assert.equal(close('Intro\n$$',1),'$$')
  assert.equal(close('```\ncode\n```',0),null)
  assert.equal(close('```\ncode\n```',2),null)
  assert.equal(close('```py\nbody typed first\n```',0),null)
  // A new fence above a block would otherwise take that block's fences.
  assert.equal(close('```\n```js\ncode\n```',0),'```')
  assert.equal(close('```\ntext\n```\ncode\n```',0),'```')
  assert.equal(close('Text ```',0),null)
  assert.equal(close('```\n```',1),null)
})
