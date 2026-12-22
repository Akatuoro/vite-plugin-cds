import { expect, run, editorTest as test } from './registry.js'

test('add React to bookshop', async ({ page }) => {
  test.setTimeout(160000)
  await page.click('[popovertarget=project-menu]')
  await page.click('#examples summary')
  await page.getByLabel('Example', { exact: true }).selectOption('cap')
  await page.locator('#run-example').click()
  const preview = page.frameLocator('iframe[title="Preview"]')
  await expect(preview.locator('#webapps')).toBeVisible({ timeout: 60000 })
  await expect(await run(page, 'cds add react --into catalog')).toContainText('Successfully added')
  await expect(await run(page, 'npm install', 100000)).toContainText('added')
  await run(page, 'npm run dev -w catalog')
  await expect(preview.getByRole('heading', { name: 'Books' })).toBeVisible()
  await expect(preview.getByText('Wuthering Heights')).toBeVisible()
  await page.getByRole('button', { name: 'bookshop/app/catalog/src/App.jsx' }).click()
  const editor = page.getByLabel('Source code')
  const source = await editor.inputValue()
  await editor.fill(source.replace('<h1>Books', '<h1>Catalog'))
  await expect(preview.getByRole('heading', { name: 'Catalog' })).toBeVisible()

  await page.getByRole('button', { name: 'bookshop/app/catalog/vite.config.js' }).click()
  const config = await editor.inputValue()
  await editor.fill(config + '\nthrow Error("broken config")')
  await expect(page.getByRole('log')).toContainText('broken config')
  await editor.fill(config.replace('plugins: [', `plugins: [{
    name: 'catalog-test',
    transform(code, id) { if (id.endsWith('App.jsx')) return code.replace('Catalog', 'Recovered') }
  },`))
  await expect(preview.getByRole('heading', { name: 'Recovered' })).toBeVisible({ timeout: 10000 })
  await expect(preview.getByText('Wuthering Heights')).toBeVisible()
})
