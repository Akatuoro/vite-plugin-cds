import { test as base } from '@playwright/test'
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export { expect } from '@playwright/test'

// Run with PLAYGROUND_REGISTRY=record to refresh the archives, then use
// PLAYGROUND_REGISTRY=replay to require them. Use live to bypass the archives.
// By default, the fixture falls back to the registry on cache misses.
const mode = process.env.PLAYGROUND_REGISTRY || 'auto'
const directory = process.env.PLAYGROUND_REGISTRY_DIR
  || fileURLToPath(new URL('../node_modules/.cache/registry/', import.meta.url))
const registry = 'https://registry.npmjs.org/**'

async function useRegistry(route) {
  const request = route.request()
  if (request.method() !== 'GET') return route.fallback()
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
      return mode === 'replay' ? route.abort() : route.fallback()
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

export const test = base.extend({
  context: async ({ context }, use) => {
    if (!['auto', 'record', 'replay', 'live'].includes(mode)) {
      throw Error('PLAYGROUND_REGISTRY must be auto, record, replay or live')
    }
    if (mode === 'record') await mkdir(directory, { recursive: true })
    if (mode !== 'live') await context.route(registry, useRegistry)
    await use(context)
  },
})
