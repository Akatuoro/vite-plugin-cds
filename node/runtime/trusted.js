import { builtins, createProcess, timer } from './common.js'

const { fs, path, util } = builtins

// Only build-time factories run here. Never evaluate files from the virtual disk.
export async function runTrusted(cli, entry, args, cwd, env, runScript) {
  let output = ''
  const stream = () => ({
    text: '',
    write(text, encoding, callback) {
      this.text += text
      output += text
      if (typeof encoding === 'function') encoding()
      else callback?.()
      return true
    },
  })
  const stdout = stream(), stderr = stream()
  const process = createProcess(entry, args, cwd, {
    env: { ...env }, stdout, stderr, umask: () => 0o022, platform: 'linux', arch: 'wasm32',
    report: { getReport: () => ({ header: {}, sharedObjects: [] }) },
    exit(code = this.exitCode ?? 0) {
      this.exitCode = code
      this.emit('exit', code)
      throw this
    },
  })
  const print = dest => (...args) => dest.write(util.format(...args) + '\n')
  const log = print(stdout), error = print(stderr)
  const modules = { ...builtins, process, fs: { ...fs, promises: builtins['fs/promises'] } }
  const previous = [fs.cwd, path.cwd]
  fs.cwd = path.cwd = cwd
  try {
    await cli(modules, { log, info: log, debug: log, error, warn: error }, timer(setTimeout), runScript)
  } catch (exit) {
    if (exit !== process) throw exit
  } finally {
    [fs.cwd, path.cwd] = previous
  }
  return { text: output.trimEnd(), stdout: stdout.text, stderr: stderr.text, failed: Boolean(process.exitCode), exitCode: process.exitCode ?? 0 }
}
