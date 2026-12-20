import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Readable, Writable } from 'node:stream'
import { fetchProxy } from './fetch-proxy.js'

const origin = 'https://files.example.org'
const proxy = { POST: '/relay/files' }

test('the relay rejects invalid or conflicting routes at configuration time', () => {
  for (const prefix of ['//example.org', 'https://example.org', '/', '/a/../b', '/a?query']) {
    assert.throws(() => fetchProxy([{ origin, proxy: { POST: prefix } }]), TypeError)
  }
  for (const prefix of ['/relay', '/relay/files', '/relay/files/more']) {
    assert.throws(() => fetchProxy([{ origin, proxy }, { origin: 'https://other.example.org', proxy: { POST: prefix } }]), TypeError)
  }
})

test('the relay fixes the destination and strips credentials and unsafe response headers', async t => {
  let serve
  fetchProxy([{ origin, proxy }]).configureServer({
    middlewares: { use(prefix, handler) { assert.equal(prefix, '/relay/files'); serve = handler } },
  })
  const bytes = Buffer.from([255, 0, 1])
  const req = Object.assign(Readable.from([bytes]), {
    url: '//other.example.org/path?a=1', method: 'POST',
    headers: {
      'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'same-origin',
      'content-type': 'application/json', 'content-encoding': 'gzip',
      cookie: 'private', authorization: 'private', host: 'other.example.org',
    },
  })
  const response = []
  const headers = new Headers()
  const res = new Writable({ write(chunk, _, done) { response.push(chunk); done() } })
  res.setHeader = (key, value) => headers.set(key, value)
  const fetch = t.mock.method(globalThis, 'fetch', async (_, init) => {
    return new Response(await new Response(init.body).arrayBuffer(), {
      status: 422, headers: { 'set-cookie': 'private', 'content-type': 'application/json' },
    })
  })
  await serve(req, res)
  const [target, init] = fetch.mock.calls[0].arguments
  assert.equal(target, origin + req.url)
  assert.equal(init.redirect, 'error')
  assert.deepEqual(Object.fromEntries(init.headers), { 'content-type': 'application/json', 'content-encoding': 'gzip' })
  assert.equal(res.statusCode, 422)
  assert.equal(headers.get('content-type'), 'application/json')
  assert.equal(headers.has('set-cookie'), false)
  assert.deepEqual(Buffer.concat(response), bytes)
})
