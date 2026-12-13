import { loadNpm, loadFiles } from 'virtual:packages'
import { metadata, request, restore, version } from './common.js'
import { compile } from './compiler.js'
import { createShell } from './shell.js'
import { resolveExecutable } from './executable.js'
import fs from '../polyfills/fs/index.js'
import path from '../polyfills/path.js'
import { resolveId } from '../resolve.js'

const npmEntry = '/usr/local/bin/npm'
const npxEntry = '/usr/local/bin/npx'
const runNpm = async (...args) => (await loadNpm()).runNpm(...args)

const terminalEnv = { HOME: '/home', PATH: '/usr/local/bin:/bin', NODE_ENV: 'development' }
const programs = ['/bin/node', '/bin/rolldown']
if (loadNpm) programs.push(npmEntry, npxEntry)
if (loadFiles) terminalEnv.PATH += ':/opt/bin'
for (const program of programs) {
  fs.writeFileSync(program, '# built into the browser runtime')
  fs.chmodSync(program, 0o755)
}

// Importing the CLI creates no process. Each invocation gets fresh globals.
let installed
function installBundles() {
  return installed ??= loadFiles().then(({ default: files }) => {
    for (const [file, code] of Object.entries(files)) {
      fs.writeFileSync(file, new Blob([code]), { mode: file.startsWith('/opt/bin/') ? 0o755 : 0o644 })
    }
  })
}

// Leave startup independent of the network. Commands surface any load errors.
setTimeout(() => Promise.allSettled([loadNpm?.(), loadFiles && installBundles()]), 0)

function snapshot() {
  const files = Object.create(null)
  for (const name of Object.keys(fs.files)) {
    if (!name.startsWith('/home/') || name.split('/').some(part => part.startsWith('.'))) continue
    files[name.slice('/home/'.length)] = fs.readFileSync(name, 'utf8')
  }
  return files
}

function memoryPlugin() {
  const effects = new Map()
  function sideEffects(dir) {
    if (dir === '/' || path.basename(dir) === 'node_modules') return
    if (!effects.has(dir)) {
      const file = path.join(dir, 'package.json')
      const value = fs.existsSync(file)
        ? JSON.parse(fs.readFileSync(file, 'utf8')).sideEffects
        : sideEffects(path.dirname(dir))
      effects.set(dir, value)
    }
    return effects.get(dir)
  }

  return {
    name: 'memory',
    resolveId,
    load(id) {
      const code = fs.readFileSync(id, 'utf8')
      // Only a package-wide opt-out lets us discard arbitrary modules.
      return sideEffects(path.dirname(id)) === false ? { code, moduleSideEffects: false } : code
    },
  }
}

async function bundle(entry) {
  const { rolldown } = await import('@rolldown/browser')
  const build = await rolldown({
    input: entry,
    transform: {
      jsx: 'react-jsx',
      define: { 'process.env.NODE_ENV': '"production"' },
    },
    plugins: [memoryPlugin()],
  })
  try {
    const { output } = await build.generate({ format: 'es', codeSplitting: false })
    const { code, moduleIds } = output[0]
    return { code, modules: moduleIds.length }
  } finally {
    await build.close()
  }
}

async function execute(payload, runSubprocess) {
  const channel = runSubprocess && new MessageChannel()
  if (channel) {
    let queue = Promise.resolve()
    channel.port1.onmessage = ({ data: { id, command } }) => {
      queue = queue.then(async () => {
        let result
        try {
          result = await runSubprocess(command, payload.cwd)
        } catch (error) {
          result = { text: error.message, failed: true }
        }
        channel.port1.postMessage({ id, ...result })
      })
    }
  }
  let result
  try {
    const execute = payload.control ? payload : { ...payload, files: fs.files, ...metadata() }
    result = await request({ execute, subprocess: channel?.port2 }, channel ? [channel.port2] : [])
  } finally {
    channel?.port1.close()
  }
  if (result.directories) {
    for (const file of result.removed) delete fs.files[file]
    Object.assign(fs.files, result.changes)
    restore(result)
  }
  return { text: result.text, failed: result.failed, exitCode: result.exitCode, previewURL: result.previewURL }
}

