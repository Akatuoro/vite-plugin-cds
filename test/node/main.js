import { highlight } from './syntax.js'
import { createExplorer } from './explorer.js'
import { compact, showOutput, openEditor, removePreview, scrollOutput } from './workspace.js'
import { developerTools } from './devtools.js'
import { githubParams, importGithub } from './github.js'
import { projectURL, projectDialog, badgeMarkdown } from './projects.js'
import { manifest, installPrefix, npmRun, projectDefaults, projectCommand as suggestCommand, restoreCommand, launchCommand, reportSetup } from './commands.js'
import { packageSpec, npmProject } from './npm.js'
import { readHash } from './snapshots.js'
import { chooseReport, showReport, reproduce } from './reproduction.js'
import { installedSetup, openReportSetup } from './report-setup.js'
import { openDatabase, openProject, installationStore, collectInstallations, listSessions } from './storage.js'
import { sessionControls, selectedSession, sessionLabel } from './sessions.js'
import { openHistory, checkpointCopy, projectKey, title } from './checkpoints.js'
import { checkpointControls } from './history.js'
import { httpFrame } from './http-frame.js'
import { offlineRuntime, previewWorker, preparePreviews, previewToken } from './offline.js'
import starter from './examples/server.js?raw'
import { examples } from './examples.js'
import { fetchOrigins } from './fetch-origins.js'
import { createRuntime } from '../../node/runtime/index.js'
import { homeDirectory, inProject, projectRoot, savedDirectory } from '../../node/runtime/project-paths.js'

const params = new URLSearchParams(location.search)
const github = params.has('github') || params.has('gist')
const temporary = github || params.has('npm') || params.has('report') || location.hash.startsWith('#project') || params.has('checkpoint') || params.has('embed')
let db, session, sessions, reportCache, prepared, installations = []
const sessionId = temporary ? undefined : selectedSession(params)
const viewKey = name => sessionId === 'local' ? name : name + ':' + (sessionId ?? 'temporary')
const shared = document.querySelector('#shared')
const projectCommand = shared.querySelector('input')
const launchButton = shared.querySelector('button')
const installButton = document.querySelector('#restore-install')
const input = document.querySelector('footer form input')
const editor = document.querySelector('.source textarea')
const log = document.querySelector('[role="log"]')
const picker = document.querySelector('#example')
const runExampleButton = document.querySelector('#run-example')
const status = document.querySelector('#status')
const syntax = document.querySelector('.syntax pre')
const lineNumbers = document.querySelector('#line-numbers')
const preview = document.querySelector('iframe')
const server = httpFrame(preview)
const serverHome = document.querySelector('#server-home')
// Temporary projects keep their own changes in memory until "Keep as session".
// Home entries never go through the project snapshot or the share dialog.
const homeChanges = new Map()
const execute = createRuntime({
  commandTimeout: 120000,
  inspectDatabases: true,
  installationStore: image => db ? installationStore(db, image, session?.id) : Promise.reject(Error('Browser storage unavailable')),
  onNetwork: event => tools.capture(event),
  fetchOrigins,
  print,
  preview: { ...server.controls, ensureWorker: previewWorker,
    offlineVite: () => temporary ? reportCache?.viteToken : previewToken(db, session, true) },
  onFiles: syncFiles,
  onHome(changes, background) {
    for (const [name, entry] of changes) {
      if (temporary && entry === undefined) homeChanges.delete(name)
      else homeChanges.set(name, entry)
    }
    if (background) save([])
  },
})

