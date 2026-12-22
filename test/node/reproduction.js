import { requests, sendRequest } from './requests.js'
import { readReport } from './snapshots.js'
import sample from './examples/books-report.json?raw'

const get = id => document.getElementById(id)
const result = get('issue-result')

export function chooseReport() {
  const dialog = get('report-dialog')
  const field = get('report-file')
  dialog.oncancel = () => location.replace('/')
  dialog.showModal()
  return new Promise(resolve => {
    const example = get('example-report')
    async function open(file) {
      if (!file) return
      field.disabled = example.disabled = true
      try {
        const report = await readReport(file)
        dialog.close()
        resolve(report)
      } catch (error) {
        dialog.querySelector('[role=alert]').textContent = error.message
      } finally {
        field.disabled = example.disabled = false
        field.value = ''
      }
    }
    field.onchange = () => open(field.files[0])
    example.onclick = () => open(new Blob([sample]))
  })
}

export function showReport(report) {
  get('reproduction').hidden = !report
  get('shared').querySelector('button').textContent = report ? 'Reproduce' : 'Run project'
  result.hidden = true
  if (!report) return
  get('issue-title').textContent = report.title
  get('issue-observed').textContent = report.observed ? 'Reported · ' + report.observed : ''
  get('issue-request').hidden = !report.request
  get('issue-request').textContent = report.request
  const expected = report.request ? 'HTTP ' + (report.status ?? '2xx') : 'exit code ' + (report.exitCode ?? 0)
  get('issue-expected').textContent = 'Expected · ' + expected + (report.expected ? ' and text “' + report.expected + '”' : '')
}

export async function reproduce(report, run, execute, print, signal) {
  result.hidden = false
  result.textContent = 'Running reproduction…'
  result.removeAttribute('data-match')
  let match = false, details, started = false
  try {
    const data = await run()
    signal.throwIfAborted()
    if (!data) throw Error('The command could not run.')
    started = true
    if (report.request && !data.failed) {
      const [request] = requests(report.request)
      const reply = await sendRequest(execute, request, undefined, AbortSignal.any([signal, AbortSignal.timeout(20000)]))
      const status = report.status ? reply.status === report.status : Math.floor(reply.status / 100) === 2
      match = status && reply.text.includes(report.expected)
      details = 'HTTP ' + reply.status + ' · ' + reply.elapsed + ' ms\n' + reply.text.slice(0, 4096)
      if (reply.truncated || reply.text.length > 4096) details += '\n…'
    } else {
      const code = data.exitCode ?? (data.failed ? 1 : 0)
      const output = data.text.replace(/\x1b\[[0-9;]*m/g, '')
      match = !report.request && code === (report.exitCode ?? 0) && output.includes(report.expected)
      details = 'Exit code ' + code + '\n' + output.slice(-4096)
    }
  } catch (error) {
    if (signal.aborted) {
      result.textContent = 'Reproduction cancelled'
      print(result.textContent)
      return
    }
    if (!started) {
      result.textContent = 'Could not start reproduction · ' + error.message
      print(result.textContent, 'error')
      return
    }
    details = error.message
  }
  const summary = match ? 'Matches expected result' : 'Differs from expected result'
  result.textContent = summary + ' · ' + details
  result.dataset.match = String(match)
  print(report.request ? result.textContent : summary, match ? '' : 'error')
}
