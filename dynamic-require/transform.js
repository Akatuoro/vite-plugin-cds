import { posix } from 'node:path'
import { commonJSReferences } from './references.js'
import { RolldownMagicString } from 'rolldown'
import { Visitor } from 'rolldown/utils'
import { registryId } from './registry.js'

export function transformRequires(code, ast, filename, scopeId, devScope) {
  const refs = commonJSReferences(ast)
  if (!refs.size) return
  const edits = []
  let esm = devScope !== undefined
  new Visitor({
    ImportDeclaration() { esm = true },
    ExportNamedDeclaration() { esm = true },
    ExportDefaultDeclaration() { esm = true },
    ExportAllDeclaration() { esm = true },
    UnaryExpression({ operator, argument }) {
      // Feature detection in UMD wrappers must not create a module binding.
      if (operator === 'typeof') refs.delete(argument)
    },
    CallExpression({ callee, arguments: args }) {
      if (!refs.has(callee) || callee.name !== 'require') return
      if (typeof args[0]?.value !== 'string') edits.push(callee)
    },
    MemberExpression(node) {
      if (!refs.has(node.object)) return
      const property = node.computed ? node.property.value : node.property.name
      if (node.object.name === 'require' && property === 'resolve') edits.push(node.object)
      if (node.object.name === 'module') {
        refs.delete(node.object)
        if (property === 'require') edits.push(node)
      }
    },
  }).visit(ast)
  // A library may pass its module to another function which calls .require()
  // later. Preserve the actual CommonJS module, including its exports object.
  const globals = new Set([...refs].map(ref => ref.name))
  const prefix = []
  if (globals.has('__filename')) prefix.push(`const __filename = ${JSON.stringify(filename)};`)
  if (globals.has('__dirname')) prefix.push(`const __dirname = ${JSON.stringify(posix.dirname(filename))};`)
  const bindModule = !esm && globals.has('module')
  if (!edits.length && !bindModule && !prefix.length) return

  const result = new RolldownMagicString(code)
  if (edits.length || bindModule) {
    let name = '__dynamicRequire'
    while (code.includes(name)) name += '_'
    for (const node of edits) result.overwrite(node.start, node.end, name)
    const id = JSON.stringify(devScope === undefined ? scopeId : registryId)
    if (esm) prefix.push(`import ${name}Factory from ${id};`)
    let factory = esm ? name + 'Factory' : `require(${id})`
    if (devScope !== undefined) factory += `[${devScope}]`
    prefix.push(`const ${name} = ${factory}(${JSON.stringify(filename)});`)
    if (bindModule) prefix.push(`module.require = ${name};`)
  }
  let offset = ast.hashbang?.end ?? 0
  for (const node of ast.body) {
    if (!node.directive) break
    offset = node.end
  }
  result.appendLeft(offset, '\n' + prefix.join('\n') + '\n')
  return { code: result.toString(), map: result.generateMap({ hires: true }).toString() }
}