const newFile = document.querySelector('#new-file')
const renameFile = document.querySelector('#rename-file')
const deleteFile = document.querySelector('#delete-file')
const stop = document.querySelector('#stop')
const saveStatus = document.querySelector('#save-status')
let persist, saving, controls, projects, checkpoints, switching = false
function save(changes, flush = false) {
  controls?.changed(changes, installations)
  if (!persist) return
  const state = view()
  // Typing in the editor should never walk thousands of dependency files.
  let label = session.label
  if (state.cwd !== session.state?.cwd || state.report !== session.state?.report ||
      changes.some(([name]) => /(^|\/)package\.json$/.test(name))) {
    label = sessionLabel(capture())
    sessions?.update(label)
  }
  session.state = state
  saving = persist(changes, { state, label }, flush, homeChanges)
  homeChanges.clear()
  return saving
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
let report
let checking
let lastLaunch
const launches = new Map()
let cwd = projectRoot
let files = {}
let fileList = []
let root = ''
let busy = true
let running = false
let workerFailed = false
const explorer = createExplorer({
  selectFile, changeFile, run, dependency, fileType, folderKey: viewKey('explorer-folders'),
  isBusy: () => busy, active: () => active,
})
const tools = developerTools(execute, {
  files: () => capture().files,
  async save(content, base = 'requests', ext = 'http') {
    let to = base + '.' + ext
    for (let n = 2; Object.hasOwn(files, to) || dirty.has(to); n++) to = base + '-' + n + '.' + ext
    await changeFile({ to, content })
    openEditor()
    return to
  },
  report: (request, observed, port) => projects.report(request, observed, port),
})

function prompt() {
  const directory = cwd === homeDirectory || cwd.startsWith(homeDirectory + '/') ? '~' + cwd.slice(homeDirectory.length) : cwd
  return directory.replace(/\/$/, '') + '/ $'
}

function setBusy(value, label) {
  busy = value
  controls?.busy(value)
  sessions?.busy(value)
  document.querySelector('#checkpoints').disabled = !controls || value
  document.querySelector('#snapshots').disabled = document.querySelector('#report-bug').disabled = launchButton.disabled = value
  input.disabled = false
  picker.disabled = runExampleButton.disabled = value
  for (const button of document.querySelectorAll('[data-command]')) button.disabled = value
  updateActions()
  status.dataset.state = workerFailed ? 'error' : value ? 'busy' : 'ready'
  status.lastElementChild.textContent = label ?? (value ? 'Running' : 'Ready')
  if (!value) updateSetup()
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
    try { sessionStorage.setItem(viewKey('active-file'), name ?? '') } catch {}
  }
  explorer.select(name, changed)
  document.querySelector('#filename').textContent = name ?? 'No file selected'
  const parts = name?.split('/') ?? []
  document.querySelector('#current-name').textContent = parts.pop() ?? 'playground'
  document.querySelector('#breadcrumb').textContent = ['playground', ...parts].join('  ›  ')
  document.querySelector('#current-type').textContent =
    document.querySelector('#file-type').textContent = name ? fileType(name) : ''
  const readOnly = !name || !editable(name)
  document.querySelector('#run-request').hidden = readOnly || !/\.(?:http|rest)$/i.test(name)
  editor.readOnly = switching || readOnly
  document.querySelector('#editor-mode').textContent = name && readOnly ? 'Read only' : ''
  const content = name ? dirty.get(name) ?? files[name] : ''
  const value = typeof content === 'string' ? content : 'Binary file'
  const edited = editor.value !== value
  if (edited) editor.value = value
  if (changed) editor.scrollTop = editor.scrollLeft = 0
  updateActions()
  if (changed || edited) paintEditor()
  if (changed && !busy && !temporary) save([])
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
  if (report?.installOnce && /(^|\/)(package(-lock)?\.json|npm-shrinkwrap\.json|\.npmrc)$/.test(active)) updateSetup()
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
  tools.browser()
  preview.hidden = false
  document.querySelector('#build-stats').textContent = stats ? describeStats(stats) : ''
}

function describeStats({ bytes, modules }) {
  return `${bytes.toLocaleString()} B · ${modules.toLocaleString()} ${modules === 1 ? 'module' : 'modules'}`
}

