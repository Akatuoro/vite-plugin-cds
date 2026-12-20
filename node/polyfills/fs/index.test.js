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

test('exclusive file creation and vectored writes preserve existing content', async () => {
  const fs = new InMemoryFS()
  const fd = fs.openSync('archive', 'wx')
  const buffers = [Buffer.from('abc'), Buffer.from('def')]
  let synchronous = true
  const completed = new Promise((resolve, reject) => {
    fs.writev(fd, buffers, null, (err, count, written) => {
      if (err) return reject(err)
      resolve({ count, written, synchronous })
    })
  })
  synchronous = false
  assert.deepEqual(await completed, { count: 6, written: buffers, synchronous: false })
  fs.futimesSync(fd, 0, 100)
  fs.closeSync(fd)
  assert.equal(fs.statSync('archive').mtimeMs, 100000)
  assert.throws(() => fs.openSync('archive', 'wx'), { code: 'EEXIST' })
  assert.equal(fs.readFileSync('archive', 'utf8'), 'abcdef')
})

test('a read-only file remains protected inside a writable shared directory', () => {
  const shared = new InMemoryFS()
  shared.writeFileSync('/usr/local/bin/tool', 'builtin', { mode: 0o555 })
  shared.mount('/usr/local/bin/tool')
  const fs = new InMemoryFS()
  fs.mount('/usr', shared)
  fs.writeFileSync('/usr/local/bin/other', 'installed')
  assert.throws(() => fs.unlinkSync('/usr/local/bin/tool'), { code: 'EROFS' })
  assert.throws(() => fs.renameSync('/usr/local/bin/other', '/usr/local/bin/tool'), { code: 'EROFS' })
  assert.throws(() => fs.rmSync('/usr/local', { recursive: true }), { code: 'EBUSY' })
  assert.equal(fs.readFileSync('/usr/local/bin/tool'), 'builtin')
  assert.equal(fs.readFileSync('/usr/local/bin/other'), 'installed')
})

test('append descriptors write at the current end even with an explicit position', () => {
  const fs = new InMemoryFS()
  const a = fs.openSync('debug.log', 'a')
  fs.writeSync(a, 'first')
  const b = fs.openSync('debug.log', 'a')
  fs.writeSync(b, Buffer.from(' second'), 0, 7, 0)
  fs.writeSync(a, ' third')
  fs.closeSync(a)
  fs.closeSync(b)
  assert.equal(fs.readFileSync('debug.log', 'utf8'), 'first second third')
  const stat = fs.statSync('debug.log')
  assert.equal(stat.mtime.getTime(), stat.mtimeMs)
})
