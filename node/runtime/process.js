import { createProcessModules } from './builtins.js'
import { installSignals } from './signals.js'
import { previewSocket } from './websocket.js'
import { installWatch } from './fs-watch.js'
import { viteAdapter } from './vite-browser/adapter.js'
import { timers } from './handles.js'
import { connectFilesystem } from './remote-fs.js'
import { homeDirectory, projectRoot } from './project-paths.js'
import { mountReadOnly } from './mounts.js'
import { builtins as core, createProcess } from './common.js'
import { createNetwork } from './network.js'
import { childProcess, connectIPC, runCommand } from './child-process.js'

const { fs, path, util, buffer: { Buffer } } = core

self.onmessage = async ({ data }) => {
  const { disk, cwd, args = [], entry, environment, input, networkPort, sqlite } = data
  const output = []
  let background = false, starting = true
  const destination = fd => ({
    write(value, encoding, callback) {
      if (typeof encoding === 'function') { callback = encoding; encoding = undefined }
      if (data.ppid) postMessage({ fd, chunk: typeof value === 'string' ? Buffer.from(value, encoding) : value })
      else if (background) postMessage({ output: String(value) })
      else output.push(String(value))
      if (callback) queueMicrotask(callback)
      return true
    },
  })
  const stdout = destination(1), stderr = destination(2)
  let watching = () => false
  const defer = self.setTimeout.bind(self)
  const clock = timers(checkIdle)
  function hasInput() {
    const reading = input && stdin.readable && (stdin.listenerCount('data') || stdin.listenerCount('readable') || stdin._flowing)
    return reading || (proc.connected && proc.listenerCount('message'))
  }
  function active() {
    return clock.active || network.active || children.active || watching() || hasInput()
  }
  function checkIdle() {
    if (starting || !background || active()) return
    // Close callbacks can open a replacement handle in the same turn.
    defer(() => {
      if (background && !active()) {
        background = false
        postMessage(result(proc.exitCode ?? 0))
      }
    }, 0)
  }
  const network = createNetwork(networkPort, checkIdle, previewSocket)
  self.fetch = network.fetch
  self.onunhandledrejection = event => {
    event.preventDefault()
    const error = event.reason
    postMessage({ failed: true, text: output.join('') + (error?.stack || String(error)) })
  }
  const env = new Proxy({ HOME: homeDirectory, NODE_ENV: 'production', ...environment, PWD: cwd }, {
    set(target, name, value) {
      return Reflect.set(target, name, String(value))
    },
  })
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    const stream = level === 'error' || level === 'warn' ? stderr : stdout
    console[level] = (...values) => stream.write(values.map(value => value instanceof Error ? value.stack : util.inspect(value)).join(' ') + '\n')
  }
  function terminate(signal, code) {
    postMessage({ ...result(code), signal })
    self.close()
  }
  const proc = createProcess(entry, args, cwd, {
    exit(code = proc.exitCode ?? 0) {
      proc.emit('exit', code)
      terminate(null, code)
      throw Error('Process exited')
    },
    pid: data.pid, ppid: data.ppid, execArgv: data.execArgv ?? [], env, stdout, stderr,
  })
  Object.assign(self, clock.api)
  Object.assign(self, { process: proc, global: self, Buffer })
  fs.cwd = cwd
  path.cwd = cwd
  fs.promises = core['fs/promises']
  let children
  const stdin = Object.assign(new core.stream.Readable(), proc.stdin)
  if (input) {
    // Keep early writes and EOF queued until the script accesses stdin.
    input.addEventListener('message', ({ data }) => {
      stdin.push(data === null ? null : Buffer.from(data))
      if (data === null) {
        input.close()
        checkIdle()
      }
    })
  }
  Object.defineProperty(proc, 'stdin', { get() { input?.start(); return stdin } })
  const vite = viteAdapter(network, cwd)
  function result(code) {
    return { text: output.join(''), exitCode: Number(code), failed: Boolean(Number(code)) }
  }

  try {
    const [{ remote, mounts, compileRequire }, mailbox] = await Promise.all([
      connectFilesystem(disk), installSignals(proc, data.signals, checkIdle, terminate),
    ])
    // A shell or async CLI can wait for a server long after it is ready.
    children = childProcess(proc, checkIdle, mailbox, () => {
      if (!starting || background) return
      background = true
      postMessage({ ...result(0), persistent: true })
      output.length = 0
    })
    watching = installWatch(fs, disk, checkIdle)
    fs.mount(homeDirectory, remote)
    fs.mount(projectRoot, remote)
    fs.mount('/usr', remote)
    fs.mkdirSync('/tmp')
    for (const [dir, files] of mounts) mountReadOnly(fs, dir, files)
    const modules = await createProcessModules({
      proc, network, children, sqlite, entry, compileRequire, inline: data.inline, adapter: vite.module,
    })
    self.require = modules.createRequire(entry)
    if (data.ipc) {
      // Attach IPC after asynchronous bootstrap so early messages stay queued.
      connectIPC(proc, data.ipc)
      proc.on('disconnect', checkIdle)
    }
    if (data.cliDepth > 5 && entry.startsWith('/opt/bin/')) throw Error('Package script recursion limit reached')
    if (data.command !== undefined) await runCommand(data.command, proc, children)
    else if (entry === path.join(cwd, '[eval]') && ['-e', '--eval'].includes(args[0])) {
      proc.argv.splice(1, 3)
      new Function('require', '__dirname', '__filename', args[1])(self.require, cwd, '[eval]')
    } else if (vite.matches(entry, args)) await vite.run(args)
    else await modules.run(data.ppid ? self.require.resolve(entry) : entry)
    starting = false
    // Recheck after each turn. Timers can launch children, imports or requests.
    let waitedForWatcher = false
    while (true) {
      await children.idle()
      await modules.idle()
      await network.idle()
      if (children.starting || modules.active) continue
      if (children.active || hasInput() || waitedForWatcher) break
      const watch = watching()
      if (!watch && network.active) break
      const next = clock.nextTimeout(watch)
      if (!next) break
      // Give a watcher's initial debounce one turn before publishing its preview.
      waitedForWatcher = watch
      await next
    }
    const persistent = Boolean(active() && !proc.exitCode)
    if (background && persistent) return
    background = persistent
    postMessage({
      ...result(proc.exitCode ?? 0), listening: background && network.active,
      persistent: background,
    })
    output.length = 0
  } catch (error) {
    const message = error.stack?.includes(error.message) ? error.stack : String(error)
    postMessage({ text: output.join('') + message, failed: true })
  }
}
