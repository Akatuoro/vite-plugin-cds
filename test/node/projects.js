import { checkpoints, projectHash, validateCommand } from './snapshots.js'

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

function equal(a, b) {
  return a === b || (a instanceof Uint8Array && b instanceof Uint8Array &&
    a.length === b.length && a.every((byte, i) => byte === b[i]))
}

function compare(left, right) {
  changes.replaceChildren()
  for (const name of [...new Set([...left.keys(), ...right.keys()])].sort()) {
    if (equal(left.get(name), right.get(name))) continue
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

export function projectDialog(capture) {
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

  function openDialog(history) {
    snapshot = capture()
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
    if (history) return timeline()
    tab(false)
  }

  get('snapshots').onclick = () => openDialog(false)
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
    const saved = await checkpoints('get', key)
    const current = other ? await checkpoints('get', other) : snapshot
    if (key !== base.value || other !== target.value) return
    if (!saved || !current) throw Error('Checkpoint unavailable. Reopen Checkpoints.')
    fork.textContent = 'Open copy of ' + saved.name + ' ↗'
    compare(saved.files, current.files)
  }

  async function timeline() {
    tab(true)
    get('compare').hidden = true
    const keys = (await checkpoints('list')).reverse()
    base.replaceChildren()
    target.replaceChildren(new Option('Current project', ''))
    for (const key of keys) {
      const [time, , name] = JSON.parse(key)
      const title = name + ' · ' + new Date(Number(time)).toLocaleString()
      base.add(new Option(title, key))
      target.add(new Option(title, key))
    }
    if (!keys.length) return
    get('compare').hidden = false
    await refresh()
  }
  base.onchange = target.onchange = action(refresh)
  get('history-tab').onclick = action(timeline)
  get('share-tab').onclick = () => tab(false)
  get('save-point').onclick = action(async () => {
    const field = get('checkpoint-name')
    const name = field.value.trim() || 'Checkpoint'
    const key = JSON.stringify([Date.now(), crypto.randomUUID(), name])
    await checkpoints('save', key, { ...snapshot, command: command(), name })
    field.value = ''
    await timeline()
  })
  get('remove-point').onclick = action(async () => {
    if (!confirm('Delete ' + base.selectedOptions[0].text + '?')) return
    await checkpoints('delete', base.value)
    await timeline()
  })
}
