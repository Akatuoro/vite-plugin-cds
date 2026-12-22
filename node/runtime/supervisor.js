import { createMailbox, syncControl } from './sync-process.js'
import { signalName } from './signals.js'
import { inline, launch } from './launch.js'
import { databaseClient } from './databases.js'

// A job is a root process. Keep foreground processes visible to their own
// children too, before the terminal has handed the job to the background.
export function createProcessTable() {
  const live = new Map()
  const databases = new Set()
  let nextPid = 1

  function add(entry, parent) {
    const process = { pid: nextPid++, ppid: parent?.pid ?? 0, entry, children: new Set(), exited: Promise.withResolvers() }
    live.set(process.pid, process)
    parent?.children.add(process)
    return process
  }

  function remove(process, restart) {
    if (!live.delete(process.pid)) return false
    for (const db of databases) if (db.pid === process.pid) db.close()
    live.get(process.ppid)?.children.delete(process)
    for (const child of process.children) child.force(restart)
    process.children.clear()
    process.exited.resolve()
    return true
  }

  function list(args) {
    const format = args.join(' ')
    const details = format === '-o pid,ppid,comm'
    if (format && !details && format !== '-o pid=') throw Error('Usage: ps [-o pid= | -o pid,ppid,comm]')
    const rows = details ? ['PID\tPPID\tCOMMAND'] : format ? [] : ['PID']
    for (const { pid, ppid, entry } of live.values()) {
      rows.push(details ? [pid, ppid, entry].join('\t') : pid)
    }
    return rows.length ? rows.join('\n') + '\n' : ''
  }

  function signal(pid, name) {
    const target = live.get(pid)
    if (!target) return false
    if (name) target.sendSignal(signalName(name))
    return true
  }

  // Terminal stop owns the subtree. Programmatic signals target a single
  // process and let its handler decide whether to exit.
  async function stop(pid, name = 'SIGTERM') {
    const root = live.get(pid)
    if (!root) throw Error('No such process: ' + pid)
    function interrupt(process) {
      process.stopping = true
      for (const child of process.children) interrupt(child)
      process.sendSignal(name)
    }
    interrupt(root)
    const timeout = setTimeout(() => root.force(false), 1000)
    await root.exited.promise
    clearTimeout(timeout)
  }

  function dispose() {
    // Removing each root also terminates its descendants.
    for (const process of live.values()) if (!process.ppid) process.force(false)
  }

  return { add, remove, list, signal, stop, dispose, databases, jobs: () => [...live.values()].filter(process => process.background) }
}

// Processes share the terminal job's preview identity. Each one owns its
// filesystem, network and IPC channels and can release them independently.
export function supervise({ runtime, worker, registry, owner, processes, output, onListen, onExit, onRequest, onAsset }) {
  const watchers = new Set()
  function setWatching(pid, watching) {
    if (watching) watchers.add(pid)
    else watchers.delete(pid)
    owner.watch = watchers.size > 0
  }

  function spawn(task, done, process = owner, parentPort) {
    const { pid, ppid } = process
    let shutdownRequested = false
    const signals = new MessageChannel()
    process.sendSignal = name => {
      if (name === 'SIGTERM' || name === 'SIGINT') shutdownRequested = true
      if (name === 'SIGKILL') process.force(!process.stopping)
      else signals.port1.postMessage(name)
    }
    const reply = new Int32Array(new SharedArrayBuffer(4))
    const mailbox = createMailbox()
    signals.port1.postMessage({ reply, mailbox })
    signals.port1.onmessage = ({ data: { pid, signal } }) => {
      const found = processes.signal(pid, signal)
      Atomics.store(reply, 0, found ? 1 : -1)
      Atomics.notify(reply, 0)
    }
    const network = new MessageChannel()
    const disk = new MessageChannel()
    worker.postMessage({ pid, port: disk.port1 }, [disk.port1])
    registry.attach(network.port1, owner, () => shutdownRequested && !process.stopping && owner.watch)
    let stopped = false
    const stop = launch(runtime, worker, { ...task, pid, ppid, signals: signals.port2, disk: disk.port2, networkPort: network.port2 }, result => {
      if (typeof result.database === 'string' && result.channel instanceof MessagePort) {
        if (!task.sqlite?.inspect || stopped) return result.channel.close()
        processes.databases.add(databaseClient(result.channel, result.database, pid, db => processes.databases.delete(db)))
        return
      }
      if (task.entry === '/bin/rolldown' && result.preview !== undefined) {
        owner.build = { preview: result.preview, stats: result.stats }
      }
      if (result.watching !== undefined) return setWatching(pid, result.watching)
      if (result.assetChanged) return onAsset(result.assetChanged)
      if (result.spawn) return startChild(result.spawn)
      if (result.fd && parentPort) return parentPort.postMessage(result)
      if (result.compile && result.reply instanceof MessagePort) {
        worker.postMessage({ compile: result.compile, inline, reply: result.reply }, [result.reply])
        return
      }
      if (result.reply instanceof MessagePort) {
        const { reply } = result
        onRequest(result, pid).then(
          value => reply.postMessage(value),
          error => reply.postMessage({ error: error.message }),
        ).finally(() => reply.close())
        return
      }
      if (result.output !== undefined) return output(result.output)
      if (!process.stopping) return done(result)
      if (result.persistent) return
      // Give descendants their cleanup window even when their parent exits first.
      Promise.all([...process.children].map(child => child.exited.promise)).then(() => { if (!stopped) done(result) })
    })

    function startChild({ control, sync, ipc, input, command, cwd, args, entry, environment, execArgv }) {
      const child = processes.add(entry, process)
      if (sync) control = syncControl(mailbox, control, sync, () => child.force(false))
      const terminate = spawn({
        ipc, input, command, cwd, args, entry, environment, execArgv, sqlite: task.sqlite,
        cliDepth: (task.cliDepth ?? 0) + Number(task.entry.startsWith('/opt/bin/')),
      }, result => {
        if (result.text) control.postMessage({ fd: result.failed ? 2 : 1, chunk: result.text })
        if (result.persistent) {
          control.postMessage({ ready: true })
          if (result.listening) onListen(child.pid)
        } else {
          if (result.signal) exit(null, result.signal)
          else exit(result.exitCode ?? (result.failed ? 1 : 0))
        }
      }, child, control)
      function exit(code = null, signal = null, restart = true) {
        if (!terminate(restart)) return
        control.postMessage({ code, signal })
        if (!sync) control.close()
        onExit(child.pid, code)
      }
      child.force = restart => exit(null, 'SIGKILL', restart)
      if (!sync) control.onmessage = ({ data }) => child.sendSignal(signalName(data.signal))
      control.postMessage({ pid: child.pid })
    }

    return (restart = false) => {
      if (!processes.remove(process, restart)) return false
      stopped = true
      signals.port1.close()
      setWatching(pid, false)
      registry.detach(owner, network.port1, restart && !process.stopping && owner.watch)
      worker.postMessage({ pid })
      stop()
      return true
    }
  }
  return { spawn }
}
