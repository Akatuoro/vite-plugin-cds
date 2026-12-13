import { trusted, loadFiles, loadQuery } from 'virtual:packages'
import { metadata, request, restore, version } from './common.js'
import { compile } from './compiler.js'
import { createShell } from './shell.js'
import { resolveExecutable } from './executable.js'
import fs from '../polyfills/fs/index.js'
import path from '../polyfills/path.js'
import { resolveId } from '../resolve.js'

const terminalEnv = { HOME: '/home', PATH: '/usr/local/bin:/bin', NODE_ENV: 'development' }
const bins = Object.keys(trusted)
if (loadFiles) terminalEnv.PATH += ':/opt/bin'
for (const program of ['/bin/node', '/bin/rolldown', ...bins]) {
  fs.writeFileSync(program, '# built into the browser runtime', { mode: 0o755 })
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
setTimeout(() => Promise.allSettled([...Object.values(trusted).map(load => load()), loadFiles && installBundles()]), 0)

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
  const { build } = await import('@rolldown/browser')
  const { output } = await build({
    write: false, output: { format: 'es', codeSplitting: false },
    input: entry,
    transform: {
      jsx: 'react-jsx',
      define: { 'process.env.NODE_ENV': '"production"' },
    },
    plugins: [memoryPlugin()],
  })
  return output[0]
}

async function execute(payload, loadSubprocess) {
  const channel = loadSubprocess && new MessageChannel()
  if (channel) {
    let queue = Promise.resolve()
    channel.port1.onmessage = ({ data: { id, command } }) => {
      queue = queue.then(loadSubprocess).then(({ query }) => query(command, payload.cwd, payload.environment))
        .catch(error => ({ text: error.message, failed: true }))
        .then(result => channel.port1.postMessage({ id, ...result }))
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

function commands(env, depth = 0) {
  return async ([program, ...args], cwd) => {
    if (['ports', 'kill', 'preview'].includes(program)) return execute({ control: program, args })
    if (program === 'help') {
      return { text: ['pwd  ls  cd  mkdir  cat  echo  rm  node  ports  preview <port>  kill <pid>  rolldown', ...bins.map(file => path.basename(file))].join('  ') + '\n' }
    }
    let executable = resolveExecutable(program, cwd, env)
    if (loadFiles && !trusted[executable] && executable !== '/bin/rolldown') {
      await installBundles()
      executable ??= resolveExecutable(program, cwd, env)
    }
    if (!executable) throw Error(program + ': command not found')
    if (trusted[executable]) {
      if (depth > 5) throw Error('Package script recursion limit reached')
      const { run } = await trusted[executable]()
      let built
      const runScript = async (command, directory, childEnv) => {
        const script = await createShell(commands(childEnv, depth + 1), directory || cwd, childEnv).run(command)
        if (script.preview !== undefined || script.previewURL) built = script
        return script
      }
      const { failed, exitCode, text } = await run(executable, args, cwd, env, runScript)
      return { ...built, failed, exitCode, text: text + '\n' }
    }
    if (executable === '/bin/rolldown') {
      const [input, flag, output = 'bundle.js'] = args
      if (!input || !(args.length === 1 || (args.length === 3 && ['-o', '--file'].includes(flag)))) {
        throw Error('Usage: rolldown <entry> [-o <output>]')
      }
      const target = path.resolve(cwd, output)
      const entry = path.resolve(cwd, input)
      if (entry === target) throw Error('Choose a different output file from the entry')
      const { code, moduleIds: { length: modules } } = await bundle(entry)
      fs.writeFileSync(target, code)
      const stats = { bytes: new Blob([code]).size, modules }
      const text = `Built ${output} · ${stats.bytes} bytes · ${modules} module${modules === 1 ? '' : 's'}\n`
      return { text, preview: code, stats }
    }
    if (executable === '/bin/node') {
      const [input, ...argv] = args
      if (!input) throw Error('Usage: node <file>')
      if (input === '-v' || input === '--version') return { text: version + '\n' }
      const entry = path.resolve(cwd, input)
      return execute({ cwd, entry, args: argv, environment: env })
    }
    return execute({ entry: executable, cwd, args, environment: env, restartKey: JSON.stringify([executable, cwd, args]) }, loadQuery)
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
