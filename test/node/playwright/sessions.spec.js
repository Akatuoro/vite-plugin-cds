import { test, registryTest, expect, run } from './registry.js'

async function open(page) {
  await page.getByRole('button', { name: 'Sessions', exact: true }).click()
  return page.locator('#sessions')
}

async function change(page, name) {
  const menu = await open(page)
  await Promise.all([
    page.waitForEvent('load'),
    menu.getByRole('button', { name, exact: true }).click(),
  ])
  await expect(page.locator('#status')).toHaveAttribute('data-state', 'ready')
}

test('open a fresh session in one click and return to uncheckpointed edits, cwd and history', async ({ page }) => {
  await run(page, 'mkdir demo && cd demo && echo "{}" > package.json')
  await page.click('#point-add')
  await run(page, 'code /workspace')
  const editor = page.getByLabel('Source code')
  await page.locator('button[data-path="index.js"]').click()
  await editor.fill('console.log("kept")')
  await change(page, 'New session')
  await expect(page.locator('#session-menu')).toContainText('Session 2')
  await expect(page.locator('#point-back')).toBeDisabled()
  await expect(await run(page, 'pwd')).toHaveText('/workspace')
  await expect(await run(page, 'node index.js')).toHaveText('Hello from Node!')
  await run(page, 'echo second > second.txt')
  await page.click('#point-add')
  const menu = await open(page)
  await menu.getByRole('button', { name: 'Rename session Session 2' }).click()
  const name = menu.getByLabel('Rename session', { exact: true })
  await name.fill('Second project')
  await name.press('Enter')
  await expect(page.locator('#session-menu')).toHaveText('Second project')
  await page.keyboard.press('Escape')
  await change(page, 'demo')
  await expect(page.locator('#prompt')).toContainText('/workspace/demo/')
  await run(page, 'code /workspace')
  await expect(editor).toHaveValue('console.log("kept")')
  await expect(page.locator('#point-back')).toBeEnabled()
  await page.click('#point-back')
  await expect(editor).toHaveValue("console.log('Hello from Node!')\n")
  await page.click('#point-forward')
  await expect(editor).toHaveValue('console.log("kept")')
  await change(page, 'Second project')
  await page.goto('/')
  await expect(page.locator('#session-menu')).toHaveText('Second project')
  await expect(await run(page, 'cat second.txt')).toHaveText('second')
})

test('the mobile project menu can keep a shared reproduction with its checkpoints', async ({ page }) => {
  await run(page, 'echo local > ~/setting')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/?report')
  await page.click('#example-report')
  await expect(await run(page, 'cat ~/setting')).toHaveClass('error')
  await run(page, 'echo temporary > ~/setting')
  await page.click('#point-add')
  await expect(page.locator('#point-add')).toBeEnabled()
  await page.click('[popovertarget=project-menu]')
  await page.click('#open-sessions')
  await expect(page.locator('#keep-session')).toBeVisible()
  await Promise.all([page.waitForEvent('load'), page.click('#keep-session')])
  await expect(page.locator('#temporary')).toBeHidden()
  await expect(await run(page, 'cat ~/setting')).toHaveText('temporary')
  await expect(page.getByRole('button', { name: 'Reproduce', exact: true })).toBeVisible()
  await page.click('#point-menu')
  await expect(page.locator('#point-list button[aria-current]')).toHaveCount(1)
  await page.keyboard.press('Escape')
  await page.click('[popovertarget=project-menu]')
  await page.click('#open-sessions')
  await expect(page.locator('#session-list .point-row')).toHaveCount(2)
})

test('switching away from a temporary project keeps edits made only in its home', async ({ page }) => {
  await page.goto('/?npm=is-number')
  await run(page, 'echo personal > ~/.setting')
  await change(page, 'playground')
  await expect(await run(page, 'cat ~/.setting')).toHaveClass('error')
  await change(page, 'Session 2')
  await expect(await run(page, 'cat ~/.setting')).toHaveText('personal')
  await page.goto('/?npm=is-number')
  await expect(await run(page, 'cat ~/.setting')).toHaveClass('error')
})

