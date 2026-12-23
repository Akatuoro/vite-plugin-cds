import { projectHash, reportFile, validateCommand } from './snapshots.js'
import { title } from './checkpoints.js'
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

export function dialogAction(message, task) {
  return async () => {
    message.textContent = ''
    try { await task() }
    catch (error) { message.textContent = error.message }
  }
}

export function projectDialog(capture) {
  let snapshot, lockfile, revision = 0
  const action = task => dialogAction(message, task)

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

  function tab(mode) {
    const report = mode === 'report'
    reportFields.hidden = !report
    get('download-report').hidden = !report
    for (const name of ['share', 'report']) get(name + '-tab').setAttribute('aria-pressed', name === mode)
    get('link').textContent = report ? 'Create report link' : 'Create link'
    resetResult()
  }

  function openDialog(mode, project = capture()) {
    snapshot = project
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
    dialog.showModal()
    tab(mode)
  }

  get('snapshots').onclick = () => openDialog('share')
  get('open-report').onclick = () => window.open(projectURL('?report'), '_blank', 'noopener')
  get('report-bug').onclick = () => openDialog('report')
  get('report-tab').onclick = () => tab('report')
  get('share-tab').onclick = () => tab('share')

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

  return {
    share: project => openDialog('share', project),
    report(request, observed, port) {
      const project = capture(port)
      openDialog('report', { ...project, report: { ...project.report, request, observed } })
    },
  }
}
