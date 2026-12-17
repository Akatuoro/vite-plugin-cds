import assert from 'node:assert/strict'
import test from 'node:test'
import { InMemoryFS } from '../polyfills/fs/index.js'
import { changeFile, projectFiles, restoreFiles } from './project.js'

test('empty directories, text and binary imports survive moving and reopening a project', () => {
  const fs = new InMemoryFS()
  const bytes = Uint8Array.of(0xff, 0x00, 0x80)
  changeFile(fs, '/home', { directory: true, to: 'app/empty' })
  changeFile(fs, '/home', { to: 'app/image.bin', content: bytes })
  changeFile(fs, '/home', { to: 'app/model.cds', content: new TextEncoder().encode('entity Books {}') })
  changeFile(fs, '/home', { directory: true, from: 'app', to: 'project/app' })
  const snapshot = projectFiles(fs)
  assert.deepEqual({ ...snapshot }, {
    'project/app/empty/': null,
    'project/app/image.bin': bytes,
    'project/app/model.cds': 'entity Books {}',
  })
  const reopened = new InMemoryFS()
  restoreFiles(reopened, snapshot)
  assert.deepEqual(projectFiles(reopened), snapshot)
  changeFile(reopened, '/home', { from: 'project', directory: true })
  assert.deepEqual(reopened.readdirSync('/home'), [])
})

test('explorer changes reject collisions, traversal, links, folder cycles and removing the working directory', () => {
  const fs = new InMemoryFS()
  fs.writeFileSync('app/src/data', 'keep')
  fs.symlinkSync('/tmp', 'alias')
  for (const to of ['app/src/data', '../data', 'node_modules/data', 'alias/new/data']) {
    assert.throws(() => changeFile(fs, '/home', { to }))
  }
  assert.throws(() => changeFile(fs, '/home', { from: 'app', directory: true, to: 'app/sub/folder' }))
  assert.throws(() => changeFile(fs, '/home/app/src', { from: 'app', directory: true }))
  assert.equal(fs.readFileSync('app/src/data'), 'keep')
  assert.equal(fs.existsSync('app/sub'), false)
  assert.equal(fs.existsSync('/tmp/new'), false)
})
