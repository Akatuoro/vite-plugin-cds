import { expect, editorTest as test } from './registry.js'

test('edit and activate an admin book draft with UI5 multipart batches', async ({ page }) => {
  test.setTimeout(90000)
  await page.click('[popovertarget=project-menu]')
  await page.click('#examples summary')
  await page.getByLabel('Example', { exact: true }).selectOption('cap')
  await page.locator('#run-example').click()
  const preview = page.frameLocator('iframe[title="Preview"]')
  await expect(preview.locator('#webapps')).toBeVisible({ timeout: 60000 })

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
})
