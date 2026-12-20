import { hotTransport } from './hot.js'
import { loadConfig } from './config.js'
import { mountProject } from './filesystem.js'
import { builtins, createProcess, timer } from '../common.js'
import * as http from '../../polyfills/http.js'
import picomatch from 'picomatch'

// Deliberately limited to this worker. Vite imports
// server-side APIs even when sockets, watchers and config loading are off.
function installGlobals(fs, root) {
  // Vite's lexer writes directly into a view of its WASM memory. Use the
  // Buffer shipped with Rolldown's memfs for that operation.
  const Buffer = fs.readFileSync('/dist/client/client.mjs').constructor
  const toString = Buffer.prototype.toString
  Buffer.prototype.toString = function (encoding, ...args) {
    if (encoding !== 'base64url') return toString.call(this, encoding, ...args)
    return toString.call(this, 'base64', ...args).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  }
  const process = createProcess('/vite.js', [], root, {
    env: { NODE_ENV: 'development' }, stdout: {}, stderr: {}, execArgv: [],
  })
  const modules = {
    ...builtins, process, fs, 'fs/promises': fs.promises, buffer: { Buffer }, picomatch,
    http, https: http,
    module: { createRequire: () => require, builtinModules: Object.keys(builtins), Module: class {} },
    worker_threads: { MessageChannel, Worker },
    tty: { isatty: () => false },
    util: {
      ...builtins.util,
      isDeepStrictEqual: (a, b) => a === b || JSON.stringify(a) === JSON.stringify(b),
    },
    crypto: {
      ...builtins.crypto,
      randomBytes: n => builtins.crypto.randomFillSync(Buffer.alloc(n)),
    },
  }
  function require(id) {
    const name = id.replace(/^node:/, '')
    if (Object.hasOwn(modules, name)) return modules[name]
    if (['assert', 'child_process', 'dns', 'http2', 'ms', 'net', 'tls', 'v8', 'zlib'].includes(name)) return {}
    throw Error('Unsupported module ' + id)
  }
  require.resolve = id => { throw Error('Cannot resolve ' + id) }
  builtins.path.cwd = root
  Object.assign(globalThis, { setTimeout: timer(setTimeout), require, Buffer, global: globalThis, process })
}

async function start({ root, base, disk, wasi, client: clientCode, env, transport, options }) {
  globalThis.wasi = wasi
  const { memfs } = await import('rolldown/experimental')
  memfs.volume.fromJSON({ '/dist/client/client.mjs': clientCode, '/dist/client/env.mjs': env })
  const cacheDir = root + '/node_modules/.vite'
  await mountProject(memfs, disk, cacheDir)
  installGlobals(memfs.fs, root)
  const vite = await import('vite')
  const project = vite.mergeConfig(await loadConfig(root, memfs.fs, vite), options)
  const hot = hotTransport()
  const config = {
    ...project, base, root, cacheDir, configFile: false, envDir: false,
    css: { ...project.css, postcss: { plugins: [] } },
  }
  const server = await vite.createServer({
    ...config,
    plugins: [hot.plugin, project.plugins],
    server: { ...project.server, proxy: undefined, cors: false, allowedHosts: true, host: '127.0.0.1', middlewareMode: true, watch: null, ws: false },
    build: { rolldownOptions: { input: root + '/index.html' } },
    environments: {
      client: {
        dev: {
          createEnvironment(name, resolved) {
            return new vite.DevEnvironment(name, resolved, {
              hot: true, disableFetchModule: true,
              transport: hot.transport,
            })
          },
        },
      },
    },
  })
  const client = server.environments.client
  return {
    connect: hot.connect,
    info: { engine: vite.rolldownVersion, port: server.config.server.port },
    async request(input) {
      const { url } = input
      if (!url.startsWith(base)) return
      const pathname = decodeURIComponent(url.slice(base.length - 1).split('?')[0])
      if (pathname === '/__open-in-editor' || pathname.includes('\\')) return
      if (pathname.startsWith('/@fs/') && pathname !== '/@fs/dist/client/env.mjs') return
      const optimized = /^\/node_modules\/\.vite\/deps\/[\w.-]+\.js(?:\.map)?$/.test(pathname)
      if (!optimized && /\/(?:\.|node_modules(?:\/|$))/.test(pathname)) return
      for (const [prefix, rule] of Object.entries(project.server?.proxy ?? {})) {
        if (!(prefix.startsWith('^') ? new RegExp(prefix).test(url) : url.startsWith(prefix))) continue
        const { target, rewrite } = typeof rule === 'string' ? { target: rule } : rule
        // The Node adapter enforces virtual loopback access for every fetch.
        return { proxy: target.replace(/\/$/, '') + (rewrite ? rewrite(url) : url) }
      }
      const req = new http.IncomingMessage(input)
      const res = new http.ServerResponse()
      return new Promise((resolve, reject) => {
        res.on('finish', () => {
          if (res.statusCode === 404) return resolve()
          let body = res.body
          if (pathname === '/@vite/client') {
            if (typeof body !== 'string') body = new TextDecoder().decode(body)
            body = transport + '\n' + body
            res.removeHeader('content-length')
          }
          resolve({ status: res.statusCode, headers: res.getHeaders(), body })
        })
        server.middlewares(req, res, error => error ? reject(error) : resolve())
        req.dispatch()
      })
    },
    async change(files) {
      const modules = new Set()
      let reload = false
      for (const file of files) {
        if (file.endsWith('.html') || !memfs.fs.existsSync(file)) reload = true
        for (const mod of client.moduleGraph.getModulesByFile(file) || []) modules.add(mod)
      }
      if (reload) {
        client.moduleGraph.invalidateAll()
        hot.transport.send({ type: 'full-reload' })
      } else {
        for (const mod of modules) await client.reloadModule(mod)
      }
    },
    async build(input) {
      const result = await vite.build({
        ...config,
        build: { write: false, minify: false, rolldownOptions: { input, preserveEntrySignatures: 'strict' } },
      })
      return result.output.find(chunk => chunk.isEntry).code
    },
  }
}

let api
let queue = Promise.resolve()
self.onmessage = ({ data: { id, method, value } }) => {
  queue = queue.then(async () => {
    if (method === 'start') {
      api = await start(value)
      return api.info
    }
    return api[method](value)
  }).then(result => postMessage({ id, result }), error => postMessage({ id, error: error.message || String(error) }))
}
