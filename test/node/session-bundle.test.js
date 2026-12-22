import assert from 'node:assert/strict'
import test from 'node:test'
import { Buffer } from 'node:buffer'
import { gzipSync, gunzipSync } from 'node:zlib'
import { InMemoryFS } from '../../node/polyfills/fs/index.js'
import { digest, inflateGzip, pack, unpack } from '../../node/runtime/installations.js'
import { readSessionBundle, sessionBundle } from './session-bundle.js'

const files = new Map([['app/index.js', 'console.log("🍎")'], ['empty/', null], ['db.sqlite', Uint8Array.of(0, 255)]])
const state = {
  files, cwd: '/workspace/app', active: 'app/index.js', selection: [1, 2], custom: 'node app/index.js',
  report: { title: 'The result', request: '', expected: '🍎', observed: '?', exitCode: 0 },
  launch: { program: 'cds', command: 'cds w', cwd: '/workspace/app', tool: '@sap/cds-dk@10.2.1' },
}
const base = { ...state, parent: null, command: state.custom, label: 'Initial project', name: '', draft: false, time: 1000 }
const data = {
  name: 'Report', label: 'The result', working: { ...state, files: new Map([...files, ['unsaved.js', '']]) },
  points: [base, { ...base, parent: 0, name: 'Try A', time: 2000 }, { ...base, parent: 0, draft: true, time: 3000 }],
  current: 0, forward: [2],
}

async function rewrite(blob, change) {
  const magic = 'node-playground-session-v1\n'
  const bytes = Buffer.from(await blob.arrayBuffer())
  const start = magic.length + 68
  const end = start + bytes.readUInt32BE(start - 4)
  const manifest = JSON.parse(gunzipSync(bytes.subarray(start, end)))
  change(manifest)
  const raw = gzipSync(JSON.stringify(manifest))
  const length = Buffer.alloc(4)
  length.writeUInt32BE(raw.length)
  return new Blob([magic, await digest(raw), length, raw, bytes.subarray(end)])
}

test('portable bundles retain the working copy, branches, drafts and replay state, omitting browser identity', async () => {
  const bundle = await sessionBundle({
    ...data, id: 'private', viteToken: 'private', working: { ...data.working, installations: [{ id: 'private' }] },
  })
  const copy = await readSessionBundle(bundle)
  assert.deepEqual(copy.working, { ...data.working, installations: [] })
  assert.deepEqual(copy.points, data.points.map(point => ({ ...point, installations: [] })))
  assert.deepEqual(copy.forward, [2])
  assert.equal(copy.current, 0)
  assert.equal(copy.name, data.name)
  assert.equal(copy.images.size, 0)
  await rewrite(bundle, manifest => {
    assert.ok(!JSON.stringify(manifest).includes('private'))
    assert.equal(manifest.contents.length, 3)
  })
})

test('older bundles rebase working folders and launch directories without rewriting files or commands', async () => {
  const legacy = await rewrite(await sessionBundle(data), manifest => {
    for (const snapshot of [manifest.working, ...manifest.points]) {
      snapshot.cwd = '/home/app'
      snapshot.launch.cwd = '/home/app'
    }
  })
  const copy = await readSessionBundle(legacy)
  assert.deepEqual(copy.working, { ...data.working, installations: [] })
  assert.deepEqual(copy.points, data.points.map(point => ({ ...point, installations: [] })))
})

test('compressed installations across all branches travel once, including global binaries and links', async () => {
  const fs = new InMemoryFS()
  fs.writeFileSync('/usr/local/lib/node_modules/cli/bin', 'ok', { mode: 0o755 })
  fs.mkdirSync('/usr/local/bin')
  fs.symlinkSync('../lib/node_modules/cli/bin', '/usr/local/bin/cli')
  const root = '/workspace/app/node_modules'
  fs.writeFileSync(root + '/mod/index.js', 'module.exports = 42')
  const global = await pack(fs)
  const local = await pack(fs, root)
  const installations = [{ id: global.id, dir: null }, { id: local.id, dir: '/app', signature: await digest('{}') }]
  const images = new Map([[global.id, global.bytes], [local.id, local.bytes]])
  const installed = {
    ...data, working: { ...data.working, installations: [installations[0]] },
    points: data.points.map(point => ({ ...point, installations })),
  }
  let reads = 0
  const blob = await sessionBundle(installed, id => { reads++; return images.get(id) })
  assert.equal(reads, 2)
  const copy = await readSessionBundle(blob)
  assert.deepEqual(copy.images, images)
  assert.deepEqual(copy.points[2].installations, installations)
  const target = new InMemoryFS()
  target.mkdirSync('/usr/local/bin', { recursive: true })
  for (const [id, bytes] of copy.images) await unpack(target, id === local.id ? root : undefined, { id, bytes })
  assert.equal(target.readFileSync(root + '/mod/index.js'), 'module.exports = 42')
  assert.equal(target.readFileSync('/usr/local/bin/cli'), 'ok')
  assert.equal(target.statSync('/usr/local/bin/cli').mode & 0o777, 0o755)
  const damaged = new Blob([blob.slice(0, -1), 'X'])
  await assert.rejects(readSessionBundle(damaged), /missing or damaged/i)
  await assert.rejects(readSessionBundle(await rewrite(blob, m => { m.sizes.pop() })), /archive count/)
  await assert.rejects(sessionBundle(installed, () => undefined), /missing or damaged/i)
  const stripped = await readSessionBundle(await sessionBundle(installed))
  assert.equal(stripped.images.size, 0)
  assert.deepEqual(stripped.points[1].installations, [])
})

test('invalid archives cannot inject local references, escape the project or introduce a history cycle', async () => {
  const blob = await sessionBundle(data)
  for (const change of [
    m => { m.working.files[0][0] = '../other' },
    m => { m.points[1].files.push(['node_modules/file', 0]) },
    m => { m.points[1].files.push(['app', 1]) },
    m => { m.working.files[0][1] = 9999 },
    m => { m.points[0].parent = 1 },
    m => { m.forward = [1, 1] },
    m => { m.current = -1 },
    m => { m.working.cwd = '/home/../../other' },
    m => { m.points[1].command = 'run\nother' },
    m => { m.working.report.exitCode = -1 },
    m => { m.working.installations = [{ id: '0'.repeat(64), dir: null }] },
    m => { m.working.installations = [{ id: '0'.repeat(64), dir: '/../other', signature: '1'.repeat(64) }] },
  ]) await assert.rejects(readSessionBundle(await rewrite(blob, change)))
  await assert.rejects(readSessionBundle(new Blob(['bad file'])), /session bundle/)
  await assert.rejects(readSessionBundle(blob.slice(0, -1)), /manifest size/)
  await assert.rejects(readSessionBundle(new Blob([blob, 'extra'])), /bundle length/)
  await assert.rejects(readSessionBundle(new Blob([blob.slice(0, -1), 'X'])), /checksum/)
  await assert.rejects(inflateGzip(gzipSync('x'.repeat(100000)), 10), /import limit/)
})
