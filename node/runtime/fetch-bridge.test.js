import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createNetwork } from './network.js'
import { createPortRegistry } from './ports.js'

function sandbox(t, origins) {
  const registry = createPortRegistry(undefined, origins)
  const { port1, port2 } = new MessageChannel()
  const owner = {}
  registry.attach(port1, owner)
  const disconnect = () => registry.disconnect(owner)
  t.after(() => { disconnect(); port2.close() })
  return { ...createNetwork(port2), disconnect, channel: port2 }
}

test('external fetch defaults to deny and matches exact, normalized origins', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }))
  await assert.rejects(sandbox(t).fetch('https://api.example.org'), /not allowed/)
  for (const invalid of ['*', 'https://*.example.org', 'https://example.org/path', 'https://user@example.org', 'data:,text']) {
    assert.throws(() => sandbox(t, [invalid]), TypeError)
  }
  const origins = ['https://API.example.org:443/', 'http://example.org:8080']
  const client = sandbox(t, origins)
  origins.push('https://other.example.org')
  for (const url of ['https://other.example.org', 'http://api.example.org', 'https://api.example.org:444',
    'https://api.example.org.evil.test', 'blob:https://api.example.org/resource', 'data:,text']) {
    await assert.rejects(client.fetch(url), TypeError)
  }
  // The host also checks messages sent without the sandbox's Request constructor.
  const { port1, port2 } = new MessageChannel()
  client.channel.postMessage({ type: 'fetch', url: 'https://user@api.example.org/' }, [port2])
  const reply = await new Promise(resolve => { port1.onmessage = event => resolve(event.data) })
  port1.close()
  assert.match(reply.error, /credentials/)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal((await client.fetch('https://api.example.org/v1')).status, 204)
  assert.equal((await client.fetch('http://example.org:8080', { method: 'HEAD' })).body, null)
  assert.equal(fetch.mock.callCount(), 2)
})

test('fetch transfers request bytes and streams responses with host-enforced options', async t => {
  const client = sandbox(t, ['https://api.example.org'])
  const url = 'https://api.example.org/items?limit=1'
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(Uint8Array.of(0, 255), {
    status: 418, statusText: 'Teapot', headers: { 'x-example': 'response' },
  }))
  const response = await client.fetch(new Request(url, {
    method: 'POST', credentials: 'include', redirect: 'follow',
    headers: { 'x-example': 'request', authorization: 'private', cookie: 'private' },
    body: Uint8Array.of(255, 0),
  }))
  const [target, init] = fetch.mock.calls[0].arguments
  assert.equal(target.href, url)
  assert.equal(init.method, 'POST')
  assert.equal(init.headers.get('x-example'), 'request')
  assert.equal(init.headers.has('authorization'), false)
  assert.equal(init.headers.has('cookie'), false)
  assert.equal(init.credentials, 'omit')
  assert.equal(init.redirect, 'error')
  assert.equal(init.referrerPolicy, 'no-referrer')
  assert.equal(init.mode, 'cors')
  assert.deepEqual(new Uint8Array(init.body), Uint8Array.of(255, 0))
  assert.equal(response.url, url)
  assert.equal(response.status, 418)
  assert.equal(response.statusText, 'Teapot')
  assert.equal(response.headers.get('x-example'), 'response')
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), Uint8Array.of(0, 255))
})

test('aborting a request or stopping a process cancels host fetches', { timeout: 3000 }, async t => {
  const client = sandbox(t, ['https://api.example.org'])
  const started = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async (_, { signal }) => {
    started.resolve(signal)
    await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
  })
  const ac = new AbortController()
  const response = client.fetch('https://api.example.org', { signal: ac.signal })
  const signal = await started.promise
  const stopped = new Promise(resolve => signal.addEventListener('abort', resolve))
  ac.abort()
  await assert.rejects(response, { name: 'AbortError' })
  await stopped
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream()))
  const stream = await client.fetch('https://api.example.org')
  const read = stream.text()
  client.disconnect()
  await assert.rejects(read)
})

test('request header restrictions are per origin and never enable credentials', async t => {
  const client = sandbox(t, [
    { origin: 'https://files.example.org', headers: ['Accept', 'Authorization'] },
    'https://api.example.org',
  ])
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null))
  const headers = { accept: 'application/json', authorization: 'private', 'x-client': 'test' }
  await client.fetch('https://files.example.org/a', { headers })
  await client.fetch('https://api.example.org/b', { headers })
  const outgoing = fetch.mock.calls.map(call => Object.fromEntries(call.arguments[1].headers))
  assert.deepEqual(outgoing, [
    { accept: 'application/json' },
    { accept: 'application/json', 'x-client': 'test' },
  ])
})

test('only configured methods use a same-origin route and failures never replay a write', async t => {
  globalThis.location = new URL('https://editor.example.org/')
  t.after(() => { delete globalThis.location })
  const client = sandbox(t, [{ origin: 'https://files.example.org', proxy: { PUT: '/relay/files' } }])
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push([url.href, init.mode])
    if (calls.length === 3) throw Error('unreachable')
    return new Response(null, { status: 204 })
  })
  const url = 'https://files.example.org/a%2Fb?version=3'
  await client.fetch(url)
  const result = await client.fetch(url, { method: 'PUT', body: 'update' })
  assert.equal(result.url, url)
  await assert.rejects(client.fetch(url, { method: 'PUT' }), /unreachable/)
  assert.deepEqual(calls, [
    [url, 'cors'],
    ['https://editor.example.org/relay/files/a%2Fb?version=3', 'same-origin'],
    ['https://editor.example.org/relay/files/a%2Fb?version=3', 'same-origin'],
  ])
})
