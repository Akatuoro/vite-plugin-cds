// Public package reads support CORS. Compressed POSTs need a same-origin relay.
export const fetchOrigins = [{
  origin: 'https://registry.npmjs.org',
  headers: ['accept', 'content-type', 'content-encoding'],
  proxy: { POST: '/__fetch/registry' },
}]
