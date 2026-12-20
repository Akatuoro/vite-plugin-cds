import { highlight } from './syntax.js'
import { createExplorer } from './explorer.js'
import { compact, showOutput, openEditor, showPreviewPanel, removePreview, scrollOutput } from './workspace.js'
import { openProject } from './storage.js'
import { httpFrame } from './http-frame.js'
import starter from './examples/server.js?raw'
import { examples } from './examples.js'
import { fetchOrigins } from './fetch-origins.js'
import { createRuntime } from '../../node/runtime/index.js'

const input = document.querySelector('footer input')
const editor = document.querySelector('textarea')
const log = document.querySelector('[role="log"]')
const picker = document.querySelector('#example')
const runApp = document.querySelector('#run-app')
const menuRun = document.querySelector('#menu-run')
const runButton = document.querySelector('#run')
const runExampleButton = document.querySelector('#run-example')
const status = document.querySelector('#status')
const syntax = document.querySelector('.syntax pre')
const lineNumbers = document.querySelector('#line-numbers')
const preview = document.querySelector('iframe')
const server = httpFrame(preview)
const serverHome = document.querySelector('#server-home')
const bundleButton = document.querySelector('#bundle')
const execute = createRuntime({
  commandTimeout: 120000,
  fetchOrigins,
  print,
  preview: server.controls, onFiles: syncFiles,
})

const newFile = document.querySelector('#new-file')
const renameFile = document.querySelector('#rename-file')
const deleteFile = document.querySelector('#delete-file')
const stop = document.querySelector('#stop')
const saveStatus = document.querySelector('#save-status')
let save = () => {}
let bins = []
const starterFiles = new Map([
  ['index.js', "console.log('Hello from Node!')\n"],
  ['src/server.js', starter],
  ['package.json', JSON.stringify({
    name: 'playground', version: '1.0.0', private: true,
    scripts: { start: 'node src/server.js', build: 'rolldown index.js -o dist/bundle.js' },
  }, null, 2)],
])
let dirty = new Map(starterFiles)
const history = []
let historyIndex = 0
let draft = ''
let active
let cwd = '/home'
let files = {}
let fileList = []
let root = ''
let busy = true
let running = false
let workerFailed = false
const explorer = createExplorer({
  selectFile, changeFile, run, dependency, fileType,
  isBusy: () => busy, active: () => active,
})

function prompt() {
  const directory = cwd === '/home' || cwd.startsWith('/home/') ? '~' + cwd.slice(5) : cwd
  return directory.replace(/\/$/, '') + '/ $'
}

