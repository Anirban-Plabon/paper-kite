import test from 'node:test'
import assert from 'node:assert/strict'
import {wheelSteps,zoomStep} from '../web/zoom.js'

test('zoom moves in tens and stays between 50 and 300 percent',() => {
  assert.equal(zoomStep(100,1),110)
  assert.equal(zoomStep(100,-1),90)
  assert.equal(zoomStep(300,1),300)
  assert.equal(zoomStep(50,-1),50)
  // A fitted page goes to the next ten, and never jumps the other way.
  assert.equal(zoomStep(67,1),70)
  assert.equal(zoomStep(62,-1),60)
  assert.equal(zoomStep(43,-1),43)
  assert.equal(zoomStep(43,1),50)
})

test('a wheel notch is one step and small touchpad movements add up',() => {
  assert.deepEqual(wheelSteps(-120),[1,0])
  assert.deepEqual(wheelSteps(53),[-1,0])
  assert.deepEqual(wheelSteps(0,-12),[0,-12])
  assert.deepEqual(wheelSteps(-10),[0,-10])
  assert.deepEqual(wheelSteps(-10,-20),[1,0])
  // Turning back starts over.
  assert.deepEqual(wheelSteps(10,-25),[0,10])
})
