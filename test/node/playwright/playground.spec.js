import { expect, test } from './registry.js'
import npm from 'npm/package.json' with { type: 'json' }

async function run(page, command) {
  const terminal = page.getByLabel('Terminal')
  await terminal.fill(command)
  await terminal.press('Enter')
  await expect(terminal).toBeEnabled({ timeout: 30000 })
  return page.getByRole('log').locator('div').last()
}

test('run npm, edit the entry point and rebuild the preview in the browser', async ({ page }) => {
  await page.goto('/')
  await run(page, 'npm --version')
  await expect(page.getByRole('log')).toContainText(npm.version)
  await run(page, 'rolldown index.js')
  const preview = page.frameLocator('iframe').locator('body')
  await expect(preview).toContainText('Hello, browser!')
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

test('install an empty project and reuse the generated lockfile', async ({ page }) => {
  await page.goto('/')
  const file = name => page.getByRole('button', { name, exact: true })
  const editor = page.getByLabel('Source code')
  await file('package.json').click()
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
  await page.goto('/')
  await page.route('https://registry.npmjs.org/is-number/-/*.tgz', route => route.fulfill({
    headers: { 'Access-Control-Allow-Origin': '*' }, body: 'corrupted tarball',
  }), { times: 1 })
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
  await page.getByText('node_modules/is-number', { exact: true }).click()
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

  // On a fresh install npm can hoist is-number to the project root.
  await page.reload()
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

test('tree-shake lodash-es and rebuild offline', async ({ page }) => {
  await page.goto('/')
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
  await page.goto('/')
  const install = await run(page, 'npm i react react-dom')
  await expect(install).toContainText('added')
  await page.getByRole('button', { name: 'package-lock.json', exact: true }).click()
  const editor = page.getByLabel('Source code')
  const { packages } = JSON.parse(await editor.inputValue())
  expect(Object.keys(packages[''].dependencies).sort()).toEqual(['react', 'react-dom'])
  expect(packages['node_modules/scheduler'].version).toBeTruthy()
  await page.getByRole('button', { name: 'index.jsx', exact: true }).click()
  await expect(await run(page, 'rolldown index.jsx')).toContainText('Built bundle.js')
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
  await page.goto('/')
  expect(await (await run(page, 'cds help')).innerText()).toContain('npm install @sap/cds-dk')
  await page.getByLabel('Example', { exact: true }).selectOption('cap')
  await page.getByRole('button', { name: 'Run example' }).click()
  const log = page.getByRole('log')
  await expect(log).toContainText('Successfully initialized CAP project', { timeout: 30000 })
  await expect(log).toContainText('"CatalogService.Books":')
  await expect(log).toContainText('server listening')
  await expect(log).toContainText('CAP preview is available')
  await expect(page.getByRole('button', { name: 'bookshop/srv/cat-service.cds' })).toHaveAttribute('aria-pressed', 'true')

  const frame = page.locator('iframe[title="Preview"]')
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
        status: response.status, type: response.headers.get('content-type'),
        version: response.headers.get('odata-version'), etag: response.headers.get('etag'),
        body: await response.text(),
      }
    }, { relative, base, headers })
  }

  const metadataPath = await metadataLink.getAttribute('href')
  const booksPath = await booksLink.getAttribute('href')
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
  const stylesheet = await preview.locator('link[rel="stylesheet"]').getAttribute('href', { timeout: 5000 })
  expect(await fetchCAP(stylesheet)).toMatchObject({ status: 200, type: 'text/css' })
  await booksLink.press('Enter', { timeout: 5000 })
  await expect(preview.locator('body')).toContainText('Wuthering Heights')
  await page.getByRole('button', { name: 'CAP home' }).click()
  await expect(preview.getByText('Catalog Service', { exact: true })).toBeVisible()

  const editor = page.getByLabel('Source code')
  await page.getByRole('button', { name: 'package-lock.json', exact: true }).click()
  const { packages } = JSON.parse(await editor.inputValue())
  const installed = packages['node_modules/@sap/cds-dk']
  await page.context().setOffline(true)
  const version = JSON.parse(await (await run(page, 'cds --version --json')).innerText())
  expect(version).toMatchObject({
    '@sap/cds-dk': { version: installed.version },
    npm: { version: npm.version },
  })
  await expect(await run(page, 'cds help compile')).toContainText('Compiles the given models')
  await expect(await run(page, 'cds compile ./srv/cat-service.cds --to edmx')).toContainText('<EntityType Name="Books">')
  await page.getByRole('button', { name: 'bookshop/db/data/CatalogService.Books.csv' }).click()
  await editor.fill('ID,title,author\n6,Emma,Jane Austen\n')
  await expect(await run(page, 'cds serve')).toContainText('CAP preview is available')
  const updatedURL = await frame.getAttribute('src')
  expect(updatedURL).not.toBe(url)
  const updated = await fetchCAP(booksPath, updatedURL)
  expect(updated.status).toBe(200)
  expect(JSON.parse(updated.body).value).toEqual([{ ID: 6, title: 'Emma', author: 'Jane Austen' }])
  expect((await fetchCAP(booksPath)).status).toBe(410)
})

test('run the Confetti and D3 examples from the picker', async ({ page }) => {
  test.setTimeout(60000)
  await page.goto('/')
  const picker = page.getByLabel('Example', { exact: true })
  const runExample = page.getByRole('button', { name: 'Run example' })
  const preview = page.frameLocator('iframe[title="Preview"]')

  await picker.selectOption('confetti')
  await runExample.click()
  await preview.getByRole('button', { name: 'Launch confetti' }).click()

  await picker.selectOption('chart')
  await runExample.click()
  await preview.getByRole('button', { name: 'Fri, 95 visits' }).press('Enter')
  await expect(preview.getByText('Fri · 95 visits')).toBeVisible()
})
