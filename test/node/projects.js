import { legacyCheckpoints, projectHash, reportFile, validateCommand } from './snapshots.js'
import { differences, title } from './checkpoints.js'
import { containsCredentials } from './requests.js'
import { reportSetup } from './commands.js'
import { projectRoot } from '../../node/runtime/project-paths.js'

export function projectURL(search = '') {
  const url = new URL('/', location.origin)
  url.search = search
  return url
}

export function badgeMarkdown(url) {
  const badge = projectURL()
  badge.pathname = '/playground/run-in-browser.svg'
  return '[![Run in browser](' + badge.href + ')](' + url.href + ')'
}

const get = id => document.getElementById(id)
const dialog = get('projects')
const message = dialog.querySelector('[role=alert]')
const launch = get('launch')
const installOnce = get('install-once')
const lockOption = get('lock-option')
const reportFields = get('report-fields')
const request = get('report-request')
const result = get('result')
const included = get('included')
const [base, target] = get('compare').querySelectorAll('select')
const changes = get('changes')
const fork = get('compare').querySelector('a')

function describe(data) {
  if (data === undefined) return 'File absent'
  if (data === null) return 'Empty folder'
  return typeof data === 'string' ? data : 'Binary · ' + data.length + ' bytes'
}

function compare(left, right) {
  changes.replaceChildren()
  for (const name of differences(left, right).sort()) {
    const kind = !left.has(name) ? 'Added' : !right.has(name) ? 'Deleted' : 'Changed'
    changes.add(new Option(kind + ' · ' + name, name))
  }
  changes.disabled = !changes.length
  get('versions').hidden = !changes.length
  if (!changes.length) changes.add(new Option('No file differences'))
  const [before, after] = get('versions').children
  changes.onchange = () => {
    before.textContent = describe(left.get(changes.value))
    after.textContent = describe(right.get(changes.value))
  }
  changes.onchange()
}

