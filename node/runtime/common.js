import fs from '../polyfills/fs/index.js'
import promises from '../polyfills/fs/promises.js'
import path from '../polyfills/path.js'
import os from '../polyfills/os.js'
import { Buffer } from '../polyfills/buffer.js'
import { EventEmitter } from '../polyfills/events.js'
import * as util from '../polyfills/util.js'
import * as stream from '../polyfills/stream.js'
import perf_hooks from '../polyfills/perf_hooks.js'
import crypto from '../polyfills/crypto.js'

export const execPath = '/usr/local/bin/node'
export const version = 'v24.0.0'
export function createProcess(entry, args, cwd, options) {
  return Object.assign(new EventEmitter(), {
    browser: true, version, versions: { node: version.slice(1) }, platform: 'linux', arch: 'wasm32',
    umask: () => 0o022, report: { getReport: () => ({ header: {}, sharedObjects: [] }) },
    cwd: () => cwd, argv: [execPath, entry, ...args], execPath,
    stdin: { isTTY: false }, nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
  }, options)
}

export function timer(schedule) {
  return (...args) => {
    const id = schedule(...args)
    return { ref() { return this }, unref() { return this }, valueOf() { return id } }
  }
}

// Legacy consumers subclass Stream with util.inherits and Stream.call(this).
// EventEmitter initializes its listener store lazily.
function Stream() {}
util.inherits(Stream, EventEmitter)

export const builtins = {
  fs, 'fs/promises': promises, path, os, crypto, perf_hooks, util, stream: Object.assign(Stream, stream, { Stream }), buffer: { Buffer }, events: EventEmitter,
  'timers/promises': { setTimeout: (ms, value) => new Promise(resolve => setTimeout(resolve, ms, value)) },
  querystring: { parse: value => Object.fromEntries(new URLSearchParams(value)), stringify: value => new URLSearchParams(value).toString() },
  url: { URL, URLSearchParams,
    format(value, { auth = true, fragment = true, search = true } = {}) {
      const url = new URL(value)
      if (!auth) url.username = url.password = ''
      if (!fragment) url.hash = ''
      if (!search) url.search = ''
      return url.href
    },
    pathToFileURL: file => new URL(file, 'file:///'), fileURLToPath: url => new URL(url).pathname },
  readline: { createInterface() { throw Error('Interactive terminal input is unavailable in the browser runtime') } },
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
