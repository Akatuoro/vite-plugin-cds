import assert from 'node:assert/strict'
import test from 'node:test'
import { parseAst } from 'rolldown/parseAst'
import { commonJSReferences } from '../references.js'

function references(code) {
  return [...commonJSReferences(parseAst(code))].map(ref => ref.name).sort()
}

test('local bindings shadow CommonJS names throughout their scope', () => {
  assert.deepEqual(references(`
    function handler({ require, nested: [module] }) {
      return require(module.id)
    }
    function load() {
      const later = () => require(id)
      if (enabled) { var require = custom }
      return later()
    }
    { const run = () => module.require(name); const module = custom }
    try {} catch ({ require }) { require(id) }
    require(id)
    module.require(id)
  `), ['module', 'require'])
})

test('imports and property keys are distinct from free CommonJS names', () => {
  assert.deepEqual(references(`
    import { require as local, loader as require } from 'pkg'
    const options = { module: 1, __dirname: 2, require: local }
    require(options.module)
    const file = options[__filename]
  `), ['__filename'])
})
