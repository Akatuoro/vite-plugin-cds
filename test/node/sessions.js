import { manifest } from './commands.js'
import { projectRoot } from '../../node/runtime/project-paths.js'
import { listSessions, newSession, renameSession } from './storage.js'
import { deleteSession, duplicateSession, exportSession, guardSession, importSession, sessionUsage } from './session-store.js'
import { readSessionBundle } from './session-bundle.js'

const get = id => document.getElementById(id)
const menu = get('session-menu')
const popover = get('sessions')
const list = get('session-list')
const error = popover.querySelector('[role=alert]')
const open = get('open-sessions')
const dialog = get('session-dialog')
const details = get('session-details')
const confirmation = get('session-confirmation')
const message = get('session-message')
const warning = dialog.querySelector('[role=alert]')
const include = get('include-installations')
const file = get('session-file')
const remove = get('confirm-delete-session')
const restore = get('confirm-import-session')

function bytes(value) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) { value /= 1000; unit++ }
  return value.toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' ' + units[unit]
}

function count(amount, noun) {
  return amount.toLocaleString() + ' ' + noun + (amount === 1 ? '' : 's')
}

export function selectedSession(params) {
  let last
  try { last = localStorage.getItem('last-session') } catch {}
  return params.get('session') || last || 'local'
}

export function sessionLabel({ files, cwd, report }) {
  if (report) return report.title
  const root = manifest(files.get('package.json')).name
  if (typeof root === 'string' && root && root !== 'playground') return root
  const dir = cwd?.startsWith(projectRoot + '/') && cwd.slice(projectRoot.length + 1).split('/')[0]
  if (dir && files.has(dir + '/package.json')) return dir
  for (const name of files.keys()) {
    if (/^[^/]+\/package\.json$/.test(name)) return name.split('/')[0]
  }
}

function title(session) {
  return session.name || session.label || (session.id === 'local' ? 'playground' : 'Session ' + session.number)
}

