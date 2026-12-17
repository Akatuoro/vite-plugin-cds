import { test, expect } from '@playwright/test'
import { run } from './registry.js'

test('opaque workers load the SQLite module on an HTTPS deployment', async ({ context, page }) => {
  test.skip(process.env.PLAYGROUND_BUILD !== '1', 'Uses the production assets in dist')
  // Serve the Docker build under a non-local HTTPS origin without DNS or a certificate.
  const origin = 'https://playground.example.test'
  await context.route(origin + '/**', route => {
    const path = new URL(route.request().url()).pathname
    return route.fulfill({
      path: 'dist' + (path === '/' ? '/index.html' : path),
      headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      },
    })
  })
  await page.goto(origin)
  await run(page, 'code .')
  await page.getByLabel('Source code').fill(`
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(':memory:')
    console.log(self.origin, db.prepare('select 42 as n').get().n)
  `)
  await expect(await run(page, 'node index.js')).toContainText('null 42')
})
