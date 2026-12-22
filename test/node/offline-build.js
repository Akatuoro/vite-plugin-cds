import { createHash } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { build } from 'vite'
import { createRuntimeConfig } from '../../node/runtime/vite.js'

const worker = 'offline-worker.js'
const mime = { js: 'text/javascript', mjs: 'text/javascript', html: 'text/html', css: 'text/css', wasm: 'application/wasm' }

function manifest(dev = false) {
  let publicDir
  return {
    name: 'playground-offline-manifest',
    enforce: 'post',
    configResolved(config) { publicDir = config.publicDir },
    async generateBundle(options, bundle) {
      const hash = createHash('sha256')
      const files = [], aliases = {}, wasm = new Map()
      const include = (name, data) => {
        const path = '/' + name
        hash.update(name).update(data)
        // Vite and the standalone bundler can emit the same large WASM module.
        if (name.endsWith('.wasm')) {
          const id = createHash('sha256').update(data).digest('hex')
          if (wasm.has(id)) {
            aliases[path] = wasm.get(id)
            return
          }
          wasm.set(id, path)
        }
        files.push(path)
      }
      for (const [name, output] of Object.entries(bundle)) {
        if (name === 'index.html' || name.startsWith('assets/') || name.startsWith('__vite-browser/')) {
          include(name, output.type === 'chunk' ? output.code : output.source)
        }
      }
      if (!files.includes('/index.html')) this.error('Missing playground entry page')
      for (const name of ['preview-host.js', '__preview-tab.html',
        ...Array.from(await readdir(resolve(publicDir, 'playground')), file => 'playground/' + file)]) {
        include(name, await readFile(resolve(publicDir, name)))
      }
      const code = await readFile(new URL('./offline-worker.js', import.meta.url), 'utf8')
      const version = hash.update(code).update(String(dev)).digest('hex').slice(0, 20)
      this.emitFile({ type: 'asset', fileName: worker,
        source: 'self.playgroundBuild = ' + JSON.stringify({ version, files, aliases, dev }) + '\n' + code })
    },
  }
}

// Dev modules depend on Vite's HMR connection and transient import URLs.
// Prepare the same self-contained build in memory for offline startup only.
function development() {
  return {
    name: 'playground-offline-dev',
    apply: 'serve',
    configureServer(server) {
      let pending
      async function compile() {
        const config = createRuntimeConfig({ checkpoints: true })
        const result = await build({
          ...config, configFile: false, root: server.config.root, logLevel: 'error',
          plugins: [...config.plugins, manifest(true)], build: { write: false },
        })
        return new Map(result.output.map(file =>
          ['/' + file.fileName, file.type === 'chunk' ? file.code : file.source]))
      }
      server.watcher.on('change', () => { pending = undefined })
      server.middlewares.use(async (req, res, next) => {
        if (req.url !== '/' + worker && !req.headers['x-playground-build']) return next()
        try {
          const files = await (pending ??= compile())
          const body = files.get(req.url)
          if (body === undefined) return next()
          for (const [key, value] of Object.entries(server.config.server.headers)) res.setHeader(key, value)
          res.setHeader('Content-Type', mime[req.url.split('.').pop()] ?? 'application/octet-stream')
          res.setHeader('Cache-Control', 'no-store')
          res.end(body)
        } catch (error) {
          pending = undefined
          next(error)
        }
      })
    },
  }
}

export const offlineBuild = [manifest(), development()]
