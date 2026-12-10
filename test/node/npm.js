import '../../node/shims/window-bootstrap.js'
import { EventEmitter } from '../../node/polyfills/events.js'
import manifest from 'npm/package.json'
import load from 'virtual:npm'
import fs from '../../node/polyfills/fs/index.js'
import promises from '../../node/polyfills/fs/promises.js'
import path from '../../node/polyfills/path.js'
import os from '../../node/polyfills/os.js'
import { Buffer } from '../../node/polyfills/buffer.js'
import * as util from '../../node/polyfills/util.js'
import * as stream from '../../node/polyfills/stream.js'

export async function npm(args) {
  let output = ''
  const stdio = {
    write(text, callback) {
      output += text
      callback?.()
    },
  }
  const events = new Map()
  const process = {
    version: 'v24.0.0', versions: { node: '24.0.0' }, platform: 'linux', arch: 'wasm32',
    argv: ['/bin/node', '/npm/bin/npm-cli.js', ...args], execPath: '/bin/node',
    env: { HOME: '/home', PATH: '/bin' }, cwd: () => '/home',
    stdout: stdio, stderr: stdio, stdin: {}, nextTick: queueMicrotask,
    on(name, fn) {
      if (!events.has(name)) events.set(name, new Set())
      events.get(name).add(fn)
    },
    off(name, fn) { events.get(name)?.delete(fn) },
    emit(name, ...args) { for (const fn of events.get(name) ?? []) fn(...args) },
    exit(code = 0) {
      this.exitCode = code
      this.emit('exit', code)
    },
  }
  // Keep npm's graceful-fs patches and CLI globals local to each invocation.
  const modules = {
    '/npm/package.json': manifest,
    fs: { ...fs },
    'fs/promises': { readFile: promises.readFile, stat: promises.lstat },
    path: Object.assign(class extends path {}, { posix: path, delimiter: ':' }),
    os: Object.assign(Object.create(os), {
      type: () => 'Linux', release: () => '0', tmpdir: () => '/tmp',
    }),
    stream, process, buffer: { Buffer },
    querystring: { parse: text => Object.fromEntries(new URLSearchParams(text)) },
    tty: { isatty: () => false },
    events: Object.assign(EventEmitter, { EventEmitter }),
    url: { URL, URLSearchParams },
    util: { ...util, formatWithOptions: (_, ...args) => util.format(...args) },
    // Loaded during startup, unused by --version.
    string_decoder: {}, constants: {}, module: {},
  }
  const cli = load(id => {
    const name = id.replace(/^node:/, '')
    if (!(name in modules)) throw Error('Missing builtin ' + id)
    return modules[name]
  }, process, Buffer)
  await cli(process)
  return { text: output.trimEnd(), failed: Boolean(process.exitCode) }
}