// Allow read-only package queries against the virtual project without a host shell.
function queryPackageManager(command, cwd, env) {
  const entry = resolveExecutable('npm', cwd, env)
  if (entry !== npmEntry) throw Error('Global npm is unavailable')
  if (command === 'command -v npm') return { text: npmEntry }
  if (typeof command === 'string') {
    const [program, ...args] = command.trim().split(/\s+/)
    if (program === 'npm' && (
      args.length === 1 && args[0] === '--version' ||
      args.length === 2 && args[0] === 'root' && ['--local', '--global'].includes(args[1]) ||
      args[0] === 'ls' && args[1] === '-lp' &&
        args.slice(2).every(arg => /^--(?:depth=\d+|omit=(?:dev|optional|peer))$/.test(arg))
    )) return runNpm(entry, args, { cwd, env })
  }
  throw Error('This subprocess command is unavailable in the browser runtime')
}

function commands(env, depth = 0) {
  return async ([program, ...args], cwd) => {
    if (['ports', 'kill', 'preview'].includes(program)) return execute({ control: program, args })
    if (program === 'help') return { text: 'pwd  ls  cd  mkdir  cat  echo  rm  node  ports  preview <port>  kill <pid>  rolldown' + (loadNpm ? '  npm  npx' : '') + '\n' }
    let executable = resolveExecutable(program, cwd, env)
    if (loadFiles && ![npmEntry, npxEntry, '/bin/rolldown'].includes(executable)) {
      await installBundles()
      executable ??= resolveExecutable(program, cwd, env)
    }
    if (!executable) throw Error(program + ': command not found')
    switch (executable) {
      case npmEntry:
      case npxEntry: {
        if (!loadNpm) throw Error('npm is disabled')
        if (depth > 5) throw Error('Package script recursion limit reached')
        let built
        const result = await runNpm(executable, args, {
          cwd, env,
          async runScript(command, directory, childEnv) {
            const script = await createShell(commands(childEnv, depth + 1), directory || cwd, childEnv).run(command)
            if (script.preview !== undefined || script.previewURL) {
              built = { preview: script.preview, previewURL: script.previewURL, stats: script.stats }
            }
            return script
          },
        })
        return { ...built, failed: result.failed, exitCode: result.exitCode, text: result.text + '\n' }
      }
      case '/bin/rolldown': {
        const [input, flag, output = 'bundle.js'] = args
        if (!input || !(args.length === 1 || (args.length === 3 && ['-o', '--file'].includes(flag)))) {
          throw Error('Usage: rolldown <entry> [-o <output>]')
        }
        const target = path.resolve(cwd, output)
        const entry = path.resolve(cwd, input)
        if (entry === target) throw Error('Choose a different output file from the entry')
        const { code, modules } = await bundle(entry)
        fs.writeFileSync(target, code)
        const stats = { bytes: new Blob([code]).size, modules }
        const text = `Built ${output} · ${stats.bytes} bytes · ${modules} module${modules === 1 ? '' : 's'}\n`
        return { text, preview: code, stats }
      }
      case '/bin/node': {
        const [input, ...argv] = args
        if (!input) throw Error('Usage: node <file>')
        if (input === '-v' || input === '--version') return { text: version + '\n' }
        const entry = path.resolve(cwd, input)
        return execute({ cwd, entry, args: argv, environment: env })
      }
      default: {
        return execute({
          entry: executable, cwd, args, environment: env,
          restartKey: JSON.stringify([executable, cwd, args]),
        }, (command, directory) => queryPackageManager(command, directory, env))
      }
    }
  }
}

const shell = createShell(commands(terminalEnv), '/home', terminalEnv)
self.onmessage = async ({ data }) => {
  if (data.compile) {
    try {
      data.reply.postMessage(await compile(data.compile))
    } catch (error) {
      data.reply.postMessage({ error: error.message })
    } finally {
      data.reply.close()
    }
    return
  }
  let result
  try {
    Object.assign(terminalEnv, data.env)
    for (const [name, code] of Object.entries(data.sources)) fs.writeFileSync(path.resolve('/home', name), code)
    result = await shell.run(data.command)
  } catch (error) {
    result = { text: error.message, failed: true }
  }
  postMessage({ ...result, text: result.text.trimEnd(), cwd: shell.cwd, files: snapshot() })
}