test('a session restores npm packages after reload and keeps them out of other sessions', async ({ page }) => {
  await expect(await run(page, 'npm i is-number')).toContainText('added 1 package')
  const count = () => page.evaluate(() => new Promise(resolve => {
    const request = indexedDB.open('node-playground')
    request.onsuccess = () => {
      const db = request.result
      const images = db.transaction('installations').objectStore('installations').getAll()
      images.onsuccess = () => { resolve(images.result.map(row => [...new Uint8Array(row.bytes).slice(0, 2)])); db.close() }
    }
  }))
  expect(await count()).toEqual([[31, 139]])
  await page.click('#point-add')
  await expect(page.locator('#point-add')).toBeEnabled()
  await change(page, 'New session')
  await expect(await run(page, 'ls')).not.toContainText('node_modules')
  await change(page, 'playground')
  await expect(await run(page, 'node -e "console.log(require(\'is-number\')(42))"')).toHaveText('true')
  await expect(page.locator('#offline-state')).toHaveAttribute('data-state', 'ready')
  const cached = await page.evaluate(async () => {
    const name = (await caches.keys()).find(key => key.startsWith('playground-runtime-'))
    const requests = await (await caches.open(name)).keys()
    return requests.map(request => request.url)
  })
  expect(cached.filter(url => url.endsWith('.wasm'))).toHaveLength(2)
  expect(cached.every(url => {
    const { origin, search, pathname } = new URL(url)
    return origin === new URL(page.url()).origin && !search && /^\/(?:assets\/|__vite-browser\/|playground\/|preview-host\.js|__preview-tab\.html|index\.html)/.test(pathname)
  })).toBe(true)
  await page.context().setOffline(true)
  const reload = await page.reload()
  expect(reload.fromServiceWorker()).toBe(true)
  await expect(await run(page, 'node -e "console.log(require(\'is-number\')(42))"')).toHaveText('true')
  await expect(await run(page, 'npm --version')).toHaveText(/^\d+\.\d+\.\d+$/)
  expect(await count()).toEqual([[31, 139]])
})

registryTest('an existing v2 workspace becomes the first session without losing files or history', async ({ page }) => {
  await page.addInitScript(() => {
    if (window !== top || sessionStorage.getItem('seeded')) return
    sessionStorage.setItem('seeded', 'true')
    const request = indexedDB.open('node-playground', 2)
    request.onupgradeneeded = () => {
      const db = request.result
      const files = db.createObjectStore('files')
      files.put('console.log(123)', 'index.js')
      files.put(null, 'empty/')
      files.put(new Uint8Array([0, 1, 200]), 'data.bin')
      db.createObjectStore('heads')
      const points = db.createObjectStore('points', { keyPath: 'id' })
      points.createIndex('project', 'project')
      points.put({ id: 'existing', project: 'local', name: 'Before upgrade', time: 1 })
      db.createObjectStore('trees').createIndex('objects', 'objects', { multiEntry: true })
      db.createObjectStore('objects')
    }
    request.onsuccess = () => request.result.close()
  })
  await page.goto('/')
  await expect(await run(page, 'node index.js')).toHaveText('123')
  await expect(await run(page, 'ls')).toContainText('empty')
  await expect(await run(page, 'node -e "console.log(require(\'fs\').readFileSync(\'data.bin\')[2])"')).toHaveText('200')
  await page.click('#point-menu')
  await expect(page.locator('#point-list')).toContainText('Before upgrade')
  await page.keyboard.press('Escape')
  await change(page, 'New session')
  await page.click('#point-menu')
  await expect(page.locator('#point-list')).not.toContainText('Before upgrade')
  await page.keyboard.press('Escape')
  await change(page, 'playground')
  await expect(await run(page, 'node index.js')).toHaveText('123')
})

for (const version of [3, 4]) registryTest('adding home storage preserves v' + version + ' files and working directories', async ({ page }) => {
  await page.addInitScript(version => {
    if (window !== top || sessionStorage.getItem('seeded')) return
    sessionStorage.setItem('seeded', 'true')
    const request = indexedDB.open('node-playground', version)
    request.onupgradeneeded = () => {
      const db = request.result
      if (version === 4) db.createObjectStore('reportSetups')
      const cwd = version === 3 ? '/home/demo' : '/workspace/demo'
      db.createObjectStore('sessions', { keyPath: 'id' }).add({ id: 'local', number: 1, state: { cwd } })
      db.createObjectStore('files').put('console.log(123)', ['local', 'demo/index.js'])
      db.createObjectStore('installations').createIndex('saved', 'saved')
      db.createObjectStore('heads')
      db.createObjectStore('points', { keyPath: 'id' }).createIndex('project', 'project')
      db.createObjectStore('trees').createIndex('objects', 'objects', { multiEntry: true })
      db.createObjectStore('objects')
    }
    request.onsuccess = () => request.result.close()
  }, version)
  await page.goto('/')
  await expect(page.locator('#prompt')).toContainText('/workspace/demo/')
  await expect(await run(page, 'node index.js')).toHaveText('123')
  await run(page, 'echo saved > ~/.setting')
  await page.reload()
  await expect(await run(page, 'cat ~/.setting')).toHaveText('saved')
  await expect(page.locator('#point-add')).toBeEnabled()
})

