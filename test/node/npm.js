import { extract, fetchMetadata } from './registry.js'
import crypto from '../../node/polyfills/crypto.js'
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
  const process = Object.assign(new EventEmitter(), {
    browser: true, umask: () => 0o022,
    version: 'v24.0.0', versions: { node: '24.0.0' }, platform: 'browser', arch: 'wasm32',
    argv: ['/bin/node', '/npm/bin/npm-cli.js', ...args], execPath: '/bin/node',
    cwd: () => '/home',
    env: {
      HOME: '/home', PATH: '/bin',
      npm_config_ignore_scripts: 'true', npm_config_audit: 'false',
      npm_config_update_notifier: 'false', npm_config_logs_max: '0',
    },
    stdout: stdio, stderr: stdio, stdin: {}, nextTick: queueMicrotask,
    exit(code = 0) {
      this.exitCode = code
      this.emit('exit', code)
    },
  })
  // Keep npm's graceful-fs patches and CLI globals local to each invocation.
  const modules = {
    '/npm/package.json': manifest,
    fs: { ...fs, constants: {}, promises },
    'fs/promises': promises,
    path, os, crypto, process,
    stream: Object.assign(class extends EventEmitter {}, stream),
    buffer: { Buffer },
    querystring: { parse: text => Object.fromEntries(new URLSearchParams(text)) },
    tty: { isatty: () => false },
    events: EventEmitter,
    url: { URL, URLSearchParams },
    util: { ...util, formatWithOptions: (_, ...args) => util.format(...args) },
    // Arborist sizes its metadata cache from the heap limit. Use a fixed browser budget.
    v8: { getHeapStatistics: () => ({ heap_size_limit: 256 * 1024 ** 2 }) },
    'make-fetch-happen': fetchMetadata,
    'browser-extract': extract,
    // Imported by npm for features outside the browser playground.
    worker_threads: { isMainThread: true },
    http2: { constants: {} },
    child_process: {}, assert: {}, zlib: {}, http: {}, https: {},
    string_decoder: {}, constants: {}, module: {},
  }
  const cli = load(id => {
    const name = id.replace(/^node:/, '')
    if (!(name in modules)) throw Error('Missing builtin ' + id)
    return modules[name]
  }, process, Buffer)
  // Delegate registry name, scope, tag and version parsing to npm itself.
  for (const spec of args.slice(1)) {
    const parsed = cli.parseSpec(spec)
    if (!parsed.registry || !parsed.name || spec.startsWith('-')) {
      throw Error('Expected an npm registry package: ' + spec)
    }
  }
  await cli(process)
  return { text: output.trimEnd(), failed: Boolean(process.exitCode) }
}
