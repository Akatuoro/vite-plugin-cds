import { changeFile, trackProject, restoreFiles, replaceProject } from './project.js'
import { beginCommand, interrupt, signal } from './interrupt.js'
import { bins, loadFiles } from 'virtual:packages'
import { serveFilesystem } from './remote-fs.js'
import { mountReadOnly } from './mounts.js'
import { execPath, request, version } from './common.js'
import { compile, compileRequire } from './compiler.js'
import { createShell } from './shell.js'
import { resolveExecutable } from './executable.js'
import fs from '../polyfills/fs/index.js'
import path from '../polyfills/path.js'
import { buildPreview } from './rolldown.js'

const terminalEnv = { HOME: '/home', PATH: '/usr/local/bin:/bin', NODE_ENV: 'development' }
if (bins.length) terminalEnv.PATH += ':/opt/bin'
const mounts = []
function mount(dir, files) {
  mountReadOnly(fs, dir, files)
  mounts.push([dir, files])
}

fs.mkdirSync('/usr')
fs.mkdirSync('/home', { recursive: true })
const builtin = '# built into the browser runtime'
// Protect the interpreter itself while keeping the global bin directory writable.
fs.writeFileSync(execPath, builtin, { mode: 0o555 })
fs.mount(execPath)
mount('/bin', { '/bin/rolldown': builtin })

// Keep the prebuilt packages as immutable sources across workers.
let installed
function loadBundles() {
  return installed ??= loadFiles().then(({ default: files }) => {
    if (Object.keys(files).length) mount('/opt', files)
  }).catch(error => {
    installed = undefined
    throw error
  })
}

// Leave startup independent of the network. Commands surface any load errors.
if (loadFiles) setTimeout(() => loadBundles().catch(() => {}), 0)

async function execute(payload) {
  if (!payload.control && typeof SharedArrayBuffer === 'undefined') {
    throw Error('Node processes require cross-origin isolation for the shared filesystem')
  }
  return request({ execute: payload })
}

async function command([program, ...args], cwd) {
  const env = terminalEnv
  signal.throwIfAborted()
  if (['ports', 'kill', 'preview', 'ps'].includes(program)) return execute({ control: program, args })
  if (program === 'code') {
    if (args.length > 1) throw Error('Usage: code [folder]')
    const dir = path.resolve(cwd, args[0] ?? '.')
    if (dir !== '/home' && !dir.startsWith('/home/')) throw Error('Choose a project folder')
    if (!fs.statSync(dir).isDirectory()) throw Error('Not a directory: ' + dir)
    return { editorRoot: dir.slice('/home/'.length) }
  }
  if (program === 'help') {
    return { text: ['pwd  ls  cd  mkdir  cat  echo  rm  code [folder]  node  ps  ports  preview <port>  kill [-9] <pid>  rolldown', ...bins.map(file => path.basename(file))].join('  ') + '\n' }
  }
  let executable = resolveExecutable(program, cwd, env)
  if (loadFiles && executable !== '/bin/rolldown') {
    await loadBundles()
    executable ??= resolveExecutable(program, cwd, env)
  }
  if (!executable) throw Error(program + ': command not found')
  if (executable === '/bin/rolldown') return buildPreview(args, cwd)
  if (executable === execPath) {
    const [input, ...argv] = args
    if (!input) throw Error('Usage: node <file>')
    if (input === '-v' || input === '--version') return { text: version + '\n' }
    const entry = path.resolve(cwd, input)
    return execute({ cwd, entry, args: argv, environment: env })
  }
  const payload = { entry: executable, cwd, args, environment: env, restartKey: JSON.stringify([executable, cwd, args]) }
  return execute(payload)
}

const shell = createShell(command, '/home', terminalEnv)
const project = trackProject(fs)
// Commands already return their files. Coalesce writes from background servers.
let running = false, refresh
const filesystem = serveFilesystem(mounts, (file, event) => {
  if (!project.change(file, event) || running || refresh) return
  refresh = setTimeout(() => {
    refresh = undefined
    if (!running) postMessage({ changed: true, ...project.snapshot() })
  }, 100)
}, compileRequire)
self.onmessage = async ({ data }) => {
  if (data.mounts) {
    for (const [dir, files] of data.mounts) mount(dir, files)
    return
  }
  if (data.interrupt) return interrupt()
  if (data.pid) return filesystem(data.pid, data.port, data.isolated)
  if (data.build || data.compile) {
    try {
      if (data.compile) data.reply.postMessage(await compile(data.compile, data.inline))
      else data.reply.postMessage(await buildPreview(data.args, data.cwd))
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
    if (data.replace) {
      replaceProject(fs, data.sources)
      await shell.run('cd /home')
    } else if (data.sources) restoreFiles(fs, data.sources)
    if (data.change) changeFile(fs, shell.cwd, data.change)
    if (data.sync) result = {}
    else result = await shell.run(data.command)
  } catch (error) {
    result = { text: error.message, failed: true }
  }
  running = false
  if (signal.aborted) result = { failed: true, text: '^C' }
  if (data.sync) return postMessage(result)
  postMessage({ ...result, text: result.text.trimEnd(), cwd: shell.cwd, ...project.snapshot(),
    bins: fs.existsSync('/usr/local/bin') ? fs.readdirSync('/usr/local/bin') : [] })
}
