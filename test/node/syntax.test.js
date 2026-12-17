import { test } from 'node:test'
import assert from 'node:assert/strict'
import { highlight } from './syntax.js'

test('CDS files use plain text', async () => {
  for (const ext of ['cds', 'cdl', 'hdbdd']) {
    assert.equal(await highlight('db/schema.' + ext, 'entity Books {}'), undefined)
  }
})

test('loads supported languages on demand and skips large or unsupported files', async () => {
  for (const ext of ['js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'json', 'html', 'xml', 'css', 'sql', 'yaml', 'md']) {
    assert.ok((await highlight('file.' + ext, 'sample'))[0].length)
  }
  assert.equal(await highlight('notes.txt', 'hello'), undefined)
  assert.equal(await highlight('huge.js', 'a'.repeat(150001)), undefined)
})
