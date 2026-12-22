import { changeFile, trackProject, restoreFiles, replaceProject } from './project.js'
import { trackHome } from './home.js'
import { homeDirectory, inProject, projectRoot } from './project-paths.js'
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

const terminalEnv = { HOME: homeDirectory, PATH: '/usr/local/bin:/bin', NODE_ENV: 'development' }
if (bins.length) terminalEnv.PATH += ':/opt/bin'
const mounts = []
function mount(dir, files) {
  mountReadOnly(fs, dir, files)
  mounts.push([dir, files])
}

fs.mkdirSync('/usr')
fs.mkdirSync(projectRoot)
fs.cwd = projectRoot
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

// Describe the command which actually opened a port, including the global
// package providing its executable. A compound shell command may have
// changed directory and done one-off setup before starting the server.
async function launch(payload, program, args) {
  const result = await execute(payload)
  if (result.ports?.length) {
    const { entry, cwd } = payload
    const match = /^\/usr\/local\/lib\/node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(entry)
    let tool
    if (match) try {
      const { name, version } = JSON.parse(fs.readFileSync(match[0] + 'package.json', 'utf8'))
      if (name === match[1]) tool = name + '@' + version
    } catch {}
    result.launch = { program, args, cwd, tool }
  }
  return result
}

let persist, installationError
async function installationStore(installation) {
  const result = await request({ execute: { installation } }, installation.bytes ? [installation.bytes] : [])
  if (result.failed) throw Error(result.text)
  return result
}

async function command([program, ...args], cwd) {
  const env = terminalEnv
  signal.throwIfAborted()
  if (['ports', 'kill', 'preview', 'ps'].includes(program)) return execute({ control: program, args })
  if (program === 'code') {
    if (args.length > 1) throw Error('Usage: code [folder]')
    const dir = path.resolve(cwd, args[0] ?? '.')
    if (!inProject(dir)) throw Error('Choose a project folder')
    if (!fs.statSync(dir).isDirectory()) throw Error('Not a directory: ' + dir)
    return { editorRoot: dir.slice(projectRoot.length + 1) }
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
    if (input === '-e' || input === '--eval') {
      if (!argv.length) throw Error('Expected a script after ' + input)
      return launch({ cwd, entry: path.join(cwd, '[eval]'), args, environment: env }, program, args)
    }
    const entry = path.resolve(cwd, input)
    return launch({ cwd, entry, args: argv, environment: env }, program, args)
  }
  const payload = { entry: executable, cwd, args, environment: env, restartKey: JSON.stringify([executable, cwd, args]) }
  const result = await launch(payload, program, args)
  if (persist && executable === '/opt/bin/npm' && !result.failed && !signal.aborted) {
    try { await project.archive(installationStore) }
    catch (error) { installationError = error.message }
  }
  return result
}

const shell = createShell(command, projectRoot, terminalEnv)
const project = trackProject(fs)
let home
// Commands already return their files. Coalesce writes from background servers.
let running = false, refresh, projectChanged = false
const filesystem = serveFilesystem(mounts, (file, event) => {
  const source = project.change(file, event)
  const personal = home?.change(file)
  if (running || (!source && !personal)) return
  projectChanged ||= source
  if (refresh) return
  refresh = setTimeout(() => {
    refresh = undefined
    if (!running) {
      const files = projectChanged ? project.snapshot() : undefined
      postMessage({ changed: true, home: home?.changes(), ...files })
    }
    projectChanged = false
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
  persist = data.persist
  installationError = undefined
  beginCommand()
  let result
  try {
    Object.assign(terminalEnv, data.env)
    if (data.home) home = trackHome(fs, data.home)
    if (data.replace) {
      if (persist && data.installations) {
        const missing = await project.restore(data.sources, data.installations, installationStore)
        if (missing.length) installationError = missing[0]
      } else replaceProject(fs, data.sources)
      const dir = path.resolve(projectRoot, data.cwd ?? '.')
      const valid = inProject(dir) && fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()
      await shell.run(['cd', valid ? dir : projectRoot])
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
  postMessage({ ...result, text: result.text.trimEnd(), cwd: shell.cwd, ...project.snapshot(), home: home?.changes(),
    installations: persist ? project.images() : undefined, installationError,
    bins: fs.existsSync('/usr/local/bin') ? fs.readdirSync('/usr/local/bin') : [] })
}
