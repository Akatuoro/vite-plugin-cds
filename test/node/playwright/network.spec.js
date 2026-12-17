import { expect, run as command, editorTest as test } from './registry.js'

const run = async (page, input) => (await command(page, input)).innerText()

async function node(page, source) {
  await page.getByLabel('Source code').fill(source)
  return run(page, 'node index.js')
}

test('Node and Express share virtual localhost with a client process and the preview', async ({ page }) => {
  const frame = page.locator('iframe[title="Preview"]')
  const body = frame.contentFrame().locator('body')
  const plain = `
    import http from 'node:http'
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('Node ' + req.url)
    })
    server.listen(3000, () => console.log('ready', server.address().port))
  `
  expect(await node(page, plain)).toContain('ready 3000')
  await expect(body).toHaveText('Node /')
  const first = await frame.getAttribute('src')
  expect(await node(page, `
    const express = require('express')
    const app = express()
    app.get('/', (req, res) => res.send('Express home'))
    app.get('/data', (req, res) => res.json({ value: 42 }))
    app.post('/echo', express.text(), (req, res) => res.status(201).send(req.body))
    app.listen(4000)
  `)).toContain('listening on 4000')
  await expect(body).toHaveText('Express home')
  expect(await node(page, `
    Promise.all([
      fetch('http://localhost:3000/books?q=1').then(r => r.text()),
      fetch('http://127.0.0.1:4000/data').then(r => r.json())
    ]).then(([message, data]) => console.log(message, data.value))
  `)).toBe('Node /books?q=1 42')
  expect(await node(page, `
    fetch('http://localhost:4000/echo', { method: 'POST', body: 'hello' })
      .then(async r => console.log(r.status, await r.text()))
  `)).toBe('201 hello')
  expect(await run(page, 'preview 3000')).toContain('Previewing port 3000')
  await expect(page.locator('#origins a[aria-current]')).toHaveAttribute('href', first)
  await expect(body).toHaveText('Node /')
  expect(await node(page, plain)).toContain('EADDRINUSE')
  const ports = await run(page, 'ports')
  const pid = ports.match(/(\d+)\s+3000\s/)[1]
  expect(await run(page, 'kill ' + pid)).toContain('Stopped process')
  expect(await node(page, "fetch('http://localhost:3000').catch(e => console.log(e.code))")).toBe('ECONNREFUSED')
  expect(await node(page, plain)).toContain('ready 3000')
  await expect(body).toHaveText('Node /')
  await expect(frame).toHaveAttribute('src', first)
  expect(await page.evaluate(async url => (await fetch(url)).status, first)).toBe(200)
  await run(page, 'preview 4000')
  await expect(body).toHaveText('Express home')
})

test('one process can release an ephemeral port and keep another server alive', async ({ page }) => {
  const result = await node(page, `
    const http = require('http')
    const a = http.createServer((req, res) => {
      if (req.url !== '/close') return res.end('open')
      res.end('closing')
      a.close()
    })
    a.listen(0, () => console.log('allocated', a.address().port))
    const b = http.createServer((req, res) => {
      res.end('still here')
      if (req.url === '/stop') b.close()
    })
    b.listen(3001)
  `)
  const port = result.match(/allocated (\d+)/)[1]
  expect(Number(port)).toBeGreaterThan(0)
  await expect(page.locator('#origins a')).toHaveCount(2)
  const client = url => node(page, `fetch('http://localhost:${url}').then(r => r.text()).then(console.log).catch(e => console.log(e.code))`)
  expect(await client(port + '/close')).toBe('closing')
  await expect(page.locator('#origins a')).toHaveCount(1)
  expect(await client(port)).toBe('ECONNREFUSED')
  expect(await client('3001/stop')).toBe('still here')
  expect(await client(3001)).toBe('ECONNREFUSED')
  expect(await run(page, 'ports')).not.toContain('index.js')
  expect(await node(page, "fetch('https://example.org').catch(e => console.log(e.message))")).toContain('loopback')
})

test('a running server can compile a new module on its first request', async ({ page }) => {
  expect(await node(page, `
    import http from 'node:http'
    import fs from 'node:fs'
    http.createServer(async (req, res) => {
      fs.writeFileSync('handler.mjs', 'export default "loaded after startup"')
      const handler = await import('./handler.mjs')
      res.end(handler.default)
    }).listen(3002)
  `)).toContain('listening on 3002')
  await expect(page.frameLocator('iframe[title="Preview"]').locator('body')).toHaveText('loaded after startup')
})

