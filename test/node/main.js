import { httpFrame } from './http-frame.js'
import { examples } from './examples.js'
import { createRuntime } from '../../node/runtime/index.js'

const input = document.querySelector('input')
const editor = document.querySelector('textarea')
const log = document.querySelector('[role="log"]')
const project = document.querySelector('#project-files')
const dependencies = document.querySelector('#dependencies')
const packages = document.querySelector('#packages')
const picker = document.querySelector('#example')
const runButton = document.querySelector('#run')
const runExampleButton = document.querySelector('#run-example')
const status = document.querySelector('#status')
const lineNumbers = document.querySelector('#line-numbers')
const preview = document.querySelector('iframe')
const server = httpFrame(preview)
const serverHome = document.querySelector('#server-home')
const bundleButton = document.querySelector('#bundle')
const execute = createRuntime({
  print, env: { CDS_FEATURES_LIVE_RELOAD: 'false' },
  preview: server.controls,
})

const dirty = new Map([
  ['index.js', "console.log('Hello from Node!')\n"],
  ['package.json', JSON.stringify({
    name: 'playground', version: '1.0.0', private: true, scripts: { build: 'rolldown index.js -o dist/bundle.js' },
  }, null, 2)],
])
const history = []
let historyIndex = 0
let draft = ''
let active
let cwd = '/home'
let files = {}
let fileList = []
let busy = false
let workerFailed = false

function prompt() {
  const directory = cwd === '/home' || cwd.startsWith('/home/') ? '~' + cwd.slice(5) : cwd
  return directory.replace(/\/$/, '') + '/ $'
}

function setBusy(value, label) {
  busy = value
  input.disabled = false
  picker.disabled = runExampleButton.disabled = value
  updateActions()
  status.dataset.state = workerFailed ? 'error' : value ? 'busy' : 'ready'
  status.lastElementChild.textContent = label ?? (value ? 'Running' : 'Worker ready')
}

function fileType(name) {
  return name.match(/\.([^./]+)$/)?.[1].toUpperCase() ?? 'TXT'
}

function editable(name) {
  return !name.startsWith('node_modules/') &&
    !/(?:^|\/)(?:package-lock\.json|bundle\.js)$/.test(name) &&
    /\.(?:js|jsx|mjs|cjs|txt|json|cds|csv)$/.test(name)
}

function updateGutter() {
  const count = editor.value.split('\n').length
  lineNumbers.textContent = Array.from({ length: count }, (_, index) => index + 1).join('\n')
  lineNumbers.scrollTop = editor.scrollTop
}

function selectFile(name) {
  if (name !== undefined && !fileList.includes(name)) return
  const changed = active !== name
  active = name
  for (const button of document.querySelectorAll('nav button[data-path]')) {
    button.setAttribute('aria-pressed', String(button.dataset.path === active))
  }
  document.querySelector('#filename').textContent = name ?? 'No file selected'
  document.querySelector('#file-type').textContent = name ? fileType(name) : ''
  editor.readOnly = !name || !editable(name)
  document.querySelector('#editor-mode').textContent = name && editor.readOnly ? 'Read only' : ''
  const value = dirty.get(name) ?? files[name] ?? ''
  if (editor.value !== value) editor.value = value
  if (changed) editor.scrollTop = editor.scrollLeft = 0
  updateActions()
  updateGutter()
}

function listFiles() {
  const next = [...new Set([...Object.keys(files), ...dirty.keys()])].sort()
  if (next.length !== fileList.length || next.some((name, index) => name !== fileList[index])) {
    const open = new Set([...packages.querySelectorAll('details[open]')].map(folder => folder.dataset.path))
    const projectContent = document.createDocumentFragment()
    const packageContent = document.createDocumentFragment()
    const groups = new Map()
    for (const name of next) {
      const button = document.createElement('button')
      button.type = 'button'
      button.dataset.path = name
      button.setAttribute('aria-label', name)
      const icon = document.createElement('span')
      icon.className = 'file-icon'
      icon.setAttribute('aria-hidden', 'true')
      const type = fileType(name)
      icon.textContent = type === 'JSON' ? '{ }' : type
      icon.dataset.type = type
      const label = document.createElement('span')
      if (name.startsWith('node_modules/')) {
        const dir = name.slice(0, name.lastIndexOf('/'))
        if (!groups.has(dir)) {
          const folder = document.createElement('details')
          folder.dataset.path = dir
          folder.open = open.has(dir)
          const summary = document.createElement('summary')
          summary.textContent = dir
          folder.append(summary)
          groups.set(dir, folder)
          packageContent.append(folder)
        }
        label.textContent = name.slice(dir.length + 1)
        groups.get(dir).append(button)
      } else {
        label.textContent = name
        projectContent.append(button)
      }
      button.append(icon, label)
    }
    const showPackages = groups.size > 0
    if (showPackages && dependencies.hidden) dependencies.open = true
    dependencies.hidden = !showPackages
    project.replaceChildren(projectContent)
    packages.replaceChildren(packageContent)
    fileList = next
  }
  selectFile(fileList.includes(active) ? active : fileList[0])
}

