import { expect, editorTest as test } from './registry.js'

async function startBookshop(page) {
  test.setTimeout(90000)
  await page.click('[popovertarget=project-menu]')
  await page.click('#examples summary')
  await page.getByLabel('Example', { exact: true }).selectOption('cap')
  await page.locator('#run-example').click()
  const preview = page.frameLocator('iframe[title="Preview"]')
  await expect(preview.locator('#webapps')).toBeVisible({ timeout: 60000 })
  return preview
}

test('edit and activate an admin book draft with UI5 multipart batches', async ({ page }) => {
  const preview = await startBookshop(page)
  // Send the same pairs of operations as UI5 without loading the external CDN.
  async function batch(...parts) {
    const body = parts.flatMap(([method, path, data]) => [
      '--batch_1', 'Content-Type: application/http', 'Content-Transfer-Encoding: binary', '',
      method + ' ' + path + ' HTTP/1.1', 'Content-Type: application/json',
      ...(method === 'PATCH' ? ['Prefer: return=minimal'] : []),
      '', data ? JSON.stringify(data) : '',
    ]).concat('--batch_1--', '').join('\r\n')
    return preview.locator('body').evaluate(async (_, body) => {
      const response = await fetch('/odata/v4/admin/$batch', {
        method: 'POST', body,
        headers: { Authorization: 'Basic ' + btoa('alice:'), 'Content-Type': 'multipart/mixed; boundary=batch_1' },
      })
      if (!response.ok) throw Error('Batch failed with HTTP ' + response.status)
      return response.text()
    }, body)
  }

  const active = 'Books(ID=201,IsActiveEntity=true)'
  const draft = 'Books(ID=201,IsActiveEntity=false)'
  expect(await batch(['POST', active + '/AdminService.draftEdit', { PreserveChanges: true }])).toContain('201 Created')
  const update = await batch(['PATCH', draft, { title: 'Edited title' }], ['GET', draft + '?$select=DraftMessages'])
  expect(update).toMatch(/204 No Content.*preference-applied: return=minimal.*200 OK/is)
  const save = await batch(
    ['POST', draft + '/AdminService.draftPrepare', { SideEffectsQualifier: '' }],
    ['POST', draft + '/AdminService.draftActivate', {}],
  )
  expect(save.match(/HTTP\/1\.1 2\d\d/g)).toHaveLength(2)
  const book = await preview.locator('body').evaluate(async (_, key) => {
    const response = await fetch('/odata/v4/admin/' + key, { headers: { Authorization: 'Basic ' + btoa('alice:') } })
    return response.json()
  }, active)
  expect(book).toMatchObject({ title: 'Edited title', HasDraftEntity: false })
  await page.click('#toggle-tools')
  await page.click('[data-tool=network]')
  const batches = page.locator('#network-list button').filter({ hasText: '$batch' })
  await expect(batches).toHaveCount(3)
  await batches.first().click()
  await expect(page.locator('#network-headers')).toContainText('authorization: [redacted]')
  await expect(page.locator('#network-response')).toContainText('200 OK')
  await expectSavedTitle(page, 'Edited title')
})

async function expectSavedTitle(page, title) {
  await page.click('[data-tool=database]')
  await page.locator('#db-sql').fill('SELECT title FROM sap_capire_bookshop_Books WHERE ID = 201')
  await page.click('#db-run')
  await expect(page.locator('#db-data')).toContainText(title)
}

// Also exercise the actual Fiori Elements client when the public CDN is available.
if (process.env.PLAYGROUND_LIVE_UI5) test('edit and save a book in the live UI5 admin app', async ({ page }) => {
  const preview = await startBookshop(page)
  const pending = page.context().waitForEvent('page', { timeout: 10000 })
  await preview.getByRole('link', { name: 'admin-books/webapp' }).press('Enter')
  const app = await pending
  const batches = []
  app.on('response', response => {
    if (new URL(response.url()).pathname === '/odata/v4/admin/$batch') batches.push(response.status())
  })
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Username').fill('alice', { timeout: 30000 })
  await dialog.getByRole('button', { name: 'Sign in' }).click()
  await app.getByText('Wuthering Heights', { exact: true }).first().click({ timeout: 30000 })
  const edit = app.getByRole('button', { name: 'Edit', exact: true }).first()
  await edit.click()
  const title = app.getByRole('textbox', { name: /Title/ }).first()
  await expect(title).toHaveValue('Wuthering Heights', { timeout: 10000 })
  await title.fill('Edited through UI5')
  await title.press('Tab')
  await app.getByRole('button', { name: 'Save', exact: true }).first().click()
  await expect(edit).toBeVisible({ timeout: 15000 })
  await page.click('#toggle-tools')
  await expectSavedTitle(page, 'Edited through UI5')
  expect(new Set(batches)).toEqual(new Set([200]))
})
