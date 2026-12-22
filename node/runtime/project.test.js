import assert from 'node:assert/strict'
import test from 'node:test'
import { InMemoryFS } from '../polyfills/fs/index.js'
import { changeFile, projectFiles, restoreFiles, replaceProject, trackProject } from './project.js'

function workspace() {
  const fs = new InMemoryFS()
  fs.cwd = '/workspace'
  return fs
}

test('empty directories, text and binary imports survive moving and reopening a project', () => {
  const fs = workspace()
  const bytes = Uint8Array.of(0xff, 0x00, 0x80)
  changeFile(fs, '/workspace', { directory: true, to: 'app/empty' })
  changeFile(fs, '/workspace', { to: 'app/image.bin', content: bytes })
  changeFile(fs, '/workspace', { to: 'app/model.cds', content: new TextEncoder().encode('entity Books {}') })
  changeFile(fs, '/workspace', { directory: true, from: 'app', to: 'project/app' })
  const snapshot = projectFiles(fs)
  assert.deepEqual({ ...snapshot }, {
    'project/app/empty/': null,
    'project/app/image.bin': bytes,
    'project/app/model.cds': 'entity Books {}',
  })
  const reopened = workspace()
  restoreFiles(reopened, snapshot)
  assert.deepEqual(projectFiles(reopened), snapshot)
  changeFile(reopened, '/workspace', { from: 'project', directory: true })
  assert.deepEqual(reopened.readdirSync('/workspace'), [])
})

test('explorer changes reject collisions, traversal, links, folder cycles and removing the working directory', () => {
  const fs = workspace()
  fs.writeFileSync('app/src/data', 'keep')
  fs.symlinkSync('/tmp', 'alias')
  for (const to of ['app/src/data', '../data', 'node_modules/data', 'alias/new/data']) {
    assert.throws(() => changeFile(fs, '/workspace', { to }))
  }
  assert.throws(() => changeFile(fs, '/workspace', { from: 'app', directory: true, to: 'app/sub/folder' }))
  assert.throws(() => changeFile(fs, '/workspace/app/src', { from: 'app', directory: true }))
  assert.equal(fs.readFileSync('app/src/data'), 'keep')
  assert.equal(fs.existsSync('app/sub'), false)
  assert.equal(fs.existsSync('/tmp/new'), false)
})

test('switches replace project files and reuse compatible installs including hidden binaries', () => {
  const fs = workspace()
  fs.writeFileSync('app/package.json', '{}')
  fs.writeFileSync('app/node_modules/cli/run.js', 'ok')
  fs.mkdirSync('app/node_modules/.bin')
  fs.symlinkSync('../cli/run.js', 'app/node_modules/.bin/cli')
  fs.writeFileSync('old.txt', 'remove')
  fs.writeFileSync('.git/HEAD', 'private')
  assert.throws(() => replaceProject(fs, { '../outside': '' }))
  assert.ok(fs.existsSync('old.txt'))
  replaceProject(fs, { 'app/package.json': '{}', 'empty/': null, 'new.bin': Uint8Array.of(255) })
  assert.equal(fs.existsSync('old.txt'), false)
  assert.equal(fs.readFileSync('app/node_modules/.bin/cli'), 'ok')
  assert.equal(fs.readFileSync('.git/HEAD'), 'private')
  assert.equal(fs.readFileSync('new.bin')[0], 255)
  assert.ok(fs.statSync('empty').isDirectory())
  replaceProject(fs, { 'app/package.json': '{}', 'app/package-lock.json': '{}' })
  assert.equal(fs.existsSync('app/node_modules'), false)
  fs.writeFileSync('app/node_modules/other/index.js', 'locked')
  replaceProject(fs, {})
  replaceProject(fs, { 'app/package.json': '{}' })
  assert.equal(fs.readFileSync('app/node_modules/.bin/cli'), 'ok')
  assert.equal(fs.existsSync('app/node_modules/other'), false)
  replaceProject(fs, { 'app/package.json': '{}', 'app/package-lock.json': '{}' })
  assert.equal(fs.readFileSync('app/node_modules/other/index.js'), 'locked')
  replaceProject(fs, { 'app/package.json': '{}', 'app/package-lock.json': '{}', 'app/ui/package.json': '{}' })
  assert.equal(fs.existsSync('app/node_modules'), false)
})

test('home settings stay out of project snapshots and survive a checkout', () => {
  const fs = workspace()
  const project = trackProject(fs)
  fs.onChange = (_, file, target, event, resolved) => project.change(resolved ?? file, event)
  restoreFiles(fs, { '.npmrc': 'audit=false' })
  fs.writeFileSync('/home/.npmrc', 'user settings')
  assert.throws(() => restoreFiles(fs, { '../home/.npmrc': 'outside' }), /inside the project/)
  assert.deepEqual({ ...project.snapshot().files }, { '.npmrc': 'audit=false' })
  fs.writeFileSync('/home/.cds/services/4004.json', '{}')
  assert.deepEqual(Object.keys(project.snapshot().updates), [])
  replaceProject(fs, { 'index.js': '' })
  assert.deepEqual({ ...project.snapshot().files }, { 'index.js': '' })
  assert.equal(fs.readFileSync('/home/.npmrc'), 'user settings')
  assert.equal(fs.readFileSync('/home/.cds/services/4004.json'), '{}')
})

test('editing a manifest without installing cannot relabel a working dependency tree', () => {
  const fs = workspace()
  const project = trackProject(fs)
  fs.onChange = (_, file, target, event, resolved) => project.change(resolved ?? file, event)
  const original = { 'app/package.json': '{"dependencies":{"lib":"1"}}', 'app/.npmrc': 'audit=false' }
  const newer = { ...original, 'app/package.json': '{"dependencies":{"lib":"2"}}' }
  restoreFiles(fs, original)
  fs.writeFileSync('app/node_modules/lib/package.json', '{"version":"1"}')
  project.snapshot()
  fs.writeFileSync('app/package.json', newer['app/package.json'])
  project.snapshot()
  replaceProject(fs, { 'app/.npmrc': 'audit=false', 'app/package.json': original['app/package.json'] })
  assert.equal(fs.readFileSync('app/node_modules/lib/package.json'), '{"version":"1"}')
  replaceProject(fs, newer)
  assert.equal(fs.existsSync('app/node_modules'), false)
  fs.writeFileSync('app/node_modules/lib/package.json', '{"version":"2"}')
  project.snapshot()
  replaceProject(fs, original)
  assert.equal(fs.readFileSync('app/node_modules/lib/package.json'), '{"version":"1"}')
  replaceProject(fs, newer)
  assert.equal(fs.readFileSync('app/node_modules/lib/package.json'), '{"version":"2"}')
})
