// Shared by the static entry page and service workers. Serve the
// same static build at the editor host and its wildcard subdomains.
globalThis.previewHosts = (() => {
  const label = /^\d{1,5}(?:-[0-9a-f]{32})?$/
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
  const [first, ...rest] = location.hostname.split('.')
  // An IPv4 editor address also starts with a numeric label.
  const ipv4 = /^\d+\.\d+\.\d+\.\d+$/.test(location.hostname)
  const preview = !local && !ipv4 && rest.length > 0 && label.test(first)
  const base = local ? 'playground.localhost' : preview ? rest.join('.') : location.hostname
  const editor = new URL('/', location.href)
  editor.hostname = base
  function matches(url) {
    const [name, ...domain] = url.hostname.split('.')
    return url.protocol === location.protocol && url.port === location.port &&
      label.test(name) && domain.join('.') === base
  }
  return { preview, editor, matches }
})()