function syncFiles(next, sources = {}, update = true) {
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
  listScripts()
  listFiles()
  if (update && (changes.length || homeChanges.size)) save(changes)
  return changes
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
  const data = !command && !change && (cwd !== projectRoot || installations.length)
    ? await execute.replace(sources, cwd, installations)
    : await execute(command, sources, change)
  bins = data.bins
  const changedImages = !command && !change || data.installations?.some(image =>
    !installations.some(known => known.dir === image.dir && known.id === image.id))
  installations = data.installations ?? installations
  if (data.installationError) print('Offline dependencies unavailable. ' + data.installationError, 'error')
  cwd = data.cwd
  if (data.launch) {
    lastLaunch = launchCommand(data.launch)
    for (const port of data.ports) launches.set(port, lastLaunch)
  } else if (command && !serverPid()) {
    const [program, ...args] = command.split(/\s+/)
    lastLaunch = launchCommand({ program, args, cwd }) ?? lastLaunch
  }
  document.querySelector('#prompt').textContent = prompt()
  const previous = active
  const changes = syncFiles(data.files, sources, false)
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
    tools.browser()
    document.querySelector('#build-stats').textContent = ''
  }
  if (!change) print(data.text, data.failed ? 'error' : '')
  // A reload can abort pending IndexedDB writes. Finish the shell's save
  // before publishing Ready, including any earlier editor or watcher writes.
  if (command || change || changes.length || homeChanges.size) save(changes)
  await saving
  const owner = session ?? reportCache
  if (owner && (data.installationError || changedImages && installations.length)) {
    await preparePreviews(files, db, owner, data.installationError)
  }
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
    let data
    for (const command of commands) {
      data = await send(command)
      if (data.failed) break
    }
    return data
  } catch (error) {
    workerFailed = true
    print(error.message, 'error')
    setBusy(true, 'Worker stopped')
  } finally {
    running = Boolean(checking)
    if (!workerFailed && !checking) {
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
  if (cwd !== projectRoot) commands.unshift('cd ' + projectRoot)
  if ((await run(...commands))?.failed === false) selectFile(example.file)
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
  document.querySelector('#welcome').hidden = !report
  document.querySelector('#issue-result').hidden = true
}
document.querySelector('#clear').addEventListener('click', clearOutput)
for (const button of document.querySelectorAll('[data-command]')) {
  button.onclick = () => {
    if (!compact.matches) input.focus()
    run(button.dataset.command)
  }
}
function updateActions() {
  for (const id of ['run-request', 'http-save', 'http-report', 'open-tools']) document.getElementById(id).disabled = busy
  installButton.disabled = busy
  newFile.disabled = busy || dependency(root)
  renameFile.hidden = deleteFile.hidden = !active || dependency(active)
  renameFile.disabled = deleteFile.disabled = busy
  stop.hidden = !running && !serverPid()
  stop.textContent = running ? 'Stop' : 'Stop server'
  stop.setAttribute('aria-label', stop.textContent)
}

function runFromRoot(command) {
  return run(cwd === projectRoot ? command : 'cd ' + projectRoot + ' && ' + command)
}

function listScripts() {
  const pkg = manifest(dirty.get('package.json') ?? files['package.json'])
  const restore = !temporary && restoreCommand(files, bins, cwd, lastLaunch)
  installButton.hidden = !restore
  installButton.textContent = restore ? 'Restore dependencies · ' + restore : ''
  installButton.onclick = () => run(restore)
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
    try { sessionStorage.removeItem(viewKey('active-file')) } catch {}
    try { localStorage.removeItem(viewKey('explorer-folders')) } catch {}
    // Reload also tears down the workers, previews and terminal history.
    location.reload()
  } catch {
    resetDialog.querySelector('[role=alert]').textContent = 'Could not reset the saved project. Please try again.'
    resetButton.disabled = false
    for (const button of buttons) button.disabled = false
  }
}
function view(port) {
  const selection = [editor.selectionStart, editor.selectionEnd]
  const launch = port ? launches.get(port) : lastLaunch?.cwd === cwd ? lastLaunch : undefined
  return { active, selection, cwd: inProject(cwd) ? cwd : projectRoot, custom: projectCommand.value, report, launch, installations, prepared }
}

function capture(port) {
  const sources = new Map(Object.entries(files).filter(([name]) => !dependency(name)))
  for (const [name, content] of dirty) sources.set(name, content)
  const state = view(port)
  const command = state.custom || suggestCommand(sources, active, cwd, state.launch)
  return { ...state, files: sources, active: active ?? projectDefaults(sources, active).active, command }
}

