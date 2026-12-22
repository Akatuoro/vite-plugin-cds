import { legacyCheckpoints, projectHash, validateCommand } from './snapshots.js'
import { differences, title } from './checkpoints.js'

export function projectURL(search = '') {
  const url = new URL('/', location.origin)
  url.search = search
  return url
}

const get = id => document.getElementById(id)
const dialog = get('projects')
const message = dialog.querySelector('[role=alert]')
const launch = get('launch')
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
  let snapshot
  function action(task) {
    return async () => {
      message.textContent = ''
      try { await task() }
      catch (error) { message.textContent = error.message }
    }
  }

  function resetResult() {
    result.value = ''
    result.parentElement.hidden = get('copy').hidden = true
    get('copy').textContent = 'Copy'
    dialog.querySelector('summary').textContent = included.querySelectorAll(':checked').length +
      ' of ' + snapshot.files.size + ' entries selected'
  }
  launch.oninput = included.oninput = resetResult

  function tab(history) {
    message.textContent = ''
    get('sharing').hidden = history
    get('timeline').hidden = !history
    get('history-tab').setAttribute('aria-pressed', history)
    get('share-tab').setAttribute('aria-pressed', !history)
  }

  function openDialog(compareMode, project = capture()) {
    snapshot = project
    get('history-tab').hidden = Boolean(project.id)
    get('share-tab').textContent = project.id ? 'Share checkpoint' : 'Share'
    get('share-source').hidden = !project.id
    get('share-source').textContent = project.id ? title(project) : ''
    launch.value = snapshot.command
    included.replaceChildren()
    for (const name of [...snapshot.files.keys()].sort()) {
      const row = document.createElement('label')
      const box = document.createElement('input')
      box.type = 'checkbox'
      box.value = name
      box.checked = !/(^|\/)(\.env[^/]*|\.npmrc|\.netrc|id_rsa|id_ed25519|[^/]*\.(pem|key|p12))$/i.test(name)
      row.append(box, name)
      included.append(row)
    }
    resetResult()
    dialog.showModal()
    if (compareMode) return timeline()
    tab(false)
  }

  get('snapshots').onclick = () => openDialog(false)
  get('history-tab').disabled = !history
  get('checkpoints').onclick = action(() => openDialog(true))

  function command() {
    validateCommand(launch.value)
    return launch.value.trim()
  }

  async function share(embed) {
    const files = new Map([...included.querySelectorAll(':checked')].map(box => [box.value, snapshot.files.get(box.value)]))
    const url = projectURL(embed ? '?embed' : '')
    url.hash = await projectHash({ ...snapshot, files, command: command() })
    result.value = embed ? '<iframe title="Node Playground" src="' + url.href +
      '" allow="cross-origin-isolated" width="100%" height="600"></iframe>' : url.href
    result.parentElement.hidden = get('copy').hidden = false
    get('copy').textContent = 'Copy'
    result.select()
  }
  get('link').onclick = action(() => share(false))
  get('embed').onclick = action(() => share(true))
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
    if (history.local) {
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
  return project => openDialog(false, project)
}
