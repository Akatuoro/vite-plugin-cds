const input = document.querySelector('input')
const editor = document.querySelector('textarea')
const log = document.querySelector('pre')
const nav = document.querySelector('nav')
const packages = document.querySelector('#packages')
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
const files = { 'index.js': editor.value }
let active = 'index.js'

editor.oninput = () => { files[active] = editor.value }
nav.onclick = event => {
  const file = event.target.closest('button')
  if (!file) return
  active = file.dataset.path ?? file.textContent
  nav.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false')
  file.setAttribute('aria-pressed', 'true')
  document.querySelector('#filename').textContent = active
  editor.readOnly = active !== 'index.js'
  editor.value = files[active]
}

function addFile(name) {
  const button = document.createElement('button')
  button.dataset.path = name
  button.setAttribute('aria-pressed', 'false')
  if (name.startsWith('node_modules/')) {
    const dir = name.slice(0, name.lastIndexOf('/'))
    let folder = [...packages.children].find(item => item.dataset.path === dir)
    if (!folder) {
      folder = document.createElement('details')
      folder.dataset.path = dir
      const summary = document.createElement('summary')
      summary.textContent = dir
      folder.append(summary)
      packages.append(folder)
    }
    button.textContent = name.slice(dir.length + 1)
    button.setAttribute('aria-label', name)
    folder.append(button)
  } else {
    button.textContent = name
    nav.insertBefore(button, packages)
  }
}

function print(text, failed) {
  const line = document.createElement('div')
  line.textContent = text
  if (failed) line.className = 'error'
  log.append(line)
  log.scrollTop = log.scrollHeight
}

worker.onerror = event => print(event.message || 'Worker failed. Reload to restart.', true)
worker.onmessage = ({ data }) => {
  if (data.files) {
    for (const name of Object.keys(data.files).sort()) if (!Object.hasOwn(files, name)) addFile(name)
    Object.assign(files, data.files)
    if (Object.hasOwn(data.files, active)) editor.value = files[active]
  }
  if (data.text === undefined) return
  print(data.text, data.failed)
  const code = data.files?.['bundle.js']
  if (code !== undefined) {
    document.querySelector('iframe').srcdoc = `
      <style>
        body { font: 16px system-ui; color: #172f2a; padding: 24px }
        button { border: 0; border-radius: 6px; background: #b7f5cf; padding: 12px 20px; cursor: pointer }
      </style>
      <body><script type="module" src="data:text/javascript;charset=utf-8,${encodeURIComponent(code)}"></script></body>`
  }
  input.disabled = false
  input.focus()
}

function run(command) {
  if (!command || input.disabled) return
  print('~/ $ ' + command)
  input.value = ''
  input.disabled = true
  worker.postMessage({ command, source: files['index.js'] })
}

document.querySelector('form').onsubmit = event => {
  event.preventDefault()
  run(input.value.trim())
}
for (const button of document.querySelectorAll('footer button')) {
  button.onclick = () => run(button.textContent)
}
