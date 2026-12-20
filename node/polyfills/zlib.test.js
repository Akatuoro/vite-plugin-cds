import test from 'node:test'
import assert from 'node:assert/strict'
import * as native from 'node:zlib'
import { createUnzip, gunzipSync, gzipSync } from './zlib.js'

test('gzip supports binary data in both directions with Node', () => {
  const data = Uint8Array.from({ length: 65537 }, (_, i) => i)
  assert.deepEqual(new Uint8Array(native.gunzipSync(gzipSync(data))), data)
  assert.deepEqual(new Uint8Array(gunzipSync(native.gzipSync(data))), data)
})

test('Unzip accepts a split header and multiple writes', () => {
  const compressed = native.gzipSync('chunked content')
  const stream = createUnzip()
  let text = ''
  stream.on('data', chunk => { text += chunk.toString() })
  stream.write(compressed.subarray(0, 1))
  stream.write(compressed.subarray(1, 15))
  stream.end(compressed.subarray(15))
  assert.equal(text, 'chunked content')
})
