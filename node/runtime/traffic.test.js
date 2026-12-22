import test from 'node:test'
import assert from 'node:assert/strict'
import { observeRequest } from './traffic.js'

test('inspect without leaking common credentials or consuming a separate copy of the response', async () => {
  const events = []
  const headers = { authorization: 'Bearer private', 'x-api-key': 'secret', 'content-type': 'application/json' }
  const done = observeRequest(event => events.push(event), 4004, {
    url: '/books?limit=1&token=private', headers, method: 'POST', body: '{"id":1}',
  }, 'HTTP')
  const text = 'hello'.repeat(10000)
  const response = { status: 201, headers: { 'set-cookie': 'private' }, body: new Response(text).body }
  done(response)
  assert.equal(await new Response(response.body).text(), text)
  assert.equal(events[0].status, undefined)
  assert.equal(events.at(-1).status, 201)
  assert.equal(events.at(-1).source, 'HTTP')
  assert.equal(events.at(-1).size, 50000)
  assert.equal(events.at(-1).body, '{"id":1}')
  assert.equal(events.at(-1).response.length, 32 * 1024)
  assert.equal(events.at(-1).partial, true)
  assert.doesNotMatch(JSON.stringify(events), /private|secret/)
  assert.equal(headers.authorization, 'Bearer private')
})

test('inspect a cancelled or broken response without leaving it pending', async () => {
  const events = []
  function start(body) {
    const response = { status: 200, body }
    observeRequest(event => events.push(event), 3000, { method: 'GET', url: '/' }, 'Browser')(response)
    return response.body
  }
  let cancelled
  const stream = start(new ReadableStream({ cancel() { cancelled = true } }))
  await stream.cancel()
  assert.equal(cancelled, true)
  assert.equal(events.at(-1).done, true)
  assert.equal(events.at(-1).error, 'Cancelled')
  const broken = start(new ReadableStream({ start(controller) { controller.error(Error('boom')) } }))
  await assert.rejects(new Response(broken).text(), /boom/)
  assert.equal(events.at(-1).done, true)
  assert.equal(events.at(-1).error, 'Stream failed')
})
