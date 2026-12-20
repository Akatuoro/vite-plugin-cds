import { installSignals } from './signals.js'
import { previewSocket } from './websocket.js'
import * as diagnostics from '../polyfills/diagnostics_channel.js'
import * as zlib from '../polyfills/zlib.js'
import * as decoder from '../polyfills/string_decoder.js'
import { createNet } from '../polyfills/net.js'
import { installWatch } from './fs-watch.js'
import { EventEmitter } from '../polyfills/events.js'
import { viteAdapter } from './vite-browser/adapter.js'
import { timers } from './handles.js'
import { scriptURL } from './scripts.js'
import { connectFilesystem } from './remote-fs.js'
import { mountReadOnly } from './mounts.js'
import { builtins as core, createProcess } from './common.js'
import { moduleLoader } from './modules.js'
import * as httpCommon from '../polyfills/http-common.js'
import * as http from '../polyfills/http.js'
import { createNetwork } from './network.js'
import express from '../libs/express.js'
import * as asyncHooks from '../polyfills/async_hooks.js'
import * as streamConsumers from '../polyfills/stream/consumers.js'
import * as streamPromises from '../polyfills/stream/promises.js'
import { runtimeModulePaths } from '../resolve.js'
import { childProcess, connectIPC, runCommand } from './child-process.js'

const { fs, path, util, buffer: { Buffer } } = core

self.onmessage = async ({ data }) => {
  const { disk, cwd, args = [], entry, environment, input, networkPort, sqlite } = data
  const output = []
  let background = false, starting = true
  const destination = fd => ({
    write(value, encoding, callback) {
      if (typeof encoding === 'function') { callback = encoding; encoding = undefined }
      if (data.ppid) postMessage({ fd, chunk: typeof value === 'string' ? Buffer.from(value, encoding) : value })
      else if (background) postMessage({ output: String(value) })
      else output.push(String(value))
      if (callback) queueMicrotask(callback)
      return true
    },
  })
  const stdout = destination(1), stderr = destination(2)
  let watching = () => false
  const defer = self.setTimeout.bind(self)
  const clock = timers(checkIdle)
  function hasInput() {
    const reading = input && stdin.readable && (stdin.listenerCount('data') || stdin.listenerCount('readable') || stdin._flowing)
    return reading || (proc.connected && proc.listenerCount('message'))
  }
  function active() {
    return clock.active || network.active || children.active || watching() || hasInput()
  }
  function checkIdle() {
    if (starting || !background || active()) return
    // Close callbacks can open a replacement handle in the same turn.
    defer(() => {
      if (background && !active()) {
        background = false
        postMessage(result(proc.exitCode ?? 0))
      }
    }, 0)
  }
  const network = createNetwork(networkPort, checkIdle, previewSocket)
  const net = createNet(network)
  http.setNetwork(network, net)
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
    const stream = level === 'error' || level === 'warn' ? stderr : stdout
    console[level] = (...values) => stream.write(values.map(value => value instanceof Error ? value.stack : util.inspect(value)).join(' ') + '\n')
  }
  function terminate(signal, code) {
    postMessage({ ...result(code), signal })
    self.close()
  }
  const proc = createProcess(entry, args, cwd, {
    exit(code = proc.exitCode ?? 0) {
      proc.emit('exit', code)
      terminate(null, code)
      throw Error('Process exited')
    },
    pid: data.pid, ppid: data.ppid, execArgv: data.execArgv ?? [], env, stdout, stderr,
  })
  Object.assign(self, clock.api)
  Object.assign(self, { process: proc, global: self, Buffer, setImmediate: setTimeout, clearImmediate: clearTimeout })
  fs.cwd = cwd
  path.cwd = cwd
  fs.promises = core['fs/promises']
  const resolution = { platform: 'node', fallback: [...runtimeModulePaths(entry), '/opt/node_modules'] }
  let children
  const stdin = Object.assign(new core.stream.Readable(), proc.stdin)
  if (input) {
    // Keep early writes and EOF queued until the script accesses stdin.
    input.addEventListener('message', ({ data }) => {
      stdin.push(data === null ? null : Buffer.from(data))
      if (data === null) {
        input.close()
        checkIdle()
      }
    })
  }
  Object.defineProperty(proc, 'stdin', { get() { input?.start(); return stdin } })
  function assert(value, message) {
    if (!value) throw Object.assign(Error(message || 'Assertion failed'), { code: 'ERR_ASSERTION' })
  }
  assert.ok = assert
  assert.equal = (a, b, message) => assert(a == b, message)
  assert.strictEqual = (a, b, message) => assert(Object.is(a, b), message)
  const builtins = {
    ...core, express, async_hooks: asyncHooks, process: proc,
    string_decoder: decoder, diagnostics_channel: diagnostics,
    net,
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
  builtins.module.builtinModules = Object.keys(builtins)
  const vite = viteAdapter(network, cwd)
  const modules = moduleLoader(builtins, resolution, data.inline, vite.module)
  const { createRequire, run } = modules
  function result(code) {
    return { text: output.join(''), exitCode: Number(code), failed: Boolean(Number(code)) }
  }

  try {
    const [{ remote, mounts }, mailbox] = await Promise.all([
      connectFilesystem(disk), installSignals(proc, data.signals, checkIdle, terminate),
    ])
    // A shell or async CLI can wait for a server long after it is ready.
    children = childProcess(proc, checkIdle, mailbox, () => {
      if (!starting || background) return
      background = true
      postMessage({ ...result(0), persistent: true })
      output.length = 0
    })
    builtins.child_process = children
    watching = installWatch(fs, disk, checkIdle)
    fs.mount('/home', remote)
    fs.mount('/usr', remote)
    fs.mkdirSync('/tmp')
    for (const [dir, files] of mounts) mountReadOnly(fs, dir, files)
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
    if (data.ipc) {
      // Attach IPC after asynchronous bootstrap so early messages stay queued.
      connectIPC(proc, data.ipc)
      proc.on('disconnect', checkIdle)
    }
    if (data.cliDepth > 5 && entry.startsWith('/opt/bin/')) throw Error('Package script recursion limit reached')
    if (data.command !== undefined) await runCommand(data.command, proc, children)
    else if (entry === path.join(cwd, '[eval]') && ['-e', '--eval'].includes(args[0])) {
      proc.argv.splice(1, 3)
      new Function('require', '__dirname', '__filename', args[1])(self.require, cwd, '[eval]')
    } else if (vite.matches(entry, args)) await vite.run(args)
    else await run(data.ppid ? self.require.resolve(entry) : entry)
    starting = false
    // Recheck after each turn. Timers can launch children, imports or requests.
    let waitedForWatcher = false
    while (true) {
      await children.idle()
      await modules.idle()
      await network.idle()
      if (children.starting || modules.active) continue
      if (children.active || hasInput() || waitedForWatcher) break
      const watch = watching()
      if (!watch && network.active) break
      const next = clock.nextTimeout(watch)
      if (!next) break
      // Give a watcher's initial debounce one turn before publishing its preview.
      waitedForWatcher = watch
      await next
    }
    const persistent = Boolean(active() && !proc.exitCode)
    if (background && persistent) return
    background = persistent
    postMessage({
      ...result(proc.exitCode ?? 0), listening: background && network.active,
      persistent: background,
    })
    output.length = 0
  } catch (error) {
    const message = error.stack?.includes(error.message) ? error.stack : String(error)
    postMessage({ text: output.join('') + message, failed: true })
  }
}
