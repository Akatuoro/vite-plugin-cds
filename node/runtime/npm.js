import { builtins, commonJSLoader, createProcess, timer } from './common.js'
import { extract, fetchMetadata } from './registry.js'
import npmFiles from 'virtual:npm'

const { fs, util, stream, buffer: { Buffer }, events: EventEmitter } = builtins
const npmRoot = '/usr/local/lib/node_modules/npm'
const published = new Map(npmFiles.map(([file, source]) => [npmRoot + '/' + file, source]))
const initTemplate = npmRoot + '/node_modules/init-package-json/lib/default-input.js'

function plainText() {
  const identity = text => String(text)
  const style = new Proxy(identity, { get: () => style })
  return style
}
export const npmEntry = npmRoot + '/bin/npm-cli.js'
export const npxEntry = npmRoot + '/bin/npx-cli.js'

export function initializeNpm() {
  for (const [file, contents] of published) fs.writeFileSync(file, contents)
  fs.chmodSync(npmEntry, 0o755)
  fs.chmodSync(npxEntry, 0o755)
  fs.mkdirSync('/usr/local/bin', { recursive: true })
  fs.symlinkSync('../lib/node_modules/npm/bin/npm-cli.js', '/usr/local/bin/npm')
  fs.symlinkSync('../lib/node_modules/npm/bin/npx-cli.js', '/usr/local/bin/npx')
}

export async function runNpm(entry, args, { cwd = '/home', env, runScript } = {}) {
  let output = ''
  function outputStream() {
    return {
      text: '',
      write(text, encoding, callback) {
        this.text += text
        output += text
        const done = typeof encoding === 'function' ? encoding : callback
        done?.()
        return true
      },
    }
  }
  const stdout = outputStream()
  const stderr = outputStream()
  const process = createProcess(entry, args, cwd, {
    umask: () => 0o022, platform: 'linux', arch: 'wasm32', stdout, stderr,
    report: { getReport: () => ({ header: {}, sharedObjects: [] }) },
    env: {
      HOME: '/home', PATH: '/usr/local/bin:/bin', npm_config_prefix: '/usr/local',
      npm_config_ignore_scripts: 'true', npm_config_audit: 'false',
      npm_config_update_notifier: 'false', npm_config_logs_max: '0',
      ...env,
    },
    exit(code = this.exitCode ?? 0) {
      this.exitCode = code
      this.emit('exit', code)
    },
  })
  const console = {
    log: (...args) => stdout.write(util.format(...args) + '\n'),
    error: (...args) => stderr.write(util.format(...args) + '\n'),
  }
  console.info = console.log
  console.warn = console.error

  function spawn(program, args, options = {}) {
    const child = new EventEmitter()
    if (options.stdio !== 'inherit') {
      child.stdout = new EventEmitter()
      child.stderr = new EventEmitter()
    }
    queueMicrotask(async () => {
      try {
        if (!runScript || !['sh', '/bin/sh'].includes(program) || args[0] !== '-c') {
          throw Object.assign(Error('Unsupported subprocess: ' + program), { code: 'ENOENT' })
        }
        const { text, failed, exitCode = failed ? 1 : 0 } = await runScript(args[1], options.cwd, options.env)
        if (text) {
          const result = text.endsWith('\n') ? text : text + '\n'
          if (child.stdout) child.stdout.emit('data', Buffer.from(result))
          else stdout.write(result)
        }
        child.emit('exit', exitCode, null)
        child.emit('close', exitCode, null)
      } catch (error) {
        child.emit('error', error)
        child.emit('exit', 1, null)
        child.emit('close', 1, null)
      }
    })
    return child
  }

  // Keep npm's graceful-fs patches and CLI globals local to each invocation.
  const modules = {
    ...builtins, process,
    fs: { ...fs, constants: {}, promises: builtins['fs/promises'] },
    stream: Object.assign(class extends EventEmitter {}, stream),
    tty: { isatty: () => false },
    util: { ...util, formatWithOptions: (_, ...args) => util.format(...args) },
    // Arborist sizes its metadata cache from the heap limit.
    v8: { getHeapStatistics: () => ({ heap_size_limit: 256 * 1024 ** 2 }) },
    'make-fetch-happen': fetchMetadata,
    'browser-chalk': { Chalk: plainText },
    'browser-supports-color': { createSupportsColor: () => ({ level: 0 }) },
    // Use npm's default template without running a user-supplied init module.
    async promzard(_, { yes, config, dirname, basename, package: pkg }) {
      if (!yes) throw Error('Try npm init -y')
      const exports = {}
      const template = new Function('require', 'config', 'dirname', 'basename', 'pkg', 'yes', 'exports',
        published.get(initTemplate).replace(/\bpackage\./g, 'pkg.')
          .replace("fs.readdir('node_modules')", "fs.readdir(path.join(dirname, 'node_modules'))"))
      template(createRequire(initTemplate), config, dirname, basename, pkg, yes, exports)
      for (const [key, value] of Object.entries(exports)) {
        if (typeof value === 'function') exports[key] = await value()
      }
      return exports
    },
    child_process: { spawn },
    worker_threads: { isMainThread: true },
    'readline/promises': builtins.readline,
    http2: { constants: {} }, assert: {}, zlib: {}, http: {}, https: {},
    string_decoder: {}, constants: {}, module: { builtinModules: [] },
  }

  let cliResult
  const createRequire = commonJSLoader(modules, {
    globals: { process, Buffer, global: globalThis, console, setTimeout: timer(setTimeout), clearTimeout },
    read(file) {
      // Never evaluate user-controlled files in the npm worker.
      const source = published.get(file)
      if (source === undefined) throw Error('Cannot load npm module ' + file)
      if (file !== npmRoot + '/lib/utils/display.js') return source
      return source.replace("import('chalk')", "Promise.resolve(require('browser-chalk'))")
        .replace("import('supports-color')", "Promise.resolve(require('browser-supports-color'))")
    },
    loaded(module) {
      if (module.filename === npmRoot + '/lib/cli.js') {
        const cli = module.exports
        module.exports = (...args) => (cliResult = cli(...args))
      }
      if (module.filename === npmRoot + '/node_modules/pacote/lib/index.js') module.exports.extract = extract
    },
  })
  createRequire(entry)(entry, true)
  await cliResult
  return { text: output.trimEnd(), stdout: stdout.text, stderr: stderr.text, failed: Boolean(process.exitCode), exitCode: process.exitCode ?? 0 }
}
