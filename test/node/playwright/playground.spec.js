import { expect, run, editorTest as test } from './registry.js'
import npm from 'npm/package.json' with { type: 'json' }

test('run npm, edit the entry point and rebuild the preview in the browser', async ({ page }) => {
  await run(page, 'node index.js')
  await expect(page.getByRole('log')).toContainText('Hello from Node!')
  const preview = page.frameLocator('iframe').locator('body')
  await page.getByLabel('Source code').fill("document.body.textContent = 'Answer ' + (6 * 7)")
  await run(page, 'rolldown index.js')
  await expect(preview).toHaveText('Answer 42')
  await page.getByRole('button', { name: 'bundle.js' }).click()
  await expect(page.getByLabel('Source code')).toHaveValue(/Answer/)

  await expect(await run(page, 'npm run build')).toContainText('Built dist/bundle.js')
  await expect(preview).toHaveText('Answer 42')
  const script = [
    "const fs = require('node:fs')",
    "fs.mkdirSync('results')",
    "fs.writeFileSync('results/copy.txt', fs.readFileSync('message.txt', 'utf8').trim())",
  ].join('; ')
  await expect(await run(page, [
    'mkdir -p scripts',
    'cd scripts',
    `echo "${script}" > read.cjs`,
    "echo 'Hello from the shell' > message.txt",
    'node read.cjs',
    'cat results/copy.txt',
  ].join(' && '))).toHaveText('Hello from the shell')
})

test('warm npm without blocking the terminal, then reuse it offline', async ({ page }) => {
  const bundle = /package-files(?:-[\w-]+\.js)?(?:\?|$)/
  const gate = Promise.withResolvers()
  await page.route(bundle, async route => { await gate.promise; await route.continue() })
  const download = page.waitForRequest(bundle)
  await page.reload()
  await run(page, 'code .')
  try {
    await download
    await expect(await run(page, 'pwd')).toHaveText('/workspace')
  } finally {
    gate.resolve()
  }
  const file = name => page.getByRole('button', { name, exact: true })
  const editor = page.getByLabel('Source code')
  await file('package.json').click()
  await expect(await run(page, 'npm --version')).toHaveText(npm.version)
  await page.context().setOffline(true)
  const { name, version } = JSON.parse(await editor.inputValue())
  await expect(file('package-lock.json')).toBeHidden()

  for (const command of ['npm i', 'npm install']) {
    await expect(await run(page, command)).toContainText('up to date')
    await file('package-lock.json').click()
    const lock = JSON.parse(await editor.inputValue())
    expect(lock).toMatchObject({ name, version, lockfileVersion: 3 })
    expect(lock.packages).toEqual({ '': { name, version } })
  }
})

