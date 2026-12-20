import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {parseGDS,layoutScene} from '../web/gds.js'

const bytes = readFileSync(new URL('./samples/layout.gds.in',import.meta.url))

test('GDSII reads database units, arrays, reflected rotations, paths and labels',() => {
  // TOP places a 3 by 2 array of two-layer contacts twice. The second
  // reference reflects about X, then rotates through 90 degrees.
  const library = parseGDS(bytes)
  assert.equal(library.name,'Field Lab')
  assert.equal(library.unit,1e-9)
  assert.deepEqual(library.roots,['TOP'])
  assert.equal(library.cells.size,3)
  const scene = layoutScene(library,'TOP')
  assert.equal(scene.shapes.length,27)
  assert.deepEqual(scene.warnings,[])
  assert.deepEqual([...scene.layers],[['1/0',12],['2/0',12],['3/0',1],['4/0',2]])
  assert.equal(scene.right-scene.left,2000)
  assert.ok(Math.abs(scene.top-scene.bottom-800)<1e-6)
  assert.deepEqual(Array.from(scene.shapes[12].points.slice(0,6)),[1500,0,1500,200,1700,200])
  assert.equal(scene.shapes[24].kind,'path')
  assert.equal(scene.shapes[24].width,50)
  assert.equal(scene.shapes[26].text,'BUS')
  assert.equal(layoutScene(library,'CORE').shapes.length,12)
})

test('GDSII rejects corrupt record lengths, truncated input and non-stream data',() => {
  for (const data of [bytes.subarray(0,-1),new Uint8Array(4),Buffer.from('# a note'),bytes.subarray(6)]) {
    assert.throws(() => parseGDS(data),/invalid GDSII/i)
  }
  const broken = bytes.slice().map(x=>x)
  broken[6] = broken[7] = 0
  assert.throws(() => parseGDS(broken),/invalid GDSII/i)
})

test('GDSII limits cyclic references and unbounded arrays even with no geometry',() => {
  const cells = new Map([
    ['a',{items:[{type:10,xy:[0,0],name:'a'},{type:10,xy:[0,0],name:'absent'}]}],
    ['b',{items:[{type:11,cols:32767,rows:32767,xy:[0,0,1,0,0,1],name:'zero'}]}],
    ['zero',{items:[]}],
  ])
  assert.equal(layoutScene({cells},'a').warnings.length,2)
  assert.deepEqual(layoutScene({cells},'b').warnings,['Preview limit reached'])
  assert.equal(layoutScene({cells},'zero').shapes.length,0)
})
