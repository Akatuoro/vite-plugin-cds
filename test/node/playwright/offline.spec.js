import { chromium, test as base, expect } from '@playwright/test'
import { configureRegistry, run } from './registry.js'
import { rm } from 'node:fs/promises'
import { readHash } from '../snapshots.js'

async function source(baseURL, plugins = []) {
  let server
  if (!process.env.PLAYGROUND_URL) {
    const { preview, createServer } = await import('vite')
    const options = { host: 'localhost', port: 0 }
    server = process.env.PLAYGROUND_BUILD === '1'
      ? await preview({ preview: options, plugins })
      : await (await createServer({ server: { ...options, hmr: false }, plugins })).listen()
    baseURL = server.resolvedUrls.local[0]
  }
  return { baseURL, server }
}

// A profile change always closes the previous Chromium process. Bundle
// recipients have no registry routes. A source link needs one online setup.
const test = base.extend({
  playground: async ({ baseURL, channel, launchOptions }, use, testInfo) => {
    const site = await source(baseURL)
    const profiles = new Set()
    const registry = []
    let browser, editor

    async function disconnect() {
      // Network emulation can leave service workers connected to loopback.
      await site.server?.close()
      site.server = undefined
    }

    async function open(name, offline = false, link) {
      await browser?.close()
      if (offline) await disconnect()
      const path = testInfo.outputPath(name)
      profiles.add(path)
      browser = await chromium.launchPersistentContext(path, { ...launchOptions, channel, offline })
      if (!offline && (name === 'sender' || link)) await configureRegistry(browser)
      else browser.on('request', request => {
        const url = new URL(request.url())
        if (url.hostname === 'registry.npmjs.org' || url.pathname.startsWith('/__fetch/registry/')) registry.push(url.href)
      })
      const page = browser.pages()[0]
      const response = await page.goto(link ?? editor ?? site.baseURL)
      editor ??= new URL('/', page.url()).href
      if (offline) expect(response.fromServiceWorker()).toBe(true)
      await expect(page.locator('#status')).toHaveAttribute('data-state', 'ready', { timeout: 20000 })
      return page
    }

    try {
      await use({ open, disconnect })
      expect(registry).toEqual([])
    } finally {
      await browser?.close()
      await disconnect()
      for (const dir of profiles) await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  },
})

test.describe.configure({ timeout: 240000 })

test('updating the cached editor finishes before a saved home is available offline', async ({ baseURL, page }) => {
  test.skip(Boolean(process.env.PLAYGROUND_URL), 'Needs a local server that can change the worker script')
  // Start with an older active worker at the same URL. Its cache does not
  // include the editor which knows how to read the new session database.
  let previous = true
  function servePrevious(server) {
    server.middlewares.use((request, response, next) => {
      if (!previous || request.url !== '/offline-worker.js') return next()
      response.setHeader('Content-Type', 'text/javascript')
      response.end('self.addEventListener("install", event => event.waitUntil(self.skipWaiting()))')
    })
  }
  const site = await source(baseURL, [{
    name: 'previous-editor', enforce: 'pre', configureServer: servePrevious, configurePreviewServer: servePrevious,
  }])
  try {
    await page.goto(site.baseURL)
    const saved = () => expect(page.locator('#offline-state')).toHaveText('Runtime saved offline', { timeout: 30000 })
    await saved()
    expect(await page.evaluate(async () => Boolean(await caches.match('/index.html')))).toBe(false)
    await run(page, 'echo fetch-retries=7 > ~/.npmrc')
    const session = page.url()
    previous = false
    // The first online visit to the new release might be a shared link.
    await page.goto(new URL('/?npm=is-number', session).href)
    await saved()
    await page.context().setOffline(true)
    expect((await page.goto(session)).fromServiceWorker()).toBe(true)
    await expect(await run(page, 'cat ~/.npmrc')).toHaveText('fetch-retries=7')
  } finally { await site.server.close() }
})

async function bookshop(page) {
  await run(page, 'echo fetch-retries=7 > ~/.npmrc')
  await expect(await run(page, 'npm install -g @sap/cds-dk@10.2.1', 70000)).toContainText('added')
  await expect(await run(page, 'cds init bookshop')).toContainText('Successfully initialized')
  await run(page, 'cd bookshop')
  await expect(await run(page, 'cds add nodejs,tiny-sample')).toContainText('Successfully added')
  await page.click('#point-add')
  await expect(await run(page, 'cds add react --into catalog')).toContainText('Successfully added')
  await expect(await run(page, 'npm i', 100000)).toContainText('added')
  await expect(page.locator('#offline-state')).toHaveText('Available offline', { timeout: 15000 })
  await run(page, 'code .')
  await page.getByRole('button', { name: 'bookshop/app/catalog/src/App.jsx' }).click()
  await page.click('#point-add')
  await page.click('#point-menu')
  await page.locator('#point-list .current button[title^="Rename"]').click()
  await page.getByLabel('Rename checkpoint').fill('Bookshop React')
  await page.getByLabel('Rename checkpoint').press('Enter')
  await expect(page.locator('#point-menu')).toHaveText('Bookshop React')
  await page.keyboard.press('Escape')
}

async function previousCheckpoint(page) {
  await page.click('#point-back')
  await expect(page.locator('#point-forward')).toBeEnabled()
}

async function selectReact(reopened) {
  await expect(reopened.locator('#point-forward')).toBeEnabled()
  await reopened.click('#point-menu')
  await reopened.locator('#point-list .point-select').filter({ hasText: 'Bookshop React' }).click()
}

async function verifyCatalog(reopened) {
  await expect(reopened.locator('#status')).toHaveAttribute('data-state', 'ready')
  expect(await reopened.evaluate(() => navigator.onLine)).toBe(false)
  expect(await reopened.evaluate(() => fetch('/network-check').then(() => false, () => true))).toBe(true)
  await expect(reopened.locator('#session-menu')).toHaveText('bookshop')
  await expect(reopened.locator('#point-menu')).toHaveText('Bookshop React')
  await expect(reopened.locator('#prompt')).toContainText('/workspace/bookshop/')
  await expect(reopened.locator('#filename')).toHaveText('bookshop/app/catalog/src/App.jsx')
  await expect(reopened.locator('#restore-install')).toBeHidden()
  await expect(reopened.locator('#origins a')).toHaveCount(0)
  await expect(reopened.getByRole('log').locator('.command')).toHaveCount(0)
  const result = await run(reopened, 'cds w', 45000)
  await expect(result).toContainText('Vite preview at /catalog/')
  await expect(result).toContainText('listening on 4004, 35729')
  const app = await openCatalog(reopened)
  await expect(reopened.locator('#point-menu')).toHaveText('Bookshop React')
  return app
}

async function openCatalog(reopened) {
  const preview = reopened.frameLocator('iframe[title="Preview"]')
  await expect(preview.locator('#webapps')).toBeVisible()
  const home = await reopened.locator('iframe[title="Preview"]').getAttribute('src')
  const books = new URL('/odata/v4/catalog/Books', home).href
  const [app, response] = await Promise.all([
    reopened.context().waitForEvent('page', { timeout: 15000 }),
    reopened.context().waitForEvent('response', { predicate: r => r.url() === books, timeout: 15000 }),
    preview.getByRole('link', { name: 'catalog', exact: true }).click(),
  ])
  expect(await app.evaluate(() => navigator.onLine)).toBe(false)
  expect(response.status()).toBe(200)
  expect((await response.json()).value).toHaveLength(5)
  await expect(app.getByText('Wuthering Heights')).toBeVisible({ timeout: 15000 })
  await expect(app.getByRole('row')).toHaveCount(5)
  // Headless shell does not request the favicon on its own. Exercise the
  // public asset stream that a full Chromium tab opens automatically.
  const icon = await app.locator('link[rel=icon]').evaluate(link => fetch(link.href).then(r => r.text()))
  expect(icon).toContain('<svg')
  return app
}

async function transfer(playground, bundle, previous = false) {
  const page = await playground.open('sender')
  await bookshop(page)
  if (previous) await previousCheckpoint(page)
  await page.click('#session-menu')
  await page.getByRole('button', { name: 'Manage session bookshop' }).click()
  await expect(page.locator('#session-details')).toBeVisible()
  await expect(page.locator('#include-installations')).toBeChecked()
  const download = page.waitForEvent('download')
  await page.click('#export-session')
  await (await download).saveAs(bundle)

  const fresh = await playground.open('recipient')
  await expect(fresh.locator('#offline-state')).toHaveText('Runtime saved offline', { timeout: 30000 })
  await expect(fresh.locator('#point-back')).toBeDisabled()
  await expect(fresh.locator('#session-menu')).toHaveText('playground')
  return fresh
}

async function importBookshop(page, bundle) {
  await page.click('#session-menu')
  const chooser = page.waitForEvent('filechooser')
  await page.click('#import-session')
  await (await chooser).setFiles(bundle)
  await expect(page.locator('#session-confirmation')).toContainText('2 npm installations', { timeout: 20000 })
  await Promise.all([page.waitForEvent('load'), page.click('#confirm-import-session')])
  await expect(page.locator('#session-menu')).toHaveText('bookshop')
  await expect(page.locator('#status')).toHaveAttribute('data-state', 'ready', { timeout: 20000 })
}

test('reopen Chromium offline, switch sessions and run cds w from the Bookshop React checkpoint', async ({ playground }) => {
  const page = await playground.open('sender')
  await bookshop(page)
  await previousCheckpoint(page)
  await page.click('#session-menu')
  await Promise.all([page.waitForEvent('load'), page.click('#new-session')])
  await expect(page.locator('#session-menu')).toHaveText('Session 2')

  const reopened = await playground.open('sender', true)
  await expect(reopened.locator('#session-menu')).toHaveText('Session 2')
  await reopened.click('#session-menu')
  await Promise.all([reopened.waitForEvent('load'), reopened.locator('#session-list .point-select').filter({ hasText: 'bookshop' }).click()])
  await selectReact(reopened)
  await verifyCatalog(reopened)
  await expect(await run(reopened, 'cat ~/.npmrc')).toHaveText('fetch-retries=7')
})

test('take a Bookshop bundle to another Chromium profile and import it offline with no prior install', async ({ playground }, testInfo) => {
  const bundle = testInfo.outputPath('bookshop.node-session')
  await transfer(playground, bundle, true)
  const reopened = await playground.open('recipient', true)
  await importBookshop(reopened, bundle)
  await selectReact(reopened)
  await verifyCatalog(reopened)
  await expect(await run(reopened, 'cat ~/.npmrc')).toHaveClass('error')
})

test('import Bookshop React in a fresh Chromium profile, go offline and run cds w directly', async ({ playground }, testInfo) => {
  const bundle = testInfo.outputPath('Bookshop-React.node-session')
  const fresh = await transfer(playground, bundle)
  await importBookshop(fresh, bundle)
  await expect(fresh.locator('#offline-state')).toHaveText('Available offline', { timeout: 15000 })
  await fresh.context().setOffline(true)
  await playground.disconnect()
  await verifyCatalog(fresh)

  // The imported packages must survive a full browser restart as well.
  const reopened = await playground.open('recipient', true)
  const catalog = await verifyCatalog(reopened)
  await expect(await run(reopened, 'cat /home/.cds/services/4004.json')).toContainText('CatalogService')
  await run(reopened, 'code .')
  const editor = reopened.getByLabel('Source code')
  const source = await editor.inputValue()
  await editor.fill(source.replace('<h1>Books', '<h1>Offline books'))
  await expect(catalog.getByRole('heading', { name: 'Offline books' })).toBeVisible()
  await expect(reopened.locator('#point-menu')).toHaveText('Working copy')
  await editor.fill(source)
  await expect(catalog.getByRole('heading', { name: 'Books', exact: true })).toBeVisible()
  await reopened.getByRole('button', { name: 'Stop server', exact: true }).click()
  await expect(reopened.locator('#origins a')).toHaveCount(0)
  await expect(reopened.locator('#point-menu')).toHaveText('Bookshop React')
})

test('share Bookshop as a source link, install once and reproduce after a full offline restart', async ({ playground }) => {
  const page = await playground.open('sender')
  await bookshop(page)
  await run(page, 'echo secret > .env')
  await expect(await run(page, 'cds w')).toContainText('Vite preview at /catalog/')
  await page.click('#toggle-tools')
  await page.click('[data-tool=http]')
  await page.selectOption('#http-port', '4004')
  await page.fill('#http-url', '/odata/v4/catalog/Books')
  await page.click('#http-send')
  await expect(page.locator('#http-response')).toContainText('Wuthering Heights')
  await page.click('#http-report')
  const command = 'cd "./bookshop" && npm install -g @sap/cds-dk@10.2.1 && npm ci && cds w'
  await expect(page.locator('#launch')).toHaveValue(command)
  await expect(page.locator('#install-once')).toBeChecked()
  await expect(page.locator('#report-request')).toHaveValue('GET http://localhost:4004/odata/v4/catalog/Books')
  await page.fill('#report-title', 'Bookshop catalog')
  await page.fill('#expected', 'Wuthering Heights')
  await page.click('#link')
  await expect(page.locator('#result')).toBeVisible()
  const link = await page.inputValue('#result')
  await expect(page.locator('#open-link')).toHaveAttribute('href', link)
  const url = new URL(link)
  expect(url.search).toBe('')
  const project = await readHash(url.hash)
  expect(project.report.installOnce).toBe(true)
  expect(project.files.has('bookshop/package-lock.json')).toBe(true)
  expect(project.files.has('bookshop/.env')).toBe(false)
  expect(project.installations).toBeUndefined()
  expect(link.length).toBeLessThan(32000)
  await page.getByRole('button', { name: 'Shorten link' }).click()
  await expect(page.locator('#launch')).toHaveValue(command.replace('npm ci', 'npm install'))
  await expect(page.locator('#result')).toBeVisible()
  const shorter = await page.inputValue('#result')
  expect(shorter.length).toBeLessThan(link.length / 2)
  expect((await readHash(new URL(shorter).hash)).files.has('bookshop/package-lock.json')).toBe(false)
  await page.click('#toggle-lock')
  await expect(page.locator('#launch')).toHaveValue(command)
  await expect(page.locator('#result')).toHaveValue(link)

  const first = await playground.open('recipient', false, link)
  const check = async page => {
    await page.getByRole('button', { name: 'Reproduce', exact: true }).click()
    await expect(page.locator('#issue-result')).toContainText('Matches expected result · HTTP 200', { timeout: 100000 })
    await expect(page.locator('#issue-result')).toContainText('Wuthering Heights')
    await expect(page.getByRole('button', { name: 'Reproduce', exact: true })).toBeInViewport()
    await expect(page.locator('#issue-setup')).toContainText('Dependencies ready')
  }
  await expect(first.getByLabel('Project command')).toHaveValue(command)
  await expect(first.locator('#issue-setup')).toContainText('Install once')
  await expect(first.getByRole('log')).toBeEmpty()
  await expect(first.locator('#origins a')).toHaveCount(0)
  await expect(first.locator('#point-back')).toBeDisabled()
  await first.click('#point-add')
  await expect(first.locator('#point-menu')).toHaveText('Initial project')
  await check(first)
  await expect(first.locator('#point-back')).toBeDisabled()
  await expect(first.getByRole('log').locator('.command')).toHaveCount(2)
  await expect(first.locator('#offline-state')).toHaveText('Available offline')
  await first.context().setOffline(true)
  await playground.disconnect()
  await check(first)
  await expect(first.getByRole('log').locator('.command')).toHaveCount(3)

  const reopened = await playground.open('recipient', true, link)
  await expect(reopened.locator('#issue-setup')).toContainText('Dependencies ready')
  await expect(reopened.locator('#point-back')).toBeDisabled()
  await expect(reopened.locator('#prompt')).toContainText('/workspace/bookshop/')
  await expect(reopened.getByRole('log')).toBeEmpty()
  await check(reopened)
  await expect(reopened.getByRole('log').locator('.command')).toHaveText('/workspace/bookshop/ $ cds w')
  await openCatalog(reopened)
})