test('reset affects only the open session and preserves its checkpoints', async ({ page }) => {
  await run(page, 'echo important > first.txt && echo first > ~/.setting')
  await change(page, 'New session')
  await run(page, 'echo restorable > second.txt && echo second > ~/.setting')
  await page.click('#point-add')
  await expect(page.locator('#point-add')).toBeEnabled()
  await page.click('[popovertarget=project-menu]')
  await page.click('#reset-playground')
  await Promise.all([page.waitForEvent('load'), page.click('#reset-dialog button[value="reset"]')])
  await expect(page.locator('#status')).toHaveAttribute('data-state', 'ready')
  await expect(await run(page, 'ls')).not.toContainText('second.txt')
  await expect(await run(page, 'cat ~/.setting')).toHaveClass('error')
  await page.click('#point-menu')
  await page.locator('#point-list .point-select').filter({ hasText: 'second.txt' }).click()
  await expect(await run(page, 'cat second.txt')).toHaveText('restorable')
  await change(page, 'playground')
  await expect(await run(page, 'cat ~/.setting')).toHaveText('first')
  await expect(await run(page, 'cat first.txt')).toHaveText('important')
  await expect(await run(page, 'ls')).not.toContainText('second.txt')
})

test('a missing image falls back to restoring from the lockfile without losing the source', async ({ page }) => {
  await run(page, 'npm install is-number')
  await run(page, 'echo kept > note.txt')
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('node-playground')
    request.onsuccess = () => {
      const db = request.result
      const tx = db.transaction('installations', 'readwrite')
      tx.objectStore('installations').clear()
      tx.oncomplete = () => { db.close(); resolve() }
      tx.onabort = () => reject(tx.error)
    }
  }))
  await page.reload()
  const restore = page.locator('#restore-install')
  await expect(restore).toHaveText('Restore dependencies · npm ci')
  await expect(await run(page, 'cat note.txt')).toHaveText('kept')
  await restore.click()
  await expect(restore).toBeHidden({ timeout: 30000 })
  await expect(await run(page, 'node -e "console.log(require(\'is-number\')(42))"')).toHaveText('true')
})

test('global npm tools stay with their session across checkouts, upgrades and removal', async ({ page }) => {
  await page.click('#point-add')
  await expect(await run(page, 'npm install -g semver@7.7.1')).toContainText('added 1 package')
  await expect(page.locator('#point-back')).toBeDisabled()
  await expect(page.locator('#point-menu')).toHaveText('Initial project')
  await run(page, 'echo second > second.txt')
  await page.click('#point-add')
  await expect(await run(page, 'npm install -g semver@7.7.2')).toContainText('changed 1 package')
  await expect(page.locator('#point-menu')).toHaveText('Added second.txt')
  await page.click('#point-back')
  await expect(await run(page, 'ls')).not.toContainText('second.txt')
  await expect(await run(page, 'semver --help')).toContainText('SemVer 7.7.2')
  await expect(page.locator('#point-back')).toBeDisabled()
  await change(page, 'New session')
  await expect(await run(page, 'command -v semver')).toHaveClass('error')
  await change(page, 'playground')
  await expect(await run(page, 'semver --help')).toContainText('SemVer 7.7.2')
  await page.click('#point-forward')
  await expect(await run(page, 'cat second.txt')).toHaveText('second')
  await expect(await run(page, 'semver --help')).toContainText('SemVer 7.7.2')
  await expect(await run(page, 'npm uninstall -g semver')).toContainText('removed 1 package')
  await page.reload()
  await page.click('#point-back')
  await expect(page.locator('#point-menu')).toHaveText('Initial project')
  await expect(await run(page, 'command -v semver')).toHaveClass('error')
})

