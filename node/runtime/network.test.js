import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createNet } from '../polyfills/net.js'
import { createNetwork } from './network.js'
import { createPortRegistry } from './ports.js'

function endpoint(t, registry) {
  const { port1, port2 } = new MessageChannel()
  const owner = {}
  registry.attach(port1, owner)
  const network = createNetwork(port2)
  t.after(() => { registry.disconnect(owner); port2.close() })
  return { net: createNet(network), network }
}

test('loopback sockets preserve byte order and pause writes until the peer drains', { timeout: 3000 }, async t => {
  const registry = createPortRegistry()
  const host = endpoint(t, registry)
  const client = endpoint(t, registry)
  const server = host.net.createServer().listen(0)
  await once(server, 'listening')
  const accepted = once(server, 'connection')
  const socket = client.net.connect(server.address().port)
  const bytes = Buffer.alloc(70000, 42)
  assert.equal(socket.write(bytes), false)
  const drain = once(socket, 'drain')
  const [peer] = await accepted
  await once(peer, 'readable')
  assert.equal(socket._writableState.needDrain, true)
  const first = peer.read()
  await once(peer, 'readable')
  assert.deepEqual(Buffer.concat([first, peer.read()]), bytes)
  await drain
  const received = once(peer, 'data')
  const closed = Promise.all([once(peer, 'close'), once(socket, 'close')])
  socket.end('last')
  assert.equal((await received)[0].toString(), 'last')
  await closed
  server.close()
  assert.equal(client.network.active, false)
  assert.equal(host.network.active, false)
})

test('socket clients reject external hosts and unused virtual ports', async t => {
  const { net } = endpoint(t, createPortRegistry())
  for (const [host, code] of [['example.com', 'ENETUNREACH'], ['localhost', 'ECONNREFUSED']]) {
    const socket = net.connect(8100, host)
    assert.equal((await once(socket, 'error'))[0].code, code)
  }
})

test('closing a listener rejects new connections and waits for existing sockets', { timeout: 3000 }, async t => {
  const registry = createPortRegistry()
  const { net } = endpoint(t, registry)
  const server = net.createServer().listen(0)
  await once(server, 'listening')
  const port = server.address().port
  const accepted = once(server, 'connection')
  const client = net.connect(port)
  const [peer] = await accepted
  const closed = once(server, 'close')
  server.close()
  assert.equal((await once(net.connect(port), 'error'))[0].code, 'ECONNREFUSED')
  assert.equal(peer.destroyed, false)
  const data = once(peer, 'data')
  client.end('last')
  assert.equal((await data)[0].toString(), 'last')
  await closed
  assert.equal(peer.destroyed, true)
})

test('destroying a socket releases paused writes and resets the peer', { timeout: 3000 }, async t => {
  const registry = createPortRegistry()
  const { net } = endpoint(t, registry)
  const server = net.createServer().listen(0)
  await once(server, 'listening')
  const accepted = once(server, 'connection')
  const client = net.connect(server.address().port)
  const [peer] = await accepted
  peer.pause()
  const closed = once(peer, 'close')
  const writes = ['a', 'b'].map(text => new Promise(resolve => client.write(text, resolve)))
  await once(peer, 'readable')
  client.destroy()
  for (const result of await Promise.all(writes)) assert.equal(result.code, 'ERR_STREAM_DESTROYED')
  await closed
  server.close()
})

test('HTTP decodes split UTF-8, suppresses HEAD bodies and drains large responses', { timeout: 3000 }, async t => {
  const http = await import('../polyfills/http.js')
  const { network, net } = endpoint(t, createPortRegistry())
  http.setNetwork(network, net)
  t.after(() => http.setNetwork())
  const server = http.createServer((req, res) => {
    if (req.url === '/bytes') return res.end(Buffer.alloc(100000, 42))
    const bytes = Buffer.from('€')
    res.write(bytes.subarray(0, 1))
    res.end(bytes.subarray(1))
  }).listen(0)
  await once(server, 'listening')
  const { port } = server.address()
  const url = new URL('http://localhost:' + port)
  for (const method of ['GET', 'HEAD']) {
    const [res] = await once(http.get(url, { method }), 'response')
    res.setEncoding('utf8')
    assert.equal((await Array.fromAsync(res)).join(''), method === 'HEAD' ? '' : '€')
    assert.equal(res.complete, true)
  }
  const bytes = await (await network.fetch(new URL('/bytes', url))).arrayBuffer()
  assert.equal(bytes.byteLength, 100000)
  assert.equal(new Uint8Array(bytes)[99999], 42)
  server.close()
  await once(server, 'close')
})
