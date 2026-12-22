import assert from 'node:assert/strict'
import { test } from 'node:test'
import { address, containsCredentials, readBody, requestAt, requests, requestText } from './requests.js'
import { packageSpec, npmProject } from './npm.js'
import { projectCommand, restoreCommand, launchCommand, reportSetup } from './commands.js'
import { installedSetup } from './report-setup.js'
import { digest } from '../../node/runtime/installations.js'

test('select a request under the cursor and preserve significant spaces in a text body', () => {
  const block = 'POST /books HTTP/1.1\r\nContent-Type: text/plain\r\n\r\n  draft  \r\n'
  const source = '# Requests\r\n### Create\r\n' + block + '### List\r\nGET /books\r\n### Empty'
  for (const index of [0, source.indexOf('Create'), source.indexOf('draft')]) {
    const current = requestAt(source, index)
    assert.equal(requestText(current), 'POST /books\ncontent-type: text/plain\n\n  draft  ')
  }
  assert.equal(requestAt(source, source.indexOf('### List')).method, 'GET')
  assert.throws(() => requestAt(source, source.length), /Enter a request/)
  assert.throws(() => requests('GET /books\n\ntext'), /body/)
  assert.throws(() => requests('GET /books\nMissing colon'), /header/)
})

test('sandbox client accepts only virtual HTTP destinations and identifies credential-bearing request files', () => {
  assert.equal(address('/books?q=C%2B%2B', 3000), 'http://localhost:3000/books?q=C%2B%2B')
  for (const url of ['//example.org/', '/\\example.org/', 'http://user:pass@localhost/', 'https://localhost:4004/', 'http://localhost:0/', 'file:///a', '/test#fragment']) {
    assert.throws(() => address(url, 3000))
  }
  for (const text of ['GET /books\nAuthorization: Bearer abc', 'GET /?access_token=abc', 'GET /\nX-API-Key: secret', 'GET /\nCookie: abc']) {
    assert.equal(containsCredentials(text), true)
  }
  assert.equal(containsCredentials('GET /?limit=1\nContent-Type: application/json'), false)
})

test('reading a large response cancels the stream after a bounded sample', async () => {
  let cancelled
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('hello world')) },
    cancel() { cancelled = true },
  })
  assert.deepEqual(await readBody(stream, 5), { text: 'hello', size: 5, truncated: true })
  assert.equal(cancelled, true)
})

test('an npm link builds an inspectable package, never a shell fragment', () => {
  const project = npmProject(new URLSearchParams({ npm: '@example/name@preview' }))
  assert.equal(JSON.parse(project.files.get('package.json')).dependencies['@example/name'], 'preview')
  assert.equal(project.command, 'npm install && node index.mjs')
  assert.deepEqual(packageSpec('is-number@7.0.0'), { name: 'is-number', version: '7.0.0' })
  for (const spec of ['../package', 'file:///tmp/package', 'package && cmd', '@scope', 'git+https://example.org/a', 'package@1\n', 'package --no-audit', 'package@npm:other']) {
    assert.throws(() => packageSpec(spec))
  }
})

test('a clean copy pins the global CLI, while an existing tab only offers missing dependencies', () => {
  const cwd = '/workspace/bookshop'
  const launch = launchCommand({ program: 'cds', args: ['w'], cwd, tool: '@sap/cds-dk@10.2.1' })
  const files = { 'bookshop/package.json': '{"dependencies":{"@sap/cds":"^10"}}', 'bookshop/package-lock.json': '{}' }
  assert.equal(projectCommand(new Map(Object.entries(files)), '', cwd, launch),
    'cd "./bookshop" && npm install -g @sap/cds-dk@10.2.1 && npm ci && cds w')
  assert.equal(restoreCommand(files, ['cds'], cwd, launch), 'npm ci')
  files['bookshop/node_modules/@sap/cds/package.json'] = '{}'
  assert.equal(restoreCommand(files, [], cwd, launch), 'npm install -g @sap/cds-dk@10.2.1')
  assert.equal(restoreCommand(files, ['cds'], cwd, launch), '')
  assert.equal(launchCommand({ program: 'node', args: ['index.js', '--token', 'secret'], cwd }), undefined)
  assert.equal(launchCommand({ program: 'cli', args: ['serve'], cwd, tool: 'cli@1.2.3 && cmd' }), undefined)
})

test('only plain npm setup steps can be reused before the actual command', () => {
  const command = 'cd "./nested app" && npm install -g @demo/cli@2.0.0 && npm ci && cli serve'
  assert.deepEqual(reportSetup(command), {
    dir: '/nested app', setup: 'npm install -g @demo/cli@2.0.0 && npm ci', run: 'cli serve',
    tool: '@demo/cli@2.0.0', local: true,
  })
  assert.equal(reportSetup('npm i && npm test').run, 'npm test')
  assert.equal(reportSetup('cd a/b && npm install && node -e "x  &&  y"').run, 'node -e "x  &&  y"')
  assert.equal(reportSetup('npm install -g demo@1.0.0 && demo').local, false)
  for (const command of [
    'npm ci', 'npm install is-number', 'cd ../private && npm i && npm test',
    'npm ci --ignore-scripts && npm start', 'npm install -g demo@latest && demo',
    'npm install -g cli@1.0.0; && cli', 'cd "$HOME" && npm ci && node app.js',
    'npm install &&', 'npm install || npm test', 'echo yes && npm ci && node index.js',
  ]) assert.equal(reportSetup(command), undefined, command)
})

test('reuse the exact CLI and workspace install while editing application code', async () => {
  const command = 'cd demo && npm i -g cli@2.0.0 && npm ci && cli serve'
  const files = new Map([
    ['demo/package.json', '{}'], ['demo/packages/a/package.json', '{}'],
    ['demo/package-lock.json', '{}'], ['other/package.json', '{}'],
  ])
  const signature = await digest(JSON.stringify(['/demo', [
    ['/demo/package-lock.json', '{}'], ['/demo/package.json', '{}'], ['/demo/packages/a/package.json', '{}'],
  ]]))
  const cli = { dir: null, id: 'tool' }
  const local = { dir: '/demo', id: 'package tree', signature }
  const images = [local, { dir: '/other', id: 'unrelated' }, cli]
  const check = (cmd = command) => installedSetup(reportSetup(cmd), files, images)
  const saved = await check()
  assert.deepEqual(saved.installations, [cli, local])
  files.set('other/package.json', 'changed elsewhere')
  files.set('demo/index.js', 'edited')
  assert.deepEqual(await check(command.replace('serve', 'test')), saved)
  assert.notEqual((await check(command.replace('2.0.0', '3.0.0'))).prepared, saved.prepared)
  for (const name of ['demo/package-lock.json', 'demo/packages/a/package.json', 'demo/.npmrc']) {
    files.set(name, 'changed')
    assert.equal(await check(), undefined)
    if (name.endsWith('.npmrc')) files.delete(name)
    else files.set(name, '{}')
  }
  images.pop()
  assert.equal(await check(), undefined)
})