test('the isolated HTTP preview executes the server’s own JavaScript', async ({ page }) => {
  expect(await node(page, `
    const http = require('http')
    http.createServer((req, res) => {
      if (req.url === '/app.js') {
        res.setHeader('content-type','text/javascript')
        return res.end('document.body.textContent += " external " + self.origin')
      }
      res.setHeader('content-type', 'text/html')
      res.end('<body><script>document.body.textContent="inline"</script><script src="/app.js"></script></body>')
    }).listen(3003)
  `)).toContain('listening on 3003')
  const link = page.locator('#origins a')
  const origin = new URL(await link.getAttribute('href')).origin
  expect(origin).toMatch(/^http:\/\/3003\.playground\.localhost:/)
  const frame = page.frameLocator('iframe[title="Preview"]')
  await expect(frame.locator('body')).toHaveText('inline external ' + origin)
  expect(await frame.locator('body').evaluate(() => {
    try { return parent.document.title } catch (error) { return error.name }
  })).toBe('SecurityError')
  const opened = page.waitForEvent('popup')
  await link.click()
  const tab = await opened
  await expect(tab.locator('body')).toHaveText('inline external ' + origin)
  expect(await tab.evaluate(() => window.opener)).toBeNull()
  await run(page, 'kill 1')
  await expect(link).toHaveCount(0)
  const ended = tab.waitForResponse(response => response.url() === origin + '/' && response.fromServiceWorker())
  await tab.reload()
  expect((await ended).status()).toBe(410)
})

test('Node programs can query SQLite without a toolkit or project dependency', async ({ page }) => {
  expect(await node(page, `
    import { DatabaseSync } from 'node:sqlite'
    const db = new DatabaseSync(':memory:')
    db.exec('CREATE TABLE numbers(n INTEGER); INSERT INTO numbers VALUES (20),(22)')
    const statement = db.prepare('SELECT sum(n) FROM numbers')
    statement.setReturnArrays(true)
    console.log(statement.get()[0])
    db.close()
  `)).toBe('42')
})

test('preview loads cross-origin scripts and supports redirects, XHR and binary fetch', async ({ page }) => {
  await node(page, `
    require('http').createServer((req, res) => {
      res.setHeader('content-type', 'text/javascript')
      res.end('window.externalValue = 42')
    }).listen(3005)
  `)
  const script = await page.locator('#origins a').getAttribute('href')
  await node(page, `
    const app = require('express')()
    app.get('/', (req, res) => res.redirect(308, '/start'))
    app.get('/start', (req, res) => res.send('<script src="${script}asset.js"></script><script type="module" src="/main.js"></script>'))
    app.get('/main.js', (req, res) => res.set('content-type', 'text/javascript').send('document.body.textContent = window.externalValue'))
    app.patch('/bytes', (req, res) => res.status(201).send(req.body))
    app.delete('/item', (req, res) => res.sendStatus(204))
    app.listen(3006)
  `)
  const body = page.frameLocator('iframe[title="Preview"]').locator('body')
  await expect(body).toHaveText('42')
  // An HTTP relay would fail these requests with the network disconnected.
  await page.context().setOffline(true)
  expect(await body.evaluate(async () => {
    const response = await fetch('/bytes', { method: 'PATCH', body: new Uint8Array([0, 128, 255]) })
    const xhr = new XMLHttpRequest()
    const deleted = new Promise(resolve => { xhr.onload = () => resolve(xhr.status) })
    xhr.open('DELETE', '/item')
    xhr.send()
    return [location.pathname, response.status, ...new Uint8Array(await response.arrayBuffer()), await deleted]
  })).toEqual(['/start', 201, 0, 128, 255, 204])
})

