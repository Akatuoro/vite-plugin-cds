import { openProject } from './storage.js'
import { httpFrame } from './http-frame.js'
import { examples } from './examples.js'
import { createRuntime } from '../../node/runtime/index.js'

const input = document.querySelector('footer input')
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
  preview: server.controls, onFiles: syncFiles,
})

const newFile = document.querySelector('#new-file')
const renameFile = document.querySelector('#rename-file')
const deleteFile = document.querySelector('#delete-file')
const stop = document.querySelector('#stop')
const saveStatus = document.querySelector('#save-status')
let save = () => {}
let bins = []
let dirty = new Map([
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
let busy = true
let running = false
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

function dependency(name) {
  return name.split('/').includes('node_modules')
}

function editable(name) {
  return !dependency(name) && typeof (dirty.get(name) ?? files[name]) === 'string' &&
    !/(?:^|\/)(?:package-lock\.json|bundle\.js)$/.test(name)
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
  if (changed) {
    try { sessionStorage.setItem('active-file', name ?? '') } catch {}
  }
  for (const button of document.querySelectorAll('nav button[data-path]')) {
    const selected = button.dataset.path === active
    button.setAttribute('aria-pressed', String(selected))
    if (selected && changed && button.parentElement.matches('details')) button.parentElement.open = true
  }
  document.querySelector('#filename').textContent = name ?? 'No file selected'
  document.querySelector('#file-type').textContent = name ? fileType(name) : ''
  editor.readOnly = !name || !editable(name)
  document.querySelector('#editor-mode').textContent = name && editor.readOnly ? 'Read only' : ''
  const content = name ? dirty.get(name) ?? files[name] : ''
  const value = typeof content === 'string' ? content : 'Binary file'
  if (editor.value !== value) editor.value = value
  if (changed) editor.scrollTop = editor.scrollLeft = 0
  updateActions()
  updateGutter()
}

function listFiles() {
  const next = [...new Set([...Object.keys(files), ...dirty.keys()])].sort()
  if (next.length !== fileList.length || next.some((name, index) => name !== fileList[index])) {
    const open = new Map([...document.querySelectorAll('nav details[data-path]')].map(folder => [folder.dataset.path, folder.open]))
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
      button.title = name
      if (name.includes('/')) {
        const dir = name.slice(0, name.lastIndexOf('/'))
        if (!groups.has(dir)) {
          const folder = document.createElement('details')
          folder.dataset.path = dir
          folder.open = open.get(dir) ?? !dependency(name)
          const summary = document.createElement('summary')
          summary.textContent = dir
          folder.append(summary)
          groups.set(dir, folder)
          const parent = dependency(name) ? packageContent : projectContent
          parent.append(folder)
        }
        label.textContent = name.slice(dir.length + 1)
        groups.get(dir).append(button)
      } else {
        label.textContent = name
        projectContent.append(button)
      }
      button.append(icon, label)
    }
    const showPackages = packageContent.childElementCount > 0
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
  save([[active, editor.value]])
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

function syncFiles(next, sources = {}) {
  const previous = files
  files = next
  for (const [name, sent] of Object.entries(sources)) {
    if (dirty.get(name) === sent) dirty.delete(name)
  }
  const changes = []
  for (const name of new Set([...Object.keys(previous), ...Object.keys(files), ...Object.keys(sources)])) {
    if (dependency(name) || dirty.has(name)) continue
    const content = Object.hasOwn(files, name) ? files[name] : undefined
    const saved = Object.hasOwn(sources, name) ? sources[name] : previous[name]
    if (content !== saved) changes.push([name, content])
  }
  save(changes)
  listFiles()
}

async function send(command, change) {
  if (command) {
    print(prompt() + ' ' + command, 'command')
    history.push(command)
    historyIndex = history.length
    draft = input.value = ''
  }
  const sources = Object.fromEntries(dirty)
  const data = await execute(command, sources, change)
  bins = data.bins
  cwd = data.cwd
  document.querySelector('#prompt').textContent = prompt()
  syncFiles(data.files, sources)
  if (change?.to && !data.failed) selectFile(change.to)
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
  if (!change) print(data.text, data.failed ? 'error' : '')
  return data
}

serverHome.addEventListener('click', server.home)

async function run(...commands) {
  if (busy) return
  const fromTerminal = document.activeElement === input
  running = Boolean(commands[0])
  setBusy(true, running ? 'Running' : 'Starting')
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
    running = false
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
    save([[example.file, example.source]])
    listFiles()
  }
  const commands = example.commands(files, bins.includes('cds'))
  if (cwd !== '/home') commands.unshift('cd /home')
  if (await run(...commands)) selectFile(example.file)
}

input.form.addEventListener('submit', event => {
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
  newFile.disabled = busy
  renameFile.hidden = deleteFile.hidden = !active || dependency(active)
  renameFile.disabled = deleteFile.disabled = busy
  stop.hidden = !running && !serverPid()
  stop.textContent = running ? 'Stop' : 'Stop server'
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
start()

async function start() {
  setBusy(true, 'Starting')
  try {
    const project = await openProject(dirty, saveStatus)
    dirty = project.files
    files = Object.fromEntries(dirty)
    save = project.save
  } catch {
    saveStatus.textContent = 'Storage unavailable · Changes last until reload'
  }
  try { active = sessionStorage.getItem('active-file') } catch {}
  busy = false
  await run('')
  if (files['package.json']) {
    try {
      const pkg = JSON.parse(files['package.json'])
      if (Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length) {
        print('Run npm install to restore dependencies.')
      }
    } catch {}
  }
}

function serverPid() {
  const links = server.controls.origins
  return (links.querySelector('[aria-current]') ?? links.lastElementChild)?.dataset.pid
}

new MutationObserver(() => {
  if (!serverHome.hidden && !server.controls.origins.querySelector('[aria-current]')) {
    server.reset()
    preview.hidden = serverHome.hidden = true
    preview.removeAttribute('src')
    document.querySelector('#preview-empty').hidden = false
  }
  updateActions()
}).observe(server.controls.origins, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] })

function interrupt() {
  if (running) execute.interrupt()
  else if (!busy && serverPid()) run('kill ' + serverPid())
}
stop.addEventListener('click', interrupt)
document.addEventListener('keydown', event => {
  if (!event.ctrlKey || event.key !== 'c' || event.metaKey || event.altKey || document.querySelector('dialog[open]')) return
  if (window.getSelection().toString() || event.target.selectionStart !== event.target.selectionEnd) return
  if (event.target === input && input.value && !running) {
    input.value = ''
    return
  }
  if (stop.hidden) return
  event.preventDefault()
  interrupt()
})

const dialog = document.querySelector('#file-dialog')
const pathInput = dialog.querySelector('input')
const confirmFile = dialog.querySelector('[type=submit]')
const fileError = dialog.querySelector('[role=alert]')
dialog.querySelector('[type=button]').onclick = () => dialog.close()
newFile.onclick = () => editFile('Create')
renameFile.onclick = () => editFile('Rename')
deleteFile.onclick = () => editFile('Delete')

function editFile(action) {
  const deleting = action === 'Delete'
  const from = action === 'Create' ? undefined : active
  dialog.querySelector('h2').textContent = from ? action + ' file' : 'New file'
  dialog.querySelector('label').hidden = pathInput.disabled = deleting
  dialog.querySelector('#file-hint').textContent = deleting
    ? 'Delete “' + from + '”? This cannot be undone.'
    : 'Use a path like src/app.js to create folders.'
  pathInput.value = from ?? ''
  fileError.textContent = ''
  confirmFile.textContent = action
  confirmFile.classList.toggle('danger', deleting)
  dialog.showModal()
  if (deleting) dialog.querySelector('[type=button]').focus()
  else pathInput.select()
  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault()
    if (busy) return
    const to = deleting ? undefined : pathInput.value.trim()
    if (to === from) return dialog.close()
    setBusy(true)
    try {
      const result = await send('', { from, to })
      if (result.failed) {
        fileError.textContent = result.text
        return
      }
      dialog.close()
      if (active) editor.focus()
      project.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' })
    } catch (error) {
      fileError.textContent = error.message
    } finally {
      setBusy(false)
      if (!active && !dialog.open) newFile.focus()
    }
  }
}
