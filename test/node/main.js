import { highlight } from './syntax.js'
import { createExplorer } from './explorer.js'
import { compact, showOutput, openEditor, showPreviewPanel, removePreview, scrollOutput } from './workspace.js'
import { githubParams, importGithub } from './github.js'
import { projectURL } from './projects.js'
import { readHash } from './snapshots.js'
import { openDatabase, openProject } from './storage.js'
import { openHistory, loadCheckpoint, projectKey, title } from './checkpoints.js'
import { checkpointControls } from './history.js'
import { httpFrame } from './http-frame.js'
import starter from './examples/server.js?raw'
import { examples } from './examples.js'
import { fetchOrigins } from './fetch-origins.js'
import { createRuntime } from '../../node/runtime/index.js'

const params = new URLSearchParams(location.search)
const github = params.has('github') || params.has('gist')
const temporary = github || location.hash.startsWith('#project') || params.has('checkpoint') || params.has('embed')
const shared = document.querySelector('#shared')
const projectCommand = shared.querySelector('input')
const launchButton = shared.querySelector('button')
const input = document.querySelector('footer form input')
const editor = document.querySelector('textarea')
const log = document.querySelector('[role="log"]')
const picker = document.querySelector('#example')
const runExampleButton = document.querySelector('#run-example')
const status = document.querySelector('#status')
const syntax = document.querySelector('.syntax pre')
const lineNumbers = document.querySelector('#line-numbers')
const preview = document.querySelector('iframe')
const server = httpFrame(preview)
const serverHome = document.querySelector('#server-home')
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
let persist, controls, switching = false
function save(changes) {
  persist?.(changes)
  if (changes.length) controls?.changed(changes)
}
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
  controls?.busy(value)
  document.querySelector('#checkpoints').disabled = !controls || value
  document.querySelector('#snapshots').disabled = launchButton.disabled = value
  input.disabled = false
  picker.disabled = runExampleButton.disabled = value
  for (const button of document.querySelectorAll('[data-command]')) button.disabled = value
  updateActions()
  status.dataset.state = workerFailed ? 'error' : value ? 'busy' : 'ready'
  status.lastElementChild.textContent = label ?? (value ? 'Running' : 'Ready')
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
  if (changed && !temporary) {
    try { sessionStorage.setItem('active-file', name ?? '') } catch {}
  }
  explorer.select(name, changed)
  document.querySelector('#filename').textContent = name ?? 'No file selected'
  const parts = name?.split('/') ?? []
  document.querySelector('#current-name').textContent = parts.pop() ?? 'playground'
  document.querySelector('#breadcrumb').textContent = ['playground', ...parts].join('  ›  ')
  document.querySelector('#current-type').textContent =
    document.querySelector('#file-type').textContent = name ? fileType(name) : ''
  const readOnly = !name || !editable(name)
  editor.readOnly = switching || readOnly
  document.querySelector('#editor-mode').textContent = name && readOnly ? 'Read only' : ''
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
  if (active === 'package.json') { listScripts(); updateActions() }
  save([[active, editor.value]])
  if (execute.watching()) {
    clearTimeout(watchTimer)
    watchTimer = setTimeout(syncEdits, 300)
  }
  paintEditor()
})
editor.addEventListener('scroll', syncScroll)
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
  listScripts()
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
    showPreviewPanel()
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
  const commands = example.commands(files, bins)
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
}

function manifest(source = dirty.get('package.json') ?? files['package.json']) {
  try { return JSON.parse(source) ?? {} }
  catch { return {} }
}

function installPrefix(pkg, locked) {
  if (!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).length) return ''
  return locked ? 'npm ci && ' : 'npm install && '
}

