// The shell serializes commands. npm downloads share the current command's signal.
export let signal
let controller

export function beginCommand() {
  controller = new AbortController()
  signal = controller.signal
}

export function interrupt() {
  controller?.abort()
}