function lock(value, freeze, label = 'Checkpoints…') {
  switching = value && freeze
  setBusy(value, value ? label : undefined)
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
  await reportCache?.restore(snapshot)
  const data = await execute.replace(Object.fromEntries(snapshot.files), snapshot.cwd, snapshot.installations ?? [])
  if (data.failed) throw Error(data.text)
  server.reset()
  tools.reset()
  preview.hidden = serverHome.hidden = true
  preview.removeAttribute('src')
  preview.removeAttribute('srcdoc')
  removePreview()
  dirty.clear()
  files = data.files
  cwd = data.cwd
  bins = data.bins
  installations = data.installations ?? []
  prepared = snapshot.prepared
  if (data.installationError) print('Offline dependencies unavailable. ' + data.installationError, 'error')
  launches.clear()
  lastLaunch = snapshot.launch
  document.querySelector('#prompt').textContent = prompt()
  projectCommand.value = snapshot.custom ?? ''
  report = snapshot.report
  showReport(report)
  shared.hidden = !projectCommand.value
  document.querySelector('#welcome').hidden = false
  listScripts()
  listFiles('')
  document.querySelector('[data-command="code src"]').parentElement.hidden = !fileList.some(name => name.startsWith('src/'))
  if (snapshot.active) selectFile(snapshot.active)
  if (snapshot.selection) editor.setSelectionRange(...snapshot.selection)
  openEditor()
  if (session) sessions?.update(sessionLabel(snapshot))
  await save([])
  if ((session || reportCache) && installations.length) await preparePreviews(files, db, session ?? reportCache, data.installationError)
  print('Switched to ' + title(snapshot))
}

const sourceDialog = document.querySelector('#github-dialog')
const sourceInput = document.querySelector('#github-url')
const sourceLink = document.querySelector('#github-link')
const badge = document.querySelector('#source-badge')
const markdown = badge.querySelector('input')
const copyBadge = document.querySelector('#copy-badge')
const hint = document.querySelector('#github-hint')
function openSource(npm) {
  sourceDialog.querySelector('h2').textContent = npm ? 'Try an npm package' : 'Open from GitHub'
  sourceDialog.querySelector('label').textContent = npm ? 'Package name and optional version' : 'Public repository, folder or Gist URL'
  sourceInput.type = npm ? 'text' : 'url'
  sourceInput.placeholder = npm ? 'express@5.2.1' : 'https://github.com/owner/repo'
  sourceInput.value = npm ? params.get('npm') ?? '' : ''
  sourceInput.oninput = () => {
    const value = sourceInput.value.trim()
    sourceLink.removeAttribute('href')
    badge.hidden = true
    hint.textContent = ''
    copyBadge.textContent = 'Copy Markdown'
    if (!value) return
    try {
      if (npm) packageSpec(value)
      const url = projectURL(npm ? new URLSearchParams({ npm: value }) : githubParams(value))
      sourceLink.href = url.href
      markdown.value = badgeMarkdown(url)
      badge.hidden = false
    } catch (error) {
      hint.textContent = error.message
    }
  }
  sourceInput.oninput()
  badge.open = false
  sourceDialog.showModal()
}
document.querySelector('#open-github').onclick = () => openSource(false)
document.querySelector('#open-npm').onclick = () => openSource(true)
sourceInput.onkeydown = event => {
  if (event.key !== 'Enter') return
  event.preventDefault()
  if (sourceLink.hasAttribute('href')) sourceLink.click()
}
copyBadge.onclick = async () => {
  markdown.select()
  try {
    await navigator.clipboard.writeText(markdown.value)
    copyBadge.textContent = 'Copied'
  } catch { hint.textContent = 'Copy the selected Markdown to your README.' }
}

async function setupFor(command) {
  const plan = report?.installOnce && reportSetup(command)
  if (!plan) return
  const installed = prepared && await installedSetup(plan, capture().files, installations)
  return { ...plan, ready: Boolean(installed && prepared === installed.prepared) }
}

let setupRevision = 0
async function updateSetup() {
  const id = ++setupRevision
  const hint = document.getElementById('issue-setup')
  const plan = await setupFor(projectCommand.value)
  if (id !== setupRevision) return
  hint.hidden = !plan
  if (!plan) return
  hint.dataset.ready = String(plan.ready)
  hint.textContent = plan.ready
    ? 'Dependencies ready · Runs ' + plan.run + ' in ' + projectRoot + plan.dir
    : 'Install once · ' + plan.setup + ' · Then run ' + plan.run + ' in ' + projectRoot + plan.dir
}

