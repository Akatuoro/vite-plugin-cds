import { localURL } from '../../node/runtime/http-client.js'
import { privateHeader } from '../../node/runtime/traffic.js'
export { privateHeader }

export function containsCredentials(source) {
  if (typeof source !== 'string') return true
  for (const line of source.split(/\r?\n/)) {
    const header = /^\s*([^:\s]+)\s*:/.exec(line)?.[1]
    if (header && privateHeader.test(header)) return true
    const query = line.match(/^[a-z]+\s+\S*?\?(\S+)/i)?.[1]
    if (query && [...new URLSearchParams(query).keys()].some(key => privateHeader.test(key))) return true
  }
  return false
}

export function parseHeaders(text) {
  const headers = new Headers()
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const index = line.indexOf(':')
    if (index < 1) throw Error('Use one header per line, e.g. Content-Type: application/json')
    headers.append(line.slice(0, index).trim(), line.slice(index + 1).trim())
  }
  return headers
}

export function headerText(headers) {
  return [...new Headers(headers)].map(([key, value]) => key + ': ' + value).join('\n')
}

export function requestText({ method, url, headers, body }) {
  return [method + ' ' + url, headerText(headers)].filter(Boolean).join('\n') + (body ? '\n\n' + body : '')
}

export function formatBody(text) {
  try { return JSON.stringify(JSON.parse(text), null, 2) }
  catch { return text }
}

export function address(value, port) {
  const url = value.startsWith('/') && !value.startsWith('//')
    ? new URL(value, 'http://localhost:' + (port || 80)) : value
  const target = localURL(url)
  if (target.hash) throw Error('Remove the URL fragment from the request.')
  return target.href
}

export function requests(source) {
  const blocks = []
  let part = { name: '', lines: [] }
  for (const line of source.split(/\r?\n/)) {
    if (line.startsWith('###')) {
      if (part.lines.length) blocks.push(part)
      part = { name: line.slice(3).trim(), lines: [] }
    } else if (part.lines.length || !/^\s*(#|\/\/|$)/.test(line)) part.lines.push(line)
  }
  if (part.lines.length) blocks.push(part)
  if (!blocks.length) throw Error('Enter a request, e.g. GET /books')
  return blocks.map(({ name, lines }) => {
    const match = /^([a-z]+)\s+(\S+)(?:\s+HTTP\/1\.[01])?\s*$/i.exec(lines.shift())
    if (!match) throw Error('Start each request with a method and URL, e.g. GET /books')
    const method = match[1].toUpperCase()
    const url = match[2]
    address(url)
    const split = lines.findIndex(line => !line.trim())
    const body = split < 0 ? '' : lines.splice(split).slice(1).join('\n').replace(/\n$/, '')
    if (body && ['HEAD', 'GET'].includes(method)) throw Error(method + ' cannot have a request body.')
    return { name, method, url, headers: parseHeaders(lines.join('\n')), body }
  })
}

// A section header belongs to the request below it. Never fall back to
// sending an earlier request when the current section is empty or invalid.
export function requestAt(source, cursor) {
  const sections = [...source.matchAll(/^###.*$/gm)].map(match => match.index)
  let start = sections.findLast(offset => offset <= cursor)
  if (start === undefined && sections.length && source.slice(0, sections[0]).split(/\r?\n/).every(line => /^\s*(#|\/\/|$)/.test(line))) {
    start = sections[0]
  }
  const end = sections.find(offset => offset > (start ?? -1))
  return requests(source.slice(start ?? 0, end))[0]
}

// Keep the UI responsive even for very large responses or streaming endpoints.
export async function readBody(stream, limit = 256 * 1024) {
  if (!stream) return { text: '', size: 0 }
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let size = 0, text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return { text: text + decoder.decode(), size }
      text += decoder.decode(value.subarray(0, limit - size), { stream: true })
      size += value.byteLength
      if (size > limit) {
        reader.cancel().catch(() => {})
        return { text: text + decoder.decode(), size: limit, truncated: true }
      }
    }
  } finally { reader.releaseLock() }
}

export async function sendRequest(execute, request, port, signal) {
  const { method, headers, body } = request
  const url = address(request.url, port || execute.ports()[0])
  const start = performance.now()
  const response = await execute.fetch(url, { method, headers, body: body || undefined, signal })
  const data = await readBody(response.body)
  return { ...data, status: response.status, headers: response.headers, url, elapsed: Math.round(performance.now() - start) }
}
