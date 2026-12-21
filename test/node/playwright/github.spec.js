import { expect, test } from './registry.js'

test('paste a GitHub tree URL and run the pinned folder in a new tab', async ({ context, page }) => {
  const sha = 'a'.repeat(40)
  const root = 'https://api.github.com/repos/example/demo'
  await context.route(root + '/commits/release', route => route.fulfill({ body: sha }))
  const files = {
    'package.json': '{"scripts":{"start":"node src/main.js","watch":"cds watch"}}',
    'src/main.js': "console.log('repo', require('node:fs').readFileSync('a.bin')[0])",
    'a.bin': Buffer.from([255]),
  }
  const tree = [{ path: 'outside.js', type: 'blob' }]
  for (const [name, body] of Object.entries(files)) {
    const path = 'example/' + name
    tree.push({ type: 'blob', path, size: Buffer.byteLength(body) })
    await context.route('https://raw.githubusercontent.com/example/demo/' + sha + '/' + path,
      route => route.fulfill({ body }))
  }
  await context.route(root + '/git/trees/' + sha + '?recursive=1', route => route.fulfill({ json: { tree } }))
  await page.click('[popovertarget=project-menu]')
  await page.getByText('Open from GitHub…').click()
  await page.locator('#github-url').fill('https://github.com/example/demo/tree/release/example')
  const opened = context.waitForEvent('page')
  await page.locator('#github-link').click()
  const copy = await opened
  const scripts = copy.locator('#scripts button')
  await expect(scripts).toHaveText(['npm run start', 'npm run watch'])
  await expect(scripts.last()).toHaveAttribute('data-command', 'npm run watch')
  await expect(copy.getByRole('log')).not.toContainText('repo 255')
  await copy.getByText('npm run start', { exact: true }).click()
  await expect(copy.getByRole('log')).toContainText('repo 255')
})

test('Gist link opens multiple files and accepts a custom command', async ({ page }) => {
  await page.route('https://api.github.com/gists/123abc/abcd', route => route.fulfill({ json: { files: {
    a: { filename: 'hello.js', content: "console.log(require('./word.json') + process.argv[2])", size: 52 },
    b: { filename: 'word.json', content: '"Hello"', size: 7 },
  } } }))
  await page.goto('/?gist=123abc&ref=abcd&command=node%20hello.js%2042')
  await expect(page.getByLabel('Project command')).toHaveValue('node hello.js 42')
  await page.getByText('Run project').click()
  await expect(page.getByRole('log')).toContainText('Hello42')
})
