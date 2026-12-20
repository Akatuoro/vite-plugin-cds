// Stop the current shell command and skip the remaining commands in its chain.
export let signal
let controller

export function beginCommand() {
  controller = new AbortController()
  signal = controller.signal
}

export function interrupt() {
  controller?.abort()
}
