import assert from 'node:assert/strict'
import test from 'node:test'
import { InMemoryFS } from '../polyfills/fs/index.js'
import { mountReadOnly, prepareMounts } from './mounts.js'

test('mounts are optional, read-only and specific to a runtime', () => {
  const fs = new InMemoryFS()
  const other = new InMemoryFS()
  const mounts = prepareMounts({
    '/etc': { 'tool/config': 'enabled', 'tool/data': Uint8Array.of(0, 255) },
    '/var/assets': { 'config': 'other' },
  })
  for (const [dir, files] of mounts) mountReadOnly(fs, dir, files)
  assert.deepEqual(prepareMounts({}), [])
  assert.equal(other.existsSync('/etc'), false)
  assert.equal(fs.existsSync('/etc/npmrc'), false)
  assert.equal(fs.readFileSync('/etc/tool/config'), 'enabled')
  assert.equal(fs.readFileSync('/var/assets/config'), 'other')
  fs.readFileSync('/etc/tool/data')[0] = 42
  assert.deepEqual(fs.readFileSync('/etc/tool/data'), Uint8Array.of(0, 255))
  assert.throws(() => fs.writeFileSync('/etc/tool/config', 'changed'), { code: 'EROFS' })
  assert.throws(() => fs.unlinkSync('/etc/tool/config'), { code: 'EROFS' })
  assert.throws(() => fs.writeFileSync('/var/assets/new', ''), { code: 'EROFS' })
  fs.writeFileSync('/var/other', 'writable')
})

test('mounts reject invalid paths, reserved trees and file collisions before startup', () => {
  for (const dir of ['etc', '/', '/etc/', '/home', '/workspace', '/workspace/app', '/bin', '/opt/bin', '/usr/local', '/tmp', '/var/../etc']) {
    assert.throws(() => prepareMounts({ [dir]: {} }), TypeError)
  }
  for (const files of [{ '../bin/node': '' }, { '/absolute': '' }, { 'a/b': '', a: '' }, { file: 42 }, null]) {
    assert.throws(() => prepareMounts({ '/etc': files }), TypeError)
  }
  assert.throws(() => prepareMounts({ '/etc/app': {}, '/etc': {} }), /Overlapping/)
})
