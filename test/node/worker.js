import { compile } from './compiler.js'
import { createShell } from '../../node/runtime/shell.js'
import { resolveExecutable } from '../../node/runtime/executable.js'
import fs from '../../node/polyfills/fs/index.js'
import path from '../../node/polyfills/path.js'
import { resolveId } from '../../node/resolve.js'
import { initializeNpm, npmEntry, npxEntry, runNpm } from './npm.js'

const terminalEnv = { HOME: '/home', PATH: '/usr/local/bin:/bin', NODE_ENV: 'development', CDS_FEATURES_LIVE_RELOAD: 'false' }
for (const program of ['node', 'rolldown']) {
  fs.writeFileSync('/bin/' + program, '# built into the playground runtime')
  fs.chmodSync('/bin/' + program, 0o755)
}

const manifest = {
  name: 'playground', version: '1.0.0', private: true,
  scripts: { build: 'rolldown index.js -o dist/bundle.js' },
}
fs.writeFileSync('/home/package.json', JSON.stringify(manifest, null, 2))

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
    resolveId(id, importer, options) {
      return resolveId(id, importer, options)
    },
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

let finishProcess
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
    result = await new Promise(resolve => {
      finishProcess = resolve
      postMessage({
        execute: payload.control ? payload : { ...payload, files: fs.files, directories: [...fs.directories], symlinks: fs.symlinks, modes: fs.modes },
        subprocess: channel?.port2,
      }, channel ? [channel.port2] : [])
    })
  } finally {
    channel?.port1.close()
  }
  if (result.directories) {
    for (const file of result.removed) delete fs.files[file]
    Object.assign(fs.files, result.changes)
    fs.directories = new Set(result.directories)
    fs.symlinks = Object.assign(Object.create(null), result.symlinks)
    fs.modes = Object.assign(Object.create(null), result.modes)
  }
  return { text: result.text, failed: result.failed, exitCode: result.exitCode, previewURL: result.previewURL }
}

// Allow read-only package queries against the virtual project without a host shell.
function queryPackageManager(command, cwd, env) {
  const entry = resolveExecutable('npm', cwd, env)
  if (entry !== npmEntry) throw Error('Global npm is unavailable')
  if (command === 'command -v npm') return { text: '/usr/local/bin/npm' }
  if (typeof command === 'string') {
    const [program, ...args] = command.trim().split(/\s+/)
    if (program === 'npm' && (
      args.length === 1 && args[0] === '--version' ||
      args.length === 2 && args[0] === 'root' && ['--local', '--global'].includes(args[1]) ||
      args[0] === 'ls' && args[1] === '-lp' &&
        args.slice(2).every(arg => /^--(?:depth=\d+|omit=(?:dev|optional|peer))$/.test(arg))
    )) return runNpm(entry, args, { cwd, env })
  }
  throw Error('This subprocess command is unavailable in the playground')
}

function commands(env, depth = 0) {
  return async ([program, ...args], cwd) => {
    if (['ports', 'kill', 'preview'].includes(program)) return execute({ control: program, args })
    if (program === 'help') return { text: 'pwd  ls  cd  mkdir  cat  echo  rm  node  ports  preview <port>  kill <pid>  rolldown  npm  npx\n' }
    const executable = resolveExecutable(program, cwd, env)
    if (!executable) throw Error(program + ': command not found')
    switch (executable) {
      case npmEntry:
      case npxEntry: {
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
        if (input === '-v' || input === '--version') return { text: 'v24.0.0\n' }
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
Promise.resolve(initializeNpm()).then(() => postMessage({ files: snapshot(), cwd: shell.cwd }))
self.onmessage = async ({ data }) => {
  if (data.compile) {
    try {
      data.reply.postMessage({ chunks: await compile(data.compile) })
    } catch (error) {
      data.reply.postMessage({ error: error.message })
    } finally {
      data.reply.close()
    }
    return
  }
  if (data.executionResult) {
    finishProcess?.(data.executionResult)
    finishProcess = undefined
    return
  }
  try {
    for (const [name, code] of Object.entries(data.sources)) fs.writeFileSync(path.resolve('/home', name), code)
    const result = await shell.run(data.command)
    postMessage({ ...result, text: result.text.trimEnd(), cwd: shell.cwd, files: snapshot() })
  } catch (error) {
    postMessage({ text: error.message, failed: true, cwd: shell.cwd, files: snapshot() })
  }
}