export function sessionControls(db, current, { starterFiles, capture, history, home, flush, lock }) {
  if (!db) return
  const temporary = !current
  let busy, revision = 0
  const exclusive = guardSession(current)
  if (current) {
    try { localStorage.setItem('last-session', current.id) } catch {}
    // Pin each tab to its own session. A fresh visit to / resumes the last one.
    const url = new URL(location.href)
    url.searchParams.set('session', current.id)
    window.history.replaceState(window.history.state, '', url)
  }

  function update(label) {
    if (current) {
      current.label = label
      menu.querySelector('span').textContent = title(current)
      document.title = title(current) + ' · Node Playground'
    }
    menu.title = 'Sessions · ' + menu.querySelector('span').textContent
  }

  async function saveBeforeSwitch({ keep = false, stopJobs = true }) {
    await flush(stopJobs)
    if (keep || (temporary && (history?.modified || history?.points.size || home.size))) {
      const snapshot = capture()
      return newSession(db, snapshot, sessionLabel(snapshot), history, home)
    }
  }

  function navigate(id) {
    location.replace('/?session=' + encodeURIComponent(id))
  }

  async function switchTo(id, keep = false) {
    if (busy) return
    popover.hidePopover()
    if (id === current?.id && current) return
    lock(true, true, 'Switching session…')
    try {
      const saved = await saveBeforeSwitch({ keep })
      if (keep) id = saved
      id ??= await newSession(db, { files: starterFiles })
      navigate(id)
    } catch (reason) {
      lock(false)
      popover.showPopover()
      error.textContent = reason?.message || 'Could not save this session. Keep this tab open.'
    }
  }

  function showDialog(label) {
    revision++
    popover.hidePopover()
    get('session-title').textContent = label
    get('cancel-session').textContent = 'Close'
    remove.hidden = restore.hidden = confirmation.hidden = details.hidden = true
    warning.textContent = message.textContent = ''
    dialog.showModal()
  }

  async function action(label, task) {
    if (busy) return
    lock(true, true, label)
    warning.textContent = ''
    message.textContent = label
    const controls = dialog.querySelectorAll('button:enabled, input:enabled')
    for (const control of controls) control.disabled = true
    let next
    try {
      next = await task()
    } catch (reason) {
      if (reason?.name === 'QuotaExceededError') warning.textContent = 'Not enough browser storage. Free some space and try again.'
      else if (reason instanceof TypeError || reason instanceof SyntaxError || reason instanceof RangeError) {
        warning.textContent = 'Could not read the session data. The file may be damaged.'
      } else warning.textContent = reason?.message || 'Could not save this session.'
    } finally {
      if (!next) {
        message.textContent = ''
        for (const control of controls) control.disabled = false
        lock(false)
      }
    }
    if (next) navigate(next)
  }

  async function manage(session, displayName) {
    const { id } = session
    const name = title(session)
    const active = id === current?.id
    showDialog(displayName)
    const request = revision
    message.textContent = 'Measuring storage…'
    let usage
    try { usage = await sessionUsage(db, id) }
    catch (reason) {
      if (request === revision) { warning.textContent = reason.message; message.textContent = '' }
      return
    }
    if (!dialog.open || request !== revision) return
    message.textContent = ''
    details.hidden = false
    const total = usage.files + usage.home + usage.history + usage.packages
    const freed = bytes(total - usage.shared)
    const checkpoints = count(usage.checkpoints, 'checkpoint')
    get('session-files').textContent = bytes(usage.files)
    get('session-home').textContent = bytes(usage.home)
    get('session-history-label').textContent = checkpoints
    get('session-history').textContent = bytes(usage.history)
    get('session-packages').textContent = bytes(usage.packages)
    get('session-total').textContent = bytes(total)
    get('session-shared').textContent = usage.shared ? bytes(usage.shared) + ' shared with other projects. ' + freed + ' unique to this session.' : ''
    include.disabled = !usage.packages || Boolean(usage.missing)
    include.checked = !include.disabled
    if (usage.missing) warning.textContent = 'Some saved data is missing. A source-only export may still be available.'
    get('duplicate-session').onclick = () => action('Duplicating session…', async () => {
      await saveBeforeSwitch({ stopJobs: false })
      return duplicateSession(db, id, name.slice(0, 75) + ' copy')
    })
    get('export-session').onclick = () => action('Preparing download…', async () => {
      if (active) await flush(false)
      const blob = await exportSession(db, id, include.checked)
      const link = document.createElement('a')
      link.href = URL.createObjectURL(blob)
      link.download = (name.replace(/[^\p{L}\p{N}._-]+/gu, '-').slice(0, 80) || 'playground') + '.node-session'
      link.click()
      setTimeout(() => URL.revokeObjectURL(link.href), 60000)
    })
    get('delete-session').onclick = () => {
      details.hidden = true
      warning.textContent = ''
      get('session-title').textContent = 'Delete ' + displayName + '?'
      confirmation.textContent = 'Permanently remove its working files, home directory and ' + checkpoints + ' from this browser? This frees about ' + freed + '. Shared data stays available.'
      get('cancel-session').textContent = 'Cancel'
      remove.hidden = confirmation.hidden = false
      get('cancel-session').focus()
    }
    remove.onclick = () => action('Deleting session…', async () => {
      const next = await exclusive(id, () => deleteSession(db, id, starterFiles))
      const suffix = id === 'local' ? '' : ':' + id
      try {
        sessionStorage.removeItem('active-file' + suffix)
        localStorage.removeItem('explorer-folders' + suffix)
        if (localStorage.getItem('last-session') === id) localStorage.setItem('last-session', next)
      } catch {}
      if (active) return next
      dialog.close()
    })
  }

  get('import-session').onclick = () => file.click()
  file.onchange = async () => {
    const [bundle] = file.files
    file.value = ''
    if (!bundle || busy) return
    showDialog('Import session')
    await action('Checking bundle…', async () => {
      const data = await readSessionBundle(bundle)
      const name = data.name || data.label || bundle.name
      get('session-title').textContent = 'Import ' + name + '?'
      confirmation.textContent = count(data.working.files.size, 'working file') + ' · ' + count(data.points.length, 'checkpoint') + ' · ' +
        count(data.images.size, 'npm installation') + '. This opens a new session. Review the files and installed code before running commands.'
      confirmation.hidden = restore.hidden = false
      get('cancel-session').textContent = 'Cancel'
      restore.onclick = () => action('Importing session…', async () => {
        await saveBeforeSwitch({ stopJobs: false })
        return importSession(db, data)
      })
    })
  }
  dialog.oncancel = event => { if (busy) event.preventDefault() }
  dialog.onclose = () => { revision++; restore.onclick = remove.onclick = null }

  function edit(row, session) {
    const field = document.createElement('input')
    field.setAttribute('aria-label', 'Rename session')
    field.value = session.name ?? ''
    field.placeholder = title({ ...session, name: '' })
    field.maxLength = 80
    row.replaceChildren(field)
    field.focus()
    field.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        field.value = session.name ?? ''
      } else if (event.key !== 'Enter') return
      field.blur()
    }
    field.onblur = async () => {
      const name = field.value.trim()
      try {
        if (name !== (session.name ?? '')) await renameSession(db, session.id, name)
        if (current?.id === session.id) {
          current.name = name
          update(current.label)
        }
      } catch (reason) { error.textContent = reason.message }
      render()
    }
  }

  async function render() {
    try {
      const sessions = await listSessions(db)
      list.replaceChildren()
      for (const session of sessions.sort((a, b) => (b.time ?? 0) - (a.time ?? 0))) {
        const row = document.createElement('div')
        row.className = 'point-row'
        const button = document.createElement('button')
        button.className = 'point-select'
        const name = document.createElement('span')
        name.textContent = title(session)
        button.append(name)
        button.title = name.textContent
        button.onclick = () => switchTo(session.id)
        if (current?.id === session.id) {
          row.classList.add('current')
          button.setAttribute('aria-current', 'true')
        }
        let displayName = name.textContent
        if (sessions.some(other => other !== session && title(other) === title(session))) {
          const number = document.createElement('small')
          number.textContent = 'Session ' + session.number
          button.append(number)
          displayName += ' · ' + number.textContent
        }
        const rename = document.createElement('button')
        rename.title = 'Rename session ' + displayName
        rename.setAttribute('aria-label', rename.title)
        rename.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M3 10 11 2 14 5 6 13 2 14Z M9 4 12 7"/></svg>'
        rename.onclick = () => edit(row, session)
        const more = document.createElement('button')
        more.title = 'Manage session ' + displayName
        more.setAttribute('aria-label', more.title)
        more.textContent = '•••'
        more.onclick = () => manage(session, displayName)
        row.append(button, rename, more)
        list.append(row)
      }
    } catch (reason) { error.textContent = reason.message }
  }

  popover.onbeforetoggle = event => {
    if (event.newState === 'open') {
      error.textContent = ''
      render()
      navigator.storage?.estimate?.().then(({ usage, quota }) => {
        const site = get('site-usage')
        site.textContent = 'This site uses ' + bytes(usage) + ' of ' + bytes(quota)
        site.hidden = false
      }).catch(() => {})
    }
  }
  open.onclick = () => popover.showPopover()
  get('keep-session').hidden = !temporary
  get('keep-session').onclick = () => switchTo(undefined, true)
  get('new-session').onclick = () => switchTo()
  update(current?.label)
  return {
    update,
    busy(value) {
      busy = value
      open.disabled = menu.disabled = value
      if (value) popover.hidePopover()
    },
  }
}
