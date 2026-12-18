import { signal } from '../interrupt.js'
import { resolveExecutable } from '../executable.js'
import { unpackTar } from 'modern-tar'
import { Buffer } from '../../polyfills/buffer.js'
import { createHash } from '../../polyfills/crypto.js'
import { EventEmitter } from '../../polyfills/events.js'
import fs from '../../polyfills/fs/index.js'

async function download(uri, options = {}) {
  const url = new URL(uri)
  if (url.origin !== 'https://registry.npmjs.org') throw Error('Unsupported registry')
  const response = await fetch(url, {
    credentials: 'omit', redirect: 'error', signal: options.signal && signal ? AbortSignal.any([options.signal, signal]) : signal ?? options.signal,
    headers: { accept: options.headers?.accept ?? '*/*' },
  })
  if (!response.ok) throw Object.assign(Error(`GET ${url} returned ${response.status}`), {
    code: 'E' + response.status, statusCode: response.status,
  })
  return response
}

// npm-registry-fetch listens for the Node response body's end event.
async function fetchMetadata(uri, options) {
  if (options.method !== 'GET') throw Error('Only registry reads are supported')
  const response = await download(uri, options)
  const body = new EventEmitter()
  return {
    url: response.url, status: response.status, headers: response.headers, body,
    async json() {
      const result = await response.json()
      body.emit('end')
      return result
    },
  }
}

// Arborist supplies the tarball URL and integrity selected by pacote.
async function extract(spec, dest, { resolved, integrity }) {
  const response = await download(resolved)
  const bytes = await response.arrayBuffer()
  const digest = createHash('sha512').update(bytes).digest('base64')
  if ('sha512-' + digest !== String(integrity)) {
    throw Object.assign(Error('Integrity check failed for ' + spec), { code: 'EINTEGRITY' })
  }

  const tar = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  // npm strips the first path component. @types archives use the library name.
  let prefix
  for (const { header, data } of await unpackTar(tar)) {
    signal?.throwIfAborted()
    if (header.type === 'directory') continue
    const [root, ...parts] = header.name.split('/')
    prefix ??= root
    if (!root || root === '.' || root === '..' || root !== prefix || !parts.length || parts.some(p => !p || p === '.' || p === '..') ||
        header.type !== 'file' || header.name.includes('\\')) {
      throw Error('Unsupported archive entry ' + header.name)
    }
    fs.writeFileSync(dest + '/' + parts.join('/'), Buffer.from(data))
  }
}

function plainText() {
  const style = new Proxy(text => String(text), { get: () => style })
  return style
}

export function configure(modules, require, runScript) {
  const { process, util, stream } = modules
  // npm handles exit inside its own error handler. Throwing here triggers a second exit.
  process.exit = (code = process.exitCode ?? 0) => process.emit('exit', process.exitCode = code)
  Object.assign(process.env, {
    npm_config_prefix: '/usr/local', npm_config_ignore_scripts: 'true', npm_config_audit: 'false',
    npm_config_update_notifier: 'false', npm_config_logs_max: '0',
  })
  require.resolve = id => id === './npm-cli.js' ? '/usr/local/bin/npm' : '/usr/local/lib/node_modules/npm/node_modules/' + id
  function spawn(program, args, options = {}) {
    const child = new EventEmitter()
    if (options.stdio !== 'inherit') child.stdout = new EventEmitter()
    queueMicrotask(async () => {
      let code = 1
      try {
        if (!runScript || !['sh', '/bin/sh'].includes(program) || args[0] !== '-c') {
          throw Object.assign(Error('Unsupported subprocess: ' + program), { code: 'ENOENT' })
        }
        const result = await runScript(args[1], options.cwd, options.env)
        code = result.exitCode ?? Number(result.failed)
        const text = result.text.replace(/([^\n])$/, '$1\n')
        if (child.stdout) child.stdout.emit('data', Buffer.from(text))
        else process.stdout.write(text)
      } catch (error) {
        child.emit('error', error)
      }
      child.emit('exit', code, null)
      child.emit('close', code, null)
    })
    return child
  }

  Object.assign(modules, {
    stream: Object.assign(class extends EventEmitter {}, stream),
    tty: { isatty: () => false },
    util: { ...util, formatWithOptions: (_, ...args) => util.format(...args) },
    // Arborist sizes its metadata cache from the heap limit.
    v8: { getHeapStatistics: () => ({ heap_size_limit: 256 * 1024 ** 2 }) },
    'make-fetch-happen': fetchMetadata,
    extract, chalk: { Chalk: plainText }, color: { createSupportsColor: () => ({ level: 0 }) },
    child_process: { spawn },
    worker_threads: { isMainThread: true },
    'readline/promises': modules.readline,
    http2: { constants: {} }, assert: {}, zlib: {}, http: {}, https: {},
    string_decoder: {}, constants: {}, module: { builtinModules: [] },
  })
}

// Allow read-only package queries against the virtual project without a host shell.
export function query(run, command, cwd, env) {
  const entry = resolveExecutable('npm', cwd, env)
  if (entry !== '/usr/local/bin/npm') throw Error('Global npm is unavailable')
  if (command === 'command -v npm') return { text: entry }
  const args = typeof command === 'string' ? command.trim().split(/\s+/) : []
  if (args.shift() === 'npm' && (
    args.length === 1 && args[0] === '--version' ||
    args.length === 2 && args[0] === 'root' && ['--local', '--global'].includes(args[1]) ||
    args[0] === 'ls' && args[1] === '-lp' &&
      args.slice(2).every(arg => /^--(?:depth=\d+|omit=(?:dev|optional|peer))$/.test(arg))
  )) return run(entry, args, cwd, env)
  throw Error('This subprocess command is unavailable in the browser runtime')
}
