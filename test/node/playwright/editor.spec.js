import { expect, run, editorTest as test } from './registry.js'

test('create, move, restore and delete project files', async ({ page }) => {
  const button = name => page.getByRole('button', { name, exact: true })
  const file = name => page.locator('button[data-path="' + name + '"]')
  const dialog = page.getByRole('dialog')
  const path = page.getByLabel('File name')
  const editor = page.getByLabel('Source code')
  await page.getByRole('button', { name: /New file/ }).click()
  await path.fill('../outside.js')
  await path.press('Enter')
  await expect(page.locator('#file-error')).toContainText('inside the project')
  await path.fill('index.js')
  await path.press('Enter')
  await expect(page.locator('#file-error')).toContainText('already in use')
  await path.fill('src/my file.js')
  await path.press('Enter')
  await expect(editor).toBeFocused()
  await editor.fill("console.log('saved')")
  await button('File actions').click()
  await button('Rename').click()
  await path.fill('lib/main.js')
  await path.press('Enter')
  await expect(file('src/my file.js')).toHaveCount(0)
  await expect(file('lib/main.js')).toHaveAttribute('aria-pressed', 'true')
  await expect(await run(page, 'node lib/main.js')).toHaveText('saved')
  await editor.fill("console.log('restored')")
  await expect(page.locator('#save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await run(page, 'code .')
  await expect(editor).toHaveValue("console.log('restored')")
  await button('File actions').click()
  await button('Delete').click()
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(file('lib/main.js')).toBeVisible()
  await button('File actions').click()
  await button('Delete').click()
  await dialog.getByRole('button', { name: 'Delete' }).click()
  await expect(file('lib/main.js')).toHaveCount(0)
  await expect(await run(page, 'ls')).not.toContainText('main.js')
  await page.reload()
  await run(page, 'code .')
  await expect(file('index.js')).toBeVisible()
  await expect(file('lib/main.js')).toHaveCount(0)
})

test('restore shell writes and empty projects without node_modules', async ({ page }) => {
  await run(page, 'mkdir -p nested/node_modules/pkg && echo skip > nested/node_modules/pkg/data.txt && echo keep > nested/data.txt')
  await page.reload()
  await run(page, 'code .')
  await expect(await run(page, 'cat nested/data.txt')).toHaveText('keep')
  await expect(await run(page, 'ls nested')).toHaveText('data.txt')
  await run(page, 'rm -r nested src index.js package.json')
  await expect(page.locator('#filename')).toHaveText('No file selected')
  await page.reload()
  await run(page, 'code .')
  await expect(page.locator('#status')).toHaveAttribute('data-state', 'ready')
  await expect(page.locator('#filename')).toHaveText('No file selected')
  await expect(page.getByRole('button', { name: /New file/ })).toBeEnabled()
})

test('a shell write is saved before the terminal reports Ready', async ({ page }) => {
  // Hold a real read transaction so the write cannot finish before we check.
  const release = await page.evaluateHandle(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('node-playground')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      const files = db.transaction('files').objectStore('files')
      let held = true
      function read() {
        if (held) files.get('index.js').onsuccess = read
      }
      read()
      resolve(() => { held = false; db.close() })
    }
  }))
  const status = page.locator('#status')
  try {
    const terminal = page.getByLabel('Terminal', { exact: true })
    await terminal.fill('echo saved > index.js && echo personal > ~/.setting')
    await terminal.press('Enter')
    await expect(page.locator('#save-status')).toHaveText('Saving…')
    expect(await status.getAttribute('data-state')).toBe('busy')
  } finally {
    await release.evaluate(resume => resume())
  }
  await expect(status).toHaveAttribute('data-state', 'ready')
  await page.reload()
  await expect(await run(page, 'cat index.js')).toHaveText('saved')
  await expect(await run(page, 'cat ~/.setting')).toHaveText('personal')
})

test('Ctrl+C interrupts a loop and Stop server releases its port', async ({ page }) => {
  const editor = page.getByLabel('Source code')
  await editor.fill('while (true) {}')
  const terminal = page.getByLabel('Terminal', { exact: true })
  await terminal.fill('node index.js')
  await terminal.press('Enter')
  await page.waitForSelector('iframe[hidden][srcdoc]', { state: 'attached' })
  await page.getByLabel('Terminal', { exact: true }).press('Control+c')
  await expect(page.getByRole('log')).toContainText('^C')
  await expect(await run(page, 'pwd')).toHaveText('/workspace')
  await editor.fill("require('http').createServer((req,res)=>res.end('live')).listen(4123)")
  await run(page, 'node index.js')
  await expect(page.frameLocator('iframe[title=Preview]').locator('body')).toHaveText('live')
  await page.getByRole('button', { name: /Stop server/ }).click()
  await expect(page.locator('#origins a')).toHaveCount(0)
  await expect(page.locator('.preview-panel')).toBeHidden()
  await expect(await run(page, 'node index.js')).toContainText('listening on 4123')
  await page.getByLabel('Terminal', { exact: true }).press('Control+c')
  await expect(page.locator('#origins a')).toHaveCount(0)
})

