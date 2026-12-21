import { script, scriptURL } from './scripts.js'
import { request } from './common.js'
import { parse } from 'es-module-lexer/js'
import fs from '../polyfills/fs/index.js'
import path from '../polyfills/path.js'
import { resolveId } from '../resolve.js'

function fileURL(file) {
  const url = new URL('file:///')
  url.pathname = file.replaceAll('%', '%25')
  return url.href
}

function isModule(file, source) {
  if (file.endsWith('.mjs')) return true
  if (file.endsWith('.cjs') || file.endsWith('.json')) return false
  for (let dir = path.dirname(file); dir !== '/' && path.basename(dir) !== 'node_modules'; dir = path.dirname(dir)) {
    const manifest = path.join(dir, 'package.json')
    if (!fs.existsSync(manifest)) continue
    const { type } = JSON.parse(fs.readFileSync(manifest, 'utf8'))
    if (type) return type === 'module'
    break
  }
  if (/\b(import|export)\b/.test(source) && parse(source)[3]) return true
  // Ambiguous .js files may use top-level await without static imports.
  if (/\bawait\b/.test(source)) {
    try { new Function(source.replace(/^#![^\n]*/, '')) }
    catch (error) { if (error instanceof SyntaxError) return true }
  }
  return false
}

// Only rewrite actual import expressions. Keep the arguments intact, including
// nested expressions, so computed specifiers resolve at execution time.
function commonJS(source) {
  if (!source.includes('import')) return source
  for (const { ss, d } of parse(source)[0].reverse()) {
    if (d >= 0) source = source.slice(0, ss) + 'module.require.import' + source.slice(ss + 6)
  }
  return source
}

export function moduleLoader(builtins, resolution, inline, adapter, compileRequire) {
  function moduleURL(source, file) {
    return scriptURL(script(source + '\n//# sourceURL=' + encodeURI(file), inline))
  }

  const cache = Object.create(null)
  let mainModule
  function createRequire(parent) {
    function resolve(id, options) {
      if (Object.hasOwn(builtins, id.replace(/^node:/, ''))) return id
      try {
        return resolveId(id, parent, { ...resolution, kind: 'require-call', paths: options?.paths })
      } catch (error) {
        throw Object.assign(error, { code: 'MODULE_NOT_FOUND' })
      }
    }
    function require(id, isMain = false) {
      const file = resolve(id)
      const builtin = file.replace(/^node:/, '')
      if (Object.hasOwn(builtins, builtin)) return builtins[builtin]
      const provided = adapter?.(file)
      if (provided) return provided
      if (cache[file]) return cache[file].exports
      const mod = cache[file] = { filename: file, id: file, exports: {}, parent: isMain ? null : cache[parent] ?? { filename: parent }, require: createRequire(file) }
      if (isMain) mainModule = mod
      try {
        const source = fs.readFileSync(file, 'utf8')
        if (file.endsWith('.json')) mod.exports = JSON.parse(source)
        else {
          const code = source.replace(/^#![^\n]*/, '')
          const wrap = body => new Function('module', 'exports', 'require', '__filename', '__dirname',
            commonJS(body) + '\n//# sourceURL=' + encodeURI(file))
          let fn
          try { fn = wrap(code) }
          catch (error) {
            if (!(error instanceof SyntaxError) || !isModule(file, code)) throw error
            fn = wrap(compileRequire(code))
          }
          fn.call(mod.exports, mod, mod.exports, mod.require, file, path.dirname(file))
        }
        return mod.exports
      } catch (error) {
        delete cache[file]
        throw error
      }
    }
    Object.defineProperty(require, 'main', { get: () => mainModule })
    return Object.assign(require, { resolve, cache, import: id => load(parent, id) })
  }

  // Native import() caches evaluation and live bindings by URL in this worker.
  const urls = new Map()
  const pending = new Set()
  let compiling = Promise.resolve()

  // Writes invalidate lookup results, while previously evaluated modules keep
  // their identity for the life of this process.
  const resolutions = new Map()
  let revision = fs.revision
  function resolve(id, parent) {
    id = String(id)
    const builtin = id.replace(/^node:/, '')
    if (Object.hasOwn(builtins, builtin)) return 'node:' + builtin
    if (revision !== fs.revision) {
      resolutions.clear()
      revision = fs.revision
    }
    const key = JSON.stringify([parent, id])
    if (resolutions.has(key)) return resolutions.get(key)
    try {
      const url = /^(file:|\/|\.\.?\/)/.test(id) ? new URL(id, fileURL(parent)) : null
      const file = resolveId(url ? decodeURIComponent(url.pathname) : id, parent, { ...resolution, kind: 'import-statement' })
      const real = fs.realpathSync(file)
      const target = url?.search || url?.hash ? fileURL(real) + url.search + url.hash : real
      resolutions.set(key, target)
      return target
    } catch (error) {
      throw Object.assign(error, { code: 'ERR_MODULE_NOT_FOUND' })
    }
  }

  function collect(id, graph) {
    const external = 'runtime:' + encodeURIComponent(id)
    if (urls.has('namespace:' + id)) return 'runtime:esm:' + encodeURIComponent(id)
    if (urls.has(id)) return external
    if (graph.has(id)) return id
    const file = id.startsWith('file:') ? decodeURIComponent(new URL(id).pathname) : id
    const builtin = file.startsWith('node:') || adapter?.(file)
    let source = builtin ? '' : fs.readFileSync(file, 'utf8').replace(/^#![^\n]*/, '')
    if (builtin || !isModule(file, source)) {
      const value = createRequire(file)(file)
      const names = Object.keys(value ?? {}).filter(key => key !== 'default' && /^[\w$]+$/.test(key))
      source = 'const value = globalThis.require(' + JSON.stringify(file) + '); export default value;\n'
      source += names.map((key, i) => `const v${i}=value[${JSON.stringify(key)}]; export {v${i} as ${JSON.stringify(key)}};`).join('\n')
      const url = moduleURL(source, file)
      urls.set(id, () => url)
      return external
    }

    const imports = []
    const record = { id, source, imports }
    graph.set(id, record)
    // Resolve before bundling so relative imports and import.meta retain the
    // original importer, even when Rolldown combines several source files.
    for (const { ss, s, e, d, n, a, se } of parse(source)[0].reverse()) {
      if (d === -1) {
        const target = collect(resolve(n, file), graph)
        if (graph.has(target)) imports.push(target)
        source = source.slice(0, s - 1) + JSON.stringify(target) + source.slice(a === -1 ? e + 1 : se)
      } else if (d >= 0) {
        source = source.slice(0, ss) + `globalThis.__virtualImport.bind(null,${JSON.stringify(file)})` + source.slice(ss + 6)
      } else {
        source = source.slice(0, s) + `globalThis.__virtualMeta(${JSON.stringify(id)})` + source.slice(e)
      }
    }
    record.source = source
    return id
  }

  async function link(id) {
    if (urls.has(id)) return urls.get(id)
    const graph = new Map()
    collect(id, graph)
    if (!graph.size) return urls.get(id)
    const chunks = await request({ compile: [...graph.values()] })
    // Materialize only imported chunks. In inline mode even a tiny entry wrapper
    // embeds its dependency's full data URL, and most wrappers are never used.
    const outputs = new Map(chunks.map(chunk => [chunk.fileName, chunk]))
    function chunkURL(name) {
      if (name.startsWith('runtime:')) {
        const key = decodeURIComponent(name.slice(8).replace(/^esm:/, ''))
        if (!urls.has(key)) throw Error('Missing external module: ' + key)
        return urls.get(key)()
      }
      const chunk = outputs.get(name.replace(/^\.\//, ''))
      if (!chunk) throw Error('Missing output chunk: ' + name)
      if (chunk.url) return chunk.url
      let code = chunk.code
      for (const { s, e, d, n } of parse(code)[0].reverse()) {
        if (d === -1) code = code.slice(0, s) + chunkURL(n) + code.slice(e)
      }
      chunk.url = moduleURL(code, chunk.facadeModuleId || chunk.fileName)
      return chunk.url
    }
    for (const { facadeModuleId, fileName } of chunks) {
      if (facadeModuleId) urls.set(facadeModuleId, () => chunkURL(fileName))
    }
    if (!urls.has(id)) throw Error('Missing entry for ' + id)
    return urls.get(id)
  }

  async function load(parent, specifier) {
    const id = resolve(specifier, parent)
    const provided = adapter?.(id)
    if (provided) return provided
    // Serialize graph publication, never evaluation. Top-level await can
    // recursively request another compilation while this module evaluates.
    const linked = compiling.then(() => link(id))
    compiling = linked.catch(() => {})
    const task = linked.then(async getURL => {
      const facade = urls.get('namespace:' + id)
      if (facade) return (await import(/* @vite-ignore */ facade())).namespace
      return import(/* @vite-ignore */ getURL())
    })
    pending.add(task)
    try { return await task } finally { pending.delete(task) }
  }
  self.__virtualImport = load
  const metadata = new Map()
  self.__virtualMeta = id => {
    if (!metadata.has(id)) {
      const url = id.startsWith('file:') ? id : fileURL(id)
      const filename = decodeURIComponent(new URL(url).pathname)
      metadata.set(id, {
        url, filename, dirname: path.dirname(filename),
        resolve(specifier) {
          const target = resolve(specifier, filename)
          return /^(node|file):/.test(target) ? target : fileURL(target)
        },
      })
    }
    return metadata.get(id)
  }
  return {
    createRequire,
    async run(entry) {
      if (isModule(entry, fs.readFileSync(entry, 'utf8'))) await load(entry, entry)
      else {
        const main = createRequire(entry)(entry, true)
        if (main instanceof Promise) await main
      }
    },
    get active() { return pending.size > 0 },
    async idle() {
      do {
        await Promise.allSettled(pending)
        await new Promise(resolve => setTimeout(resolve, 0))
      } while (pending.size)
    },
  }
}
