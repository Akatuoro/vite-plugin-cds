// Signal numbers are virtual and stable across browser hosts.
export const numbers = { SIGHUP: 1, SIGINT: 2, SIGQUIT: 3, SIGKILL: 9, SIGUSR1: 10, SIGUSR2: 12, SIGTERM: 15 }

export function signalName(signal = 'SIGTERM') {
  if (signal === 0) return 0
  if (typeof signal === 'string' && Object.hasOwn(numbers, signal.toUpperCase())) return signal.toUpperCase()
  for (const [name, number] of Object.entries(numbers)) if (number === signal) return name
  throw Object.assign(Error('Unknown signal: ' + signal), { code: 'ERR_UNKNOWN_SIGNAL' })
}

export async function installSignals(proc, port, checkIdle, terminate) {
  const { reply, mailbox } = await new Promise(resolve => { port.onmessage = event => resolve(event.data) })
  function deliver(signal) {
    if (signal === 'SIGKILL' || !proc.emit(signal, signal, numbers[signal])) {
      terminate(signal, 128 + numbers[signal])
    } else checkIdle()
  }
  port.onmessage = ({ data }) => deliver(data)
  proc.kill = (pid, signal) => {
    if (!Number.isInteger(pid) || pid <= 0) throw Object.assign(Error('Expected a positive virtual PID'), { code: 'EINVAL' })
    signal = signalName(signal)
    if (pid === proc.pid) {
      if (signal === 'SIGKILL') {
        deliver(signal)
        throw Error('Process killed')
      }
      if (signal) queueMicrotask(() => deliver(signal))
      return true
    }
    // Only the calling sandbox waits. The editor acknowledges lookup and
    // dispatch synchronously from its process table, independent of the target.
    Atomics.store(reply, 0, 0)
    port.postMessage({ pid, signal })
    if (Atomics.wait(reply, 0, 0, 5000) === 'timed-out') {
      port.close()
      throw Error('Signal request timed out')
    }
    if (Atomics.load(reply, 0) < 0) throw Object.assign(Error('kill ESRCH'), { code: 'ESRCH', syscall: 'kill' })
    return true
  }
  return mailbox
}
