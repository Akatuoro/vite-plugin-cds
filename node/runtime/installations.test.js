import assert from 'node:assert/strict'
import test from 'node:test'
import { InMemoryFS } from '../polyfills/fs/index.js'
import { trackProject, restoreFiles } from './project.js'
import { digest, unpack } from './installations.js'

function workspace() {
  const fs = new InMemoryFS()
  fs.cwd = '/workspace'
  fs.writeFileSync('/usr/local/bin/node', 'runtime', { mode: 0o555 })
  fs.mount('/usr/local/bin/node')
  const project = trackProject(fs)
  fs.onChange = (_, file, target, event, resolved) => project.change(resolved ?? file, event)
  return { fs, project }
}

const sources = { 'shop/package.json': '{}', 'shop/package-lock.json': '{}' }

test('npm images restore global tools and nested packages in a fresh runtime, with a warm return path', async () => {
  const { fs, project } = workspace()
  restoreFiles(fs, sources)
  fs.writeFileSync('/usr/local/lib/node_modules/cli/bin', '#!/usr/bin/env node', { mode: 0o755 })
  fs.symlinkSync('../lib/node_modules/cli/bin', '/usr/local/bin/cli')
  fs.writeFileSync('shop/node_modules/.package-lock.json', '{}')
  fs.writeFileSync('shop/node_modules/pkg/package.json', '{"bin":"cli"}')
  fs.writeFileSync('shop/node_modules/pkg/cli', Uint8Array.of(0, 0xff, 2), { mode: 0o751 })
  fs.mkdirSync('shop/node_modules/.bin')
  fs.symlinkSync('../pkg/cli', 'shop/node_modules/.bin/pkg')
  fs.mkdirSync('shop/node_modules/empty')
  const blobs = new Map()
  await project.archive(({ id, bytes }) => blobs.set(id, bytes))
  project.snapshot()
  const images = project.images()
  assert.equal(images.length, 2)
  assert.ok([...blobs.values()].every(bytes => new Uint8Array(bytes)[0] === 31))
  const fresh = workspace()
  let reads = 0
  const load = ({ id }) => { reads++; return { bytes: blobs.get(id) } }
  assert.deepEqual(await fresh.project.restore(sources, images, load), [])
  assert.equal(reads, 2)
  assert.equal(fresh.fs.readFileSync('/usr/local/bin/cli'), '#!/usr/bin/env node')
  assert.equal(fresh.fs.statSync('/usr/local/bin/cli').mode & 0o777, 0o755)
  assert.equal(fresh.fs.readlinkSync('shop/node_modules/.bin/pkg'), '../pkg/cli')
  assert.equal(fresh.fs.statSync('shop/node_modules/.bin/pkg').mode & 0o777, 0o751)
  assert.deepEqual(fresh.fs.readFileSync('shop/node_modules/.bin/pkg'), Uint8Array.of(0, 0xff, 2))
  assert.ok(fresh.fs.statSync('shop/node_modules/empty').isDirectory())
  fresh.project.snapshot()
  assert.deepEqual(fresh.project.images(), images)
  const changed = { ...sources, 'shop/app/ui/package.json': '{}' }
  await fresh.project.restore(changed, images, load)
  assert.equal(fresh.fs.existsSync('shop/node_modules'), false)
  await fresh.project.restore(sources, images, load)
  assert.equal(reads, 2)
  assert.equal(fresh.fs.readFileSync('shop/node_modules/.package-lock.json'), '{}')
  await fresh.project.restore(sources, [], load)
  assert.equal(fresh.fs.readFileSync('/usr/local/bin/cli'), '#!/usr/bin/env node')
  assert.deepEqual(fresh.project.images(), images.filter(image => image.dir === null))
  assert.equal(fresh.fs.readFileSync('/usr/local/bin/node'), 'runtime')
  assert.equal(fresh.fs.existsSync('shop/node_modules'), false)
})

test('checkout cannot downgrade or resurrect a global CLI from older checkpoint metadata', async () => {
  const { fs, project } = workspace()
  const images = new Map()
  const store = image => images.set(image.id, image)
  const unexpected = () => assert.fail('Checkout tried to replace the session CLI')
  const cli = '/usr/local/bin/tool'
  fs.writeFileSync(cli, 'v1')
  await project.archive(store)
  const first = project.images()
  fs.writeFileSync(cli, 'v2')
  await project.archive(store)
  const second = project.images()
  await project.restore(sources, first, unexpected)
  assert.equal(fs.readFileSync(cli), 'v2')
  assert.deepEqual(project.images(), second)
  fs.unlinkSync(cli)
  await project.archive(store)
  const fresh = workspace()
  await fresh.project.restore(sources, project.images(), ({ id }) => images.get(id))
  await fresh.project.restore(sources, first, unexpected)
  assert.equal(fresh.fs.existsSync(cli), false)
})

test('a missing or damaged image does not prevent opening the sources', async () => {
  const { project, fs } = workspace()
  const images = [{ dir: '/shop', id: 'missing', signature: await digest(JSON.stringify(['/shop', [
    ['/shop/package-lock.json', '{}'], ['/shop/package.json', '{}'],
  ]])) }]
  const errors = await project.restore(sources, images, () => ({}))
  assert.match(errors[0], /missing or damaged/i)
  assert.equal(fs.readFileSync('shop/package.json'), '{}')
  assert.deepEqual(project.images(), [])
})

