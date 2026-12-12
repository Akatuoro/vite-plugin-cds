import { test } from 'node:test'
import assert from 'node:assert/strict'
import { HTTPParser, parsers, freeParser } from './http-common.js'
import { Buffer } from './buffer.js'
import { PassThrough } from './stream.js'
import { text } from './stream/consumers.js'

test('the HTTP parser handles split headers, byte lengths and pipelined requests', async () => {
  const parser = parsers.alloc()
  const messages = []
  parser.initialize(HTTPParser.REQUEST)
  parser.onIncoming = req => {
    const body = req.pipe(new PassThrough())
    messages.push({ method: req.method, url: req.url, body: text(body) })
  }
  for (const chunk of ['POST /one HTTP/1.1\r\nContent-Len', 'gth: 3\r\n\r\n€GET /two HTTP/1.1\r\n\r\n']) {
    assert.equal(parser.execute(Buffer.from(chunk)), Buffer.byteLength(chunk))
  }
  freeParser(parser)
  assert.deepEqual(await Promise.all(messages.map(async ({ method, url, body }) => [method, url, await body])),
    [['POST', '/one', '€'], ['GET', '/two', '']])
})