test('install direct and transitive dependencies and run them in the preview', async ({ page }) => {
  // Pacote retries a corrupted download once. Reject both attempts.
  await page.route('https://registry.npmjs.org/is-number/-/*.tgz', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' }, body: 'corrupted tarball',
  }), { times: 2 })
  await expect(await run(page, 'npm i is-number')).toContainText('EINTEGRITY')
  await expect(page.getByText('package-lock.json', { exact: true })).toBeHidden()
  await expect(await run(page, 'npm i is-number')).toContainText('added 1 package')
  const editor = page.getByLabel('Source code')
  async function read(name) {
    await page.getByRole('button', { name, exact: true }).click()
    return editor.inputValue()
  }
  const manifest = JSON.parse(await read('package.json'))
  const lock = JSON.parse(await read('package-lock.json'))
  const installed = lock.packages['node_modules/is-number']
  expect(installed.integrity).toMatch(/^sha512-/)
  expect(installed.resolved).toContain('https://registry.npmjs.org/is-number/-/')
  expect(manifest.dependencies['is-number']).toBe('^' + installed.version)
  await page.locator('summary[data-path="node_modules"]').click()
  await page.locator('summary[data-path="node_modules/is-number"]').click()
  const pkg = JSON.parse(await read('node_modules/is-number/package.json'))
  expect(pkg).toMatchObject({ name: 'is-number', version: installed.version })
  await read('index.js')
  await editor.fill(`import isNumber from 'is-number'
    document.body.textContent = [isNumber('42'), isNumber('abc')].join(', ')`)
  await run(page, 'rolldown index.js')
  await expect(page.frameLocator('iframe').locator('body')).toHaveText('true, false')

  // The direct dependency and is-odd require different versions of is-number.
  await expect(await run(page, 'npm i is-odd')).toContainText('added 2 packages')
  const nested = 'node_modules/is-odd/node_modules/is-number'
  const { packages } = JSON.parse(await read('package-lock.json'))
  expect(packages['node_modules/is-number'].version).toBe(installed.version)
  expect(packages[nested].version).not.toBe(installed.version)
  await read('index.js')
  await editor.fill(`import isOdd from 'is-odd'
    document.body.textContent = [isOdd(2), isOdd(3)].join(', ')`)
  await run(page, 'rolldown index.js')
  await expect(page.frameLocator('iframe').locator('body')).toHaveText('false, true')
  expect(await read('bundle.js')).toContain(nested + '/index.js')

  // Reload restores the exact tree, including nested versions and npm metadata.
  await page.reload()
  await run(page, 'code .')
  await expect(page.locator('#status')).toHaveAttribute('data-state', 'ready')
  await expect(page.locator('summary[data-path="node_modules"]')).toBeVisible()
  await expect(await run(page, "node -e \"console.log(require('is-odd')(3))\"")).toHaveText('true')
  expect(JSON.parse(await read('package-lock.json')).packages).toEqual(packages)
  // Start with an empty manifest so npm can hoist is-number to the project root.
  await run(page, 'rm -r node_modules && rm package-lock.json && echo "{}" > package.json')
  await expect(await run(page, 'npm i is-odd')).toContainText('added 2 packages')
  const fresh = JSON.parse(await read('package-lock.json'))
  expect(Object.keys(fresh.packages[''].dependencies)).toEqual(['is-odd'])
  expect(fresh.packages['node_modules/is-odd'].dependencies['is-number']).toBeTruthy()
  expect(fresh.packages['node_modules/is-number'].version).toBe(packages[nested].version)
  await read('index.js')
  await editor.fill(`import isOdd from 'is-odd'
    document.body.textContent = isOdd(13)`)
  await run(page, 'rolldown index.js')
  await expect(page.frameLocator('iframe').locator('body')).toHaveText('true')
  await page.context().setOffline(true)
  await expect(await run(page, 'npm i')).toContainText('up to date')
  await page.context().setOffline(false)
  await expect(await run(page, 'npm i is-number')).toContainText('changed 1 package')
  const upgraded = JSON.parse(await read('package-lock.json'))
  expect(upgraded.packages[nested].version).toBe(packages[nested].version)
  expect(upgraded.packages['node_modules/is-number'].version).toBe(installed.version)
  await expect(await run(page, 'npm ls')).toContainText('is-number@' + installed.version)
  await expect(await run(page, 'npm uninstall is-number')).toContainText('removed 1 package')
  const afterUninstall = JSON.parse(await read('package-lock.json'))
  expect(afterUninstall.packages[''].dependencies).toEqual({ 'is-odd': expect.any(String) })
})

