import assert from 'node:assert/strict'
import test from 'node:test'
import { InMemoryFS } from './index.js'

test('dangling and circular links can be inspected and removed', () => {
  const fs = new InMemoryFS()
  fs.symlinkSync('missing', 'dangling')
  assert.equal(fs.existsSync('dangling'), false)
  assert.equal(fs.lstatSync('dangling').isSymbolicLink(), true)
  assert.throws(() => fs.statSync('dangling'), { code: 'ENOENT' })
  assert.throws(() => fs.symlinkSync('new', 'dangling'), { code: 'EEXIST' })

  fs.symlinkSync('second', 'first')
  fs.symlinkSync('first', 'second')
  assert.throws(() => fs.realpathSync('first'), { code: 'ELOOP' })
  assert.equal(fs.existsSync('first'), false)

  fs.writeFileSync('dir/target', 'preserved')
  fs.symlinkSync('dir', 'directory')
  assert.equal(fs.readFileSync('directory/target'), 'preserved')
  assert.equal(fs.readdirSync('.', { withFileTypes: true }).find(file => file.name === 'directory').isSymbolicLink(), true)
  fs.renameSync('directory', 'renamed')
  fs.rmSync('renamed', { recursive: true })
  assert.equal(fs.readFileSync('dir/target'), 'preserved')
})

test('moving a subtree preserves metadata and resolves links from their new directory', () => {
  const fs = new InMemoryFS()
  fs.writeFileSync('a/bin/run', 'code', { mode: 0o755 })
  fs.symlinkSync('bin/run', 'a/cli')
  const before = fs.statSync('a/cli')
  fs.renameSync('a', 'b')
  assert.equal(fs.existsSync('a'), false)
  assert.equal(fs.realpathSync('b/cli'), '/home/b/bin/run')
  assert.equal(fs.statSync('b/cli').ino, before.ino)
  assert.equal(fs.statSync('b/cli').mode, before.mode)
  assert.throws(() => fs.renameSync('b', 'b/bin/cycle'), { code: 'EINVAL' })
  fs.rmSync('b', { recursive: true })
  assert.deepEqual(fs.readdirSync('.'), [])
})

test('links cross mount boundaries in either direction and cannot hide cycles', () => {
  const fs = new InMemoryFS(), shared = new InMemoryFS()
  fs.mount('/home', shared)
  fs.writeFileSync('/tmp/data', 'local')
  fs.symlinkSync('../tmp/data', 'link')
  fs.symlinkSync('/home/link', '/alias')
  assert.equal(fs.readFileSync('/alias'), 'local')
  assert.equal(shared.existsSync('/tmp/data'), false)
  fs.symlinkSync('/loop', 'cycle')
  fs.symlinkSync('/home/cycle', '/loop')
  assert.throws(() => fs.readFileSync('cycle'), { code: 'ELOOP' })
  assert.throws(() => fs.mount('/home/nested', shared), { code: 'EBUSY' })
  assert.throws(() => fs.rmSync('/home/.', { recursive: true }), { code: 'EBUSY' })
})

test('read-only trees can be copied without modifying the source', () => {
  const fs = new InMemoryFS()
  fs.writeFileSync('/opt/pkg/index.js', 'source')
  fs.mount('/opt')
  fs.cpSync('/opt/pkg', 'pkg', { recursive: true })
  fs.appendFileSync('pkg/index.js', ' edit')
  assert.equal(fs.readFileSync('pkg/index.js'), 'source edit')
  assert.equal(fs.readFileSync('/opt/pkg/index.js'), 'source')
  assert.throws(() => fs.unlinkSync('/opt/pkg/index.js'), { code: 'EROFS' })
  assert.throws(() => fs.mkdirSync('/opt/new'), { code: 'EROFS' })
})
