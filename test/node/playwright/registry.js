import { expect, test as base } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import npm from 'npm/package.json' with { type: 'json' }
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export { expect }

// Run with PLAYGROUND_REGISTRY=record to refresh the archives, then use
// PLAYGROUND_REGISTRY=replay to require them. Use live to bypass the archives.
// By default, the fixture falls back to the registry on cache misses.
const mode = process.env.PLAYGROUND_REGISTRY || 'auto'
const directory = process.env.PLAYGROUND_REGISTRY_DIR
  || fileURLToPath(new URL('../node_modules/.cache/registry/', import.meta.url))
const registry = 'https://registry.npmjs.org/**'

async function useRegistry(route) {
  const request = route.request()
  // Keep dependency reports and CLI update checks local during fixture runs.
  if (request.method() !== 'GET') return route.fallback()
  if (request.url() === 'https://registry.npmjs.org/npm') {
    const { name, version } = npm
    return route.fulfill({
      json: { name, 'dist-tags': { latest: version }, versions: { [version]: { name, version } } },
      headers: { 'Access-Control-Allow-Origin': '*' },
    })
  }
  const key = createHash('sha256')
    .update(request.url()).update('\0').update(request.headers().accept || '')
    .digest('hex')
  const fixture = join(directory, key)
  let response
  if (mode !== 'record') {
    try {
      response = await readFile(fixture)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      if (mode !== 'replay') return route.fallback()
      console.warn('Missing npm fixture', new URL(request.url()).pathname, request.headers().accept, key)
      return route.abort()
    }
  } else {
    const upstream = await route.fetch({ maxRedirects: 0, timeout: 10000 })
    try {
      if (!upstream.ok()) return await route.fulfill({ response: upstream })
      response = Buffer.concat([
        Buffer.from((upstream.headers()['content-type'] || 'application/octet-stream') + '\n'),
        await upstream.body(),
      ])
    } finally {
      await upstream.dispose()
    }
    const temporary = fixture + '.' + randomUUID()
    try {
      await writeFile(temporary, response)
      await rename(temporary, fixture)
    } finally {
      await rm(temporary, { force: true })
    }
  }
  const boundary = response.indexOf(10)
  return route.fulfill({
    contentType: response.toString('utf8', 0, boundary),
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: response.subarray(boundary + 1),
  })
}

export async function run(page, command, timeout = 30000) {
  const status = page.locator('#status')
  await expect(status).toHaveAttribute('data-state', 'ready')
  const terminal = page.getByLabel('Terminal', { exact: true })
  await terminal.fill(command)
  await terminal.press('Enter')
  await expect(status, 'Waiting for ' + command).toHaveAttribute('data-state', 'ready', { timeout })
  return page.getByRole('log').locator('div').last()
}

export async function configureRegistry(context) {
  if (!['auto', 'record', 'replay', 'live'].includes(mode)) {
    throw Error('PLAYGROUND_REGISTRY must be auto, record, replay or live')
  }
  if (mode === 'record') await mkdir(directory, { recursive: true })
  if (mode !== 'live') {
    await context.route(registry, useRegistry)
    await context.route('**/__fetch/registry/-/npm/v1/security/**', route => route.fulfill({ json: {} }))
  }
}

export const registryTest = base.extend({
  context: async ({ context }, use) => {
    await configureRegistry(context)
    await use(context)
  },
})

export const test = registryTest.extend({
  page: async ({ page }, use) => {
    await page.goto('/')
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'ready')
    await use(page)
  },
})

export const editorTest = test.extend({
  page: async ({ page }, use) => {
    await run(page, 'code .')
    await use(page)
  },
})
