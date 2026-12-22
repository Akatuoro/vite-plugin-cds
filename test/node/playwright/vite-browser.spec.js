import { build } from 'rolldown'
import { fileURLToPath } from 'node:url'
import { expect, test } from '@playwright/test'
import browser from '@rolldown/browser/package.json' with { type: 'json' }
import { run, editorTest } from './registry.js'

async function loadFixture(page) {
  await page.goto('/')
  const { output } = await build({
    input: fileURLToPath(new URL('./fixtures/vite-disk.js', import.meta.url)),
    platform: 'browser', write: false, output: { format: 'es' },
  })
  await page.evaluate(async source => {
    const fixture = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }))
    window.viteFixture = await import(fixture)
    URL.revokeObjectURL(fixture)
  }, output[0].code)
}

test('browser Vite transforms, invalidates and builds with WASM', async ({ page }) => {
  await loadFixture(page)
  const result = await page.evaluate(async () => {
    const { project, startVite } = window.viteFixture
    const { port1, port2 } = new MessageChannel()
    const server = startVite('/workspace', port2)
    const hot = new MessageChannel()
    const update = new Promise(resolve => {
      hot.port1.onmessage = ({ data }) => { if (data.type === 'update') resolve(data.updates) }
    })
    try {
      const file = '/workspace/src/message.ts'
      const fs = project({
        '/workspace/index.html': '<script type="module" src="/src/main.tsx"></script>',
        '/workspace/public/sample.bin': Uint8Array.of(0, 1, 200, 255, 4),
        [file]: 'export const msg: string = "before"',
        '/workspace/src/main.tsx': `
          /** @jsxRuntime classic */
          import { msg } from './message'
          const React = { createElement: (tag, props, text) => text }
          export default function App() { return <div>{msg}</div> }
          if (import.meta.hot) import.meta.hot.accept()
        `,
      }, port1)
      const { engine } = await server.ready
      server.connect(hot.port2)
      const entry = await server.request('/src/main.tsx')
      const asset = await server.request({ url: '/sample.bin', method: 'GET', headers: { range: 'bytes=1-3' } })
      const before = await server.request('/src/message.ts')
      fs.writeFileSync(file, 'export const msg: string = "after"')
      await server.change([file])
      const after = await server.request('/src/message.ts')
      const code = await server.build('/workspace/src/main.tsx')
      const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
      try { return { engine, entry, asset, before, after, updates: await update, rendered: (await import(url)).default() } }
      finally { URL.revokeObjectURL(url) }
    } finally { hot.port1.close(); server.close(); port1.close() }
  })
  expect(result.engine).toBe(browser.version)
  expect(result.entry.body).toContain('/@vite/client')
  expect(result.entry.body).toContain('/src/message.ts')
  expect(result.asset.status).toBe(206)
  expect(result.asset.headers['content-range']).toBe('bytes 1-3/5')
  expect([...result.asset.body]).toEqual([1, 200, 255])
  expect(result.before.body).toContain('"before"')
  expect(result.after.body).toContain('"after"')
  expect(result.updates).toMatchObject([{ type: 'js-update', acceptedPath: '/src/main.tsx' }])
  expect(result.rendered).toBe('after')
})

editorTest('a standalone Vite preview applies TypeScript HMR without reloading', async ({ page }) => {
  editorTest.setTimeout(90000)
  await run(page, "echo 'body { color: red }' > style.css")
  await run(page, `echo '<script type="module" src="/main.ts"></script>' > index.html`)
  await run(page, `echo 'export const msg: string = "before"' > message.ts`)
  await run(page, `echo 'import "./style.css"; import { msg } from "./message"; document.body.textContent = msg; if (import.meta.hot) import.meta.hot.accept()' > main.ts`)
  await run(page, `echo '{"scripts":{"dev":"vite"}}' > package.json`)
  await expect(await run(page, 'npm install vite@8.3.0')).toContainText('added')
  await expect(await run(page, 'npm run dev')).toContainText('Vite preview')
  const body = page.frameLocator('iframe[title="Preview"]').locator('body')
  await expect(body).toHaveText('before')
  await body.evaluate(el => el.dataset.marker = 'kept')
  await run(page, `echo 'export const msg: string = "after"' > message.ts`)
  await expect(body).toHaveText('after')
  await expect(body).toHaveCSS('color', 'rgb(255, 0, 0)')
  await run(page, "echo 'body { color: blue }' > style.css")
  await expect(body).toHaveCSS('color', 'rgb(0, 0, 255)')
  await expect(body).toHaveAttribute('data-marker', 'kept')
})

