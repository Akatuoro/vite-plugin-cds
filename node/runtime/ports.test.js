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

test('replacing a child listener preserves its preview and leaves sibling channels live', async t => {
  const registry = createPortRegistry()
  const parent = connect(t, registry)
  const other = connect(t, registry)
  const child = new MessageChannel()
  t.after(() => child.port2.close())
  registry.attach(child.port1, parent.owner)
  await exchange(parent.channel, { type: 'listen', port: 4000 })
  await exchange(child.port2, { type: 'listen', port: 4001 })
  const before = registry.bindings(parent.owner)
  registry.detach(parent.owner, child.port1, true)
  assert.equal((await registry.request(4001, {}, before[1].token)).status, 503)
  assert.deepEqual(await exchange(other.channel, { type: 'listen', port: 4001 }), { error: 'EADDRINUSE' })
  assert.deepEqual(await exchange(parent.channel, { type: 'listen', port: 4001 }), { port: 4001 })
  assert.deepEqual(registry.bindings(parent.owner), before)
  assert.deepEqual(await exchange(parent.channel, { type: 'listen', port: 4000 }), { error: 'EADDRINUSE' })
})

test('socket upgrades stay within one job and do not displace its HTTP preview', async t => {
  const registry = createPortRegistry()
  const server = connect(t, registry)
  const other = connect(t, registry)
  await exchange(server.channel, { type: 'listen', port: 8081 })
  server.channel.postMessage({ type: 'socket', port: 8081, enabled: true })
  await exchange(server.channel, { type: 'listen', port: 8080 })
  assert.deepEqual(registry.bindings(server.owner).map(item => item.port), [8080, 8081])
  function open(owner) {
    const { port1, port2 } = new MessageChannel()
    t.after(() => port1.close())
    registry.upgrade(owner, 8081, { url: '/chat' }, port2)
    return new Promise(resolve => { port1.onmessage = ({ data }) => resolve(data) })
  }
  server.channel.onmessage = ({ data, ports: [client] }) => {
    client.postMessage(data.request.url)
    client.close()
  }
  assert.deepEqual(await open(other.owner), { close: true, code: 1006 })
  assert.equal(await open(server.owner), '/chat')
})
