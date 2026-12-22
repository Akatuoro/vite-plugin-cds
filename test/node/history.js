import { title } from './checkpoints.js'
import { projectDialog } from './projects.js'

const get = id => document.getElementById(id)
const popover = get('point-history')
const list = get('point-list')
const menu = get('point-menu')
const back = get('point-back')
const next = get('point-forward')
const add = get('point-add')
const notice = get('point-notice')
let timer
function notify(message, error = false) {
  clearTimeout(timer)
  notice.textContent = message
  notice.classList.toggle('error', error)
  notice.hidden = false
  timer = setTimeout(() => { notice.hidden = true }, error ? 6000 : 1700)
}

// Draw one row at a time, keeping a lane open until its parent appears.
function graph(lanes, { id, parent }) {
  const x = i => 7 + i * 12
  const lines = []
  let lane = lanes.indexOf(id)
  for (const [i, key] of lanes.entries()) {
    if (key) lines.push('M' + x(i) + ' 0V' + (i === lane ? 19 : 38))
  }
  if (lane === -1) lane = lanes.indexOf(null)
  if (lane === -1) lane = lanes.length
  const column = x(lane)
  const join = lanes.indexOf(parent)
  lanes[lane] = join < 0 && parent ? parent : null
  if (parent) lines.push('M' + column + ' 19V23Q' + column + ' 28 ' + x(join < 0 ? lane : join) + ' 38')
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.classList.add('point-graph')
  svg.setAttribute('aria-hidden', 'true')
  svg.style.width = x(lanes.length) + 'px'
  svg.setAttribute('viewBox', '0 0 ' + x(lanes.length) + ' 38')
  svg.setAttribute('preserveAspectRatio', 'none')
  svg.innerHTML = '<path d="' + lines.join('') + '"/><circle cx="' + column + '" cy="19" r="3.5"/>'
  while (lanes.length && !lanes.at(-1)) lanes.pop()
  return svg
}

function icon(label, path, click) {
  const button = document.createElement('button')
  button.title = label
  button.setAttribute('aria-label', label)
  button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="' + path + '"/></svg>'
  button.onclick = click
  return button
}

export function checkpointControls(history, { capture, prepare, restore, lock }) {
  const command = get('shared').querySelector('input')
  const share = projectDialog(capture, history, custom => {
    command.value = custom
    get('shared').hidden = !custom
  })
  if (!history) return
  let busy = false
  const modified = () => history.modified || command.value !== (history.current.custom ?? '')

  function update() {
    const current = history.points.get(history.current.id)
    back.disabled = busy || !(modified() || current?.parent)
    next.disabled = busy || !history.next
    menu.disabled = add.disabled = busy
    menu.querySelector('span').textContent = modified() || !current ? 'Working copy' : title(current)
    menu.title = 'Checkpoint history · ' + menu.textContent.trim()
    menu.classList.toggle('modified', modified())
    back.title = modified() ? 'Save a draft and return to the last checkpoint' : 'Previous checkpoint'
  }

  async function action(task, freeze = false) {
    if (busy) return
    popover.hidePopover()
    notice.hidden = true
    lock(true, freeze)
    try { await task() }
    catch (error) { notify(error.message, true) }
    finally {
      history.reconcile(capture())
      lock(false)
    }
  }

  function go(id) {
    return action(async () => {
      const dirty = modified()
      await prepare(true)
      const snapshot = await history.switchTo(id, capture())
      if (snapshot) {
        await restore(snapshot)
        if (dirty) notify('Edits saved as a draft')
      }
    }, true)
  }
  back.onclick = () => go(modified() ? history.current.id : history.current.parent)
  next.onclick = () => go(history.next)
  add.onclick = () => action(async () => {
    await prepare(false)
    await history.create(capture())
    notify('Checkpoint saved · ' + title(history.current))
  })
  document.addEventListener('keydown', event => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 's' ||
        document.querySelector('dialog[open]') || list.contains(event.target)) return
    event.preventDefault()
    if (!event.repeat) add.click()
  })

  function edit(row, point) {
    const field = document.createElement('input')
    field.setAttribute('aria-label', 'Rename checkpoint')
    field.value = point.name
    field.placeholder = point.label
    field.maxLength = 80
    row.replaceChildren(field)
    field.focus()
    field.select()
    field.onkeydown = event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        field.value = point.name
      } else if (event.key !== 'Enter') return
      field.blur()
    }
    field.onblur = async () => {
      try {
        if (field.value.trim() !== point.name) await history.rename(point.id, field.value)
      } catch (error) { notify(error.message, true) }
      render()
      update()
    }
  }

  function render() {
    const lanes = []
    const current = history.current
    const dirty = modified()
    const rows = history.list
    if (!current.id) rows.unshift({ id: 'initial', label: 'Initial project' })
    if (dirty) rows.unshift({ id: 'working', label: 'Working copy', parent: current.id || 'initial' })
    list.replaceChildren()
    for (const point of rows) {
      const row = document.createElement('div')
      row.className = 'point-row'
      const button = document.createElement('button')
      button.className = 'point-select'
      const name = document.createElement('span')
      name.textContent = title(point)
      const time = document.createElement('time')
      if (point.time) {
        const date = new Date(point.time)
        time.dateTime = date.toISOString()
        time.textContent = date.toDateString() === new Date().toDateString()
          ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
          : date.toLocaleDateString()
      }
      button.title = title(point)
      button.append(graph(lanes, point), name, time)
      row.append(button)
      if (point.id === (dirty ? 'working' : current.id || 'initial')) {
        row.classList.add('current')
        button.setAttribute('aria-current', 'true')
        button.onclick = () => popover.hidePopover()
      } else button.onclick = () => go(point.id === 'initial' ? undefined : point.id)
      if (point.time) {
        row.append(
          icon('Rename ' + title(point), 'M3 10 11 2 14 5 6 13 2 14Z M9 4 12 7', () => edit(row, point)),
          icon('Share ' + title(point), 'M8 10V1M4 5 8 1 12 5M3 7H2V14H14V7H13', () =>
            action(async () => share(await history.get(point.id)))),
        )
      }
      list.append(row)
    }
  }
  popover.onbeforetoggle = event => {
    if (event.newState === 'open') {
      notice.hidden = true
      render()
    }
  }
  popover.ontoggle = event => {
    if (event.newState === 'open') list.querySelector('.current')?.scrollIntoView({ block: 'nearest' })
  }
  get('point-compare').onclick = () => {
    popover.hidePopover()
    get('checkpoints').click()
  }
  get('projects').addEventListener('close', update)
  command.addEventListener('input', update)
  const narrow = matchMedia('(max-width: 510px)')
  function layout() {
    if (narrow.matches) popover.querySelector('.point-heading').append(back, next)
    else { menu.before(back); menu.after(next) }
  }
  narrow.addEventListener('change', layout)
  layout()
  get('checkpoint-bar').hidden = false
  update()
  return {
    busy(value) { busy = value; update() },
    changed(entries) { history.observe(entries); update() },
  }
}
