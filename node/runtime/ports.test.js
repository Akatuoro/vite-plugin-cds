import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createPortRegistry } from './ports.js'

function connect(t, registry) {
  const owner = {}
  const { port1, port2: channel } = new MessageChannel()
  registry.attach(port1, owner)
  t.after(() => {
    registry.disconnect(owner)
    channel.close()
  })
  return { owner, channel }
}

function exchange(channel, message) {
  const { port1, port2 } = new MessageChannel()
  return new Promise(resolve => {
    port1.onmessage = ({ data }) => {
      port1.close()
      resolve(data)
    }
    channel.postMessage(message, [port2])
  })
}

test('virtual ports route requests across owners and reject duplicate listeners', async t => {
  const registry = createPortRegistry()
  const server = connect(t, registry)
  const client = connect(t, registry)
  const { port } = await exchange(server.channel, { type: 'listen', port: 0 })
  const [{ token }] = registry.bindings(server.owner)
  assert.deepEqual(registry.bindings(), [{ port, token, owner: server.owner }])
  assert.deepEqual(await exchange(client.channel, { type: 'listen', port }), { error: 'EADDRINUSE' })
  client.channel.postMessage({ type: 'close', port })

  const request = { method: 'GET', url: '/items' }
  const response = { status: 200, headers: {}, body: 'ok' }
  server.channel.onmessage = ({ data, ports: [reply] }) => {
    assert.deepEqual(data, { type: 'incoming', port, request })
    reply.postMessage(response)
    reply.close()
  }
  assert.deepEqual(await exchange(client.channel, { type: 'request', port, request }), response)
  assert.deepEqual(await registry.request(port, request, token), response)
  registry.disconnect(server.owner)
  assert.deepEqual(await registry.request(port, request), { error: 'ECONNREFUSED' })
  assert.equal((await registry.request(port, request, token)).status, 410)
  assert.deepEqual(await exchange(client.channel, { type: 'listen', port }), { port })
  assert.equal((await registry.request(port, request, token)).status, 410)
})

test('closing a listener lets its current requests finish until the owner disconnects', async t => {
  const registry = createPortRegistry()
  const server = connect(t, registry)
  const { port } = await exchange(server.channel, { type: 'listen', port: 0 })
  const first = registry.request(port, {})
  const second = registry.request(port, {})
  for (const [index, request] of [first, second].entries()) {
    const reply = await new Promise(resolve => {
      server.channel.onmessage = ({ ports: [reply] }) => {
        server.channel.onmessage = null
        resolve(reply)
      }
    })
    server.channel.postMessage({ type: 'close', port })
    await exchange(server.channel, { type: 'listen', port: 8000 + index })
    assert.deepEqual(await registry.request(port, {}), { error: 'ECONNREFUSED' })
    if (index === 0) {
      reply.postMessage({ status: 204 })
      assert.deepEqual(await request, { status: 204 })
    } else {
      registry.disconnect(server.owner)
      assert.deepEqual(await request, { error: 'ECONNREFUSED' })
    }
    reply.close()
  }
})
