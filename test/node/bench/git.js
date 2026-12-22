import { chromium } from '@playwright/test'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { rolldown } from 'rolldown'

const root = process.argv[2]
if (!root) throw Error('Pass the path to a local capire/bookshop checkout')
const files = []
function collect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git') continue
    const path = join(dir, entry.name)
    if (entry.isDirectory()) collect(path)
    else if (entry.isFile()) files.push([relative(root, path), readFileSync(path, 'base64')])
  }
}
collect(root)
const bundle = await rolldown({ platform: 'browser', input: fileURLToPath(new URL('./checkpoints.js', import.meta.url)) })
const { output } = await bundle.generate({ format: 'iife', name: 'bench' })
await bundle.close()
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  // Enable browser crypto and high-resolution timers without a dev server.
  await page.route('http://localhost/', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html>',
    headers: { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' },
  }))
  await page.goto('http://localhost/')
  const gitDir = dirname(createRequire(import.meta.url).resolve('isomorphic-git'))
  await page.addScriptTag({ path: join(gitDir, 'index.umd.min.js') })
  await page.addScriptTag({ content: output[0].code })
  console.log('Chromium', browser.version(), 'isomorphic-git', await page.evaluate(() => git.version()))
  const results = await page.evaluate(entries => bench.run(entries), files)
  console.log(results.project, 'project files,', files.length - results.project, 'dependency files')
  console.table(results.timings)
} finally {
  await browser.close()
}