editorTest('Vite discovers and prebundles installed dependencies in a nested React app', async ({ page }) => {
  editorTest.setTimeout(90000)
  const optimized = new Set()
  page.on('response', response => {
    const path = new URL(response.url()).pathname
    if (response.ok() && response.fromServiceWorker() && path.startsWith('/node_modules/.vite/deps/')) {
      optimized.add(path.split('/').pop())
    }
  })
  await run(page, `echo '{}' > package.json`)
  await expect(await run(page, 'npm install vite@8.3.0 react react-dom')).toContainText('added')
  await run(page, 'mkdir demo && cd demo')
  await run(page, `echo '{"scripts":{"dev":"vite"}}' > package.json`)
  await run(page, `echo '<div id="app"></div><script type="module" src="/main.jsx"></script>' > index.html`)
  await run(page, "echo 'button { color: red }' > style.css")
  await run(page, `echo 'import "./style.css"; import {createRoot} from "react-dom/client"; import {useState} from "react"; function Counter(){const [count,set] = useState(0); return <button onClick={()=>set(count+1)}>{count}</button>} createRoot(document.querySelector("#app")).render(<Counter/>);' > main.jsx`)
  await expect(await run(page, 'npm run dev')).toContainText('Vite preview')
  const button = page.frameLocator('iframe[title="Preview"]').getByRole('button')
  await expect(button).toHaveText('0', { timeout: 10000 })
  await button.click()
  expect([...optimized]).toEqual(expect.arrayContaining(['react.js', 'react-dom_client.js', 'react_jsx-dev-runtime.js']))
  await run(page, `echo "const fs = require('fs'); console.log(fs.existsSync('node_modules/.vite')); fs.writeFileSync('style.css', 'button { color: blue }')" > edit.cjs`)
  await expect(await run(page, 'node edit.cjs')).toContainText('false')
  await expect(button).toHaveCSS('color', 'rgb(0, 0, 255)')
  await expect(button).toHaveText('1')
})

test('config and plugin hooks run on a separate origin with network access blocked', async ({ page }) => {
  await loadFixture(page)
  const result = await page.evaluate(async () => {
    const { project, startVite } = window.viteFixture
    const { port1, port2 } = new MessageChannel()
    const marker = crypto.randomUUID()
    await caches.open(marker)
    project({
      '/workspace/index.html': '<script type="module" src="/main.ts"></script>',
      '/workspace/main.ts': 'export default "placeholder"',
      '/workspace/vite.config.ts': `
        import { defineConfig } from 'vite'
        export default defineConfig(async ({ command }) => {
          const status: string = await fetch("${location.origin}/", { mode: "no-cors" }).then(() => "allowed", () => "blocked")
          const value = [command, self.origin, status, await caches.has("${marker}")].join("|")
          return { plugins: [{
            name: 'test-transform',
            transform(code, id) {
              if (id.endsWith('main.ts')) return code.replace('placeholder', value)
            }
          }] }
        })
      `,
    }, port1)
    const server = startVite('/workspace', port2)
    try {
      await server.ready
      return (await server.request('/main.ts')).body
    } finally {
      server.close()
      port1.close()
      await caches.delete(marker)
    }
  })
  expect(result).toMatch(/serve\|http:\/\/vite-[a-f0-9-]+\.playground\.localhost:\d+\|blocked\|false/)
})

editorTest('imported Vite supports plugin middleware, proxy rewrites and private HMR replies', async ({ page }) => {
  editorTest.setTimeout(90000)
  const write = async (file, source) => run(page, `echo '${source.replaceAll('\n', ' ')}' > ${file}`)
  await write('package.json', '{}')
  await expect(await run(page, 'npm install vite@8.3.0')).toContainText('added')
  await write('backend.cjs', 'require("http").createServer((req, res) => res.end(req.url)).listen(4321)')
  await run(page, 'node backend.cjs')
  await write('index.html', '<button>ask</button><output></output><script type="module" src="/main.ts"></script>')
  await write('main.ts', `
    const hot = import.meta.hot;
    hot.on("answer", value => document.querySelector("output").textContent += value);
    document.querySelector("button").onclick = () => hot.send("question", 41);
  `)
  await write('vite.config.ts', `
    export default {
      server: { port: 5189, proxy: { "/api": {
        target: "http://localhost:4321", rewrite: url => url.slice(4)
      } } },
      plugins: [{
        name: "test",
        configureServer(server) {
          server.middlewares.use("/hello", (req, res) => res.end("from plugin"));
          server.ws.on("question", (value, client) => client.send("answer", value + 1));
        }
      }]
    }
  `)
  await write('start.mjs', 'import { createServer } from "vite"; const server = await createServer(); await server.listen();')
  await expect(await run(page, 'node start.mjs')).toContainText('listening on 5189')
  const preview = page.locator('iframe[title="Preview"]')
  const first = preview.contentFrame()
  await expect(first.getByRole('button')).toBeVisible()
  const second = await page.context().newPage()
  await second.goto(await preview.getAttribute('src'))
  await expect(second.getByRole('button')).toBeVisible()
  await second.getByRole('button').click()
  await expect(second.locator('output')).toHaveText('42')
  await first.getByRole('button').click()
  await expect(first.locator('output')).toHaveText('42')
  await expect(second.locator('output')).toHaveText('42')
  expect(await second.evaluate(async () => (await fetch('/hello')).text())).toBe('from plugin')
  expect(await second.evaluate(async () => (await fetch('/api/books?q=a')).text())).toBe('/books?q=a')
})
