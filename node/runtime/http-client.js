// Host-side Fetch adapter. A URL here addresses a sandbox port only.
// In particular, never fall back to the host's network or follow redirects.
export function localURL(input) {
  const url = new URL(input)
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.port === '0') {
    throw TypeError('Use an HTTP URL on a running sandbox port, e.g. http://localhost:3000/books')
  }
  return url
}

export function httpClient(registry, binding) {
  return async (input, init) => {
    if (binding && typeof input === 'string') input = new URL(input, 'http://localhost:' + binding.port)
    const url = localURL(input instanceof Request ? input.url : input)
    if (binding && Number(url.port || 80) !== binding.port) throw TypeError('Expected a URL on the server port')
    const request = new Request(input, init)
    const { method, signal } = request
    signal.throwIfAborted()
    const headers = Object.fromEntries(request.headers)
    // The virtual HTTP transport computes framing from the actual body.
    delete headers['content-length']
    delete headers['transfer-encoding']
    headers.host = url.host
    const body = request.body ? new Uint8Array(await request.arrayBuffer()) : undefined
    const response = await registry.request(Number(url.port || 80), {
      method, url: url.pathname + url.search, headers, body,
    }, binding?.token, signal)
    signal.throwIfAborted()
    if (response.error) throw Object.assign(Error(response.error + ' on ' + url.host), { code: response.error })
    const stream = response.body instanceof ReadableStream
      ? response.body.pipeThrough(new TransformStream(), { signal }) : response.body
    const result = new Response(stream, { status: response.status, headers: response.headers })
    Object.defineProperty(result, 'url', { value: url.href })
    return result
  }
}
