import runtime from 'virtual:node-runtime'

// The worker runs in an opaque sandbox. A listening server stays alive until
// the playground replaces it or closes the page.
export function execute(payload, subprocess) {
  return new Promise(resolve => {
    const frame = document.createElement('iframe')
    frame.hidden = true
    frame.sandbox = 'allow-scripts'
    const channel = new MessageChannel()
    const close = () => {
      channel.port1.close()
      frame.remove()
    }
    const finish = result => {
      clearTimeout(timer)
      if (result.listening) {
        result.session = {
          request(request, reply) { channel.port1.postMessage(request, [reply]) },
          close,
        }
      } else {
        close()
      }
      resolve(result)
    }
    const timer = setTimeout(() => finish({ failed: true, text: 'Process timed out' }), 15000)
    channel.port1.onmessage = event => finish(event.data)
    frame.onload = () => frame.contentWindow.postMessage(
      { runtime, payload, subprocess }, '*', [channel.port2, ...(subprocess ? [subprocess] : [])],
    )
    frame.srcdoc = `<meta http-equiv="Content-Security-Policy"
      content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob:; worker-src blob:">
      <script>
      onmessage = ({ data, ports: [port] }) => {
        const url = URL.createObjectURL(new Blob([data.runtime], { type: 'text/javascript' }))
        const worker = new Worker(url)
        worker.onmessage = event => port.postMessage(event.data)
        worker.onerror = event => port.postMessage({ failed: true, text: event.message })
        port.onmessage = event => worker.postMessage(event.data, event.ports)
        const { subprocess } = data
        worker.postMessage({ ...data.payload, subprocess }, subprocess ? [subprocess] : [])
      }
      </script>`
    document.body.append(frame)
  })
}
