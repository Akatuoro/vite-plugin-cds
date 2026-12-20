import { build } from 'rolldown'
import { readFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const dist = dirname(fileURLToPath(import.meta.resolve('@rolldown/browser')))

// Bundle Vite itself, before Vite has a chance to resolve any project imports.
// A resolve.alias in the project's vite.config.js would run too late.
function browserBindings() {
  const prefix = 'virtual:node/'
  return {
    name: 'vite-browser-bindings',
    async resolveId(id, importer) {
      if (isBuiltin(id)) return prefix + id.replace(/^node:/, '')
      if (id === 'rolldown' || id.startsWith('rolldown/')) {
        // In 1.5.0 the utils export has no browser condition.
        if (id === 'rolldown/utils') return join(dist, 'utils-index.browser.mjs')
        const browser = await this.resolve(id.replace('rolldown', '@rolldown/browser'), importer)
        if (!browser) this.error('Missing browser implementation for ' + id)
        return browser
      }
      // parseAst shares an internal parser that imports the Node WASI loader.
      if (importer?.startsWith(dist + '/') && id.endsWith('rolldown-binding.wasi.cjs')) {
        return join(dist, 'rolldown-binding.wasi-browser.js')
      }
    },
    transform(code, id) {
      if (!id.endsWith('/rolldown-binding.wasi-browser.js')) return
      // The isolated sandbox receives bytes and worker code from its launcher.
      return code.replace('await globalThis.fetch(__wasmUrl)', 'new Response(globalThis.wasi.binary)')
        .replace('new URL("./wasi-worker-browser.mjs", import.meta.url)', 'globalThis.wasi.worker')
    },
    load(id) {
      if (id.startsWith(prefix)) {
        return 'module.exports = globalThis.require(' + JSON.stringify(id.slice(prefix.length)) + ')'
      }
    },
  }
}

async function bundle(input, plugins = []) {
  const { output } = await build({
    input, platform: 'browser', write: false, plugins,
    transform: { define: { 'import.meta.url': JSON.stringify('file:///server.js') } },
    external: ['esbuild', '@vitejs/devtools/config'],
    output: { format: 'es', codeSplitting: false },
  })
  return output[0].code
}

const wasm = 'rolldown-binding.wasm32-wasi.wasm'
const wasi = 'wasi-worker-browser.mjs'
const assets = {
  'transport.js': () => readFile(new URL('./client.js', import.meta.url)),
  'server.js': () => bundle(fileURLToPath(new URL('./worker.js', import.meta.url)), [browserBindings()]),
  [wasi]: () => bundle(join(dist, wasi)),
  [wasm]: () => readFile(join(dist, wasm)),
  ...Object.fromEntries(['client.mjs', 'env.mjs'].map(file => [
    file, () => readFile(new URL(import.meta.resolve('vite/dist/client/' + file))),
  ])),
}

export function browserServer() {
  const prefix = '__vite-browser/'
  return {
    name: 'browser-vite-server',
    configureServer(server) {
      const cache = new Map()
      server.middlewares.use('/' + prefix.slice(0, -1), async (req, res, next) => {
        const name = req.url.slice(1)
        if (!Object.hasOwn(assets, name)) return next()
        try {
          if (!cache.has(name)) cache.set(name, assets[name]())
          res.setHeader('Content-Type', name === wasm ? 'application/wasm' : 'text/javascript')
          res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp')
          res.end(await cache.get(name))
        } catch (error) {
          cache.delete(name)
          next(error)
        }
      })
    },
    async generateBundle() {
      for (const [name, load] of Object.entries(assets)) {
        this.emitFile({ type: 'asset', fileName: prefix + name, source: await load() })
      }
    },
  }
}