function quote(value) {
  return '"' + value.replace(/[\\"$]/g, '\\$&') + '"'
}

// A fresh copy has no node_modules. Only suggest a standalone command when
// the terminal doesn't already offer the project's scripts.
function projectDefaults(sources, selected) {
  const pkg = manifest(sources.get('package.json') ?? '')
  const main = typeof pkg.main === 'string' ? pkg.main.replace(/^\.\//, '') : undefined
  const script = name => /\.[cm]?jsx?$/.test(name)
  const entry = [selected, main, 'index.js'].find(name => sources.has(name) && script(name))
    ?? [...sources.keys()].find(script)
  const active = entry ?? (sources.has('package.json') ? 'package.json' : sources.keys().next().value)
  const install = installPrefix(pkg, sources.has('package-lock.json'))
  const scripts = pkg.scripts ?? {}
  if (scripts.start) return { active, command: install + 'npm start', scripted: true }
  if (scripts.dev) return { active, command: install + 'npm run dev', scripted: true }
  if (!entry && scripts.test) return { active, command: install + 'npm test', scripted: true }
  const program = entry?.endsWith('.jsx') ? 'rolldown' : 'node'
  return { active, command: entry ? install + program + ' ' + quote('./' + entry) : 'ls' }
}

function npmRun(name) {
  const arg = /^[a-zA-Z0-9_][\w:.-]*$/.test(name) ? name : quote(name)
  return 'npm run ' + (name.startsWith('-') ? '-- ' : '') + arg
}

function runFromRoot(command) {
  run(cwd === '/home' ? command : 'cd /home && ' + command)
}

function listScripts() {
  const pkg = manifest()
  const scripts = document.querySelector('#scripts')
  scripts.replaceChildren()
  const install = installPrefix(pkg, Object.hasOwn(files, 'package-lock.json'))
  const needsInstall = install && !Object.keys(files).some(name => name.startsWith('node_modules/'))
  for (const [name, script] of Object.entries(pkg.scripts ?? {})) {
    if (typeof script !== 'string') continue
    const button = document.createElement('button')
    const description = document.createElement('span')
    const command = npmRun(name)
    button.textContent = command
    button.dataset.command = needsInstall ? install + command : command
    button.title = button.dataset.command
    button.disabled = busy
    button.onclick = () => runFromRoot(button.dataset.command)
    description.textContent = script
    scripts.append(button, description)
  }
}

runExampleButton.addEventListener('click', runExample)
for (const { id, label } of examples) picker.append(new Option(label, id))
picker.addEventListener('change', selectExample)
picker.selectedIndex = 0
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
    if (temporary) return location.reload()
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
function capture() {
  const sources = new Map(Object.entries(files).filter(([name]) => !dependency(name)))
  for (const [name, content] of dirty) sources.set(name, content)
  const custom = projectCommand.value
  const selection = [editor.selectionStart, editor.selectionEnd]
  const defaults = projectDefaults(sources, active)
  return { files: sources, active: active ?? defaults.active, selection, custom, command: custom || defaults.command }
}

function lock(value, freeze) {
  switching = value && freeze
  setBusy(value, value ? 'Checkpoints…' : undefined)
  editor.readOnly = switching || !active || !editable(active)
  projectCommand.disabled = resetButton.disabled = value
}

async function prepare(stopJobs) {
  if (stopJobs) {
    clearTimeout(watchTimer)
    execute.stopAll()
  } else if (!serverPid() && !execute.watching()) return
  // Collect pending server writes without sending stale editor text to a watcher.
  const data = await execute('')
  syncFiles(data.files)
}

async function restore(snapshot) {
  const data = await execute.replace(Object.fromEntries(snapshot.files))
  if (data.failed) throw Error(data.text)
  server.reset()
  preview.hidden = serverHome.hidden = true
  preview.removeAttribute('src')
  preview.removeAttribute('srcdoc')
  removePreview()
  dirty.clear()
  files = data.files
  cwd = data.cwd
  bins = data.bins
  document.querySelector('#prompt').textContent = prompt()
  projectCommand.value = snapshot.custom ?? ''
  shared.hidden = !projectCommand.value
  document.querySelector('#welcome').hidden = false
  listScripts()
  listFiles('')
  document.querySelector('[data-command="code src"]').parentElement.hidden = !fileList.some(name => name.startsWith('src/'))
  if (snapshot.active) selectFile(snapshot.active)
  if (snapshot.selection) editor.setSelectionRange(...snapshot.selection)
  openEditor()
  print('Switched to ' + title(snapshot))
}

document.querySelector('#open-github').onclick = () => document.querySelector('#github-dialog').showModal()
const githubInput = document.querySelector('#github-url')
const githubLink = document.querySelector('#github-link')
githubInput.oninput = () => {
  const hint = document.querySelector('#github-hint')
  githubLink.removeAttribute('href')
  hint.textContent = ''
  if (!githubInput.value.trim()) return
  try {
    githubLink.href = projectURL(githubParams(githubInput.value))
  } catch (error) {
    hint.textContent = error.message
  }
}
githubInput.onkeydown = event => {
  if (event.key !== 'Enter') return
  event.preventDefault()
  if (githubLink.hasAttribute('href')) githubLink.click()
}

launchButton.onclick = () => {
  const command = projectCommand.value.trim()
  if (command) runFromRoot(command)
}

window.addEventListener('hashchange', () => {
  if (temporary || location.hash.startsWith('#project')) location.reload()
})
start()

async function start() {
  setBusy(true, 'Starting')
  let db, storageError
  try { db = await openDatabase(starterFiles) }
  catch (error) { storageError = error }
  if (temporary) {
    saveStatus.hidden = true
    try {
      let project
      if (github) {
        setBusy(true, 'Loading GitHub…')
        project = await importGithub(params, (done, total) => {
          status.lastElementChild.textContent = 'Loading ' + done + '/' + total
        })
      } else if (params.has('checkpoint') && !params.has('embed')) {
        project = await loadCheckpoint(db, params.get('checkpoint'))
      } else project = await readHash(location.hash)
      if (!project) throw Error('Missing checkpoint')
      dirty = project.files
      files = Object.fromEntries(dirty)
      const defaults = projectDefaults(dirty, project.active)
      active = project.active ?? defaults.active
      document.querySelector('#temporary').hidden = false
      const command = project.command ?? defaults.command
      shared.hidden = defaults.scripted && command === defaults.command && !params.has('command')
      if (!shared.hidden) projectCommand.value = command
      if (project.name || project.label) document.querySelector('h1').textContent = document.title = title(project)
      resetDialog.querySelector('#reset-description').textContent = 'Discard edits in this tab and reopen the original copy?'
    } catch (error) {
      execute.dispose()
      document.body.textContent = github ? 'GitHub import failed. ' + error.message + ' ' : 'This project link is invalid, too large or unavailable in this browser. '
      const home = document.createElement('a')
      home.href = '/'
      home.textContent = 'Open playground'
      document.body.append(home)
      return
    }
  } else try {
    const project = await openProject(db, starterFiles, saveStatus)
    dirty = project.files
    files = Object.fromEntries(dirty)
    persist = project.save
    resetProject = project.reset
  } catch {
    resetDialog.querySelector('#reset-description').textContent = 'Storage is unavailable. Reloading will discard changes, installed packages and terminal history in this tab. Saved files cannot be cleared.'
    saveStatus.textContent = storageError?.name === 'VersionError' ? storageError.message :
      'Storage unavailable · Changes last until reload'
  }
  resetButton.disabled = false
  if (!temporary) try { active = sessionStorage.getItem('active-file') } catch {}
  let checkpoints
  if (db && (temporary || persist)) try {
    const key = temporary ? await projectKey(params, location.hash) : 'local'
    checkpoints = await openHistory(db, key, capture())
    if (!temporary && checkpoints.current.id) {
      active ||= checkpoints.current.active
      projectCommand.value = checkpoints.current.custom
      shared.hidden = !projectCommand.value
    }
  } catch (error) {
    print('Checkpoints unavailable. ' + error.message, 'error')
  }
  controls = checkpointControls(checkpoints, { capture, prepare, restore, lock })
  busy = false
  await run('')
  if (checkpoints?.current.selection && !checkpoints.modified && active === checkpoints.current.active) {
    editor.setSelectionRange(...checkpoints.current.selection)
  }
  if (temporary) openEditor()
  if (!compact.matches && document.activeElement === document.body) input.focus()
  document.querySelector('[data-command="code src"]').parentElement.hidden = !fileList.some(name => name.startsWith('src/'))
  if (!temporary && installPrefix(manifest())) print('Run npm install to restore dependencies.')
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
