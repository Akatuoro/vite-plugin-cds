import { commonJS, moduleLoader } from './modules.js'
import * as httpCommon from '../polyfills/http-common.js'
import * as http from '../polyfills/http.js'
import { createNetwork } from './network.js'
import express from '../libs/express.js'
import fs from '../polyfills/fs/index.js'
import promises from '../polyfills/fs/promises.js'
import path from '../polyfills/path.js'
import os from '../polyfills/os.js'
import { Buffer } from '../polyfills/buffer.js'
import { EventEmitter } from '../polyfills/events.js'
import * as util from '../polyfills/util.js'
import * as asyncHooks from '../polyfills/async_hooks.js'
import * as stream from '../polyfills/stream.js'
import * as streamConsumers from '../polyfills/stream/consumers.js'
import * as streamPromises from '../polyfills/stream/promises.js'
import crypto from '../polyfills/crypto.js'
import { resolveId, runtimeModulePaths } from '../resolve.js'
import { childProcess } from './child-process.js'

// Each sandbox gets its own filesystem snapshot and virtual network connection.
self.onmessage = async ({ data: { files, directories, symlinks, modes, cwd, args = [], entry, environment, subprocess, networkPort, sqlite } }) => {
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
  const proc = Object.assign(new EventEmitter(), {
    exit(code = proc.exitCode ?? 0) {
      postMessage(result(code))
      self.close()
      throw Error('Process exited')
    },
    cwd: () => cwd, argv: ['/bin/node', entry, ...args], execPath: '/bin/node',
    browser: true, platform: 'browser', version: 'v24.0.0', versions: { node: '24.0.0' },
    env, stdin: { isTTY: false }, stdout: { write }, stderr: { write },
    nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
  })
  // The sandbox lifetime follows its network resources. Timers don't hold it
  // open, but Node libraries expect chainable handles that clearTimeout accepts.
  for (const name of ['setTimeout', 'setInterval']) {
    const schedule = self[name].bind(self)
    self[name] = (...args) => {
      const id = schedule(...args)
      return { ref() { return this }, unref() { return this }, valueOf() { return id } }
    }
  }
  Object.assign(self, { process: proc, global: self, Buffer, setImmediate: setTimeout, clearImmediate: clearTimeout })
  fs.files = Object.assign(Object.create(null), files)
  fs.directories = new Set(directories)
  fs.symlinks = Object.assign(Object.create(null), symlinks)
  fs.modes = Object.assign(Object.create(null), modes)
  fs.cwd = cwd
  path.cwd = cwd
  fs.promises = promises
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
  const resolution = { platform: 'node', fallback: runtimeModulePaths(entry) }
  const children = childProcess(subprocess)
  const builtins = {
    express, fs, 'fs/promises': promises, path, os, util, crypto, async_hooks: asyncHooks,
    child_process: children,
    https: {
      get() { throw Error('HTTPS requests are unavailable in the browser runtime') },
    },
    readline: {
      createInterface() { throw Error('Interactive terminal input is unavailable in the browser runtime') },
    },
    'stream/promises': streamPromises, 'stream/consumers': streamConsumers,
    _http_common: httpCommon,
    'timers/promises': { setTimeout: (ms, value) => new Promise(resolve => setTimeout(resolve, ms, value)) },
    http,
    querystring: { parse: value => Object.fromEntries(new URLSearchParams(value)), stringify: value => new URLSearchParams(value).toString() },
    timers: { setTimeout, clearTimeout, setInterval, clearInterval, setImmediate, clearImmediate },
    events: EventEmitter, stream, buffer: { Buffer }, process: proc, perf_hooks: { performance },
    url: { URL, URLSearchParams, pathToFileURL: file => new URL(file, 'file:///'), fileURLToPath: url => new URL(url).pathname },
    module: {
      createRequire: file => createRequire(String(file).replace(/^file:\/\//, '')),
      _resolveFilename(id, parent, _isMain, options) {
        const directory = parent?.paths?.[0] ?? cwd
        return createRequire(parent?.filename ?? path.join(directory, 'index.js')).resolve(id, options ?? parent)
      },
    },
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
      if (cache[file]) return cache[file].exports
      const mod = cache[file] = { filename: file, id: file, exports: {}, parent: isMain ? null : cache[parent] ?? { filename: parent }, require: createRequire(file) }
      if (isMain) mainModule = mod
      try {
        const source = fs.readFileSync(file, 'utf8')
        if (file.endsWith('.json')) mod.exports = JSON.parse(source)
        else {
          const fn = new Function('module', 'exports', 'require', '__filename', '__dirname',
            commonJS(source.replace(/^#![^\n]*/, '')) + '\n//# sourceURL=' + encodeURI(file))
          fn.call(mod.exports, mod, mod.exports, mod.require, file, path.dirname(file))
        }
        return mod.exports
      } catch (error) {
        delete cache[file]
        throw error
      }
    }
    Object.defineProperty(require, 'main', { get: () => mainModule })
    return Object.assign(require, { resolve, cache, import: id => modules.load(parent, id) })
  }
  const modules = moduleLoader(builtins, createRequire, resolution)
  function result(code) {
    const changes = Object.fromEntries(Object.entries(fs.files).filter(([name, value]) => files[name] !== value))
    const removed = Object.keys(files).filter(name => !Object.hasOwn(fs.files, name))
    return {
      text: output.join(''), exitCode: Number(code), failed: Boolean(Number(code)),
      changes, removed, symlinks: fs.symlinks, modes: fs.modes, directories: [...fs.directories],
    }
  }

  try {
    if (sqlite) {
      const url = URL.createObjectURL(new Blob([sqlite.source], { type: 'text/javascript' }))
      try {
        const { createSqliteDriver } = await import(/* @vite-ignore */ url)
        const driver = createSqliteDriver(sqlite.wasmBinary)
        const DatabaseSync = await driver.initialized
        builtins.sqlite = { DatabaseSync }
        builtins['better-sqlite3'] = driver
      } finally {
        URL.revokeObjectURL(url)
      }
    }
    self.require = createRequire(entry)
    await modules.run(entry)
    // A listener can be pending even when the entry point returned undefined.
    do {
      await modules.idle()
      await children.idle()
      await network.idle()
    } while (children.active)
    background = network.active && !proc.exitCode
    postMessage({ ...result(proc.exitCode ?? 0), listening: background })
    output.length = 0
  } catch (error) {
    postMessage({ text: output.join('') + (error.stack || error.message || String(error)), failed: true })
  }
}
