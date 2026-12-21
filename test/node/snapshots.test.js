import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { projectHash, readHash } from './snapshots.js'

test('round trip a reproduction with unicode, binary data and empty folders', async () => {
  const snapshot = {
    command: 'node demo.js',
    active: 'demo.js',
    files: new Map([['demo.js', "console.log('🍎')"], ['db.sqlite', Uint8Array.of(0, 255)], ['tmp/', null]]),
  }
  assert.deepEqual(await readHash(await projectHash(snapshot)), snapshot)
})

test('reject malformed, conflicting and oversized links', async () => {
  for (const entries of [
    [['../outside', '']], [['/outside', '']], [['x/../../a', '']],
    [['node_modules/a', '']], [['a', ''], ['a/b', '']], [['a/b', ''], ['a', '']],
    [['a', {}]], [['a', 'x'.repeat(2 ** 21)]],
  ]) {
    const data = gzipSync(JSON.stringify({ entries, command: 'npm start' }))
    await assert.rejects(readHash('#project=v1.' + data.toString('base64url')))
  }
  await assert.rejects(readHash('#project=v2.bad'))
  await assert.rejects(readHash('#project=v1.bad'))
})