test('run global and project package binaries in the browser', async ({ page }) => {
  test.setTimeout(60000)
  const file = name => page.locator(`button[data-path="${name}"]`)
  const editor = page.getByLabel('Source code')
  await file('package.json').click()
  const manifest = JSON.parse(await editor.inputValue())
  manifest.scripts = { ...manifest.scripts, 'check-semver': 'semver --help', shadow: 'npm --version' }
  await editor.fill(JSON.stringify(manifest))

  await expect(await run(page, 'npx --version')).toHaveText(npm.version)
  await expect(await run(page, 'echo "$PATH"')).toHaveText('/usr/local/bin:/bin:/opt/bin')
  await expect(await run(page, 'npm install -g semver@7.7.2')).toContainText('added 1 package')
  await expect(await run(page, 'npm ls -g --depth=0')).toContainText('semver@7.7.2')
  await expect(file('package-lock.json')).toHaveCount(0)
  await expect(file('node_modules/semver/package.json')).toHaveCount(0)
  expect(JSON.parse(await editor.inputValue())).toEqual(manifest)
  await expect(await run(page, 'semver --help')).toContainText('SemVer 7.7.2')
  await expect(await run(page, 'npm run check-semver')).toContainText('SemVer 7.7.2')
  await file('index.js').click()
  await editor.fill(`import { createRequire } from 'node:module'
    import manifest from 'semver/package.json'
    const require = createRequire(import.meta.url)
    console.log(manifest.version, require('semver/package.json') === manifest)`)
  await expect(await run(page, 'node index.js')).toContainText('7.7.2 true')

  await expect(await run(page, 'npx --yes --package=semver@7.7.1 -c "semver --help"')).toContainText('SemVer 7.7.1')
  await expect(file('node_modules/semver/package.json')).toHaveCount(0)
  await expect(await run(page, 'npm install semver@7.7.1')).toContainText('added 1 package')
  await page.context().setOffline(true)
  await expect(await run(page, 'semver --help')).toContainText('SemVer 7.7.2')
  await expect(await run(page, 'npm run check-semver')).toContainText('SemVer 7.7.1')
  await expect(await run(page, 'node index.js')).toContainText('7.7.1 true')
  await expect(await run(page, 'npx --offline semver --help')).toContainText('SemVer 7.7.1')
  await expect(await run(page, 'semver --help')).toContainText('SemVer 7.7.2')
  await expect(await run(page, 'mkdir -p nested/folder && cd nested/folder && npx --offline semver --help'))
    .toContainText('SemVer 7.7.1')

  const failure = await run(page, 'echo before && npx --offline semver invalid && echo unexpected')
  await expect(failure).toHaveClass('error')
  await expect(failure).toContainText('before')
  await expect(failure).not.toContainText('unexpected')
  await expect(await run(page, 'ports')).not.toContainText('semver')

  await expect(await run(page, 'cd /workspace && npm uninstall semver')).toContainText('removed 1 package')
  await expect(await run(page, 'semver --help')).toContainText('SemVer 7.7.2')
  await expect(await run(page, 'npx --offline semver --help')).toContainText('SemVer 7.7.2')
  await editor.fill(`const fs = require('fs')
    fs.mkdirSync('node_modules/.bin', { recursive: true })
    fs.writeFileSync('node_modules/.bin/npm', "console.log('project binary')", { mode: 0o755 })`)
  await run(page, 'node index.js')
  await expect(await run(page, 'npm run shadow')).toContainText('project binary')
  await expect(await run(page, 'npm uninstall -g semver')).toContainText('removed 1 package')
  await expect(await run(page, 'semver --help')).toHaveClass('error')
})

test('tree-shake lodash-es and rebuild offline', async ({ page }) => {
  await expect(await run(page, 'npm i lodash-es')).toContainText('added 1 package')
  const editor = page.getByLabel('Source code')
  async function build(source, result) {
    await page.getByRole('button', { name: 'index.js', exact: true }).click()
    await editor.fill(source)
    const log = await run(page, 'rolldown index.js')
    await expect(log).toContainText('Built bundle.js')
    await expect(page.frameLocator('iframe').locator('body')).toHaveText(result)
    await page.getByRole('button', { name: 'bundle.js', exact: true }).click()
    return editor.inputValue()
  }

  const full = await build(`import * as lodash from 'lodash-es'
    window.lodash = lodash
    document.body.textContent = lodash.camelCase('all exports')`, 'allExports')
  await page.context().setOffline(true)
  const small = await build(`import { camelCase } from 'lodash-es'
    document.body.textContent = camelCase('only one export')`, 'onlyOneExport')
  const unused = 'lodash-es/debounce.js'
  expect(full.includes(unused)).toBe(true)
  expect(small.includes(unused)).toBe(false)
  expect(Buffer.byteLength(small)).toBeLessThan(Buffer.byteLength(full) / 2)
})

