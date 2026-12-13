import fs from '../polyfills/fs/index.js'
import promises from '../polyfills/fs/promises.js'
import path from '../polyfills/path.js'
import os from '../polyfills/os.js'
import { Buffer } from '../polyfills/buffer.js'
import { EventEmitter } from '../polyfills/events.js'
import * as util from '../polyfills/util.js'
import * as stream from '../polyfills/stream.js'
import crypto from '../polyfills/crypto.js'
import { resolveId } from '../resolve.js'

export const version = 'v24.0.0'
export function createProcess(entry, args, cwd, options) {
  return Object.assign(new EventEmitter(), {
    browser: true, version, versions: { node: version.slice(1) }, platform: 'browser',
    cwd: () => cwd, argv: ['/bin/node', entry, ...args], execPath: '/bin/node',
    stdin: { isTTY: false }, nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
  }, options)
}

export function timer(schedule) {
  return (...args) => {
    const id = schedule(...args)
    return { ref() { return this }, unref() { return this }, valueOf() { return id } }
  }
}

export const builtins = {
  fs, 'fs/promises': promises, path, os, crypto, util, stream, buffer: { Buffer }, events: EventEmitter,
  querystring: { parse: value => Object.fromEntries(new URLSearchParams(value)), stringify: value => new URLSearchParams(value).toString() },
  url: { URL, URLSearchParams, pathToFileURL: file => new URL(file, 'file:///'), fileURLToPath: url => new URL(url).pathname },
  readline: { createInterface() { throw Error('Interactive terminal input is unavailable in the browser runtime') } },
}

// Each invocation has a separate cache. Only the sandbox reads project code.
export function commonJSLoader(builtins, { read, globals = {}, loaded, load, transform, resolution = { platform: 'node' } }) {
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
        const source = read(file)
        if (file.endsWith('.json')) mod.exports = JSON.parse(source)
        else {
          const code = source.replace(/^#![^\n]*/, '')
          const fn = new Function(...Object.keys(globals),
            'return function (module, exports, require, __filename, __dirname) {\n' +
            (transform ? transform(code) : code) + '\n}\n//# sourceURL=' + encodeURI(file))
          fn(...Object.values(globals)).call(mod.exports, mod, mod.exports, mod.require, file, path.dirname(file))
          loaded?.(mod)
        }
        return mod.exports
      } catch (error) {
        delete cache[file]
        throw error
      }
    }
    Object.defineProperty(require, 'main', { get: () => mainModule })
    return Object.assign(require, { resolve, cache, import: id => load(parent, id) })
  }
  return createRequire
}

export function metadata() {
  return { directories: fs.directories, symlinks: fs.symlinks, modes: fs.modes }
}

export function restore({ directories, symlinks, modes }) {
  fs.directories = directories
  fs.symlinks = Object.assign(Object.create(null), symlinks)
  fs.modes = Object.assign(Object.create(null), modes)
  fs.revision++
}

export async function request(message, transfers = []) {
  const { port1, port2 } = new MessageChannel()
  const reply = Promise.withResolvers()
  port1.onmessage = ({ data }) => data.error ? reply.reject(Error(data.error)) : reply.resolve(data)
  try {
    postMessage({ ...message, reply: port2 }, [port2, ...transfers])
    return await reply.promise
  } finally {
    port1.close()
  }
}
