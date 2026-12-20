// Both the injected script and dev clients import this module once per page.
const { port1: control, port2 } = new MessageChannel()
const bases = new Set()
control.onmessage = ({ data }) => {
  if (data.type === 'reload' && (!data.base || bases.has(data.base))) location.reload()
}
navigator.serviceWorker.controller.postMessage({ type: 'preview-hot' }, [port2])
addEventListener('pagehide', () => control.postMessage('close'), { once: true })

export function connect(base, port) {
  bases.add(base)
  control.postMessage({ base }, [port])
}
