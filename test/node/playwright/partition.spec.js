import { expect, run, test } from './registry.js'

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
