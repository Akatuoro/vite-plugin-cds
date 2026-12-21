import * as diagnostics from '../polyfills/diagnostics_channel.js'
import * as zlib from '../polyfills/zlib.js'
import * as decoder from '../polyfills/string_decoder.js'
import { createNet } from '../polyfills/net.js'
import { EventEmitter } from '../polyfills/events.js'
import { scriptURL } from './scripts.js'
import { moduleLoader } from './modules.js'
import * as httpCommon from '../polyfills/http-common.js'
import * as http from '../polyfills/http.js'
import * as asyncHooks from '../polyfills/async_hooks.js'
import * as streamConsumers from '../polyfills/stream/consumers.js'
import * as streamPromises from '../polyfills/stream/promises.js'
import { runtimeModulePaths } from '../resolve.js'
import { builtins as core } from './common.js'

const { fs, path } = core

async function registerSqlite(builtins, sqlite) {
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

// The module shim and user scripts must share the same require cache.
export async function createProcessModules({ proc, network, children, sqlite, entry, compileRequire, inline, adapter }) {
  const cwd = proc.cwd()
  const net = createNet(network)
  http.setNetwork(network, net)
  function assert(value, message) {
    if (!value) throw Object.assign(Error(message || 'Assertion failed'), { code: 'ERR_ASSERTION' })
  }
  assert.ok = assert
  assert.equal = (a, b, message) => assert(a == b, message)
  assert.strictEqual = (a, b, message) => assert(Object.is(a, b), message)
  const builtins = {
    ...core, async_hooks: asyncHooks, process: proc,
    string_decoder: decoder, diagnostics_channel: diagnostics,
    net, child_process: children,
    tls: { connect() { throw Error('TLS sockets are unavailable in the browser runtime') } },
    tty: { isatty: () => false },
    worker_threads: { isMainThread: true },
    v8: { getHeapStatistics: () => ({ heap_size_limit: 256 * 1024 ** 2 }) },
    http2: { constants: {} }, constants: fs.constants,
    assert, 'path/win32': path.win32, 'path/posix': path.posix,
    vm: { runInThisContext: code => (0, eval)(code) },
    dns: { lookup() { throw Error('DNS lookup is unavailable in the browser runtime') } },
    zlib,
    readline: {
      createInterface(input) {
        const lines = new EventEmitter()
        let buffer = ''
        const read = chunk => {
          const parts = (buffer + chunk).split(/\r?\n/)
          buffer = parts.pop()
          for (const line of parts) lines.emit('line', line)
        }
        input.on('data', read)
        lines.close = () => { input.off('data', read); lines.emit('close') }
        return lines
      },
    },
    https: http.https,
    'stream/promises': streamPromises, 'stream/consumers': streamConsumers,
    _http_common: httpCommon,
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
  builtins['readline/promises'] = builtins.readline
  builtins.module.Module = class Module {
    static _resolveFilename = builtins.module._resolveFilename
    static _nodeModulePaths = dir => [path.join(dir, 'node_modules')]
    constructor(file, parent) {
      this.filename = file
      this.parent = parent
      this.exports = {}
      this.require = createRequire(file)
    }
  }
  if (sqlite) await registerSqlite(builtins, sqlite)
  builtins.module.builtinModules = Object.keys(builtins)
  const resolution = { platform: 'node', fallback: [...runtimeModulePaths(entry), '/opt/node_modules'] }
  const modules = moduleLoader(builtins, resolution, inline, adapter, compileRequire)
  const { createRequire } = modules
  return modules
}
