import { beginCommand, interrupt, signal } from './interrupt.js'
import { trusted, loadFiles, loadQuery } from 'virtual:packages'
import { serveFilesystem } from './remote-fs.js'
import { mountReadOnly, mountSystem, request, version } from './common.js'
import { compile } from './compiler.js'
import { createShell } from './shell.js'
import { resolveExecutable } from './executable.js'
import fs from '../polyfills/fs/index.js'
import path from '../polyfills/path.js'
import { resolveId } from '../resolve.js'

const terminalEnv = { HOME: '/home', PATH: '/usr/local/bin:/bin', NODE_ENV: 'development' }
const bins = Object.keys(trusted)
if (loadFiles) terminalEnv.PATH += ':/opt/bin'
const bundles = {}
fs.mkdirSync('/usr')
fs.mkdirSync('/home', { recursive: true })
mountSystem(bins)

// Keep the prebuilt packages as immutable Blob handles across workers.
let installed
function loadBundles() {
  return installed ??= loadFiles().then(({ default: files }) => {
    for (const [file, code] of Object.entries(files)) bundles[file] = new Blob([code])
    mountReadOnly('/opt', bundles)
  })
}

// Leave startup independent of the network. Commands surface any load errors.
setTimeout(() => Promise.allSettled([...Object.values(trusted).map(load => load()), loadFiles && loadBundles()]), 0)

const decoder = new TextDecoder('utf8', { fatal: true, ignoreBOM: true })

function projectFiles() {
  const files = Object.create(null)
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') && (dir.includes('/node_modules') || ['.npm', '.cache', '.git'].includes(entry.name))) continue
      const file = dir + '/' + entry.name
      if (entry.isDirectory()) visit(file)
      else if (entry.isFile()) {
        const name = file.slice('/home/'.length)
        const content = fs.readFileSync(file)
        if (typeof content === 'string') files[name] = content
        else {
          try { files[name] = decoder.decode(content) }
          catch { files[name] = content }
        }
      }
    }
  }
  if (fs.existsSync('/home')) visit('/home')
  return files
}

function changeFile({ from, to }) {
  for (const name of [from, to]) {
    if (name === undefined) continue
    if (name.split('/').some(part => !part || ['.', '..', 'node_modules', '.git', '.cache', '.npm'].includes(part))) {
      throw Error('Enter a file path inside the project, outside dependency and cache folders.')
    }
  }
  if (!from && !to) throw Error('A file name is required')
  const source = '/home/' + from
  if (from && !fs.lstatSync(source).isFile()) throw Error('Select a regular file')
  if (!to) return fs.unlinkSync(source)
  const target = '/home/' + to
  const parent = path.dirname(target)
  fs.mkdirSync(parent, { recursive: true })
  if (fs.realpathSync(parent) !== parent) throw Error('Choose a project folder instead of a link')
  if (fs.lstatSync(target, { throwIfNoEntry: false })) throw Error('That name is already in use')
  if (from) fs.renameSync(source, target)
  else fs.writeFileSync(target, '')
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
  if (!payload.control && typeof SharedArrayBuffer === 'undefined') {
    throw Error('Node processes require cross-origin isolation for the shared filesystem')
  }
  const channel = loadSubprocess && new MessageChannel()
  if (channel) {
    let queue = Promise.resolve()
    channel.port1.onmessage = ({ data: { id, command } }) => {
      queue = queue.then(loadSubprocess).then(({ query }) => query(command, payload.cwd, payload.environment))
        .catch(error => ({ text: error.message, failed: true }))
        .then(result => channel.port1.postMessage({ id, ...result }))
    }
  }
  try {
    return await request({ execute: payload, subprocess: channel?.port2 }, channel ? [channel.port2] : [])
  } finally {
    channel?.port1.close()
  }
}

function commands(env, depth = 0) {
  return async ([program, ...args], cwd) => {
    signal.throwIfAborted()
    if (['ports', 'kill', 'preview'].includes(program)) return execute({ control: program, args })
    if (program === 'help') {
      return { text: ['pwd  ls  cd  mkdir  cat  echo  rm  node  ports  preview <port>  kill <pid>  rolldown', ...bins.map(file => path.basename(file))].join('  ') + '\n' }
    }
    let executable = resolveExecutable(program, cwd, env)
    if (loadFiles && !trusted[executable] && executable !== '/bin/rolldown') {
      await loadBundles()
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
      signal.throwIfAborted()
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
// Commands already return their files. Coalesce writes from background servers.
let running = false, refresh
const filesystem = serveFilesystem(bundles, () => {
  if (running || refresh) return
  refresh = setTimeout(() => {
    refresh = undefined
    if (!running) postMessage({ changed: projectFiles() })
  }, 100)
})
self.onmessage = async ({ data }) => {
  if (data.interrupt) return interrupt()
  if (data.pid) return filesystem(data.pid, data.port)
  if (data.compile) {
    try {
      data.reply.postMessage(await compile(data.compile, data.inline))
    } catch (error) {
      data.reply.postMessage({ error: error.message })
    } finally {
      data.reply.close()
    }
    return
  }
  running = true
  beginCommand()
  let result
  try {
    Object.assign(terminalEnv, data.env)
    for (const [name, code] of Object.entries(data.sources)) fs.writeFileSync(path.resolve('/home', name), code)
    if (data.change) changeFile(data.change)
    result = await shell.run(data.command)
  } catch (error) {
    result = { text: error.message, failed: true }
  }
  running = false
  if (signal.aborted) result = { failed: true, text: '^C' }
  postMessage({ ...result, text: result.text.trimEnd(), cwd: shell.cwd, files: projectFiles(),
    bins: fs.existsSync('/usr/local/bin') ? fs.readdirSync('/usr/local/bin') : [] })
}
