import { showPreviewPanel } from './workspace.js'
import { databaseExplorer } from './database.js'
import { networkInspector } from './network.js'
import { publicPath } from '../../node/runtime/traffic.js'
import './devtools.css'
import { address, formatBody, headerText, parseHeaders, privateHeader, requestAt, requestText, requests, sendRequest } from './requests.js'

const get = id => document.getElementById(id)
const toggleTools = get('toggle-tools')
const tabBar = get('tool-tabs')
const tabs = tabBar.querySelectorAll('button')
const method = get('http-method')
const url = get('http-url')
const headers = get('http-headers')
const body = get('http-body')
const port = get('http-port')
const send = get('http-send')
const info = get('http-message')
const result = get('http-result')

export function developerTools(execute, { files, save, report }) {
  const database = databaseExplorer(execute, { files, save })
  const network = networkInspector((request, replay) => {
    edit(request)
    if (replay) submit()
  })
  let current = 'browser'
  let controller, last, selectedPort

  function showTabs(visible) {
    tabBar.hidden = !visible
    toggleTools.setAttribute('aria-expanded', visible)
    toggleTools.title = visible ? 'Hide developer tools' : 'Show developer tools'
    toggleTools.setAttribute('aria-label', toggleTools.title)
  }
  toggleTools.onclick = () => {
    showTabs(tabBar.hidden)
    if (tabBar.hidden) select('browser', false)
  }

  function select(name, open = true) {
    current = name
    if (name !== 'browser') showTabs(true)
    for (const tab of tabs) {
      const active = name === tab.dataset.tool
      tab.setAttribute('aria-pressed', active)
      get(tab.dataset.tool + '-view').hidden = !active
    }
    if (name === 'http') ports()
    if (name === 'database') database.refresh()
    if (name === 'network') network.render()
    if (open) showPreviewPanel()
  }
  for (const tab of tabs) tab.onclick = () => select(tab.dataset.tool, false)
  get('open-tools').onclick = () => select(current === 'browser' ? 'http' : current)

  port.onchange = () => { selectedPort = Number(port.value) }
  function ports() {
    const active = Number(get('origins').querySelector('[aria-current]')?.dataset.port)
    const available = execute.ports()
    port.replaceChildren(...available.map(number => new Option('localhost:' + number, number)))
    if (!available.length) port.add(new Option('No server', ''))
    port.disabled = !available.length
    if (!available.includes(selectedPort)) selectedPort = undefined
    if (selectedPort) port.value = selectedPort
    else if (available.includes(active)) port.value = active
  }

  function message(text, error = false) {
    info.hidden = !text
    info.classList.toggle('error', error)
    info.textContent = text
  }

  function read() {
    const [request] = requests(method.value + ' ' + url.value.trim())
    if (port.options.length > 1) request.url = address(request.url, port.value)
    request.headers = parseHeaders(headers.value)
    if (!['GET', 'HEAD'].includes(request.method)) request.body = body.value
    return request
  }

  function edit(request) {
    cancel()
    select('http')
    if (![...method.options].some(option => option.value === request.method)) method.add(new Option(request.method))
    method.value = request.method
    url.value = request.url
    headers.value = headerText(request.headers)
    body.value = request.body ?? ''
    get('request-headers').open = !!headers.value
    get('request-body').open = !!body.value
    configure()
    message('')
  }

  function cancel() {
    controller?.abort()
    controller = last = undefined
    send.textContent = 'Send'
    result.hidden = true
    get('http-response').textContent = get('http-response-headers').textContent = ''
    get('http-format').onclick = null
  }

  function configure() {
    get('request-body').hidden = ['GET', 'HEAD'].includes(method.value)
    port.hidden = !url.value.startsWith('/')
  }
  configure()
  method.onchange = () => {
    configure()
    if (!get('request-body').hidden) get('request-body').open = true
  }
  url.oninput = configure

  function display(reply) {
    const status = get('http-status')
    status.textContent = 'HTTP ' + reply.status
    status.classList.toggle('error', reply.status >= 400)
    get('http-timing').textContent = reply.elapsed + ' ms · ' + reply.size.toLocaleString() + ' B' + (reply.truncated ? ' (truncated)' : '')
    get('http-response-headers').textContent = headerText(reply.headers)
    const pretty = formatBody(reply.text)
    const output = get('http-response')
    const toggle = get('http-format')
    toggle.hidden = pretty === reply.text
    toggle.textContent = 'Raw'
    output.textContent = pretty || '(empty body)'
    toggle.onclick = () => {
      const raw = toggle.textContent === 'Raw'
      output.textContent = raw ? reply.text : pretty
      toggle.textContent = raw ? 'Pretty' : 'Raw'
    }
    result.hidden = false
  }

  async function submit() {
    if (controller) return controller.abort()
    const active = controller = new AbortController()
    send.textContent = 'Cancel'
    result.hidden = true
    last = undefined
    message('Sending…')
    try {
      const request = read()
      const reply = await sendRequest(execute, request, port.value, AbortSignal.any([active.signal, AbortSignal.timeout(30000)]))
      if (controller !== active) return
      last = { request: requestText(request), reply }
      display(reply)
      message('')
    } catch (error) {
      if (controller === active) message(active.signal.aborted ? 'Request cancelled' : error.message, true)
    } finally {
      if (controller === active) {
        controller = undefined
        send.textContent = 'Send'
      }
    }
  }
  get('http-form').onsubmit = event => {
    event.preventDefault()
    submit()
  }
  get('http-save').onclick = async () => {
    try {
      const request = read()
      const name = await save(requestText(request) + '\n')
      message('Saved ' + name)
    } catch (error) { message(error.message, true) }
  }
  get('http-report').onclick = () => {
    try {
      const request = read()
      const reply = last?.request === requestText(request) ? last.reply : undefined
      for (const name of [...request.headers.keys()]) if (privateHeader.test(name)) request.headers.delete(name)
      const base = request.url.startsWith('/') ? '' : new URL(request.url).origin
      request.url = base + publicPath(request.url)
      const target = new URL(address(request.url, port.value))
      report(requestText(request), reply ? 'HTTP ' + reply.status : '', Number(target.port || 80))
    } catch (error) { message(error.message, true) }
  }

  function sendFile(editor) {
    try {
      const request = requestAt(editor.value, editor.selectionStart)
      edit(request)
      submit()
    } catch (error) {
      select('http')
      message(error.message, true)
    }
  }
  const editor = document.querySelector('.source textarea')
  get('run-request').onclick = () => sendFile(editor)
  editor.addEventListener('keydown', event => {
    if (get('run-request').hidden || !(event.metaKey || event.ctrlKey) || event.key !== 'Enter') return
    event.preventDefault()
    sendFile(editor)
  })
  return {
    browser: () => select('browser'),
    get inspecting() { return current !== 'browser' },
    capture: network.add,
    ports,
    reset() {
      database.reset()
      network.clear()
      selectedPort = undefined
      cancel()
      get('http-form').reset()
      configure()
      message('')
      showTabs(false)
      select('browser', false)
    },
  }
}
