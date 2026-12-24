import test from 'node:test'
import assert from 'node:assert/strict'
import {linkTarget,noteLookup,wikiName} from '../web/markdown.js'

const files = ['Plan.md','Ideas/Plan.md','Ideas/Sky 100%.md','Log.md']
const lookup = noteLookup(files), root = '/home/me/Notes'
const target = (note,url) => { const {kind,path} = linkTarget(note,url,lookup,root); return kind+' '+path }

test('a link is told apart by where it leads', () => {
  assert.equal(target('Ideas/Plan.md','../Plan.md#goals'),'note Plan.md')
  assert.equal(target('Plan.md','#goals'),'here Plan.md')
  assert.equal(target('Plan.md','Nope.md'),'missing Nope.md')
  assert.equal(target('Plan.md','https://example.org/Plan.md'),'web https://example.org/Plan.md')
  assert.equal(target('Ideas/Plan.md','../../Other/A%20b.md'),'outside /home/me/Other/A b.md')
  assert.equal(target('Plan.md','file:///home/me/Notes/Log.md'),'note Log.md')
  assert.equal(target('/home/me/Other/X.md','../Notes/Log.md'),'note Log.md')
  assert.equal(target('/home/me/Other/X.md','Y.md'),'outside /home/me/Other/Y.md')
})

test('wiki names are as short as they can be', () => {
  assert.equal(wikiName('Plan.md','Log.md',lookup),'Log')
  assert.equal(wikiName('Plan.md','Ideas/Plan.md',lookup),'Ideas/Plan')
  assert.equal(wikiName('Plan.md','Ideas/Sky 100%.md',lookup),null)
})
