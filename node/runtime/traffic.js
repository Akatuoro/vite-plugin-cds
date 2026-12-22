const limit = 32 * 1024
export const privateHeader = /authorization|cookie|api[-_]?key|token|secret|password|signature|^x-auth$/i

function headersOf(input, event) {
  const headers = Object.create(null)
  let budget = 8192
  for (const [name, value] of Object.entries(input ?? {})) {
    const text = privateHeader.test(name) ? '[redacted]' : String(value)
    if (event && (text.length > 2048 || name.length + text.length > budget)) event.truncated = true
    if ((budget -= name.length + Math.min(text.length, 2048)) < 0) break
    headers[name] = text.slice(0, 2048)
  }
  return headers
}

export function publicPath(input) {
  const url = new URL(input, 'http://localhost')
  for (const name of [...url.searchParams.keys()]) {
    if (privateHeader.test(name)) url.searchParams.set(name, '[redacted]')
  }
  return url.pathname + url.search
}

function preview(bytes, headers) {
  if (!bytes?.length) return ''
  const type = headers['content-type'] ?? ''
  if (type && !/text|json|javascript|xml|form-urlencoded|multipart\/mixed/i.test(type)) return
  const text = new TextDecoder().decode(bytes)
  if (text.includes('\0')) return
  return text
}

// Observe the same stream the caller consumes. Do not tee it or buffer a
// second copy of a download. The observer only gets bounded text samples.
export function observeRequest(notify, port, request, source) {
  const start = performance.now()
  const bytes = typeof request.body === 'string' ? new TextEncoder().encode(request.body)
    : request.body instanceof ArrayBuffer ? new Uint8Array(request.body) : request.body
  const path = publicPath(request.url)
  const event = {
    id: crypto.randomUUID(), port, method: request.method, source,
    url: path.slice(0, 4096),
    truncated: bytes?.length > limit || path.length > 4096,
  }
  event.headers = headersOf(request.headers, event)
  event.body = preview(bytes?.subarray(0, limit), event.headers)
  function publish() {
    try { notify({ ...event, elapsed: Math.round(performance.now() - start) }) }
    catch (error) { console.warn('Network observer failed', error) }
  }
  publish()
  return response => {
    event.status = response.status
    event.error = response.error
    event.responseHeaders = headersOf(response.headers)
    event.size = 0
    if (!(response.body instanceof ReadableStream)) {
      const bytes = new TextEncoder().encode(response.body ?? '')
      event.response = preview(bytes.subarray(0, limit), event.responseHeaders)
      event.size = bytes.byteLength
      event.partial = event.size > limit
      event.done = true
      publish()
      return
    }
    publish()
    const reader = response.body.getReader()
    let sample
    function finish(error) {
      if (event.done) return
      event.error = error
      event.response = preview(sample?.subarray(0, event.size), event.responseHeaders)
      event.partial = event.size > limit
      event.done = true
      publish()
    }
    response.body = new ReadableStream({
      async pull(controller) {
        let next
        try { next = await reader.read() }
        catch (error) {
          finish('Stream failed')
          controller.error(error)
          return
        }
        if (event.done) return
        if (next.done) {
          finish()
          controller.close()
          return
        }
        const chunk = next.value
        if (event.size < limit) {
          sample ??= new Uint8Array(limit)
          sample.set(chunk.subarray(0, limit - event.size), event.size)
        }
        event.size += chunk.byteLength
        controller.enqueue(chunk)
      },
      cancel(reason) {
        finish('Cancelled')
        return reader.cancel(reason)
      },
    })
  }
}