test('install React and run an editable JSX counter', async ({ page }) => {
  await page.click('[popovertarget=project-menu]')
  await page.click('#examples summary')
  await page.getByLabel('Example', { exact: true }).selectOption('react')
  await page.getByRole('button', { name: 'Run example' }).click()
  await expect(page.getByRole('log')).toContainText('Built bundle.js', { timeout: 30000 })
  await page.getByRole('button', { name: 'package-lock.json', exact: true }).click()
  const editor = page.getByLabel('Source code')
  const { packages } = JSON.parse(await editor.inputValue())
  expect(Object.keys(packages[''].dependencies).sort()).toEqual(['react', 'react-dom'])
  expect(packages['node_modules/scheduler'].version).toBeTruthy()
  await page.getByRole('button', { name: 'index.jsx', exact: true }).click()
  const preview = page.frameLocator('iframe')
  await expect(preview.getByRole('button')).toHaveText('Count: 0')
  await preview.getByRole('button').click()
  await expect(preview.getByRole('button')).toHaveText('Count: 1')
  await page.context().setOffline(true)
  await editor.fill((await editor.inputValue()).replace('useState(0)', 'useState(42)'))
  await expect(await run(page, 'rolldown index.jsx')).toContainText('Built bundle.js')
  await expect(preview.getByRole('button')).toHaveText('Count: 42')
})

