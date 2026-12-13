import { expect, test } from './registry.js'

test('standalone previews preserve nested paths and queries', async ({ page }) => {
  await page.goto('/')
  const terminal = page.getByLabel('Terminal')
  await expect(terminal).toBeEnabled()
  await page.getByLabel('Source code').fill("require('http').createServer((req,res)=>res.end('server '+req.url)).listen(4361)")
  await terminal.fill('node index.js')
  await terminal.press('Enter')
  await expect(page.frameLocator('iframe[title="Preview"]').locator('body')).toHaveText('server /')
  const opened = page.waitForEvent('popup')
  await page.locator('#origins a').click()
  const tab = await opened
  await expect(tab.locator('body')).toHaveText('server /')
  const url = await page.locator('#origins a').getAttribute('href')
  await tab.goto(url + 'hello/index.html?q=test#ok')
  await expect(tab.locator('body')).toHaveText('server /hello/index.html?q=test')
})
