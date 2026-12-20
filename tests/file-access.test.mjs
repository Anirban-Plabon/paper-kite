import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {accessKey,extensionKey,fileAccess,isFileSetting,toggleAccess} from '../web/file-access.js'
import {preferences} from '../web/theme.js'

const types = JSON.parse(readFileSync(new URL('../paperkite/static/file-types.json',import.meta.url)))

test('formats keep their defaults and can be disabled independently',() => {
  for (const {id} of types) {
    assert.equal(fileAccess({},id),id === 'gds' ? 'read' : 'edit')
    const saved = preferences({[accessKey(id)]:'off'})
    assert.equal(fileAccess(saved,id),'off')
    for (const other of types) if (other.id !== id) {
      assert.equal(fileAccess(saved,other.id),fileAccess({},other.id))
    }
  }
  assert.equal(fileAccess({[accessKey('gds')]:'edit'},'gds'),'read')
  assert.equal(fileAccess({},undefined),'off')
})

test('Read and Write cannot leave a document writable without reading it',() => {
  assert.equal(toggleAccess('edit','write',false),'read')
  assert.equal(toggleAccess('read','read',false),'off')
  assert.equal(toggleAccess('edit','read',false),'off')
  assert.equal(toggleAccess('off','read',true),'read')
  assert.equal(toggleAccess('off','write',true),'edit')
  assert.equal(toggleAccess('read','write',true),'edit')
})

test('per-vault file choices survive preference loading',() => {
  const shared = preferences({[accessKey('python')]:'read',[accessKey('markdown')]:'off'})
  const local = preferences({...shared,[accessKey('python')]:'edit'})
  assert.equal(fileAccess(local,'python'),'edit')
  assert.equal(fileAccess(shared,'python'),'read')
  assert.equal(fileAccess(local,'markdown'),'off')
})

test('each extension has its own access, falling back to its format',() => {
  const prefs = preferences({[extensionKey('.LIB')]:'off',[extensionKey('.inc')]:'read'})
  assert.equal(fileAccess(prefs,'spice','.lib'),'off')
  assert.equal(fileAccess(prefs,'spice','.inc'),'read')
  assert.equal(fileAccess(prefs,'spice','.sp'),'edit')
  assert.equal(fileAccess({[accessKey('spice')]:'read'},'spice','.sp'),'read')
  assert.equal(fileAccess({[accessKey('spice')]:'off',[extensionKey('.sp')]:'edit'},'spice','.sp'),'edit')
  assert.equal(fileAccess({[extensionKey('.gds')]:'edit'},'gds','.gds'),'read')
  assert.equal(fileAccess({[extensionKey('.lib')]:false},'spice','.lib'),'off')
  assert.ok(isFileSetting(extensionKey('.md')) && isFileSetting(accessKey('markdown')) && !isFileSetting('wrap'))
})
