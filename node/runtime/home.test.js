import assert from 'node:assert/strict'
import test from 'node:test'
import { InMemoryFS } from '../polyfills/fs/index.js'
import { trackHome } from './home.js'

function open(entries = new Map()) {
  const fs = new InMemoryFS()
  fs.mkdirSync('/workspace')
  fs.cwd = '/workspace'
  const home = trackHome(fs, entries)
  fs.onChange = (_, file, target, event, resolved) => {
    home.change(resolved ?? file)
    if (target) home.change(target)
  }
  function save() {
    const changes = home.changes() ?? []
    for (const [file, value] of changes) {
      if (value) entries.set(file, value)
      else entries.delete(file)
    }
    return changes.map(([file]) => file).sort()
  }
  return { fs, save, reopen: () => open(entries) }
}

test('home settings, binary files, permissions, empty folders and links survive reopening', () => {
  const { fs, save, reopen } = open()
  fs.writeFileSync('/home/.npmrc', 'fund=false', { mode: 0o600 })
  fs.mkdirSync('/home/.config/empty', { recursive: true })
  fs.chmodSync('/home/.config', 0o700)
  fs.writeFileSync('/home/.config/bytes', Uint8Array.of(0, 255, 31))
  fs.symlinkSync('.npmrc', '/home/settings')
  fs.symlinkSync('/workspace/absent', '/home/dangling')
  fs.writeFileSync('/workspace/.npmrc', 'project')
  fs.writeFileSync('/home-other/file', 'not home')
  assert.deepEqual(save(), ['.config', '.config/bytes', '.config/empty', '.npmrc', 'dangling', 'settings'])
  const next = reopen()
  assert.deepEqual(next.save(), [])
  assert.equal(next.fs.readFileSync('/home/settings'), 'fund=false')
  assert.equal(next.fs.readlinkSync('/home/dangling'), '/workspace/absent')
  assert.deepEqual(next.fs.readFileSync('/home/.config/bytes'), Uint8Array.of(0, 255, 31))
  assert.equal(next.fs.statSync('/home/.npmrc').mode & 0o777, 0o600)
  assert.equal(next.fs.statSync('/home/.config').mode & 0o777, 0o700)
  assert.deepEqual(next.fs.readdirSync('/home/.config/empty'), [])
  next.fs.writeFileSync('/home/settings', 'fund=true')
  assert.deepEqual(next.save(), ['.npmrc'])
  assert.equal(reopen().fs.readFileSync('/home/.npmrc'), 'fund=true')
})

test('home saves track directory renames and recursive removals without resaving unrelated files', () => {
  const { fs, save, reopen } = open()
  fs.writeFileSync('/home/.config/nested/setting', '')
  fs.writeFileSync('/home/keep', 'a')
  save()
  fs.renameSync('/home/.config', '/home/config')
  assert.deepEqual(save(), ['.config', '.config/nested', '.config/nested/setting', 'config', 'config/nested', 'config/nested/setting'])
  const next = reopen()
  assert.equal(next.fs.existsSync('/home/.config'), false)
  assert.equal(next.fs.readFileSync('/home/config/nested/setting'), '')
  next.fs.rmSync('/home/config', { recursive: true })
  assert.deepEqual(next.save(), ['config', 'config/nested', 'config/nested/setting'])
  assert.deepEqual(reopen().fs.readdirSync('/home'), ['keep'])
})

test('generated caches, npm logs and live port bindings stay temporary alongside persistent settings', () => {
  const { fs, save, reopen } = open()
  for (const name of ['.npm/_cacache/data', '.npm/_logs/log', '.npm/_npx/package', '.npm/_update-notifier-last-checked', '.cds/services/4004.json']) {
    fs.writeFileSync('/home/' + name, 'transient')
  }
  assert.deepEqual(save(), [])
  for (const name of ['.npmrc', '.npm/user', '.cds/services/settings.json', '.cdsrc.json', '.cache/custom']) {
    fs.writeFileSync('/home/' + name, 'saved')
  }
  save()
  const next = reopen()
  assert.deepEqual(next.fs.readdirSync('/home/.npm'), ['user'])
  assert.deepEqual(next.fs.readdirSync('/home/.cds/services'), ['settings.json'])
  assert.equal(next.fs.readFileSync('/home/.npmrc'), 'saved')
  assert.equal(next.fs.readFileSync('/home/.cdsrc.json'), 'saved')
  assert.equal(next.fs.readFileSync('/home/.cache/custom'), 'saved')
})

test('restoring home entries cannot write through a link or outside the home tree', () => {
  const fs = new InMemoryFS()
  fs.writeFileSync('/workspace/file', 'original')
  for (const path of ['../workspace/file', '/workspace/file', 'a/../../workspace/file']) {
    assert.throws(() => trackHome(fs, [[path, { data: 'changed' }]]), /Invalid home path/)
  }
  assert.throws(() => trackHome(fs, [['dir', { link: '/workspace' }], ['dir/other', { link: 'file' }]]))
  assert.deepEqual(fs.readdirSync('/workspace'), ['file'])
  assert.equal(fs.readFileSync('/workspace/file'), 'original')
})
