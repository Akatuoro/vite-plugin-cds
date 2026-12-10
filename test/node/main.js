const input = document.querySelector('input')
const editor = document.querySelector('textarea')
const log = document.querySelector('pre')
const [entry, bundle] = document.querySelectorAll('nav button')
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
let source = editor.value
let code

editor.oninput = () => { source = editor.value }
for (const file of [entry, bundle]) {
  file.onclick = () => {
    entry.setAttribute('aria-pressed', file === entry)
    bundle.setAttribute('aria-pressed', file === bundle)
    document.querySelector('#filename').textContent = file.textContent
    editor.readOnly = file === bundle
    editor.value = editor.readOnly ? code : source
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
  print(data.text, data.failed)
  if (data.code !== undefined) {
    code = data.code
    bundle.hidden = false
    if (editor.readOnly) editor.value = code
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
  worker.postMessage({ command, source })
}

document.querySelector('form').onsubmit = event => {
  event.preventDefault()
  run(input.value.trim())
}
for (const button of document.querySelectorAll('footer button')) {
  button.onclick = () => run(button.textContent)
}
