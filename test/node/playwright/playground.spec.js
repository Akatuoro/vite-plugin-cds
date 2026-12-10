import { expect, test } from '@playwright/test'
import npm from 'npm/package.json' with { type: 'json' }

async function run(page, command) {
  const terminal = page.getByLabel('Terminal')
  await terminal.fill(command)
  await terminal.press('Enter')
  await expect(terminal).toBeEnabled({ timeout: 15000 })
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
  await expect(install).toContainText('added', { timeout: 500 })
  await page.getByRole('button', { name: 'package-lock.json', exact: true }).click()
  const editor = page.getByLabel('Source code')
  const { packages } = JSON.parse(await editor.inputValue())
  expect(Object.keys(packages[''].dependencies).sort()).toEqual(['react', 'react-dom'])
  expect(packages['node_modules/scheduler'].version).toBeTruthy()
  await page.getByRole('button', { name: 'index.jsx', exact: true }).click({ timeout: 1000 })
  await expect(await run(page, 'rolldown index.jsx')).toContainText('Built bundle.js')
  const preview = page.frameLocator('iframe')
  await preview.getByRole('button', { name: 'Count: 0' }).click()
  await expect(preview.getByRole('button')).toHaveText('Count: 1')
  await page.context().setOffline(true)
  await editor.fill((await editor.inputValue()).replace('useState(0)', 'useState(42)'))
  await expect(await run(page, 'rolldown index.jsx')).toContainText('Built bundle.js')
  await expect(preview.getByRole('button')).toHaveText('Count: 42')
})
