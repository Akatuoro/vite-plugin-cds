import assert from 'node:assert/strict'
import test from 'node:test'
import fs from '../polyfills/fs/index.js'
import { resolveId, runtimeModulePaths } from '../resolve.js'

test('only the active global CLI supplies bundled dependencies after project lookup', t => {
  const root = '/usr/local/lib/node_modules'
  const cli = root + '/@scope/tool'
  const project = '/home/bookshop'
  const importer = project + '/srv/service.js'
  const fallback = runtimeModulePaths(cli + '/bin/tool.js')
  const resolve = (paths, roots = fallback) => resolveId('lib', importer, { paths, fallback: roots, platform: 'node' })
  const install = dir => {
    const pkg = dir + '/node_modules/lib'
    fs.writeFileSync(pkg + '/package.json', '{}')
    fs.writeFileSync(pkg + '/index.js', '')
    t.after(() => fs.rmSync(pkg, { recursive: true, force: true }))
    return pkg + '/index.js'
  }
  install(root + '/unrelated')
  assert.throws(() => resolve(), /Package not installed/)
  const global = install('/usr/local/lib')
  assert.equal(resolve(), global)
  const bundled = install(cli)
  assert.equal(resolve(), bundled)
  assert.equal(resolve(undefined, runtimeModulePaths(importer)), global)
  assert.throws(() => resolveId('lib', importer), /Package not installed/)
  const local = install(project)
  assert.equal(resolve(), local)
  assert.equal(resolve(['/tmp/empty', project]), local)
  fs.writeFileSync(project + '/node_modules/lib/package.json', '{"exports":{"./other":"./index.js"}}')
  assert.throws(() => resolve(), /does not export/)
})