editor.addEventListener('input', () => {
  dirty.set(active, editor.value)
  updateGutter()
})
editor.addEventListener('scroll', () => { lineNumbers.scrollTop = editor.scrollTop })
editor.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
  event.preventDefault()
  if (event.shiftKey || active?.endsWith('.jsx')) bundleButton.click()
  else runButton.click()
})
document.querySelector('nav').addEventListener('click', event => {
  const button = event.target.closest('button[data-path]')
  if (button) selectFile(button.dataset.path)
})

function print(text, style) {
  if (!text) return
  const line = document.createElement('div')
  line.className = style ?? ''
  line.textContent = text.replace(/\x1b\[[0-9;]*m/g, '')
  log.append(line)
  log.scrollTop = log.scrollHeight
}

function showPreview(code, stats) {
  server.reset()
  serverHome.hidden = true
  preview.setAttribute('sandbox', 'allow-scripts')
  preview.removeAttribute('src')
  preview.srcdoc = `<!doctype html>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src data:; style-src 'unsafe-inline'; img-src data: blob:; form-action 'none'; base-uri 'none'">
    <style>
      html { color-scheme: light }
      body { margin: 0; padding: 28px; font: 16px/1.5 system-ui, sans-serif; color: #242135; background: #f7f6fb; }
      h1 { margin: 0 0 16px; font-size: clamp(24px, 5vw, 36px); line-height: 1.15; letter-spacing: -.04em }
      p { margin: 0 0 24px; color: #574e6d }
      button { font: 600 14px system-ui; color: white; border: 0; border-radius: 7px; background: #6848c7; padding: 11px 17px; cursor: pointer }
      button:hover { background: #5235a7 }
      :focus-visible { outline: 2px solid #45239f; outline-offset: 3px }
    </style>
    <body><div id="root"></div><script type="module" src="data:text/javascript;charset=utf-8,${encodeURIComponent(code).replaceAll("'", '%27')}"></script></body>`
  document.querySelector('#preview-empty').hidden = true
  preview.hidden = false
  document.querySelector('#build-stats').textContent = stats ? describeStats(stats) : ''
}

function describeStats({ bytes, modules }) {
  return `${bytes.toLocaleString()} B · ${modules.toLocaleString()} ${modules === 1 ? 'module' : 'modules'}`
}

async function send(command) {
  if (command) {
    print(prompt() + ' ' + command, 'command')
    history.push(command)
    historyIndex = history.length
    draft = input.value = ''
  }
  const sources = Object.fromEntries(dirty)
  const data = await execute(command, sources)
  cwd = data.cwd
  document.querySelector('#prompt').textContent = prompt()
  files = data.files
  for (const [name, sent] of Object.entries(sources)) {
    if (dirty.get(name) === sent) dirty.delete(name)
  }
  listFiles()
  if (typeof data.preview === 'string') {
    showPreview(data.preview, data.stats)
  }
  if (data.previewURL) {
    server.open(data.previewURL)
    serverHome.hidden = false
    preview.hidden = false
    document.querySelector('#preview-empty').hidden = true
    document.querySelector('#build-stats').textContent = ''
  }
  print(data.text, data.failed ? 'error' : '')
  return data
}

serverHome.addEventListener('click', server.home)

async function run(...commands) {
  if (busy) return
  const fromTerminal = document.activeElement === input
  setBusy(true, commands[0] ? 'Running' : 'Starting')
  try {
    for (const command of commands) {
      if ((await send(command)).failed) return
    }
    return true
  } catch (error) {
    workerFailed = true
    print(error.message, 'error')
    setBusy(true, 'Worker stopped')
  } finally {
    if (!workerFailed) {
      setBusy(false)
      if (fromTerminal && document.activeElement === document.body) input.focus()
    }
  }
}

function selectExample() {
  const example = examples.find(item => item.id === picker.value)
  document.querySelector('#example-description').textContent = example.description
  return example
}

async function runExample() {
  if (busy) return
  const example = selectExample()
  if (example.source && !fileList.includes(example.file)) {
    dirty.set(example.file, example.source)
    listFiles()
  }
  const commands = example.commands(files)
  if (cwd !== '/home') commands.unshift('cd /home')
  if (await run(...commands)) selectFile(example.file)
}

document.querySelector('form').addEventListener('submit', event => {
  event.preventDefault()
  if (input.value.trim()) run(input.value.trim())
})
input.addEventListener('keydown', event => {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
  event.preventDefault()
  if (historyIndex === history.length) draft = input.value
  const direction = event.key === 'ArrowUp' ? -1 : 1
  historyIndex = Math.max(0, Math.min(history.length, historyIndex + direction))
  input.value = history[historyIndex] ?? draft
  input.setSelectionRange(input.value.length, input.value.length)
})
document.querySelector('#clear').addEventListener('click', () => log.replaceChildren())
function updateActions() {
  const script = active && editable(active) && /\.(js|jsx|mjs|cjs)$/.test(active)
  bundleButton.disabled = busy || !script
  runButton.disabled = bundleButton.disabled || active.endsWith('.jsx')
}

function runFile(program) {
  const path = '/home/' + active
  run(program + ' "' + path.replace(/[\\"$]/g, '\\$&') + '"')
}

runButton.addEventListener('click', () => runFile('node'))
bundleButton.addEventListener('click', () => runFile('rolldown'))
runExampleButton.addEventListener('click', runExample)
for (const { id, label } of examples) picker.append(new Option(label, id))
picker.addEventListener('change', selectExample)
selectExample()
run('')