test('npm runs in the opaque sandbox and Stop cancels its download and command chain', async ({ page }) => {
  const gate = Promise.withResolvers()
  await page.route('https://registry.npmjs.org/stalled', async route => { await gate.promise; await route.abort() })
  const request = page.waitForRequest('https://registry.npmjs.org/stalled')
  const input = page.getByLabel('Terminal', { exact: true })
  await input.fill('npm install stalled && echo unwanted > result.txt')
  await input.press('Enter')
  await request
  try {
    const sandbox = page.workers().find(worker => worker.url().startsWith('data:'))
    expect(await sandbox.evaluate(() => {
      let storage
      try { indexedDB.open('project') } catch (error) { storage = error.name }
      return [self.origin, process.argv[1], storage]
    })).toEqual(['null', '/opt/bin/npm', 'SecurityError'])
    await page.click('#stop')
    await expect(page.getByRole('log')).toContainText('^C')
    await expect(await run(page, 'ls')).not.toContainText('result.txt')
  } finally { gate.resolve() }
})

test('background server writes appear in the explorer and survive reload', async ({ page }) => {
  await page.getByLabel('Source code').fill(`
    require('http').createServer((req, res) => {
      if (req.url === '/write') require('fs').writeFileSync('out/data.txt', 'from server')
      res.end('ok')
    }).listen(4327)
  `)
  await run(page, 'node index.js')
  await page.evaluate(async () => (await fetch(document.querySelector('#origins a').href + 'write')).text())
  await page.getByRole('button', { name: 'out/data.txt' }).click()
  await expect(page.getByLabel('Source code')).toHaveValue('from server')
  await expect(page.locator('#save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await run(page, 'code .')
  await expect(await run(page, 'cat out/data.txt')).toHaveText('from server')
})

test('a background process can persist a home file without editing the project', async ({ page }) => {
  await page.getByLabel('Source code').fill(`
    require('http').createServer((req, res) => {
      if (req.url === '/write') require('fs').writeFileSync(process.env.HOME + '/.settings', 'from server')
      res.end('ok')
    }).listen(4327)
  `)
  await run(page, 'node index.js')
  await page.click('#point-add')
  await expect(page.locator('#point-add')).toBeEnabled()
  const checkpoint = await page.locator('#point-menu').innerText()
  await page.evaluate(async () => (await fetch(document.querySelector('#origins a').href + 'write')).text())
  // No terminal command or checkpoint action should be needed to trigger a save.
  await expect.poll(() => page.evaluate(() => new Promise(resolve => {
    const request = indexedDB.open('node-playground')
    request.onsuccess = () => {
      const db = request.result
      const row = db.transaction('home').objectStore('home').get(['local', '.settings'])
      row.onsuccess = () => { resolve(Boolean(row.result)); db.close() }
    }
  }))).toBe(true)
  await expect(page.locator('#point-menu')).toHaveText(checkpoint)
  await page.reload()
  await expect(await run(page, 'cat ~/.settings')).toHaveText('from server')
})

test('the editor still runs when browser storage is unavailable', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }))
  await page.reload()
  await run(page, 'code .')
  await expect(page.locator('#save-status')).toContainText('Storage unavailable')
  await expect(await run(page, 'node index.js')).toHaveText('Hello from Node!')
})