test('serve the real CAP preview and OData endpoints in the browser', async ({ page }) => {
  test.setTimeout(90000)
  await expect(await run(page, 'npm i -g @sap/cds-dk@10.2.1')).toContainText('added')
  await page.route('https://registry.npmjs.org/**', route => route.abort())
  await expect(await run(page, 'cds init bookshop --add nodejs,tiny-sample && cd bookshop')).toContainText('Successfully initialized CAP project')
  const frame = page.locator('iframe[title="Preview"]')
  const startup = await run(page, 'cds serve')
  await expect(startup).toContainText('init from db/data/CatalogService.Books.csv')
  await expect(startup).toContainText('successfully deployed to in-memory database')
  await expect(startup).toContainText('HTTP preview is available')
  const preview = frame.contentFrame()
  await expect(preview.getByText('Catalog Service', { exact: true })).toBeVisible()
  await preview.getByText('Catalog Service', { exact: true }).click()
  const metadataLink = preview.getByRole('link', { name: /\$metadata/ })
  const booksLink = preview.getByRole('link', { name: /Books/ }).first()
  await expect(metadataLink).toBeVisible()
  await expect(booksLink).toBeVisible()

  const url = await frame.getAttribute('src')
  async function fetchCAP(relative, base = url, headers) {
    return page.evaluate(async ({ relative, base, headers }) => {
      const response = await fetch(new URL(relative, base), { headers })
      return {
        status: response.status, type: response.headers.get('content-type')?.split(';')[0],
        version: response.headers.get('odata-version'), etag: response.headers.get('etag'),
        body: await response.text(),
      }
    }, { relative, base, headers })
  }

  const metadataPath = await metadataLink.getAttribute('href')
  const viewer = new URL(await booksLink.getAttribute('href'), url)
  const booksPath = new URL(viewer.searchParams.get('url')).pathname
  const [metadata, books] = await Promise.all([fetchCAP(metadataPath), fetchCAP(booksPath + '?$top=2')])
  expect(metadata).toMatchObject({ status: 200, type: 'application/xml', version: '4.0' })
  expect(metadata.body).toContain('<EntityType Name="Books">')
  expect(metadata.etag).toBeTruthy()
  expect(await fetchCAP(metadataPath, url, { 'If-None-Match': metadata.etag }))
    .toMatchObject({ status: 304, body: '' })
  expect(books).toMatchObject({ status: 200, type: expect.stringContaining('application/json'), version: '4.0' })
  expect(JSON.parse(books.body)).toMatchObject({
    '@odata.context': expect.stringContaining('$metadata#Books'),
    value: [{ ID: 1, title: 'Wuthering Heights' }, { ID: 2, title: 'Jane Eyre' }],
  })
  for (const [direction, titles] of [
    ['desc', ['The Raven', 'Eleonora']],
    ['asc', ['Eleonora', 'The Raven']],
  ]) {
    const filtered = await fetchCAP(`${booksPath}?$filter=author eq 'Edgar Allan Poe'&$orderby=title ${direction}`)
    expect(filtered.status, filtered.body).toBe(200)
    expect(JSON.parse(filtered.body).value.map(({ title }) => title)).toEqual(titles)
  }
  await expect(preview.locator('link[rel="stylesheet"]')).toHaveAttribute('href', /\.cap\/index\.css/)
  expect(await fetchCAP('.cap/index.css')).toMatchObject({ status: 200, type: 'text/css' })
  const tableOpened = page.context().waitForEvent('page', { timeout: 5000 })
  await booksLink.press('Enter', { timeout: 5000 })
  const table = await tableOpened
  await expect(table.locator('body')).toContainText('Wuthering Heights')
  await table.close()
  await page.getByRole('button', { name: 'Server home' }).click()
  await expect(preview.getByText('Catalog Service', { exact: true })).toBeVisible()

  const editor = page.getByLabel('Source code')
  await expect(page.getByRole('button', { name: 'package-lock.json', exact: true })).toHaveCount(0)
  await expect(page.locator('button[data-path="node_modules/@sap/cds-dk/package.json"]')).toHaveCount(0)
  await page.context().setOffline(true)
  const version = JSON.parse(await (await run(page, 'cd /workspace && cds --version --json && cd bookshop')).innerText())
  expect(version).toMatchObject({
    '@sap/cds-dk (global)': { version: '10.2.1' },
    npm: { version: npm.version },
  })
  await expect(await run(page, 'cds help compile')).toContainText('Compiles the given models')
  await expect(await run(page, 'cds compile ./srv/cat-service.cds --to edmx')).toContainText('<EntityType Name="Books">')
  await page.getByRole('button', { name: 'bookshop/db/data/CatalogService.Books.csv' }).click()
  await editor.fill('ID,title,author\n6,Emma,Jane Austen\n')
  await expect(await run(page, 'cds serve')).toContainText('HTTP preview is available')
  const updatedURL = await frame.getAttribute('src')
  expect(updatedURL).toBe(url)
  const updated = await fetchCAP(booksPath, updatedURL)
  expect(updated.status).toBe(200)
  expect(JSON.parse(updated.body).value).toEqual([{ ID: 6, title: 'Emma', author: 'Jane Austen' }])
  await expect(preview.getByText('Catalog Service', { exact: true })).toBeVisible()
  await page.context().setOffline(false)
  await expect(frame).toHaveAttribute('src', url)
  await expect(preview.getByText('Catalog Service', { exact: true })).toBeVisible()
})

test('offer three examples and run the D3 chart', async ({ page }) => {
  test.setTimeout(60000)
  const picker = page.getByLabel('Example', { exact: true })
  const runExample = page.getByRole('button', { name: 'Run example' })
  const preview = page.frameLocator('iframe[title="Preview"]')

  await expect(picker.locator('option')).toHaveText(['D3 chart', 'React counter', 'CAP bookshop'])
  await expect(page.locator('#project-files button')).toHaveCount(3)
  await page.click('[popovertarget=project-menu]')
  await page.click('#examples summary')
  await picker.selectOption('chart')
  await runExample.click()
  await preview.getByRole('button', { name: 'Fri, 95 visits' }).press('Enter')
  await expect(preview.getByText('Fri · 95 visits')).toBeVisible()
})