async function runReport(command, signal) {
  const plan = await setupFor(command)
  signal.throwIfAborted()
  if (!plan) return send(cwd === projectRoot ? command : 'cd ' + projectRoot + ' && ' + command)
  const folder = projectRoot + plan.dir
  const here = value => cwd === folder ? value : 'cd "' + folder + '" && ' + value
  if (!plan.ready) {
    if (!navigator.onLine) throw Error('Go online and click Reproduce to install the dependencies once.')
    setBusy(true, 'Installing dependencies…')
    const setup = await send(here(plan.setup))
    signal.throwIfAborted()
    // A failed setup is never the expected exit code of the command under test.
    if (setup.failed) throw Error('Dependency installation failed. Check the terminal and retry.')
    const snapshot = capture()
    const receipt = await installedSetup(plan, snapshot.files, installations)
    prepared = receipt?.prepared
    if (receipt) {
      await save([])
      try {
        await reportCache?.save(plan, receipt, snapshot.files)
        if (reportCache && checkpoints) {
          // Installing the report is part of opening its initial state.
          // Preserve source edits, but don't create a draft just for npm.
          await reportCache.restore(checkpoints.current)
          checkpoints.reconcile(snapshot)
        }
      }
      catch { print('Could not save this setup for the next visit.', 'error') }
    }
    signal.throwIfAborted()
    setBusy(true, 'Running')
  }
  return send(here(plan.run))
}

projectCommand.addEventListener('input', updateSetup)
launchButton.onclick = async () => {
  const command = projectCommand.value.trim()
  if (!command || busy) return
  if (!report) return runFromRoot(command)
  checking = new AbortController()
  projectCommand.disabled = resetButton.disabled = true
  try {
    running = true
    showOutput()
    setBusy(true)
    execute.stopAll()
    await reproduce(report, () => runReport(command, checking.signal), execute, print, checking.signal)
    showOutput()
    // A long install or server log can push the review and rerun controls
    // out of sight. Show the verdict and keep Reproduce within reach.
    document.querySelector('.terminal-body').scrollTop = 0
    document.querySelector('#issue-result').scrollIntoView({ block: 'nearest' })
  } finally {
    running = false
    checking = undefined
    projectCommand.disabled = resetButton.disabled = false
    if (!workerFailed) setBusy(false)
  }
}

window.addEventListener('hashchange', () => {
  if (temporary || location.hash.startsWith('#project')) location.reload()
})
start()

