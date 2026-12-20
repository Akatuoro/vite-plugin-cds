const sandboxFrame = navigator.vendor === 'Apple Computer, Inc.'
export const inline = sandboxFrame || location.protocol === 'https:'
const scheme = inline ? 'data:' : 'blob:'

export function launch(runtime, runner, payload, receive) {
  if (payload.entry === '/bin/rolldown') {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => {
      port1.close()
      receive(data.error ? { failed: true, text: data.error } : data)
    }
    runner.postMessage({ build: true, args: payload.args, cwd: payload.cwd, reply: port2 }, [port2])
    return () => port1.close()
  }
  const frame = document.createElement('iframe')
  frame.hidden = true
  if (sandboxFrame) frame.sandbox = 'allow-scripts'
  const { port1, port2 } = new MessageChannel()
  const transfers = Object.values(payload).filter(value => value instanceof MessagePort)
  port1.onmessage = ({ data }) => receive(data)
  frame.onload = () => frame.contentWindow.postMessage(
    { runtime, payload: { ...payload, inline } }, sandboxFrame ? '*' : location.origin,
    [port2, ...transfers],
  )
  frame.srcdoc = `<meta http-equiv="Content-Security-Policy"
    content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${scheme}; worker-src data:">
    <script>
    onmessage = ({ source, data, ports: [port, ...transfers] }) => {
      if (source !== parent) return
      onmessage = null
      const worker = new Worker(data.runtime)
      worker.onmessage = event => port.postMessage(event.data, event.ports)
      worker.onerror = event => port.postMessage({ failed: true, text: event.message || 'This browser could not start the Node sandbox. Try Chromium.' })
      worker.postMessage(data.payload, transfers)
    }
    </script>`
  document.body.append(frame)
  return () => { port1.close(); frame.remove() }
}
