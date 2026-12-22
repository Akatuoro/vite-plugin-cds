import { browserServer } from './vite-browser/bindings.js'
import { fileURLToPath } from 'node:url'
import { build } from 'rolldown'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const local = file => fileURLToPath(new URL(file, import.meta.url))

function packageEntries(packages, root) {
  const files = new Map()
  const host = createRequire(join(root, 'package.json'))
  for (const spec of packages) {
    const { name } = typeof spec === 'string' ? { name: spec } : spec
    if (!/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/.test(name)) throw Error('Expected a package name: ' + name)
    const manifest = host.resolve.paths(name)?.map(dir => join(dir, name, 'package.json')).find(existsSync)
    if (!manifest) throw Error('Install the bundled package in the Vite project: ' + name)
    const { version, bin, main, exports, bundleDependencies, bundledDependencies } = JSON.parse(readFileSync(manifest, 'utf8'))
    const dir = dirname(manifest)
    const shipped = bundleDependencies || bundledDependencies
    const base = '/opt/node_modules/' + name
    if (shipped) {
      // Self-contained distributions may load commands and dependencies dynamically.
      for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !/\.(?:[cm]?js|json)$/.test(entry.name)) continue
        const file = join(entry.parentPath, entry.name)
        files.set(base + file.slice(dir.length).replaceAll('\\', '/'), readFileSync(file, 'utf8'))
      }
    } else if (main || exports || !bin || existsSync(join(dir, 'index.js'))) {
      files.set(base + '/index.cjs', { input: name })
      files.set(base + '/package.json', JSON.stringify({ name, version, main: 'index.cjs' }))
    }
    const bins = typeof bin === 'string' ? { [name.split('/').pop()]: bin } : bin
    for (const [command, file] of Object.entries(bins ?? {})) {
      if (!/^[\w-][\w.-]*$/.test(command)) throw Error('Invalid bin: ' + command)
      const path = '/opt/bin/' + command
      if (files.has(path)) throw Error('Duplicate bundled command: ' + command)
      files.set(path, shipped ? `require(${JSON.stringify(base + '/' + file)})` : { input: resolve(dir, file) })
    }
  }
  return { files, root }
}

function runtimePlugin(packages) {
  let entries
  return {
    name: 'sandbox-runtime',
    configResolved(config) { entries = packageEntries(packages, config.root) },
    resolveId(id) {
      if (['virtual:packages', 'virtual:package-files', 'virtual:node-runtime', 'virtual:sqlite-driver'].includes(id)) return '\0' + id
    },
    async load(id) {
      const { files, root } = entries
      if (id === '\0virtual:packages') {
        const bins = [...files.keys()].filter(file => file.startsWith('/opt/bin/'))
        return `export const bins = ${JSON.stringify(bins)}
          export const loadFiles = ${files.size ? "() => import('virtual:package-files')" : 'null'}`
      }
      if (id === '\0virtual:package-files') {
        const data = {}
        for (const [path, file] of files) {
          if (!file.input) { data[path] = file; continue }
          const chunk = await bundle({ input: file.input, cwd: root }, 'cjs', true)
          for (const module of chunk.moduleIds) if (!module.includes('node_modules') && module.startsWith('/')) this.addWatchFile(module)
          data[path] = chunk.code
        }
        return 'export default ' + JSON.stringify(data)
      }
      const sqlite = id === '\0virtual:sqlite-driver'
      if (!sqlite && id !== '\0virtual:node-runtime') return
      const chunk = await bundle({
        input: local(sqlite ? '../libs/sqlite-driver.js' : './process.js'), platform: 'browser',
        resolve: { alias: { events: local('../polyfills/events.js') } },
      }, sqlite ? 'es' : 'iife')
      for (const file of chunk.moduleIds) {
        if (!file.includes('node_modules') && file.startsWith('/')) this.addWatchFile(file)
      }
      return 'export default ' + JSON.stringify(chunk.code)
    },
  }
}

async function bundle(options, format, minify = false) {
  const { output } = await build({ platform: 'node', ...options, write: false, output: { format, minify, codeSplitting: false } })
  return output[0]
}

export function createRuntimeConfig({ packages = ['npm'], checkpoints = false } = {}) {
  return {
    publicDir: local('./public'),
    plugins: [runtimePlugin(packages), browserServer()],
    worker: { format: 'es', plugins: () => [runtimePlugin(packages)] },
    optimizeDeps: {
      noDiscovery: true,
      include: ['@napi-rs/wasm-runtime', '@napi-rs/wasm-runtime/fs', ...checkpoints ? ['buffer/', 'isomorphic-git'] : []],
    },
    server: { cors: false, headers: {
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    } },
  }
}

export const runtimeConfig = createRuntimeConfig()
export const sandboxConfig = createRuntimeConfig({ checkpoints: true })

export { fetchProxy } from './fetch-proxy.js'