async function start() {
  setBusy(true, 'Starting')
  // Even a temporary link can upgrade this browser's session database.
  // Update an existing offline editor before the next disconnected visit.
  if (!temporary || navigator.serviceWorker?.controller?.scriptURL.endsWith('/offline-worker.js')) {
    offlineRuntime().catch(() => {})
  }
  let source = location.hash, key
  let storageError, home = []
  try { db = await openDatabase(starterFiles) }
  catch (error) { storageError = error }
  if (temporary) {
    saveStatus.hidden = true
    try {
      let project
      if (params.has('report')) {
        if (github || params.has('npm') || params.has('checkpoint') || location.hash.startsWith('#project')) throw Error('Choose a single project source.')
        const attachment = await chooseReport()
        source = attachment.source
        project = attachment.project
      } else if (params.has('npm')) {
        if (github || params.has('checkpoint') || location.hash.startsWith('#project')) throw Error('Choose a single project source.')
        project = npmProject(params)
      } else if (github) {
        setBusy(true, 'Loading GitHub…')
        project = await importGithub(params, (done, total) => {
          status.lastElementChild.textContent = 'Loading ' + done + '/' + total
        })
      } else if (params.has('checkpoint') && !params.has('embed')) {
        project = await checkpointCopy(db, params.get('checkpoint'))
      } else project = await readHash(location.hash)
      if (!project) throw Error('Missing checkpoint')
      if (project.report) offlineRuntime().catch(() => {})
      if (db && project.report?.installOnce && !params.has('checkpoint')) {
        try {
          key = await projectKey(params, source)
          reportCache = await openReportSetup(db, key, project)
        } catch { print('Saved dependencies unavailable. Reproduce will install them again.', 'error') }
      }
      installations = project.installations ?? []
      prepared = project.prepared
      dirty = project.files
      files = Object.fromEntries(dirty)
      cwd = project.cwd ?? projectRoot
      const defaults = projectDefaults(dirty, project.active)
      active = project.active ?? defaults.active
      document.querySelector('#temporary').hidden = false
      const command = project.command ?? defaults.command
      report = project.report
      showReport(report)
      shared.hidden = !report && defaults.scripted && command === defaults.command && !params.has('command')
      if (!shared.hidden) projectCommand.value = command
      document.querySelector('#session-menu span').textContent = document.title =
        report?.title ?? (project.name || project.label ? title(project) : 'Temporary project')
      resetDialog.querySelector('#reset-description').textContent = params.has('report')
        ? 'Discard edits in this tab and choose a report file again?'
        : 'Discard edits in this tab and reopen the original copy?'
    } catch (error) {
      execute.dispose()
      document.body.textContent = params.has('npm') || params.has('report') ? error.message + ' ' :
        github ? 'GitHub import failed. ' + error.message + ' ' : 'This project link is invalid, too large or unavailable in this browser. '
      const home = document.createElement('a')
      home.href = '/'
      home.textContent = 'Open playground'
      document.body.append(home)
      return
    }
  } else try {
    const available = await listSessions(db)
    if (!available.some(item => item.id === sessionId)) {
      location.replace('/?session=' + (available.find(item => item.id === 'local') ?? available[0]).id)
      return
    }
    const project = await openProject(db, sessionId, starterFiles, saveStatus)
    session = project.session
    home = project.home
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
  if (!temporary) try { active = sessionStorage.getItem(viewKey('active-file')) } catch {}
  let state = session?.state
  function resume(state) {
    active ||= state.active
    cwd = savedDirectory(state.cwd)
    lastLaunch = state.launch && { ...state.launch, cwd: savedDirectory(state.launch.cwd) }
    installations = state.installations ?? []
    prepared = state.prepared
    projectCommand.value = state.custom ?? ''
    report = state.report
    showReport(report)
    shared.hidden = !projectCommand.value
  }
  if (state) resume(state)
  if (db && (temporary || persist)) try {
    key ??= temporary ? await projectKey(params, source) : sessionId
    checkpoints = await openHistory(db, key, capture())
    await reportCache?.restore(checkpoints.current)
    // Before sessions, the only saved working directory was on the checkpoint.
    if (!temporary && !state && checkpoints.current.id) {
      state = checkpoints.current
      resume(state)
    }
  } catch (error) {
    print('Checkpoints unavailable. ' + error.message, 'error')
  }
  if (db && (temporary || session)) {
    const restored = await execute.openHome(home)
    if (restored.failed) print('Could not restore this session’s home directory. ' + restored.text, 'error')
    sessions = sessionControls(db, session, {
      starterFiles, capture, history: checkpoints, home: homeChanges, lock,
      async flush(stopJobs = true) {
        await prepare(stopJobs)
        await save([], true)
      },
    })
    collectInstallations(db).catch(error => console.warn('Installation cleanup unavailable', error))
  }
  projectCommand.addEventListener('change', () => save([]))
  projects = projectDialog(capture, checkpoints, custom => {
    projectCommand.value = custom
    shared.hidden = !custom
    save([])
  })
  controls = checkpointControls(checkpoints, { capture, prepare, restore, lock, share: projects.share })
  busy = false
  await run('')
  if (state?.selection && active === state.active) editor.setSelectionRange(...state.selection)
  if (temporary) openEditor()
  if (temporary) document.querySelector('.terminal-body').scrollTop = 0
  else if (!compact.matches && document.activeElement === document.body) input.focus()
  document.querySelector('[data-command="code src"]').parentElement.hidden = !fileList.some(name => name.startsWith('src/'))
}

function serverPid() {
  const links = server.controls.origins
  return (links.querySelector('[aria-current]') ?? links.lastElementChild)?.dataset.pid
}

new MutationObserver(() => {
  tools.ports()
  if (!serverHome.hidden && !server.controls.origins.querySelector('[aria-current]')) {
    server.reset()
    preview.hidden = serverHome.hidden = true
    preview.removeAttribute('src')
    if (!tools.inspecting) removePreview()
  }
  updateActions()
}).observe(server.controls.origins, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-current'] })

function interrupt() {
  checking?.abort()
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
