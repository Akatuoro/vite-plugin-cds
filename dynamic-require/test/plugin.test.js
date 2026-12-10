import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'vite'
import { dynamicRequire } from '../vite.js'

test('dynamic require is scoped to the caller and uses native CommonJS evaluation', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'dynamic-require-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  function fixture(file, source) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    writeFileSync(path.join(root, file), source)
  }
  fixture('entry.cjs', `
    const a = require('./a/main.cjs')
    const b = require('./b/main.cjs')
    globalThis.api = { a, b, shadow: (require, id) => require(id) }
  `)
  for (const dir of ['a', 'b']) {
    fixture(dir + '/main.cjs', `
      'use strict'
      const lazy = require('../lazy.cjs')(module)
      module.exports = {
        load: name => require(name),
        resolve: name => require.resolve(name),
        direct: name => module.require(name),
        lazy, __dirname, __filename,
        static: () => require('./handler.cjs')
      }
    `)
    fixture(dir + '/handler.cjs', `globalThis.count++; module.exports = { dir: '${dir}' }`)
  }
  fixture('lazy.cjs', 'module.exports = caller => id => caller.require(id)')
  fixture('shared/index.js', 'module.exports = 42')
  fixture('broken.cjs', 'throw new Error("failed during initialization")')
  const { output } = await build({
    root, configFile: false, logLevel: 'silent',
    plugins: [dynamicRequire({
      target: ['./*/handler.cjs', './shared/**/*.js', './broken.cjs'],
    })],
    build: { write: false, rolldownOptions: { input: path.join(root, 'entry.cjs'), output: { format: 'iife' } } },
  })
  const context = { count: 0 }
  assert.ok(!output[0].code.includes(root))
  runInNewContext(output[0].code, context)
  const { a, b, shadow } = context.api
  assert.equal(a.resolve('./handler'), '/a/handler.cjs')
  assert.equal(a.__dirname, '/a')
  assert.equal(b.__filename, '/b/main.cjs')
  assert.equal(context.count, 0)
  assert.equal(a.lazy('./handler').dir, 'a')
  assert.equal(b.direct('./handler').dir, 'b')
  assert.equal(a.load('./handler'), a.static())
  assert.equal(a.load(b.resolve('./handler')), b.static())
  assert.equal(b.load('../shared'), 42)
  assert.equal(context.count, 2)
  assert.equal(shadow(id => id, 'local'), 'local')
  assert.throws(() => a.load('missing'), { code: 'MODULE_NOT_FOUND' })
  assert.throws(() => a.load('../broken'), /failed during initialization/)
})

test('a package glob isolates callers under its root from the shared registry', async t => {
  const root = mkdtempSync(path.join(tmpdir(), 'dynamic-isolation-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const pkg = path.join(root, 'node_modules/@fixture/tool')
  mkdirSync(path.join(pkg, 'lib'), { recursive: true })
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ exports: './lib/main.cjs' }))
  writeFileSync(path.join(pkg, 'lib/main.cjs'), `
    module.exports = { load: id => module.require(id), filename: __filename }
  `)
  writeFileSync(path.join(pkg, 'handler.js'), 'module.exports = "private"')
  writeFileSync(path.join(root, 'handler.js'), 'module.exports = "shared"')
  writeFileSync(path.join(root, 'entry.cjs'), `
    globalThis.api = { tool: require('@fixture/tool'), load: id => require(id) }
  `)
  const { output } = await build({
    root, configFile: false, logLevel: 'silent',
    plugins: [
      dynamicRequire({ target: './handler.js' }),
      dynamicRequire({ target: '@fixture/tool/**/*.js', isolated: true }),
    ],
    build: { write: false, rolldownOptions: { input: path.join(root, 'entry.cjs'), output: { format: 'iife' } } },
  })
  const context = {}
  runInNewContext(output[0].code, context)
  const { tool, load } = context.api
  assert.equal(tool.filename, '/lib/main.cjs')
  assert.equal(tool.load('../handler'), 'private')
  assert.equal(load('./handler'), 'shared')
  assert.throws(() => load('@fixture/tool/handler'), { code: 'MODULE_NOT_FOUND' })
})
