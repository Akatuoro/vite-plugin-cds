import { serveReactPreview } from './react-preview.js'
import { scriptURL } from './scripts.js'
import { connectFilesystem } from './remote-fs.js'
import { builtins as core, createProcess, mountReadOnly, mountSystem, timer } from './common.js'
import { moduleLoader } from './modules.js'
import * as httpCommon from '../polyfills/http-common.js'
import * as http from '../polyfills/http.js'
import { createNetwork } from './network.js'
import express from '../libs/express.js'
import * as asyncHooks from '../polyfills/async_hooks.js'
import * as streamConsumers from '../polyfills/stream/consumers.js'
import * as streamPromises from '../polyfills/stream/promises.js'
import { runtimeModulePaths } from '../resolve.js'
import { childProcess } from './child-process.js'

const { fs, path, util, buffer: { Buffer } } = core

self.onmessage = async ({ data }) => {
  const { disk, cwd, args = [], entry, environment, subprocess, networkPort, sqlite } = data
  const output = []
  let background = false
  const write = value => {
    if (background) postMessage({ output: String(value) })
    else output.push(String(value))
  }
  const network = createNetwork(networkPort, () => {
    if (background && !network.active) {
      // Allow close callbacks to rebind before releasing the process.
      setTimeout(() => {
        if (!network.active) postMessage({ exited: true })
      }, 0)
    }
  })
  http.setNetwork(network)
  self.fetch = network.fetch
  self.onunhandledrejection = event => {
    event.preventDefault()
    const error = event.reason
    postMessage({ failed: true, text: output.join('') + (error?.stack || String(error)) })
  }
  const env = new Proxy({ HOME: '/home', NODE_ENV: 'production', ...environment }, {
    set(target, name, value) {
      return Reflect.set(target, name, String(value))
    },
  })
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    console[level] = (...values) => write(values.map(value => value instanceof Error ? value.stack : util.inspect(value)).join(' ') + '\n')
  }
  const proc = createProcess(entry, args, cwd, {
    exit(code = proc.exitCode ?? 0) {
      postMessage(result(code))
      self.close()
      throw Error('Process exited')
    },
    env, stdout: { write }, stderr: { write },
  })
  self.setTimeout = timer(setTimeout)
  self.setInterval = timer(setInterval)
  Object.assign(self, { process: proc, global: self, Buffer, setImmediate: setTimeout, clearImmediate: clearTimeout })
  fs.cwd = cwd
  path.cwd = cwd
  fs.promises = core['fs/promises']
  express.static = root => {
    const directory = path.resolve(root)
    const types = { '.css': 'text/css', '.html': 'text/html', '.ico': 'image/x-icon', '.js': 'text/javascript',
      '.mjs': 'text/javascript', '.json': 'application/json', '.xml': 'application/xml', '.properties': 'text/plain', '.svg': 'image/svg+xml' }
    return (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next()
      const file = fs.statSync(directory, { throwIfNoEntry: false })?.isFile()
        ? directory : path.resolve(directory, '.' + decodeURIComponent(req.path))
      if (file !== directory && !file.startsWith(directory + '/')) return next()
      if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return next()
      res.set('Content-Type', types[path.extname(file)] || 'application/octet-stream')
      return res.send(fs.readFileSync(file))
    }
  }
  const resolution = { platform: 'node', fallback: [...runtimeModulePaths(entry), '/opt/node_modules'] }
  const children = childProcess(subprocess)
  const builtins = {
    ...core, express, async_hooks: asyncHooks, process: proc, perf_hooks: { performance },
    child_process: children,
    https: {
      get() { throw Error('HTTPS requests are unavailable in the browser runtime') },
    },
    'stream/promises': streamPromises, 'stream/consumers': streamConsumers,
    _http_common: httpCommon,
    'timers/promises': { setTimeout: (ms, value) => new Promise(resolve => setTimeout(resolve, ms, value)) },
    http,
    timers: { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate },
    module: {
      createRequire: file => createRequire(String(file).replace(/^file:\/\//, '')),
      _resolveFilename(id, parent, _isMain, options) {
        const directory = parent?.paths?.[0] ?? cwd
        return createRequire(parent?.filename ?? path.join(directory, 'index.js')).resolve(id, options ?? parent)
      },
    },
  }
  const { createRequire, run, idle } = moduleLoader(builtins, resolution, data.inline)
  function result(code) {
    return { text: output.join(''), exitCode: Number(code), failed: Boolean(Number(code)) }
  }

  try {
    const { remote, bundles } = await connectFilesystem(disk)
    fs.mount('/home', remote)
    fs.mount('/usr', remote)
    fs.mkdirSync('/tmp')
    mountSystem()
    if (Object.keys(bundles).length) mountReadOnly('/opt', bundles)
    if (sqlite) {
      const url = scriptURL(sqlite.source)
      try {
        const { createSqliteDriver } = await import(/* @vite-ignore */ url)
        const driver = createSqliteDriver(sqlite.wasmBinary)
        const DatabaseSync = await driver.initialized
        builtins.sqlite = { DatabaseSync }
        builtins['better-sqlite3'] = driver
      } finally {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url)
      }
    }
    self.require = createRequire(entry)
    if (data.reactPreview) {
      await serveReactPreview(express, network, data.reactPreview)
      write('CAP React preview via Rolldown. Rerun the dev script after edits.\n')
    } else await run(entry)
    // A listener can be pending even when the entry point returned undefined.
    do {
      await idle()
      await children.idle()
      await network.idle()
    } while (children.active)
    background = network.active && !proc.exitCode
    postMessage({ ...result(proc.exitCode ?? 0), listening: background })
    output.length = 0
  } catch (error) {
    const message = error.stack?.includes(error.message) ? error.stack : String(error)
    postMessage({ text: output.join('') + message, failed: true })
  }
}
