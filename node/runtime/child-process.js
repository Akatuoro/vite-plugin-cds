import { waitForExit } from './sync-process.js'
import { Buffer } from '../polyfills/buffer.js'
import { Readable, Writable } from '../polyfills/stream.js'
import { EventEmitter } from '../polyfills/events.js'
import path from '../polyfills/path.js'
import { resolveExecutable } from './executable.js'
import { signalName } from './signals.js'
import { createShell, parse } from './shell.js'
import { request, version } from './common.js'

export function connectIPC(target, port) {
  target.connected = true
  const disconnect = () => {
    if (!target.connected) return
    target.connected = false
    port.close()
    target.emit('disconnect')
  }
  target.disconnect = () => {
    port.postMessage({ disconnect: true })
    disconnect()
  }
  target.send = (message, callback) => {
    if (!target.connected) throw Error('IPC channel is closed')
    port.postMessage({ message })
    if (typeof callback === 'function') queueMicrotask(() => callback(null))
    return true
  }
  port.onmessage = ({ data }) => {
    if (data.disconnect) disconnect()
    else target.emit('message', data.message)
  }
  return disconnect
}

export function childProcess(proc, checkIdle, mailbox, onReady) {
  const children = new Set()
  const shell = createShell(null, proc.cwd(), proc.env)

  function start(file, args, options, kind) {
    const fork = kind === 'fork'
    if (!Array.isArray(args)) { options = args ?? options; args = [] }
    const cwd = path.resolve(proc.cwd(), options.cwd ?? '.')
    const environment = { ...(options.env ?? proc.env) }
    let entry, command
    if (fork) entry = path.resolve(cwd, file)
    else if (options.shell) command = [file, ...args].join(' ')
    else if (file === 'sh' || file === '/bin/sh') {
      if (args[0] !== '-c') throw Error('Expected sh -c <command>')
      command = args[1]
    } else if (file === 'node' || file === proc.execPath) {
      if (args[0] === '-v' || args[0] === '--version') command = ['node', ...args]
      else if (args[0] === '-e' || args[0] === '--eval') entry = path.join(cwd, '[eval]')
      else if (args.length) {
        entry = path.resolve(cwd, args[0])
        args = args.slice(1)
      }
    } else if (shell.has(file) || file === 'ps') {
      command = [file, ...args]
    } else entry = resolveExecutable(file, cwd, environment)

    const stdio = options.stdio ?? (fork && !options.silent ? 'inherit' : 'pipe')
    const mode = fd => Array.isArray(stdio) ? stdio[fd] ?? 'pipe' : stdio
    const missing = !entry && command === undefined
    const input = !missing && mode(0) === 'pipe' ? new MessageChannel() : null
    const task = {
      cwd, entry: entry ?? '/bin/sh', args, environment, command,
      execArgv: options.execArgv ?? proc.execArgv, input: input?.port2,
    }
    if (kind === 'sync') {
      if (missing) {
        const error = Object.assign(Error('spawnSync ' + file + ' ENOENT'), { code: 'ENOENT', syscall: 'spawnSync ' + file, path: file })
        return { error, pid: 0, status: null, signal: null, output: [null, null, null], stdout: null, stderr: null }
      }
      return runSync(task, input, mode, options, file)
    }

    const child = new EventEmitter()
    child.stdin = input && new Writable({
      write(chunk, encoding, done) { input.port1.postMessage(chunk); done() },
      final(done) { input.port1.postMessage(null); done() },
    })
    child.stdout = mode(1) === 'pipe' ? new Readable() : null
    child.stderr = mode(2) === 'pipe' ? new Readable() : null
    child.stdio = [child.stdin, child.stdout, child.stderr]
    child.exitCode = child.signalCode = null
    child.killed = false
    const done = Promise.withResolvers()
    child.done = done.promise
    children.add(child)
    const control = new MessageChannel()
    let disconnect
    child.kill = signal => {
      if (!children.has(child)) return false
      signal = signalName(signal)
      if (signal) {
        control.port1.postMessage({ signal })
        child.killed = true
      }
      return true
    }
    function finish(code, signal, error) {
      children.delete(child)
      control.port1.close()
      input?.port1.close()
      child.stdin?.destroy()
      child.stdout?.push(null)
      child.stderr?.push(null)
      disconnect?.()
      child.exitCode = code
      child.signalCode = signal
      if (error) child.emit('error', error)
      else child.emit('exit', code, signal)
      child.emit('close', code, signal)
      checkIdle()
      done.resolve()
    }
    control.port1.onmessage = ({ data }) => {
      if (data.pid) {
        child.pid = data.pid
        child.emit('spawn')
      } else if (data.fd) {
        const chunk = Buffer.from(data.chunk)
        if (mode(data.fd) === 'inherit') (data.fd === 1 ? proc.stdout : proc.stderr).write(chunk)
        else child.stdio[data.fd]?.push(chunk)
      } else if (data.ready) {
        child.ready = true
        onReady?.()
        done.resolve()
      } else finish(data.code, data.signal)
    }

    if (missing) {
      const error = Object.assign(Error('spawn ' + file + ' ENOENT'), { code: 'ENOENT', syscall: 'spawn ' + file, path: file })
      queueMicrotask(() => { control.port2.close(); input?.port2.close(); finish(-2, null, error) })
      return child
    }
    const ipc = fork || (Array.isArray(stdio) && stdio.includes('ipc')) ? new MessageChannel() : null
    if (ipc) disconnect = connectIPC(child, ipc.port1)
    task.ipc = ipc?.port2
    task.control = control.port2
    postMessage({ spawn: task }, [task.control, task.ipc, task.input].filter(Boolean))
    return child
  }

  function execFile(file, args, options, callback) {
    if (!Array.isArray(args)) { callback = options; options = args; args = [] }
    if (typeof options === 'function') { callback = options; options = {} }
    const child = start(file, args, { ...options, stdio: 'pipe' })
    if (!callback) return child
    const stdout = [], stderr = []
    const decode = chunks => {
      const bytes = Buffer.concat(chunks)
      return options?.encoding === 'buffer' ? bytes : bytes.toString(options?.encoding)
    }
    child.stdout.on('data', chunk => stdout.push(chunk))
    child.stderr.on('data', chunk => stderr.push(chunk))
    let error
    child.on('error', cause => { error = cause })
    child.on('close', (code, signal) => {
      const message = decode(stderr)
      if (code || signal) error ??= Object.assign(Error('Command failed: ' + file + '\n' + message), { code, signal })
      callback(error ?? null, decode(stdout), message)
    })
    return child
  }

  function shellArgs(command, options) {
    const cwd = path.resolve(proc.cwd(), options?.cwd ?? '.')
    const commands = parse(command, { ...(options?.env ?? proc.env), PWD: cwd })
    if (commands.length === 1 && !commands[0].redirects.length) {
      const [file, ...args] = commands[0].argv
      return [file, args]
    }
    return ['/bin/sh', ['-c', command]]
  }

  function exec(command, options, callback) {
    if (typeof options === 'function') { callback = options; options = {} }
    return execFile(...shellArgs(command, options), options, callback)
  }

  function runSync(task, input, mode, options, file) {
    const { maxBuffer = 1024 * 1024, timeout = 0 } = options
    if (!Number.isSafeInteger(maxBuffer) || maxBuffer < 0) throw RangeError('Invalid maxBuffer')
    if (!Number.isSafeInteger(timeout) || timeout < 0) throw RangeError('Invalid timeout')
    const control = new MessageChannel()
    task.sync = { timeout, maxBuffer, ignore: [false, mode(1) === 'ignore', mode(2) === 'ignore'] }
    task.control = control.port2
    if (input) {
      if (options.input != null) input.port1.postMessage(Buffer.from(options.input, options.encoding))
      input.port1.postMessage(null)
      input.port1.close()
    }
    postMessage({ spawn: task }, [task.control, task.input].filter(Boolean))
    const { pid, status, signal, error, output } = waitForExit(mailbox, control.port1)
    const streams = output.map((stream, fd) => {
      if (!stream || mode(fd) === 'ignore') return null
      const bytes = Buffer.concat(stream)
      if (mode(fd) === 'inherit') {
        if (bytes.length) (fd === 1 ? proc.stdout : proc.stderr).write(bytes)
        return null
      }
      return options.encoding && options.encoding !== 'buffer' ? bytes.toString(options.encoding) : bytes
    })
    const result = { pid, status, signal, output: streams, stdout: streams[1], stderr: streams[2] }
    if (error) {
      const syscall = 'spawnSync ' + file
      result.error = Object.assign(Error(syscall + ' ' + error), { code: error, syscall, path: file })
    }
    return result
  }

  function spawnSync(file, args, options = {}) {
    return start(file, args, options, 'sync')
  }

  function execFileSync(file, args, options = {}) {
    if (!Array.isArray(args)) { options = args ?? options; args = [] }
    const result = spawnSync(file, args, options)
    if (options.stdio === undefined && result.stderr?.length) proc.stderr.write(result.stderr)
    if (result.error || result.status !== 0) {
      const { error, ...details } = result
      throw Object.assign(error ?? Error('Command failed: ' + file + '\n' + (result.stderr ?? '')), details)
    }
    return result.stdout
  }

  function execSync(command, options = {}) {
    return execFileSync(...shellArgs(command, options), options)
  }

  return {
    fork: (file, args, options = {}) => start(file, args, options, 'fork'),
    spawn: (file, args, options = {}) => start(file, args, options),
    exec, execFile, execSync, execFileSync, spawnSync,
    get active() { return children.size > 0 },
    get starting() { return [...children].some(child => !child.ready) },
    async idle() {
      while (this.starting) await Promise.all([...children].map(child => child.done))
    },
  }
}

// The shell stays inside the same sandbox as project scripts.
export async function runCommand(command, proc, children) {
  const shell = createShell(async ([file, ...args], cwd, outputFile) => {
    if (file === 'ps') return request({ control: 'ps', args })
    if (file === 'node' && ['-v', '--version'].includes(args[0])) return { text: version + '\n' }
    return new Promise(resolve => {
      const child = children.spawn(file, args, { cwd, stdio: ['ignore', outputFile ? 'pipe' : 'inherit', 'inherit'] })
      const chunks = []
      child.stdout?.on('data', chunk => chunks.push(chunk))
      child.on('error', error => resolve({ text: error.message, failed: true, exitCode: 127 }))
      child.on('close', code => resolve({ text: Buffer.concat(chunks).toString(), failed: code !== 0, exitCode: code ?? 1 }))
    })
  }, proc.cwd(), proc.env)
  const result = await shell.run(command, proc.stdout)
  if (result.text) (result.failed ? proc.stderr : proc.stdout).write(result.text)
  if (result.failed) proc.exitCode = Number(result.exitCode) || 1
}
