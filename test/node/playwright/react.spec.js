import { expect, run, editorTest as test } from './registry.js'

test('add React to bookshop', async ({ page }) => {
  test.setTimeout(90000)
  await page.locator('[popovertarget=examples]').click()
  await page.getByLabel('Example', { exact: true }).selectOption('cap')
  await page.locator('#run-example').click()
  const preview = page.frameLocator('iframe[title="Preview"]')
  await expect(preview.locator('#webapps')).toBeVisible({ timeout: 60000 })
  await expect(await run(page, 'cds add react --into catalog')).toContainText('Successfully added')
  await expect(await run(page, 'npm install')).toContainText('added')
  await run(page, 'npm run dev -w catalog')
  await expect(preview.getByRole('heading', { name: 'Books' })).toBeVisible()
  await expect(preview.getByText('Wuthering Heights')).toBeVisible()
})
