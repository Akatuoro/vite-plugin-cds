// Only preview documents need a bridge. Both ends of the connection use
// the installed package and the same virtual TCP path as Node clients.
export function previewSocket({ port, request }, channel) {
  function close(code, reason) {
    channel.postMessage({ close: true, code, reason })
    channel.close()
  }
  try {
    const WebSocket = self.require('ws')
    const url = new URL('ws://localhost:' + port)
    const path = new URL(request.url, url)
    if (path.origin !== url.origin) throw Error('Invalid socket target')
    const socket = new WebSocket(path.href, request.protocols, {
      origin: request.headers.origin, perMessageDeflate: false,
    })
    socket.on('open', () => channel.postMessage({ open: true, protocol: socket.protocol }))
    socket.on('message', (message, binary) => {
      channel.postMessage({ message: binary ? message : message.toString() })
    })
    socket.on('error', error => console.error(error.message))
    socket.on('close', (code, reason) => close(code, reason.toString()))
    channel.onmessage = ({ data }) => {
      if (data.close) socket.close(data.code, data.reason)
      else if (socket.readyState === WebSocket.OPEN) socket.send(data.message)
    }
  } catch (error) {
    console.error(error.message)
    close(1006, '')
  }
}
