import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
import { projectHash, readHash, reportFile, readReport } from './snapshots.js'

test('round trip a reproduction with unicode, binary data and empty folders', async () => {
  const snapshot = {
    command: 'node demo.js',
    active: 'demo.js',
    files: new Map([['demo.js', "console.log('🍎')"], ['db.sqlite', Uint8Array.of(0, 255)], ['tmp/', null]]),
  }
  assert.deepEqual(await readHash(await projectHash(snapshot)), snapshot)
})

test('links and report attachments omit local session and installation metadata', async () => {
  const project = {
    files: new Map([['index.js', 'console.log(42)']]), command: 'node index.js', active: 'index.js',
    report: { title: 'Result', expected: '42', observed: '0', request: '' },
  }
  const checkpoint = {
    ...project, project: 'session-local', name: 'Private name', cwd: '/home/private', prepared: 'local-receipt',
    installations: [{ dir: null, id: 'tool' }, { dir: '', id: 'packages', signature: 'lock' }],
  }
  // Compare the wire formats, before the readers can strip unexpected fields.
  assert.equal(await reportFile(checkpoint).text(), await reportFile(project).text())
  assert.equal(await projectHash(checkpoint), await projectHash(project))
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

test('links and JSON reports validate the same inputs and preserve binary project data', async () => {
  const report = { title: 'Book result', expected: 'The Raven', request: 'GET /books', observed: 'Missing', status: 200 }
  const snapshot = {
    command: 'node api.js', active: 'api.js', report,
    files: new Map([['api.js', ''], ['db.sqlite', Uint8Array.of(0, 50, 255)]]),
  }
  assert.deepEqual((await readReport(reportFile(snapshot))).project, snapshot)
  assert.deepEqual(await readHash(await projectHash(snapshot)), snapshot)
  for (const request of ['', 'GET /books']) {
    const defaults = { ...snapshot, report: { title: 'Book result', expected: '', request, observed: '', installOnce: !!request } }
    assert.deepEqual((await readReport(reportFile(defaults))).project, defaults)
    assert.deepEqual(await readHash(await projectHash(defaults)), defaults)
  }
  for (const changes of [
    { title: ' ' }, { title: 'Bad\u202etitle' }, { request: 'POST https://example.com' }, { installOnce: 'npm i' },
    { request: 'GET /books\n###\nDELETE /books' }, { status: 700 }, { status: 200.1 },
    { request: '', status: 200 }, { expected: 'x'.repeat(2049) },
    { exitCode: 0 }, { request: '', status: undefined, exitCode: 256 },
  ]) {
    const invalid = { ...snapshot, report: { ...report, ...changes } }
    assert.throws(() => reportFile(invalid))
    await assert.rejects(projectHash(invalid))
  }
  await assert.rejects(readReport(new Blob(['x'.repeat(2 ** 21 + 1)])), /2 MiB/)
  const corrupt = JSON.parse(await reportFile(snapshot).text())
  corrupt.entries.push(['../bad', ''])
  await assert.rejects(readReport(new Blob([JSON.stringify(corrupt)])), /path/)
})