test('serve a generated Node.js project with locally installed CAP plugins', async ({ page }) => {
  test.setTimeout(90000)
  await run(page, 'npm install -g @sap/cds-dk@10.2.1')
  await run(page, 'mkdir bookshop && cd bookshop')
  await expect(await run(page, 'cds init --add tiny-sample,nodejs')).toContainText('Successfully initialized CAP project')
  await expect(await run(page, 'npm i')).toContainText('added')
  const startup = await run(page, 'cds serve')
  await expect(startup).toContainText('HTTP preview is available')
  await expect(startup).toContainText('init from db/data/CatalogService.Books.csv')
  const preview = page.frameLocator('iframe[title="Preview"]')
  await preview.getByText('Catalog Service', { exact: true }).click()
  const books = await preview.getByRole('link', { name: /Books/ }).first().getAttribute('href')
  const base = await page.locator('iframe[title="Preview"]').getAttribute('src')
  const endpoint = new URL(books, base).searchParams.get('url')
  expect(endpoint).toBe(new URL('odata/v4/catalog/Books', base).href)
  const result = await page.evaluate(async url => (await fetch(url)).json(), endpoint + '?$top=1')
  expect(result.value).toMatchObject([{ ID: 1, title: 'Wuthering Heights' }])
})

test('Node shares virtual modules across static and computed imports', async ({ page }) => {
  await run(page, 'mkdir -p lib')
  await run(page, `echo 'export const answer = await Promise.resolve(42); export default import.meta.url' > lib/value.mjs`)
  await run(page, `echo 'export { default, answer } from "./value.mjs"' > lib/index.mjs`)
  await run(page, `echo 'module.exports = { label: "common" }' > lib/legacy.cjs`)
  await page.getByLabel('Source code').fill(`
    import path from 'node:path'
    import url, { answer } from './lib/index.mjs'
    import legacy, { label } from './lib/legacy.cjs'
    const name = path.join('lib', 'value.mjs')
    const value = await import('./' + name)
    console.log(url, answer, legacy.label === label, value === await import(new URL(name, import.meta.url)))
  `)
  await expect(await run(page, 'node index.js')).toContainText('file:///workspace/lib/value.mjs 42 true true')
  await run(page, `echo 'const file = "./value.mjs"; import(file).then(m => console.log("import(file)", m.answer))' > lib/start.cjs`)
  await expect(await run(page, 'node lib/start.cjs')).toContainText('import(file) 42')
})

test('late plugins reuse live bindings and previously unused exports', async ({ page }) => {
  await run(page, `echo 'export let count = 0; export function increment() { count++ }' > state.mjs`)
  await page.getByLabel('Source code').fill(`
    import { count } from './state.mjs'
    import fs from 'node:fs'
    fs.writeFileSync('plugin.mjs', 'import * as state from "./state.mjs"; state.increment(); export { state }')
    const name = './plugin.mjs'
    const [a, b] = await Promise.all([import(name), import('./plugin.mjs')])
    console.log(count, a === b, a.state === await import("./state.mjs"))
  `)
  for (let i = 0; i < 2; i++) {
    await expect(await run(page, 'node index.js')).toContainText('1 true true')
  }
})

test('ESM preserves static cycles and namespace identity across imports', async ({ page }) => {
  await run(page, `echo 'import { read } from "./b.mjs"; export const value = 42; export { read }' > a.mjs`)
  await run(page, `echo 'import { value } from "./a.mjs"; export function read() { return value }' > b.mjs`)
  await page.getByLabel('Source code').fill(`
    import * as a from './a.mjs'
    console.log(a.read(), a === await import('./a.mjs'))
  `)
  await expect(await run(page, 'node index.js')).toContainText('42 true')
})