test('a failed global cache write keeps the live upgrade through checkout', async () => {
  const { fs, project } = workspace()
  const cli = '/usr/local/bin/tool'
  fs.writeFileSync(cli, 'v1')
  await project.archive(() => {})
  const old = project.images()
  fs.writeFileSync(cli, 'v2')
  await assert.rejects(project.archive(() => { throw Error('Quota exceeded') }), /Quota exceeded/)
  assert.deepEqual(project.images(), [])
  await project.restore(sources, old, () => assert.fail('Unexpected read'))
  assert.equal(fs.readFileSync(cli), 'v2')
})

test('a damaged project image leaves a separately saved global CLI usable', async () => {
  const { fs, project } = workspace()
  restoreFiles(fs, sources)
  fs.writeFileSync('/usr/local/lib/node_modules/cli/bin', 'kept')
  fs.symlinkSync('../lib/node_modules/cli/bin', '/usr/local/bin/cli')
  fs.writeFileSync('shop/node_modules/lib/package.json', '{}')
  const images = new Map()
  await project.archive(({ id, bytes }) => images.set(id, bytes))
  const saved = project.images()
  const cli = saved.find(image => image.dir === null)
  const local = saved.find(image => image.dir === '/shop')
  new Uint8Array(images.get(local.id))[0] ^= 1
  const fresh = workspace()
  const errors = await fresh.project.restore(sources, saved, ({ id }) => ({ bytes: images.get(id) }))
  assert.match(errors[0], /missing or damaged/i)
  assert.deepEqual(fresh.project.images(), [cli])
  assert.equal(fresh.fs.readFileSync('/usr/local/bin/cli'), 'kept')
  assert.equal(fresh.fs.existsSync('shop/node_modules'), false)
  assert.equal(fresh.fs.readFileSync('shop/package-lock.json'), '{}')
})

test('a failed cache write leaves packages usable without publishing a stale image', async () => {
  const { fs, project } = workspace()
  restoreFiles(fs, sources)
  const file = 'shop/node_modules/lib/package.json'
  fs.writeFileSync(file, '{"version":"1"}')
  await project.archive(() => {})
  assert.equal(project.images().length, 1)
  fs.writeFileSync(file, '{"version":"2"}')
  await assert.rejects(project.archive(() => { throw Error('Quota exceeded') }), /Quota exceeded/)
  assert.deepEqual(project.images(), [])
  assert.equal(fs.readFileSync(file), '{"version":"2"}')
  assert.equal(fs.readFileSync('shop/package.json'), '{}')
})

test('npm images cannot traverse links or replace the built-in interpreter', async () => {
  const { fs } = workspace()
  const invalid = async records => {
    const header = new TextEncoder().encode(JSON.stringify(records))
    const raw = new Uint8Array(4 + header.length)
    new DataView(raw.buffer).setUint32(0, header.length)
    raw.set(header, 4)
    const bytes = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()
    await assert.rejects(unpack(fs, undefined, { id: await digest(bytes), bytes }), /Invalid npm installation path/)
  }
  await invalid([['1', 493], ['1/node', 493, 0, true]])
  await invalid([['1', 493], ['1/..', 493]])
  await invalid([['1', 493], ['1/link', 493, '/home'], ['1/link/file', 493, 0, true]])
  assert.equal(fs.readFileSync('/usr/local/bin/node'), 'runtime')
  assert.equal(fs.existsSync('/home/file'), false)
})

test('two installs with identical manifests can have distinct exact images', async () => {
  const { project, fs } = workspace()
  const images = new Map()
  const load = ({ id }) => ({ bytes: images.get(id) })
  const install = async version => {
    fs.writeFileSync('node_modules/lib/package.json', JSON.stringify({ version }))
    fs.writeFileSync('node_modules/lib/data.txt', version)
    await project.archive(({ id, bytes }) => images.set(id, bytes))
    project.snapshot()
    return project.images()
  }
  const sources = { 'package.json': '{"dependencies":{"lib":"*"}}', '.npmrc': 'audit=false' }
  restoreFiles(fs, sources)
  const first = await install('1')
  const second = await install('2')
  await install('2')
  assert.equal(images.size, 2)
  assert.equal(first[0].signature, second[0].signature)
  assert.notEqual(first[0].id, second[0].id)
  await project.restore(sources, first, load)
  assert.equal(fs.readFileSync('node_modules/lib/data.txt'), '1')
  await project.restore(sources, second, load)
  assert.equal(fs.readFileSync('node_modules/lib/data.txt'), '2')
  await project.restore({ ...sources, '.npmrc': 'omit=dev' }, second, load)
  assert.equal(fs.existsSync('node_modules'), false)
})

test('editing a package manifest cannot make an earlier image compatible with it', async () => {
  const { project, fs } = workspace()
  const sources = { 'package.json': '{"dependencies":{"lib":"1"}}' }
  restoreFiles(fs, sources)
  fs.writeFileSync('node_modules/lib/package.json', '{"version":"1"}')
  let archived
  await project.archive(image => { archived = image })
  fs.writeFileSync('package.json', '{"dependencies":{"lib":"2"}}')
  project.snapshot()
  const fresh = workspace()
  await fresh.project.restore({ 'package.json': fs.readFileSync('package.json') }, project.images(), () => assert.fail('Unexpected read'))
  assert.equal(fresh.fs.existsSync('node_modules'), false)
  await fresh.project.restore(sources, project.images(), () => archived)
  assert.equal(fresh.fs.readFileSync('node_modules/lib/package.json'), '{"version":"1"}')
})