export function projectDialog(capture, history, setCommand) {
  let snapshot, lockfile, revision = 0
  function action(task) {
    return async () => {
      message.textContent = ''
      try { await task() }
      catch (error) { message.textContent = error.message }
    }
  }

  function resetResult() {
    revision++
    message.textContent = ''
    result.value = ''
    get('share-result').hidden = true
    get('open-link').removeAttribute('href')
    get('copy').textContent = 'Copy'
    const plan = reportSetup(launch.value)
    get('setup-field').hidden = !plan
    if (plan) get('setup-hint').textContent = installOnce.checked
      ? 'The first run needs npm access. Later runs use ' + plan.run + ' in ' + projectRoot + plan.dir + '.'
      : 'Reproduce will run the entire command every time, including npm setup.'
    lockOption.hidden = reportFields.hidden || !lockfile
    if (lockfile) {
      get('toggle-lock').textContent = lockfile.checked ? 'Shorten link' : 'Restore lockfile'
      lockOption.querySelector('span').textContent = lockfile.checked
        ? 'Omit package-lock.json and use npm install. Versions may change.'
        : 'Using npm install without package-lock.json. Versions may change.'
    }
    dialog.querySelector('summary').textContent = included.querySelectorAll(':checked').length +
      ' of ' + snapshot.files.size + ' entries selected'
  }
  // Only offer to change a plain npm ci prefix. Keep the command and the
  // actual file selection in sync so the author reviews exactly what travels.
  function findLockfile(previous) {
    const plan = reportSetup(launch.value)
    if (!plan?.local) return
    const prefix = plan.dir ? plan.dir.slice(1) + '/' : ''
    const path = prefix + 'package-lock.json'
    if (previous?.value === path && !previous.checked && plan.setup.endsWith('npm install')) return previous
    if (!plan.setup.endsWith('npm ci')) return
    if (snapshot.files.has(prefix + 'npm-shrinkwrap.json') || !(snapshot.files.get(path)?.length > 8192)) return
    return [...included.querySelectorAll('input')].find(box => box.value === path)
  }
  launch.oninput = () => {
    lockfile = findLockfile(lockfile)
    resetResult()
  }
  included.oninput = event => {
    if (event.target === lockfile && !reportFields.hidden) {
      launch.value = launch.value.replace(/\bnpm (ci|install)(?=\s+&&)/, lockfile.checked ? 'npm ci' : 'npm install')
    }
    resetResult()
  }
  get('toggle-lock').onclick = action(async () => {
    const generated = result.value
    lockfile.click()
    if (generated) await share('link')
  })
  reportFields.oninput = resetResult

  function describeCheck() {
    const http = Boolean(request.value.trim())
    get('status-field').hidden = !http
    get('exit-field').hidden = http
    get('expected').placeholder = http ? 'Text in the response body' : 'Text the command should print'
    get('report-help').textContent = http
      ? 'Reproduce runs the command, sends this request to a sandbox server and checks its response. Use a localhost URL to select a port.'
      : 'Reproduce checks the exit code and looks for the expected text in the output.'
  }
  request.oninput = describeCheck

  // The Bug report and Checkpoints UI is experimental. Either can move out of the Share dialog.
  function tab(history, report = false) {
    message.textContent = ''
    get('sharing').hidden = history
    get('timeline').hidden = !history
    reportFields.hidden = !report
    get('download-report').hidden = !report
    get('report-tab').setAttribute('aria-pressed', report)
    get('history-tab').setAttribute('aria-pressed', history)
    get('share-tab').setAttribute('aria-pressed', !history && !report)
    get('link').textContent = report ? 'Create report link' : 'Create link'
    resetResult()
  }

  function openDialog(compareMode, project = capture(), reportMode = false) {
    snapshot = project
    get('history-tab').hidden = Boolean(project.id)
    get('share-tab').textContent = project.id ? 'Share checkpoint' : 'Share'
    get('share-source').hidden = !project.id
    get('share-source').textContent = project.id ? title(project) : ''
    launch.value = snapshot.command
    installOnce.checked = snapshot.report?.installOnce ?? true
    get('report-title').value = snapshot.report?.title ?? snapshot.name ?? ''
    get('observed').value = snapshot.report?.observed ?? ''
    get('expected').value = snapshot.report?.expected ?? ''
    get('expected-status').value = snapshot.report?.status ?? ''
    get('expected-exit').value = snapshot.report?.exitCode ?? ''
    request.value = snapshot.report?.request ?? ''
    describeCheck()
    included.replaceChildren()
    for (const name of [...snapshot.files.keys()].sort()) {
      const row = document.createElement('label')
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.value = name
      const credential = /(^|\/)(\.env[^/]*|\.npmrc|\.netrc|id_rsa|id_ed25519|[^/]*\.(pem|key|p12))$/i.test(name)
      box.checked = !credential && !(/\.(http|rest)$/i.test(name) && containsCredentials(snapshot.files.get(name)))
      row.append(box, name)
      included.append(row)
    }
    lockfile = findLockfile()
    resetResult()
    dialog.showModal()
    if (compareMode) return timeline()
    tab(false, reportMode)
  }

  get('snapshots').onclick = () => openDialog(false)
  get('open-report').onclick = () => window.open(projectURL('?report'), '_blank', 'noopener')
  get('report-bug').onclick = () => openDialog(false, capture(), true)
  get('report-tab').onclick = () => tab(false, true)
  get('history-tab').disabled = !history
  get('checkpoints').onclick = action(() => openDialog(true))

  function command() {
    validateCommand(launch.value)
    return launch.value.trim()
  }

  async function share(format) {
    const id = ++revision
    const files = new Map([...included.querySelectorAll(':checked')].map(box => [box.value, snapshot.files.get(box.value)]))
    const url = projectURL(format === 'embed' ? '?embed' : '')
    const report = reportFields.hidden ? undefined : {
      title: get('report-title').value.trim(), observed: get('observed').value.trim(),
      expected: get('expected').value, request: request.value.trim() ? request.value : '',
      status: request.value.trim() && get('expected-status').value ? get('expected-status').valueAsNumber : undefined,
      exitCode: !request.value.trim() && get('expected-exit').value ? get('expected-exit').valueAsNumber : undefined,
      installOnce: reportSetup(launch.value) ? installOnce.checked : undefined,
    }
    const project = { ...snapshot, files, command: command(), report }
    if (format === 'download-report') {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(reportFile(project, projectURL('?report').href))
      link.download = 'playground-report.json'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 5000)
      return
    }
    url.hash = await projectHash(project)
    if (revision !== id) return
    result.value = format === 'embed' ? '<iframe title="Node Playground" src="' + url.href +
      '" allow="cross-origin-isolated" width="100%" height="600"></iframe>' :
      format === 'badge' ? badgeMarkdown(url) : url.href
    get('share-result').hidden = false
    get('open-link').href = url.href
    get('open-link').textContent = report ? 'Open report ↗' : 'Open link ↗'
    get('link-size').textContent = url.href.length.toLocaleString() + ' characters' +
      (url.href.length > 8000 ? ' · Some apps truncate long links.' : ' · No upload')
    get('copy').textContent = 'Copy'
    result.select()
    get('share-result').scrollIntoView({ block: 'nearest' })
  }
  for (const format of ['link', 'embed', 'badge', 'download-report']) get(format).onclick = action(() => share(format))
  get('copy').onclick = action(async () => {
    result.select()
    await navigator.clipboard.writeText(result.value)
    get('copy').textContent = 'Copied'
  })

  async function refresh() {
    const key = base.value
    const other = target.value
    fork.href = projectURL(new URLSearchParams({ checkpoint: key }))
    const saved = await history.get(key)
    const current = other ? await history.get(other) : snapshot
    if (key !== base.value || other !== target.value) return
    if (!saved || !current) throw Error('Checkpoint unavailable. Reopen Checkpoints.')
    fork.textContent = 'Open copy of ' + title(saved) + ' ↗'
    compare(saved.files, current.files)
  }

  async function timeline() {
    tab(true)
    get('compare').hidden = true
    await history.refresh()
    const points = history.list
    if (history.project === 'local') {
      for (const id of (await legacyCheckpoints('list')).reverse()) {
        const [time, , name] = JSON.parse(id)
        points.push({ id, time, name })
      }
    }
    base.replaceChildren()
    target.replaceChildren(new Option('Current project', ''))
    for (const point of points) {
      const label = title(point) + ' · ' + new Date(Number(point.time)).toLocaleString()
      base.add(new Option(label, point.id))
      target.add(new Option(label, point.id))
    }
    if (!points.length) return
    if (history.points.has(history.current.id)) base.value = history.current.id
    get('compare').hidden = false
    await refresh()
  }
  base.onchange = target.onchange = action(refresh)
  get('history-tab').onclick = action(timeline)
  get('share-tab').onclick = () => tab(false)
  get('save-point').onclick = action(async () => {
    const field = get('checkpoint-name')
    const launchCommand = command()
    const latest = capture()
    const custom = launchCommand !== latest.command ? launchCommand : latest.custom
    await history.create({ ...latest, command: launchCommand, custom }, field.value.trim())
    setCommand(custom)
    snapshot = capture()
    field.value = ''
    await timeline()
  })
  get('remove-point').onclick = action(async () => {
    if (!confirm('Delete ' + base.selectedOptions[0].text + '?')) return
    await history.remove(base.value, capture())
    await timeline()
  })
  return {
    share: project => openDialog(false, project),
    report(request, observed, port) {
      const project = capture(port)
      openDialog(false, { ...project, report: { ...project.report, request, observed } }, true)
    },
  }
}
