import { join } from 'node:path'
import { registryTest as test, expect } from './registry.js'

const root = 'playwright/fixtures/sdk'
const production = process.env.PLAYGROUND_BUILD === '1'

let server
test.beforeAll(async ({}, info) => {
  if (!production) return
  const { build, preview } = await import('vite')
  const { sandboxConfig } = await import('../../../node/runtime/vite.js')
  const outDir = join(info.project.outputDir, 'sdk-' + info.workerIndex)
  const config = { root, configFile: false, logLevel: 'error', build: { outDir } }
  await build({ ...sandboxConfig, ...config })
  // Nested Rolldown workers need a real origin to load their scripts.
  server = await preview({ ...config, preview: { host: '127.0.0.1', port: 0, headers: sandboxConfig.server.headers } })
})

test.afterAll(async () => { await server?.close() })

test.beforeEach(async ({ page }) => {
  await page.goto(server ? server.resolvedUrls.local[0] : '/' + root + '/index.html')
})

test('SDK supports npm, failed commands, server lifecycle, live data and port-bound requests', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const events = []
    const box = await window.createSandbox({
      inspectDatabases: true,
      onNetwork: event => { if (event.done) events.push([event.status, event.response]) },
      fetchOrigins: [{ origin: 'https://registry.npmjs.org', headers: ['accept', 'content-type', 'content-encoding'] }],
      files: {
        'package.json': '{"private":true,"dependencies":{"is-number":"7.0.0"}}',
        'api.cjs': `
          const isNumber = require('is-number')
          const db = new (require('node:sqlite').DatabaseSync)(':memory:')
          db.exec("CREATE TABLE books(title); INSERT INTO books VALUES('First')")
          require('http').createServer((req, res) => {
            res.end(isNumber(42) + ' ' + db.prepare('select title from books').get().title)
          }).listen(4050)
        `,
      },
    })
    try {
      const inline = await box.exec(['node', '-e', 'console.log(process.argv[1])', 'one && two'])
      const install = await box.exec(['npm', 'install', '--no-audit'])
      if (install.failed) throw Error(install.text)
      const id = await box.checkpoint()
      await box.remove('api.cjs')
      await box.restore(id)
      const launched = await box.start('node api.cjs', { port: 4050 })
      const first = await (await box.fetch(launched.url)).text()
      const [db] = box.databases()
      await db.query('UPDATE books SET title=?', ['Second'])
      const second = await (await launched.fetch('/')).text()
      const wrongPort = await launched.fetch('http://localhost:4051/').then(() => false, () => true)
      await launched.stop()
      const closed = await db.query('select 1').then(() => false, () => true)
      await box.writeFile('done.js', 'process.exit(0)')
      const chain = await box.exec('node done.js && cd missing')
      return { first, second, events, wrongPort, closed, ports: box.ports(), code: chain.exitCode, inline: inline.text }
    } finally { box.dispose() }
  })
  expect(result).toEqual({
    first: 'true First', second: 'true Second', inline: 'one && two',
    events: [[200, 'true First'], [200, 'true Second']], wrongPort: true, closed: true, ports: [], code: 1,
  })
})

test('SDK sandboxes isolate processes and ports, fork Git history and resume a stored checkpoint', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const storageKey = crypto.randomUUID()
    const sandbox = await window.createSandbox({ storageKey })
    let fork, reopened
    try {
      await sandbox.mount({
        'app/server.cjs': `require('http').createServer((req, res) => {
          res.end(require('fs').readFileSync('message') + ' ' + req.url)
        }).listen(4111)`,
        'app/message': 'one',
        'app/binary': Uint8Array.of(255, 0), 'empty/': null,
      })
      const command = await sandbox.exec('cd app && pwd')
      const first = await sandbox.checkpoint('Original')
      const server = await sandbox.start('node server.cjs')
      const request = running => running.fetch('/books').then(response => response.text())
      const original = await request(server)
      await sandbox.writeFile('app/message', 'two')
      const modified = await request(server)
      const second = await sandbox.checkpoint()
      fork = await sandbox.fork(first)
      const peer = await fork.start('node server.cjs')
      await sandbox.restore(first)
      const replacement = await sandbox.start('node server.cjs')
      const stale = (await server.fetch('/books')).status
      await sandbox.writeFile('app/message', 'three')
      const third = await sandbox.checkpoint('Alternative')
      const branches = (await sandbox.checkpoints()).filter(point => point.parent === first)
      const separate = [await request(replacement), await request(peer)]
      await replacement.stop()
      await sandbox.restore(second)
      sandbox.dispose()
      reopened = await window.createSandbox({ storageKey })
      const files = await reopened.files()
      const denied = await Promise.all([
        reopened.writeFile('../outside', 'x'), reopened.fetch('https://example.com'),
        sandbox.exec('pwd'),
      ].map(p => p.then(() => false, () => true)))
      return {
        original, modified, separate, stale, denied,
        branch: branches.length === 2 && branches.some(point => point.id === third),
        cwd: command.cwd, restored: (await reopened.exec('pwd')).text,
        content: await reopened.readFile('app/message'), binary: Array.from(files['app/binary']),
        empty: files['empty/'], ports: reopened.ports(), head: reopened.head === second,
      }
    } finally {
      sandbox.dispose()
      fork?.dispose()
      reopened?.dispose()
    }
  })
  expect(result).toEqual({
    original: 'one /books', modified: 'two /books', separate: ['three /books', 'one /books'],
    stale: 410, denied: [true, true, true], branch: true, cwd: '/workspace/app', restored: '/workspace/app',
    content: 'two', binary: [255, 0], empty: null, ports: [], head: true,
  })
})
