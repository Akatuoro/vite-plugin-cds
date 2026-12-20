import { sendBody } from '../../polyfills/http.js'
import { request } from '../common.js'
import express from '../../libs/express.js'
import path from '../../polyfills/path.js'
import fs from '../../polyfills/fs/index.js'

// Both the CLI and imported Vite use the same virtual HTTP middleware.
// Only the sandboxed Node process has access to the virtual loopback network.
export function viteAdapter(network, cwd) {
  async function createServer({ root = cwd, base = '/', server = {}, ...options } = {}) {
    root = path.resolve(cwd, root)
    base = '/' + base.split('/').filter(Boolean).join('/')
    if (base !== '/') base += '/'
    const call = (action, data) => network.track(() => request({ vite: { action, base, ...data } }))
    const { port } = await call('start', { root, options: { ...options, server } })
    let httpServer, timer
    const changes = new Set()
    const watcher = fs.watch(root, { recursive: true }, (_, file) => {
      if (/(^|\/)(node_modules|\.git|\.cache|\.npm|dist)(\/|$)/.test(file)) return
      changes.add(path.join(root, file))
      clearTimeout(timer)
      timer = setTimeout(() => {
        call('change', { files: [...changes] }).catch(error => console.error(error.message))
        changes.clear()
      }, 100)
    })
    async function middlewares(req, res, next) {
      const { method, headers, body, url } = req
      try {
        const { asset } = await call('request', { input: { method, headers, body, url } })
        if (!asset) return next()
        if (asset.proxy) {
          const response = await network.fetch(asset.proxy, { method, headers, body })
          res.writeHead(response.status, Object.fromEntries(response.headers))
          return await sendBody(res, response.body)
        }
        res.writeHead(asset.status, asset.headers)
        res.end(asset.body)
      } catch (error) { return next(error) }
    }
    const api = {
      middlewares,
      get httpServer() { return httpServer },
      async listen(number = port) {
        const app = express()
        app.use(middlewares)
        app.use(express.static(path.join(root, 'public')))
        await new Promise((resolve, reject) => {
          httpServer = app.listen(number, resolve).once('error', reject)
        })
        return api
      },
      async close() {
        clearTimeout(timer)
        watcher.close()
        httpServer?.close()
        await call('close')
      },
    }
    return api
  }

  const api = { createServer }
  return {
    module: id => id.endsWith('/node_modules/vite/dist/node/index.js') && api,
    matches: (entry, args) => entry.endsWith('/node_modules/vite/bin/vite.js') &&
      args.every((value, i) => ['dev', 'serve', '--port', '--base', '--host', '--strictPort'].includes(value) ||
        ['--port', '--base', '--host'].includes(args[i - 1])),
    async run(args) {
      const option = name => args.includes(name) ? args[args.indexOf(name) + 1] : undefined
      const vite = await createServer({ base: option('--base') })
      await vite.listen(option('--port'))
    },
  }
}