test('two editors reserve independent origins for the same virtual port', async ({ page, context }) => {
  const other = await context.newPage()
  const listen = (editor, name, port = 4312) => node(editor, `
    require('http').createServer((req, res) => res.end('${name}')).listen(${port})
  `)
  await other.goto('/')
  await expect(other.locator('#status')).toHaveAttribute('data-state', 'ready')
  await command(other, 'code .')
  await listen(page, 'first')
  await listen(other, 'second')
  const first = page.locator('#origins a')
  const second = other.locator('#origins a').first()
  const base = new URL(page.url())
  base.hostname = '4312.playground.localhost'
  await expect(first).toHaveAttribute('href', base.href)
  const fallback = await second.getAttribute('href')
  expect(new URL(fallback).hostname).toMatch(/^4312-[0-9a-f]{32}\.playground\.localhost$/)
  const tab = await context.newPage()
  const read = async url => {
    const response = tab.waitForResponse(res => res.url() === url && res.fromServiceWorker())
    await tab.goto(url)
    return response
  }
  await expect(page.frameLocator('iframe[title="Preview"]').locator('body')).toHaveText('first')
  await expect(other.frameLocator('iframe[title="Preview"]').locator('body')).toHaveText('second')
  await run(page, 'kill 1')
  await expect(first).toHaveCount(0)
  expect((await read(base.href)).status()).toBe(410)
  await listen(other, 'another', 4313)
  await expect(second).toHaveAttribute('href', fallback)
  await listen(page, 'replacement')
  await expect(first).toHaveAttribute('href', base.href)
  expect(await (await read(base.href)).text()).toBe('replacement')
  expect(await (await read(fallback)).text()).toBe('second')
})

test('running servers share files with the shell and other processes', async ({ page }) => {
  await run(page, 'mkdir work && echo -n first > work/value')
  await node(page, `
    const fs = require('fs')
    require('http').createServer((req, res) => {
      const file = 'work/value'
      if (!fs.existsSync(file)) return res.end('missing')
      const data = fs.readFileSync(file, 'utf8')
      res.end(data + ':' + fs.statSync(file).size)
    }).listen(4321)
  `)
  const read = () => page.evaluate(async () => (await fetch(document.querySelector('#origins a').href + 'read')).text())
  expect(await read()).toBe('first:5')
  await run(page, 'echo -n second > work/value')
  expect(await read()).toBe('second:6')
  await run(page, 'rm work/value')
  expect(await read()).toBe('missing')
  await run(page, 'cd work')
  await run(page, `echo "require('http').createServer((req,res)=>{require('fs').writeFileSync('value','new');res.end('ok')}).listen(4322)" > write.js && node write.js`)
  await expect(page.frameLocator('iframe[title="Preview"]').locator('body')).toHaveText('ok')
  expect(await run(page, 'cat value')).toBe('new')
  expect(await read()).toBe('new:3')
})

test('sandbox filesystem preserves large binary files, descriptors and errors', async ({ page }) => {
  expect(await node(page, `
    const fs = require('fs')
    const bytes = new Uint8Array(600001).fill(255)
    bytes[262144] = 128
    fs.writeFileSync('large', bytes)
    fs.readFileSync('large')[0] = 0
    const fd = fs.openSync('large', 'r')
    const result = new Uint8Array(3)
    fs.readSync(fd, result, 0, 1, 0)
    fs.readSync(fd, result, 1, 1, 262144)
    fs.readSync(fd, result, 2, 1, 600000)
    fs.closeSync(fd)
    console.log(result.join(','))
    try { fs.readFileSync('absent') } catch (e) { console.log(e.code, e.path) }
  `)).toBe('255,128,255\nENOENT /home/absent')
})

test('mounts keep scratch files private and share project writes', async ({ page }) => {
  expect(await node(page, `
    const fs = require('fs')
    fs.writeFileSync('/tmp/data', 'local')
    fs.symlinkSync('/tmp/data', 'link')
    fs.cpSync('link', 'shared', { dereference: true })
    console.log(fs.readFileSync('../tmp/data'), fs.readFileSync('shared'))
    for (const change of [
      () => fs.renameSync('shared', '/tmp/shared'),
      () => fs.writeFileSync('/bin/node', 'changed'),
      () => fs.rmSync('/home', { recursive: true })
    ]) try { change() } catch (e) { console.log(e.code) }
  `)).toBe('local local\nEXDEV\nEROFS\nEBUSY')
  expect(await node(page, `
    const fs = require('fs')
    console.log(fs.existsSync('/tmp/data'), fs.existsSync('link'), fs.readFileSync('shared'))
  `)).toBe('false false local')
})