function setBusy(value, label) {
  busy = value
  input.disabled = false
  picker.disabled = runExampleButton.disabled = value
  for (const button of document.querySelectorAll('[data-command]')) button.disabled = value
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

function syncScroll() {
  lineNumbers.scrollTop = editor.scrollTop
  syntax.style.transform = 'translate(' + -editor.scrollLeft + 'px, ' + -editor.scrollTop + 'px)'
}

let revision = 0
async function paintEditor() {
  const current = ++revision
  const source = editor.value
  const count = source.split('\n').length
  lineNumbers.textContent = Array.from({ length: count }, (_, index) => index + 1).join('\n')
  syncScroll()
  editor.classList.remove('highlighted')
  syntax.replaceChildren()
  try {
    const lines = await highlight(active, source)
    if (!lines || current !== revision) return
    const fragment = document.createDocumentFragment()
    for (const [index, tokens] of lines.entries()) {
      if (index) fragment.append('\n')
      for (const token of tokens) {
        const span = document.createElement('span')
        span.style.color = token.color
        span.textContent = token.content
        fragment.append(span)
      }
    }
    syntax.append(fragment)
    editor.classList.add('highlighted')
  } catch (error) {
    console.warn('Syntax highlighting unavailable', error)
  }
}

function selectFile(name) {
  if (name !== undefined && !fileList.includes(name)) return
  const changed = active !== name
  active = name
  if (changed) {
    try { sessionStorage.setItem('active-file', name ?? '') } catch {}
  }
  explorer.select(name, changed)
  document.querySelector('#filename').textContent = name ?? 'No file selected'
  const parts = name?.split('/') ?? []
  document.querySelector('#current-name').textContent = parts.pop() ?? 'playground'
  document.querySelector('#breadcrumb').textContent = ['playground', ...parts].join('  ›  ')
  document.querySelector('#current-type').textContent =
    document.querySelector('#file-type').textContent = name ? fileType(name) : ''
  editor.readOnly = !name || !editable(name)
  document.querySelector('#editor-mode').textContent = name && editor.readOnly ? 'Read only' : ''
  const content = name ? dirty.get(name) ?? files[name] : ''
  const value = typeof content === 'string' ? content : 'Binary file'
  const edited = editor.value !== value
  if (edited) editor.value = value
  if (changed) editor.scrollTop = editor.scrollLeft = 0
  updateActions()
  if (changed || edited) paintEditor()
}

function listFiles(folder = root) {
  root = folder
  const names = [...new Set([...Object.keys(files), ...dirty.keys()])]
    .filter(name => !root || name.startsWith(root + '/')).sort()
  fileList = names.filter(name => !name.endsWith('/'))
  explorer.update(root, names)
  selectFile(fileList.includes(active) ? active : fileList.find(name => !dependency(name)) ?? (dependency(root) ? fileList[0] : undefined))
}

let watchTimer
async function syncEdits() {
  if (!execute.watching() || !dirty.size) return
  if (busy) {
    watchTimer = setTimeout(syncEdits, 150)
    return
  }
  const sources = Object.fromEntries(dirty)
  const result = await execute.sync(sources)
  if (result.failed) return print(result.text, 'error')
  for (const [name, content] of Object.entries(sources)) {
    if (dirty.get(name) !== content) continue
    files[name] = content
    dirty.delete(name)
  }
}

editor.addEventListener('input', () => {
  dirty.set(active, editor.value)
  if (active === 'package.json') updateActions()
  save([[active, editor.value]])
  if (execute.watching()) {
    clearTimeout(watchTimer)
    watchTimer = setTimeout(syncEdits, 300)
  }
  paintEditor()
})
editor.addEventListener('scroll', syncScroll)
editor.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
  event.preventDefault()
  if (event.shiftKey || active?.endsWith('.jsx')) bundleButton.click()
  else runButton.click()
})
function print(text, style) {
  if (!text) return
  const line = document.createElement('div')
  line.className = style ?? ''
  line.textContent = text.replace(/\x1b\[[0-9;]*m/g, '')
  log.append(line)
  scrollOutput()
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
  showPreviewPanel()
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
  if (command === 'clear') {
    clearOutput()
    return {}
  }
  const sources = Object.fromEntries(dirty)
  const data = await execute(command, sources, change)
  bins = data.bins
  cwd = data.cwd
  document.querySelector('#prompt').textContent = prompt()
  const previous = active
  syncFiles(data.files, sources)
  if (data.editorRoot !== undefined) {
    listFiles(data.editorRoot)
    openEditor()
  }
  if (change?.to && !data.failed) {
    if (root && !change.to.startsWith(root + '/')) listFiles('')
    if (!change.directory) selectFile(change.to)
    else if (change.from && previous?.startsWith(change.from + '/')) {
      selectFile(change.to + previous.slice(change.from.length))
    }
  }
  if (typeof data.preview === 'string') {
    showPreview(data.preview, data.stats)
  }
  if (data.previewURL) {
    server.open(data.previewURL)
    serverHome.hidden = false
    preview.hidden = false
    const link = server.controls.origins.querySelector('[aria-current]')
    showPreviewPanel(link && ':' + link.dataset.port)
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
  if (running) showOutput()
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
      if (fromTerminal && !compact.matches && document.activeElement === document.body) input.focus()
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
  listFiles('')
  openEditor()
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
function clearOutput() {
  log.replaceChildren()
  document.querySelector('#welcome').hidden = true
}
document.querySelector('#clear').addEventListener('click', clearOutput)
for (const button of document.querySelectorAll('[data-command]')) {
  button.onclick = () => {
    if (!compact.matches) input.focus()
    run(button.dataset.command)
  }
}
function updateActions() {
  newFile.disabled = busy || dependency(root)
  renameFile.hidden = deleteFile.hidden = !active || dependency(active)
  renameFile.disabled = deleteFile.disabled = busy
  stop.hidden = !running && !serverPid()
  stop.textContent = running ? 'Stop' : 'Stop server'
  stop.setAttribute('aria-label', stop.textContent)
  const script = active && editable(active) && /\.(js|jsx|mjs|cjs)$/.test(active)
  bundleButton.disabled = busy || !script
  menuRun.disabled = runButton.disabled = bundleButton.disabled || active.endsWith('.jsx')
  const start = hasStartScript()
  runApp.disabled = busy || (!start && bundleButton.disabled)
  runApp.title = start ? 'npm start' : active?.endsWith('.jsx') ? 'Bundle and preview' : 'Run selected file'
}

function hasStartScript() {
  try { return Boolean(JSON.parse(dirty.get('package.json') ?? files['package.json']).scripts?.start) }
  catch { return false }
}

menuRun.onclick = () => runFile('node')
runApp.onclick = () => {
  if (hasStartScript()) run(cwd === '/home' ? 'npm start' : 'cd /home && npm start')
  else runFile(active.endsWith('.jsx') ? 'rolldown' : 'node')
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

const resetButton = document.querySelector('#reset-playground')
const resetDialog = document.querySelector('#reset-dialog')
let resetProject
resetButton.onclick = () => {
  resetDialog.querySelector('[role=alert]').textContent = ''
  resetDialog.showModal()
}
resetDialog.oncancel = event => {
  if (resetButton.disabled) event.preventDefault()
}
resetDialog.querySelector('form').onsubmit = async event => {
  if (event.submitter?.value !== 'reset') return
  event.preventDefault()
  const buttons = resetDialog.querySelectorAll('button')
  resetButton.disabled = true
  for (const button of buttons) button.disabled = true
  try {
    await resetProject?.()
    try { sessionStorage.removeItem('active-file') } catch {}
    try { localStorage.removeItem('explorer-folders') } catch {}
    // Reload also tears down the workers, previews and terminal history.
    location.reload()
  } catch {
    resetDialog.querySelector('[role=alert]').textContent = 'Could not reset the saved project. Please try again.'
    resetButton.disabled = false
    for (const button of buttons) button.disabled = false
  }
}
start()

async function start() {
  setBusy(true, 'Starting')
  try {
    const project = await openProject(starterFiles, saveStatus)
    dirty = project.files
    files = Object.fromEntries(dirty)
    save = project.save
    resetProject = project.reset
  } catch {
    resetDialog.querySelector('#reset-description').textContent = 'Storage is unavailable. Reloading will discard changes, installed packages and terminal history in this tab. Saved files cannot be cleared.'
    saveStatus.textContent = 'Storage unavailable · Changes last until reload'
  }
  resetButton.disabled = false
  try { active = sessionStorage.getItem('active-file') } catch {}
  busy = false
  await run('')
  if (!compact.matches && document.activeElement === document.body) input.focus()
  let pkg
  try { pkg = JSON.parse(files['package.json']) } catch {}
  document.querySelector('[data-command="code src"]').parentElement.hidden = !fileList.some(name => name.startsWith('src/'))
  document.querySelector('[data-command="npm start"]').parentElement.hidden = !pkg?.scripts?.start
  if (Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies }).length) {
    print('Run npm install to restore dependencies.')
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
    removePreview()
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

async function changeFile(change) {
  if (busy) throw Error('Wait for the current command to finish.')
  setBusy(true)
  editor.readOnly = true
  try {
    const result = await send('', change)
    if (result.failed) throw Error(result.text)
  } finally {
    editor.readOnly = !active || !editable(active)
    setBusy(false)
  }
}