test('CAP example reuses persisted edits and the installed global CLI after reload', async ({ page }) => {
  const example = page.getByLabel('Example', { exact: true })
  const start = page.locator('#run-example')
  const editor = page.getByLabel('Source code')
  await page.click('[popovertarget=project-menu]')
  await page.click('#examples summary')
  await example.selectOption('cap')
  await start.click()
  await expect(start).toBeEnabled({ timeout: 15000 })
  const value = await editor.inputValue() + '\n// kept'
  await editor.fill(value)
  await expect(page.locator('#save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await run(page, 'code .')
  await expect(editor).toHaveValue(value)
  await page.click('[popovertarget=project-menu]')
  await page.click('#examples summary')
  await example.selectOption('cap')
  await start.click()
  await expect(page.getByRole('log')).toContainText('HTTP preview is available', { timeout: 15000 })
  await expect(editor).toHaveValue(value)
  await expect(page.getByRole('log')).not.toContainText('cds init')
})

test('quick open preserves the file contents and works with a collapsed sidebar', async ({ page }) => {
  const editor = page.getByLabel('Source code')
  const original = await editor.inputValue()
  await page.getByRole('button', { name: 'package.json', exact: true }).click()
  await editor.press('Control+b')
  await expect(page.locator('nav')).toBeHidden()
  await editor.press('Control+p')
  const search = page.getByLabel('Find file', { exact: true })
  await search.fill('index')
  await search.press('Enter')
  await expect(editor).toBeFocused()
  await expect(editor).toHaveValue(original)
  await page.locator('.editor-heading #collapse').click()
  await expect(page.locator('nav')).toBeVisible()
})

test('folders persist, accept moves and reject cycles', async ({ page }) => {
  const folder = path => page.locator('summary[data-path="' + path + '"]')
  const file = path => page.locator('button[data-path="' + path + '"]')
  await folder('src').click({ button: 'right' })
  await page.getByRole('button', { name: 'New folder' }).click()
  const field = page.getByLabel('Folder name')
  await field.fill('lib/models')
  await field.press('Enter')
  await expect(folder('src/lib/models')).toBeVisible()
  await expect(page.locator('#save-status')).toHaveText('Saved in this browser')
  await page.reload()
  await run(page, 'code .')
  await file('index.js').dragTo(folder('src/lib/models'))
  await expect(file('src/lib/models/index.js')).toBeVisible()
  await folder('src/lib').dragTo(folder('src/lib/models'))
  await expect(page.locator('#file-error')).toContainText('inside itself')
  await folder('src/lib').press('F2')
  await field.fill('data')
  await field.press('Enter')
  await expect(file('src/data/models/index.js')).toHaveAttribute('aria-pressed', 'true')
  await expect(await run(page, 'node src/data/models/index.js')).toHaveText('Hello from Node!')
})

test('import a dropped file without replacing an existing file', async ({ page }) => {
  const target = page.locator('summary[data-path="src"]')
  for (const text of ['original', 'replacement']) {
    const dataTransfer = await page.evaluateHandle(content => {
      const transfer = new DataTransfer()
      transfer.items.add(new File([content], 'sample.cds'))
      return transfer
    }, text)
    await target.dispatchEvent('drop', { dataTransfer })
    await dataTransfer.dispose()
    await expect(page.getByLabel('Source code')).toHaveValue('original')
  }
  await expect(page.locator('#file-error')).toContainText('already in use')
  await expect(await run(page, 'cat src/sample.cds')).toHaveText('original')
})

test('CDS stays plain text when edited and collapsing the tree leaves the file open', async ({ page }) => {
  await page.click('#new-file')
  const field = page.getByLabel('File name')
  await field.fill('db/schema/books.cds')
  await field.press('Enter')
  const editor = page.getByLabel('Source code')
  await expect(editor).toBeFocused()
  const source = "@readonly\nentity Books { key ID: UUID; }\n// <img src=x>"
  await editor.fill(source)
  await expect(editor).not.toHaveClass(/highlighted/)
  await expect(page.locator('.syntax pre')).toBeEmpty()
  await expect(page.locator('[data-path="db/schema/books.cds"] .file-icon')).toHaveText('CDS')
  await page.click('#collapse-all')
  await expect(page.locator('#files details[open]')).toHaveCount(0)
  await expect(editor).toHaveValue(source)
  await page.getByRole('button', { name: 'index.js', exact: true }).click()
  await expect(page.locator('.syntax pre')).toContainText('Hello from Node!')
})

test('swiping a mobile explorer row reveals actions without opening the file', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('#collapse').click()
  const file = page.locator('button[data-path="index.js"]')
  const actions = page.locator('.swipe-actions')
  const client = await page.context().newCDPSession(page)
  async function swipe(from, to, dy = 0) {
    await file.hover()
    const { y, height } = await file.boundingBox()
    const touch = (type, x, offset = 0) => client.send('Input.dispatchTouchEvent', {
      type, touchPoints: x == null ? [] : [{ x, y: y + height / 2 + offset }],
    })
    await touch('touchStart', from)
    for (let i = 1; i <= 8; i++) await touch('touchMove', from + (to - from) * i / 8, dy * i / 8)
    await touch('touchEnd')
  }
  await swipe(250, 40)
  await expect(actions).toBeVisible()
  await swipe(60, 220)
  await expect(actions).toBeHidden()
  await swipe(250, 40)
  await actions.getByText('Rename').click()
  await expect(page.getByLabel('File name')).toHaveValue('index.js')
  await page.getByLabel('File name').press('Escape')
  await swipe(250, 40)
  await actions.getByText('Delete').click()
  await expect(page.locator('#file-dialog')).toContainText('index.js')
  await page.locator('#file-dialog').getByText('Cancel').click()
  await page.addStyleTag({ content: '#files { max-height: 146px }' })
  await swipe(200, 190, -80)
  await expect.poll(() => page.locator('#files').evaluate(el => el.scrollTop)).toBeGreaterThan(0)
  await expect(actions).toBeHidden()
  await file.click()
  await expect(page.locator('nav')).toBeHidden()
})
