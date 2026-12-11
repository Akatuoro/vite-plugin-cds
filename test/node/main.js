import { examples, exampleSources } from './examples.js'
import { execute } from './execute.js'
import { publishCAP } from './cap-preview.js'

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
const capHome = document.querySelector('#cap-home')
const comparison = document.querySelector('#comparison')
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })

const dirty = new Map(Object.entries(exampleSources))
const history = []
let historyIndex = 0
let draft = ''
let active = 'index.js'
let cwd = '/home'
let files = {}
let fileList = []
let pending
let busy = true
let workerFailed = false

function prompt() {
  const directory = cwd === '/home' || cwd.startsWith('/home/') ? '~' + cwd.slice(5) : cwd
  return directory.replace(/\/$/, '') + '/ $'
}

function setBusy(value, label) {
  busy = value
  input.disabled = runButton.disabled = runExampleButton.disabled = value
  for (const button of document.querySelectorAll('[data-command]')) button.disabled = value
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
  updateGutter()
}

function listFiles() {
  const names = [...new Set([...Object.keys(files), ...dirty.keys()])]
  const sourceNames = Object.keys(exampleSources).filter(name => names.includes(name))
  const remaining = names.filter(name => !sourceNames.includes(name)).sort()
  const next = [...sourceNames, ...remaining]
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
  runButton.click()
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
  capHome.hidden = true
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

worker.onerror = event => {
  workerFailed = true
  print(event.message || 'Worker failed. Reload to restart.', 'error')
  pending?.resolve({ failed: true })
  pending = undefined
  setBusy(true, 'Worker stopped')
}
worker.onmessage = async ({ data }) => {
  if (data.execute) {
    try {
      const { session, ...result } = await execute(data.execute, data.subprocess)
      if (session) {
        result.previewURL = await publishCAP(session)
        result.text += 'CAP preview is available in this tab.\n'
      }
      worker.postMessage({ executionResult: result })
    } catch (error) {
      worker.postMessage({ executionResult: { text: error.message, failed: true } })
    }
    return
  }
  if (data.cwd) {
    cwd = data.cwd
    document.querySelector('#prompt').textContent = prompt()
  }
  if (data.files) {
    files = data.files
    for (const [name, sent] of pending?.sources ?? []) {
      if (dirty.get(name) === sent) dirty.delete(name)
    }
    listFiles()
  }
  if (typeof data.preview === 'string') {
    comparison.hidden = true
    showPreview(data.preview, data.stats)
  }
  if (data.previewURL) {
    comparison.hidden = true
    preview.setAttribute('sandbox', 'allow-same-origin')
    preview.removeAttribute('srcdoc')
    preview.src = data.previewURL
    capHome.hidden = false
    preview.hidden = false
    document.querySelector('#preview-empty').hidden = true
    document.querySelector('#build-stats').textContent = ''
  }
  if (data.text !== undefined) print(data.text, data.failed ? 'error' : '')
  if (pending) {
    pending.resolve(data)
    pending = undefined
  } else if (!workerFailed) {
    setBusy(false)
  }
}

capHome.addEventListener('click', () => { preview.src = preview.src })

function send(command) {
  print(prompt() + ' ' + command, 'command')
  history.push(command)
  historyIndex = history.length
  draft = ''
  input.value = ''
  const sources = [...dirty]
  return new Promise(resolve => {
    pending = { resolve, sources }
    worker.postMessage({ command, sources: Object.fromEntries(sources) })
  })
}

async function run(command) {
  if (busy || !command) return
  const fromTerminal = document.activeElement === input
  setBusy(true)
  try {
    await send(command)
  } finally {
    if (!workerFailed) {
      setBusy(false)
      if (fromTerminal && document.activeElement === document.body) input.focus()
    }
  }
}

function selectExample() {
  const example = examples.find(item => item.id === picker.value)
  selectFile(example.file)
  document.querySelector('#example-description').textContent = example.description
  return example
}

async function runExample() {
  if (busy) return
  const example = selectExample()
  comparison.hidden = true
  setBusy(true)
  try {
    if (cwd !== '/home' && (await send('cd /home')).failed) return
    if (example.commands) {
      for (const command of example.commands(files)) {
        if ((await send(command)).failed) return
      }
      selectFile(example.file)
      return
    }
    if (example.install?.length && (await send('npm install ' + example.install.join(' '))).failed) return
    const entries = example.entries ?? [example.file]
    const results = []
    for (const entry of entries) {
      const result = await send('rolldown ' + entry)
      if (result.failed) return
      results.push(result.stats)
    }
    if (entries.length === 2 && results.every(Boolean)) {
      const [full, shaken] = results
      const saving = Math.round((1 - shaken.bytes / full.bytes) * 100)
      comparison.replaceChildren(...[
        ['Namespace import', describeStats(full)],
        ['Named import', describeStats(shaken)],
        ['Bundle size', saving > 0 ? saving + '% smaller' : 'No reduction'],
      ].map(([label, value]) => {
        const item = document.createElement('div')
        const heading = document.createElement('span')
        heading.textContent = label
        const result = document.createElement('strong')
        result.textContent = value
        item.append(heading, result)
        return item
      }))
      comparison.hidden = false
    }
  } finally {
    if (!workerFailed) setBusy(false)
  }
}

document.querySelector('form').addEventListener('submit', event => {
  event.preventDefault()
  run(input.value.trim())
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
for (const button of document.querySelectorAll('[data-command]')) {
  button.addEventListener('click', () => run(button.dataset.command))
}
document.querySelector('#clear').addEventListener('click', () => log.replaceChildren())
runButton.addEventListener('click', () => {
  const entry = active && /\.(?:js|jsx|mjs|cjs)$/.test(active) && editable(active) ? active : 'index.js'
  const path = cwd === '/home' ? entry : '/home/' + entry
  run('rolldown "' + path.replace(/[\\"]/g, '\\$&') + '"')
})
runExampleButton.addEventListener('click', runExample)
for (const { id, label } of examples) picker.append(new Option(label, id))
picker.addEventListener('change', selectExample)
setBusy(true, 'Starting')
listFiles()
selectExample()