test('npm and other settings persist independently through reloads and session switches', async ({ page }) => {
  await page.click('#point-add')
  await run(page, 'npm config set fetch-retries=7 --location=user')
  await run(page, 'mkdir -p ~/.config/app && echo original > ~/.config/app/theme')
  await expect(page.locator('#point-back')).toBeDisabled()
  await page.reload()
  await expect(await run(page, 'npm config get fetch-retries')).toHaveText('7')
  await expect(await run(page, 'cat ~/.config/app/theme')).toHaveText('original')
  await change(page, 'New session')
  await expect(await run(page, 'cat ~/.npmrc')).toHaveClass('error')
  await expect(await run(page, 'cat ~/.config/app/theme')).toHaveClass('error')
  await run(page, 'echo fetch-retries=9 > ~/.npmrc')
  await change(page, 'playground')
  await expect(await run(page, 'npm config get fetch-retries')).toHaveText('7')
  await expect(page.locator('#point-back')).toBeDisabled()
  await run(page, 'rm ~/.npmrc && rm -r ~/.config/app')
  await change(page, 'Session 2')
  await expect(await run(page, 'npm config get fetch-retries')).toHaveText('9')
  await change(page, 'playground')
  await expect(await run(page, 'cat ~/.npmrc')).toHaveClass('error')
  await expect(await run(page, 'ls ~/.config/app')).toHaveClass('error')
})

test('switching sessions retries a failed home save before leaving', async ({ page }) => {
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    IDBObjectStore.prototype.put = function (...args) {
      const request = put.apply(this, args)
      if (this.name === 'home') {
        IDBObjectStore.prototype.put = put
        queueMicrotask(() => this.transaction.abort())
      }
      return request
    }
  })
  await run(page, 'echo retry > ~/.setting')
  await expect(page.locator('#save-status')).toContainText('Save failed')
  await change(page, 'New session')
  await change(page, 'playground')
  await expect(await run(page, 'cat ~/.setting')).toHaveText('retry')
})

test('home saves keep unrelated changes from two tabs of the same session', async ({ page }) => {
  const other = await page.context().newPage()
  await other.goto(page.url())
  await expect(other.locator('#status')).toHaveAttribute('data-state', 'ready')
  await run(page, 'echo first > ~/first')
  await run(other, 'echo second > ~/second')
  await other.close()
  await page.reload()
  await expect(await run(page, 'cat ~/first ~/second')).toHaveText('first\nsecond')
})

test('checkout recreates a missing workspace in the editor without touching home', async ({ page }) => {
  await page.click('#point-add')
  await run(page, 'cd ~ && echo kept > notes && rm -rf /workspace')
  await page.click('#point-back')
  await expect(await run(page, 'pwd')).toHaveText('/workspace')
  await expect(page.getByLabel('Source code')).toHaveValue("console.log('Hello from Node!')\n")
  await expect(await run(page, 'cat ~/notes')).toHaveText('kept')
})

test('the shell and Node share a home outside the workspace and its history', async ({ page }) => {
  await expect(await run(page, 'pwd')).toHaveText('/workspace')
  await expect(await run(page, 'echo $HOME ~ ~/notes "~"')).toHaveText('/home /home /home/notes ~')
  await expect(await run(page, 'node -e "console.log(process.cwd(), process.env.PWD, process.env.HOME, require(\'os\').homedir())"'))
    .toHaveText('/workspace /workspace /home /home')
  await expect(await run(page, 'cd src && echo "$PWD" "$HOME" && cd .. && echo $PWD'))
    .toHaveText('/workspace/src /home\n/workspace')
  await page.click('#point-add')
  await run(page, 'echo personal > ~/notes')
  await expect(await run(page, 'node -e "console.log(require(\'fs\').readFileSync(process.env.HOME + \'/notes\', \'utf8\'))"'))
    .toHaveText('personal')
  await expect(page.locator('#point-back')).toBeDisabled()
  await expect(await run(page, 'cd && pwd && echo "$PWD"')).toHaveText('/home\n/home')
  await expect(page.locator('#prompt')).toHaveText('~/ $')
  await expect(await run(page, 'code .')).toHaveClass('error')
  await run(page, 'cd /workspace && echo project > notes')
  await page.click('#point-add')
  await run(page, 'echo private > "$HOME/extra.txt" && echo fetch-retries=7 > ~/.npmrc')
  await page.click('#point-back')
  await expect(await run(page, 'ls')).not.toContainText('notes')
  await expect(await run(page, 'cat ~/notes')).toHaveText('personal')
  await expect(await run(page, 'npm config get fetch-retries')).toHaveText('7')
  await page.click('#point-forward')
  await expect(await run(page, 'cat notes')).toHaveText('project')
  await expect(await run(page, 'cat ~/extra.txt')).toHaveText('private')
  await page.click('[popovertarget=project-menu]')
  await page.click('#snapshots')
  await expect(page.locator('#included').getByLabel('notes', { exact: true })).toHaveCount(1)
  await expect(page.locator('#included')).not.toContainText('extra.txt')
})
