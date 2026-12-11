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
import { resolveId } from '../resolve.js'
import { childProcess } from './child-process.js'

// Executes in a disposable browser worker. Only virtual files cross the boundary.
self.onmessage = async ({ data: { files, directories, cwd, args = [], entry, script, code, environment, subprocess } }) => {
  const output = []
  const write = value => output.push(String(value))
  const env = new Proxy({ HOME: '/home', NODE_ENV: 'production', ...environment }, {
    set(target, name, value) {
      return Reflect.set(target, name, String(value))
    },
  })
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    console[level] = (...values) => write(values.map(value => value instanceof Error ? value.stack : util.inspect(value)).join(' ') + '\n')
  }
  const proc = Object.assign(new EventEmitter(), {
    cwd: () => cwd, argv: ['/bin/node', entry, ...args], execPath: '/bin/node',
    browser: true, platform: 'browser', version: 'v24.0.0', versions: { node: '24.0.0' },
    env, stdin: { isTTY: false }, stdout: { write }, stderr: { write },
    nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
  })
  Object.assign(self, { process: proc, global: self, Buffer, setImmediate: setTimeout, clearImmediate: clearTimeout })
  fs.files = Object.assign(Object.create(null), files)
  fs.directories = new Set(directories)
  fs.cwd = cwd
  path.cwd = cwd
  fs.promises = promises
  express.static = root => {
    const directory = path.resolve(root)
    const types = { '.css': 'text/css', '.html': 'text/html', '.ico': 'image/x-icon', '.js': 'text/javascript', '.svg': 'image/svg+xml' }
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
  const resolution = { kind: 'require-call', platform: 'node' }
  const builtins = {
    express, fs, 'fs/promises': promises, path, os, util, crypto, async_hooks: asyncHooks,
    child_process: childProcess(subprocess),
    https: {
      get() { throw Error('HTTPS requests are unavailable in the browser runtime') },
    },
    readline: {
      createInterface() { throw Error('Interactive terminal input is unavailable in the browser runtime') },
    },
    'stream/promises': streamPromises, 'stream/consumers': streamConsumers,
    // CAP loads its HTTP adapters even when services are queried directly.
    _http_common: {
      parsers: {
        alloc() { throw Error('HTTP multipart parsing is unavailable in the browser runtime') },
      },
    },
    'timers/promises': { setTimeout: (ms, value) => new Promise(resolve => setTimeout(resolve, ms, value)) },
    http: { STATUS_CODES: { 200: 'OK', 201: 'Created', 204: 'No Content', 400: 'Bad Request', 404: 'Not Found', 500: 'Internal Server Error' } },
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
  function createRequire(parent) {
    function resolve(id, options) {
      if (Object.hasOwn(builtins, id.replace(/^node:/, ''))) return id
      try {
        if (options?.paths && !path.isAbsolute(id) && !id.startsWith('.')) {
          for (const directory of options.paths) {
            try {
              return resolveId(id, path.join(directory, 'index.js'), resolution)
            } catch (error) {
              if (!error.message.startsWith('Package not installed: ')) throw error
            }
          }
          throw Error('Package not installed: ' + id)
        }
        return resolveId(id, parent, resolution)
      } catch (error) {
        throw Object.assign(error, { code: 'MODULE_NOT_FOUND' })
      }
    }
    function require(id) {
      const file = resolve(id)
      const builtin = file.replace(/^node:/, '')
      if (Object.hasOwn(builtins, builtin)) return builtins[builtin]
      if (cache[file]) return cache[file].exports
      const mod = cache[file] = { filename: file, id: file, exports: {}, parent: cache[parent] ?? { filename: parent }, require: createRequire(file) }
      try {
        const source = fs.readFileSync(file, 'utf8')
        if (file.endsWith('.json')) mod.exports = JSON.parse(source)
        else {
          const fn = new Function('module', 'exports', 'require', '__filename', '__dirname',
            source.replace(/^#![^\n]*/, '') + '\n//# sourceURL=' + encodeURI(file))
          fn.call(mod.exports, mod, mod.exports, mod.require, file, path.dirname(file))
        }
        return mod.exports
      } catch (error) {
        delete cache[file]
        throw error
      }
    }
    return Object.assign(require, { resolve, cache })
  }
  try {
    self.require = createRequire(entry || path.join(cwd, 'index.js'))
    let server
    if (script) {
      const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor
      server = await new AsyncFunction('require', script)(self.require)
    } else {
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
      await import(/* @vite-ignore */ url)
    }
    const changes = Object.fromEntries(Object.entries(fs.files).filter(([name, value]) => files[name] !== value))
    const removed = Object.keys(files).filter(name => !Object.hasOwn(fs.files, name))
    const listening = Boolean(server?.listening && server.request && !proc.exitCode)
    if (listening) {
      // Reuse the CAP runtime while keeping per-request context isolated.
      let queue = Promise.resolve()
      self.onmessage = ({ data: request, ports: [reply] }) => {
        if (!reply) return
        queue = queue.then(async () => {
          try {
            reply.postMessage(await server.request(request))
          } catch (error) {
            reply.postMessage({ status: 500, body: String(error) })
          } finally {
            reply.close()
            output.length = 0
          }
        })
      }
    }
    postMessage({ listening, text: output.join(''), failed: Boolean(proc.exitCode), changes, removed, directories: [...fs.directories] })
  } catch (error) {
    postMessage({ text: output.join('') + (error.stack || error.message || String(error)), failed: true })
  }
}
