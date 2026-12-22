import { formatBody, headerText, privateHeader } from './requests.js'

const get = id => document.getElementById(id)
const list = get('network-list')
const detail = get('network-detail')
const record = get('network-record')
const message = get('network-message')
const filter = get('network-filter')

export function networkInspector(open) {
  const events = new Map()
  let selected, recording = true, frame, displayed

  function inspect(entry) {
    if (entry === displayed) return
    displayed = entry
    detail.hidden = !entry
    if (!entry) {
      get('network-edit').onclick = get('network-replay').onclick = null
      return
    }
    const { method, url, headers, body, port, responseHeaders, response, size } = entry
    const location = 'http://localhost:' + port + url
    get('network-status').textContent = [entry.source, entry.error ?? entry.status ?? 'Pending',
      entry.elapsed + ' ms', size === undefined ? '' : size.toLocaleString() + ' B'].filter(Boolean).join(' · ')
    get('network-url').textContent = method + ' ' + location
    get('network-headers').textContent = headerText(headers)
    get('network-body').textContent = body === undefined ? 'Binary body' : formatBody(body) + (entry.truncated ? '\n…' : '')
    get('network-body').parentElement.hidden = body === ''
    get('network-fields').textContent = headerText(responseHeaders)
    get('network-response').textContent = entry.error || (!entry.done ? 'Waiting for response…'
      : response === undefined ? 'Binary response' : (formatBody(response) || '(empty body)') + (entry.partial ? '\n…' : ''))
    const replay = get('network-replay'), edit = get('network-edit')
    edit.disabled = entry.truncated || body === undefined
    const fields = new Headers()
    let redacted = false
    for (const [name, value] of Object.entries(headers)) {
      if (privateHeader.test(name)) { redacted = true; continue }
      if (!/^(host|connection|transfer-encoding|content-length|origin|referer|user-agent|accept-encoding|sec-.*)$/i.test(name)) {
        fields.set(name, value)
      }
    }
    replay.disabled = edit.disabled || redacted || url.includes('%5Bredacted%5D')
    replay.title = redacted ? 'Add credentials in HTTP before sending' : 'Send this request again'
    const request = { method, url: location, headers: fields, body }
    edit.onclick = () => open(request, false)
    replay.onclick = () => open(request, true)
  }

  function render() {
    frame = undefined
    if (get('network-view').hidden) return
    const query = filter.value.toLowerCase()
    const matches = [...events.values()].reverse().filter(e =>
      [e.method, e.url, e.source, e.port, e.status, e.error].join(' ').toLowerCase().includes(query))
    if (!matches.some(e => e.id === selected)) selected = undefined
    const fragment = document.createDocumentFragment()
    const focused = document.activeElement?.dataset.requestId
    let refocus
    for (const item of matches) {
      const row = document.createElement('button')
      row.dataset.requestId = item.id
      if (focused === item.id) refocus = row
      row.classList.toggle('failed', Boolean(item.error) || item.status >= 400)
      row.setAttribute('aria-pressed', selected === item.id)
      row.title = item.method + ' localhost:' + item.port + item.url
      for (const value of [item.status ?? (item.error ? 'ERR' : '…'), item.method, item.url, item.elapsed + ' ms']) {
        const cell = document.createElement('span')
        cell.textContent = value
        row.append(cell)
      }
      row.onclick = () => {
        selected = selected === item.id ? undefined : item.id
        render()
        if (selected) detail.scrollIntoView({ block: 'nearest' })
      }
      fragment.append(row)
    }
    list.replaceChildren(fragment)
    refocus?.focus({ preventScroll: true })
    message.hidden = !!matches.length
    message.textContent = events.size ? 'No matching requests.' : recording
      ? 'Waiting for requests from the preview or HTTP client.' : 'Recording paused.'
    inspect(events.get(selected))
  }

  function clear() {
    events.clear()
    filter.value = ''
    selected = undefined
    list.replaceChildren()
    inspect(undefined)
    for (const pre of detail.querySelectorAll('pre')) pre.textContent = ''
    render()
  }
  filter.oninput = render
  get('network-clear').onclick = clear
  record.onclick = () => {
    recording = !recording
    record.setAttribute('aria-pressed', recording)
    record.textContent = recording ? 'Pause' : 'Record'
    render()
  }

  return {
    add(event) {
      if (!events.has(event.id) && (!recording || event.status || event.error)) return
      events.set(event.id, event)
      if (events.size > 100) events.delete(events.keys().next().value)
      if (!frame && !get('network-view').hidden) frame = requestAnimationFrame(render)
    },
    render, clear,
  }
}
