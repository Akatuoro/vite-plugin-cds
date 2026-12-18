// The cds add react template uses native Vite tooling. Recognize its entry
// and loopback proxy without executing project config in the trusted worker.
export async function bundleReactPreview(fs, cwd, bundle) {
  if (!fs.existsSync(cwd + '/vite.config.js') || !fs.existsSync(cwd + '/index.html')) return
  const config = fs.readFileSync(cwd + '/vite.config.js', 'utf8')
  if (!config.includes('@vitejs/plugin-react') || !config.includes('zip-dist')) return
  const proxy = config.match(/['"]\/odata['"]\s*:\s*['"](http:\/\/localhost:\d+)['"]/)
  const html = fs.readFileSync(cwd + '/index.html', 'utf8')
  if (!proxy || !html.includes('src="/src/main.jsx"')) return
  const { code } = await bundle(cwd + '/src/main.jsx')
  return { html, code, target: proxy[1] }
}

// Serve the built assets and forward OData inside the virtual network.
export function serveReactPreview(express, network, { html, code, target }) {
  const app = express()
  for (const url of ['/', '/index.html']) app.get(url, (req, res) => res.send(html))
  app.get('/src/main.jsx', (req, res) => res.set('Content-Type', 'text/javascript').send(code))
  app.use('/odata', async (req, res) => {
    const { method, headers, body, originalUrl } = req
    const response = await network.fetch(target + originalUrl, { method, headers, body })
    res.status(response.status).set(Object.fromEntries(response.headers)).end(await response.arrayBuffer())
  })
  app.use(express.static('public'))
  return new Promise((resolve, reject) => app.listen(5173, resolve).once('error', reject))
}
