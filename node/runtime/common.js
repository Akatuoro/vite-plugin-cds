import fs from '../polyfills/fs/index.js'
import promises from '../polyfills/fs/promises.js'
import path from '../polyfills/path.js'
import os from '../polyfills/os.js'
import { Buffer } from '../polyfills/buffer.js'
import { EventEmitter } from '../polyfills/events.js'
import * as util from '../polyfills/util.js'
import * as stream from '../polyfills/stream.js'
import crypto from '../polyfills/crypto.js'

export function mountSystem(bins = []) {
  const builtin = '# built into the browser runtime'
  mountReadOnly('/bin', { '/bin/node': builtin, '/bin/rolldown': builtin })
  for (const program of bins) fs.writeFileSync(program, builtin, { mode: 0o755 })
}

export function mountReadOnly(dir, files) {
  for (const [file, content] of Object.entries(files)) {
    fs.writeFileSync(file, content, { mode: file.includes('/bin/') ? 0o555 : 0o444 })
  }
  fs.mount(dir)
}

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