test('runtime resolves conditional exports, file URLs and missing modules', async ({ page }) => {
  await run(page, 'mkdir -p node_modules/dual')
  await run(page, `echo '{"type":"module","exports":{"import":"./esm.js","require":"./legacy.cjs"}}' > node_modules/dual/package.json`)
  await run(page, `echo 'export default "esm"' > node_modules/dual/esm.js`)
  await run(page, `echo 'module.exports = {}' > node_modules/dual/legacy.cjs`)
  await page.getByLabel('Source code').fill(`
    import { createRequire } from 'node:module'
    import fs from 'node:fs'
    const req = createRequire(import.meta.url)
    const url = import.meta.resolve('dual')
    const mod = await import('dual')
    const missing = await import('./missing.mjs').catch(error => error.code)
    const legacy = req('dual')
    fs.writeFileSync('node_modules/dual/package.json', '{"exports":"./legacy.cjs"}')
    console.log((await import('dual')).default === legacy, mod.default, mod === await import(url), mod !== await import(url + '?other'),
      req('dual') === (await import('./node_modules/dual/legacy.cjs')).default, missing)
  `)
  await expect(await run(page, 'node index.js')).toContainText('true esm true true true ERR_MODULE_NOT_FOUND')
})

test('two static cycles keep separate live state when a plugin loads later', async ({ page }) => {
  await run(page, `echo 'import { read } from "./b.mjs"; export let count = 0; export function inc() { count++ } export { read }' > a.mjs`)
  await run(page, `echo 'export { read } from "./c.mjs"' > b.mjs`)
  await run(page, `echo 'import { count } from "./a.mjs"; export function read() { return count }' > c.mjs`)
  await run(page, `echo 'import { read } from "./a.mjs"; import { scale } from "./e.mjs"; export const factor = 3; export function result() { return scale(read()) }' > d.mjs`)
  await run(page, `echo 'import { factor } from "./d.mjs"; export function scale(x) { return x * factor }' > e.mjs`)
  await run(page, `echo 'import { inc } from "./a.mjs"; inc(); export { result } from "./d.mjs"' > plugin.mjs`)
  await page.getByLabel('Source code').fill(`
    import { result } from './d.mjs'
    const before = result()
    const plugin = await import('./plugin.mjs')
    console.log(before, result(), plugin.result === result)
  `)
  await expect(await run(page, 'node index.js')).toContainText('0 3 true')
})

test('initialize a project and recover from command and registry errors', async ({ page }) => {
  await expect(await run(page, 'missing-command')).toContainText('command not found')
  await page.route('https://registry.npmjs.org/missing-playground-package', route => route.fulfill({
    status: 404, headers: { 'Access-Control-Allow-Origin': '*' }, json: { error: 'Not found' },
  }))
  await expect(await run(page, 'npm i missing-playground-package')).toContainText('404')
  await run(page, 'mkdir example && cd example && npm init -y')
  const manifest = await run(page, 'cat package.json')
  expect(JSON.parse(await manifest.innerText())).toMatchObject({ name: 'example', version: '1.0.0' })
})

