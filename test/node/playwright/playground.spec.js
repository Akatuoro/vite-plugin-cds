import { expect, test } from '@playwright/test'
import npm from 'npm/package.json' with { type: 'json' }

test('run npm, edit the entry point and rebuild the preview in the browser', async ({ page }) => {
  await page.goto('/')
  const terminal = page.getByLabel('Terminal')
  async function run(command) {
    await terminal.fill(command)
    await terminal.press('Enter')
    await expect(terminal).toBeEnabled({ timeout: 15000 })
  }

  await run('npm --version')
  await expect(page.getByRole('log')).toContainText(npm.version)
  await run('rolldown index.js')
  const preview = page.frameLocator('iframe').locator('body')
  await expect(preview).toContainText('Hello, browser!')
  await page.getByLabel('Source code').fill("document.body.textContent = 'Answer ' + (6 * 7)")
  await run('rolldown index.js')
  await expect(preview).toHaveText('Answer 42')
  await page.getByRole('button', { name: 'bundle.js' }).click()
  await expect(page.getByLabel('Source code')).toHaveValue(/Answer/)
})
