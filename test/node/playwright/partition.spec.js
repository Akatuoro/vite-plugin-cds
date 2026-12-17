import { expect, run, editorTest as test } from './registry.js'

test('standalone previews preserve nested paths and queries', async ({ page }) => {
  await page.getByLabel('Source code').fill("require('http').createServer((req,res)=>res.end('server '+req.url)).listen(4361)")
  await run(page, 'node index.js')
  await expect(page.frameLocator('iframe[title="Preview"]').locator('body')).toHaveText('server /')
  const opened = page.waitForEvent('popup')
  await page.locator('#origins a').click()
  const tab = await opened
  await expect(tab.locator('body')).toHaveText('server /')
  const url = await page.locator('#origins a').getAttribute('href')
  await tab.goto(url + 'hello/index.html?q=test#ok')
  await expect(tab.locator('body')).toHaveText('server /hello/index.html?q=test')
})

test('a partitioned preview opens under the editor and keeps the app URL', async ({ page, context }) => {
  // Visit before registration to exercise the static fallback Safari sees.
  const url = new URL('/books?q=test#ok', page.url())
  url.hostname = '4362.' + url.hostname
  const tab = await context.newPage()
  await tab.addInitScript(() => Object.defineProperty(navigator, 'vendor', { value: 'Apple Computer, Inc.' }))
  await tab.goto(url.href)
  await expect(tab).toHaveURL(new URL('/__preview-tab.html#' + url.href, page.url()).href)
  await expect(tab.frameLocator('iframe').locator('body')).toHaveText('Preview session ended')

  await page.getByLabel('Source code').fill("require('http').createServer((req,res)=>res.end('server '+req.url)).listen(4362)")
  await run(page, 'node index.js')
  await tab.reload()
  const frame = tab.frameLocator('iframe')
  await expect(frame.locator('body')).toHaveText('server /books?q=test')
  expect(await frame.locator('body').evaluate(() => location.href)).toBe(url.href)
})