test('generate the full CAP sample and restart it offline without losing edits', async ({ page }) => {
  test.setTimeout(90000)
  await page.click('[popovertarget=project-menu]')
  await page.click('#examples summary')
  await page.getByLabel('Example', { exact: true }).selectOption('cap')
  const start = page.locator('#run-example')
  await start.click()
  await expect(start).toBeEnabled({ timeout: 60000 })
  const log = page.getByRole('log')
  await expect(log).toContainText('cds init --add nodejs,sample && cds serve')
  await expect(log).toContainText('HTTP preview is available')
  await expect(page.getByRole('button', { name: 'bookshop/srv/cat-service.cds' })).toHaveAttribute('aria-pressed', 'true')
  const editor = page.getByLabel('Source code')
  const updated = await editor.inputValue() + '\n// edited'
  await editor.fill(updated)
  await page.context().setOffline(true)
  await page.click('[popovertarget=project-menu]')
  await page.click('#examples summary')
  await start.click()
  await expect(start).toBeEnabled({ timeout: 30000 })
  await expect(log.locator('div').last()).toContainText('HTTP preview is available')
  await expect(editor).toHaveValue(updated)
  await page.context().setOffline(false)
  const base = await page.locator('iframe[title="Preview"]').getAttribute('src')
  const books = new URL('odata/v4/catalog/Books?$top=1', base).href
  const data = await page.evaluate(async url => (await fetch(url)).json(), books)
  expect(data.value[0].title).toBeTruthy()

  const frame = page.frameLocator('iframe[title="Preview"]')
  const authors = new URL('odata/v4/admin/Authors', base).href
  expect(await page.evaluate(async url => (await fetch(url)).status, authors)).toBe(401)
  await expect(frame.locator('#webapps a')).toHaveCount(5)
  await expect(frame.getByRole('link', { name: 'browse/webapp' })).toBeVisible()
  await frame.getByText('Admin Service', { exact: true }).click()
  await frame.locator('body').evaluate((_, url) => { location.href = url }, authors)
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Username').fill('alice', { timeout: 5000 })
  await dialog.getByRole('button', { name: 'Sign in' }).click()
  await expect(frame.locator('body')).toContainText('Bront')
  await page.getByRole('button', { name: 'Sign out' }).click()
  expect(await page.evaluate(async url => (await fetch(url)).status, authors)).toBe(401)
  const opened = page.context().waitForEvent('page', { timeout: 5000 })
  const script = page.context().waitForEvent('request', request => request.url() === 'https://ui5.sap.com/resources/sap-ui-core.js')
  await frame.getByRole('link', { name: 'browse/webapp' }).press('Enter')
  const app = await opened
  await expect(app.locator('script#sap-ui-bootstrap')).toHaveAttribute('src', 'https://ui5.sap.com/resources/sap-ui-core.js')
  expect((await script).resourceType()).toBe('script')
  if (process.env.PLAYGROUND_LIVE_UI5) {
    await expect(app.getByText('Wuthering Heights', { exact: true }).first()).toBeVisible({ timeout: 30000 })
    await expect(app.getByText('Jane Eyre', { exact: true }).first()).toBeVisible()
  }
})

test('data URL workers keep an opaque origin and preserve shared module identity', async ({ page }) => {
  await run(page, `echo 'export const value = { text: "✓" }' > shared.mjs`)
  await run(page, `echo 'export { value } from "./shared.mjs"' > other.mjs`)
  await page.getByLabel('Source code').fill(`
    import { value } from './shared.mjs'
    import { value as other } from './other.mjs'
    import { DatabaseSync } from 'node:sqlite'
    const db = new DatabaseSync(':memory:')
    const row = db.prepare("select 'ok' as answer").get()
    console.log(self.origin, self.location.protocol, value.text, value === other,
      value === (await import('./shared.mjs')).value, row.answer)
  `)
  await expect(await run(page, 'node index.js')).toContainText('null data: ✓ true true ok')
})

test('project code runs in an opaque worker without editor storage or direct HTTP', async ({ page }) => {
  await page.getByLabel('Source code').fill(`
    console.log(self.origin)
    try { indexedDB.open('project') } catch (error) { console.log(error.name) }
    const xhr = new XMLHttpRequest()
    xhr.open('GET', ${JSON.stringify(page.url())}, false)
    try { xhr.send() } catch (error) { console.log(error.name) }
  `)
  await expect(await run(page, 'node index.js')).toHaveText('null SecurityError NetworkError')
})

test('npm and npx load their shipped sources and bundled dependencies unchanged', async ({ page }) => {
  const { readFileSync } = await import('node:fs')
  const { createHash } = await import('node:crypto')
  const root = new URL('.', import.meta.resolve('npm/package.json'))
  const files = ['bin/npm-cli.js', 'bin/npx-cli.js', 'lib/npm.js', 'lib/utils/display.js',
    'node_modules/pacote/lib/index.js', 'node_modules/make-fetch-happen/lib/index.js']
  const digest = createHash('sha256')
  for (const file of files) digest.update(readFileSync(new URL(file, root)))
  await page.getByLabel('Source code').fill(`
    const fs = require('node:fs')
    const digest = require('node:crypto').createHash('sha256')
    for (const file of ${JSON.stringify(files)}) digest.update(fs.readFileSync('/opt/node_modules/npm/' + file))
    console.log(digest.digest('hex'))
  `)
  await expect(await run(page, 'node index.js')).toHaveText(digest.digest('hex'))
})
