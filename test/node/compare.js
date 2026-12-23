import { differences, title } from './checkpoints.js'
import { legacyCheckpoints } from './snapshots.js'
import { dialogAction, projectURL } from './projects.js'

const get = id => document.getElementById(id)

function describe(data) {
  if (data === undefined) return 'File absent'
  if (data === null) return 'Empty folder'
  return typeof data === 'string' ? data : 'Binary · ' + data.length + ' bytes'
}

export function comparison(history, capture) {
  const dialog = get('comparison')
  const action = task => dialogAction(dialog.querySelector('[role=alert]'), task)
  const base = get('base-point')
  const target = get('target-point')
  const changes = get('changes')
  const versions = get('versions')
  const [before, after] = versions.children
  const fork = dialog.querySelector('a')
  const remove = get('remove-point')

  function clear() {
    // Release the two file trees and keep the previous copy link out of reach.
    changes.onchange = null
    before.textContent = after.textContent = ''
    versions.hidden = changes.disabled = remove.disabled = true
    fork.removeAttribute('href')
  }
  dialog.addEventListener('close', clear)

  async function refresh() {
    clear()
    const key = base.value, other = target.value
    const [saved, current] = await Promise.all([history.get(key), other ? history.get(other) : capture()])
    if (!dialog.open || key !== base.value || other !== target.value) return
    if (!saved || !current) throw Error('Checkpoint unavailable. Reopen comparison.')
    remove.disabled = false
    fork.href = projectURL(new URLSearchParams({ checkpoint: key }))
    fork.textContent = 'Open copy of ' + title(saved) + ' ↗'
    const left = saved.files, right = current.files
    changes.replaceChildren()
    for (const name of differences(left, right).sort()) {
      const kind = !left.has(name) ? 'Added' : !right.has(name) ? 'Deleted' : 'Changed'
      changes.add(new Option(kind + ' · ' + name, name))
    }
    versions.hidden = changes.disabled = !changes.length
    if (!changes.length) return changes.add(new Option('No file differences'))
    before.dataset.version = title(saved)
    after.dataset.version = other ? title(current) : 'Working copy'
    changes.onchange = () => {
      before.textContent = describe(left.get(changes.value))
      after.textContent = describe(right.get(changes.value))
    }
    changes.onchange()
  }

  async function load() {
    get('compare').hidden = get('no-points').hidden = true
    await history.refresh()
    const points = history.list
    if (history.project === 'local') {
      for (const id of (await legacyCheckpoints('list')).reverse()) {
        const [time, , name] = JSON.parse(id)
        points.push({ id, time, name })
      }
    }
    if (!points.length) {
      get('no-points').hidden = false
      return
    }
    base.replaceChildren()
    target.replaceChildren(new Option('Working copy', ''))
    for (const point of points) {
      const label = title(point) + ' · ' + new Date(Number(point.time)).toLocaleString()
      base.add(new Option(label, point.id))
      target.add(new Option(label, point.id))
    }
    const current = history.points.get(history.current.id)
    if (current && !history.modified && history.points.has(current.parent)) {
      base.value = current.parent
      target.value = current.id
    } else if (current) base.value = current.id
    get('compare').hidden = false
    await refresh()
  }

  base.onchange = target.onchange = action(refresh)
  remove.onclick = action(async () => {
    if (!confirm('Delete ' + base.selectedOptions[0].text + '?')) return
    clear()
    await history.remove(base.value)
    await load()
  })
  return action(async () => {
    dialog.showModal()
    await load()
  })
}
