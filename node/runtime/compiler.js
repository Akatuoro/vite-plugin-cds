import { generateChunks } from './chunks.js'

// Only compiled source is shared across processes. Script URLs belong to the sandbox.
const cache = new Map()
const maxBytes = 8 * 1024 * 1024
let bytes = 0

// A late plugin's namespace import must use the same object as import().
// Ordinary named imports still point at the live bindings on the original entry.
function externalNamespaces(code) {
  if (!code.includes('runtime:esm:') || !code.includes('*')) return
  const { body } = this.parse(code)
  for (const node of body.reverse()) {
    if (!node.source?.value?.startsWith('runtime:esm:')) continue
    const id = JSON.stringify(node.source.value.replace('runtime:esm:', 'runtime:namespace:'))
    let replacement
    if (node.type === 'ImportDeclaration') {
      const ns = node.specifiers.find(spec => spec.type === 'ImportNamespaceSpecifier')
      if (!ns) continue
      const def = node.specifiers.find(spec => spec.type === 'ImportDefaultSpecifier')
      replacement = `import { namespace as ${ns.local.name} } from ${id};`
      if (def) replacement += `import ${def.local.name} from ${JSON.stringify(node.source.value)};`
    } else if (node.type === 'ExportAllDeclaration' && node.exported) {
      replacement = `export { namespace as ${code.slice(node.exported.start, node.exported.end)} } from ${id};`
    } else continue
    code = code.slice(0, node.start) + replacement + code.slice(node.end)
  }
  return code
}

export async function compile(graph, inline) {
  const key = JSON.stringify(graph)
  if (cache.has(key)) return cache.get(key).chunks
  const files = new Map()
  const edges = new Map()
  // Rolldown can synthesize a namespace object for 'import * as ns'.
  // Request that same object for runtime import() instead of reconstructing it
  // from the native namespace of the generated entry chunk.
  for (const { id, source, imports } of graph) {
    files.set(id, source)
    edges.set(id, imports)
    files.set('namespace:' + id, 'export * as namespace from ' + JSON.stringify(id))
  }
  const { rolldown } = await import('@rolldown/browser')
  const build = await rolldown({
    // Each file can later be the target of an arbitrary import(). Give every
    // namespace a public entry so even currently unused exports survive.
    input: [...files.keys()],
    platform: 'neutral',
    preserveEntrySignatures: 'strict',
    plugins: [{
      name: 'process-modules',
      transform: externalNamespaces,
      resolveId(id) {
        if (files.has(id)) return id
        if (id.startsWith('runtime:')) return { id, external: true }
        throw Error('Unknown virtual module: ' + id)
      },
      load(id) {
        if (!files.has(id)) throw Error('Missing virtual module: ' + id)
        return files.get(id)
      },
    }],
  })
  try {
    const output = await generateChunks(build, edges, inline)
    const chunks = output.map(({ fileName, facadeModuleId, code }) => ({ fileName, facadeModuleId, code }))
    const size = 2 * (key.length + chunks.reduce((n, chunk) => n + chunk.code.length, 0))
    if (size <= maxBytes && !cache.has(key)) {
      while (bytes + size > maxBytes) {
        const oldest = cache.keys().next().value
        bytes -= cache.get(oldest).size
        cache.delete(oldest)
      }
      bytes += size
      cache.set(key, { chunks, size })
    }
    return chunks
  } finally {
    await build.close()
  }
}

// Transform one synchronous ES module at a time. Leave its dependencies to
// the process loader so they share require.cache and the virtual filesystem.
export async function compileRequire(source) {
  const { build } = await import('@rolldown/browser')
  const { output } = await build({
    input: 'entry.mjs',
    write: false,
    platform: 'node',
    output: { format: 'cjs', exports: 'named', minify: false },
    plugins: [{
      name: 'require-esm',
      resolveId(id, importer) { return importer ? { id, external: true } : id },
      load() { return source },
    }],
  })
  return output[0].code
}
