import { HTTPParser } from 'http-parser-js'
import { Readable } from './stream.js'

export { HTTPParser }

// Adapt the incremental JS parser to Node's _http_common callback interface.
class Parser extends HTTPParser {
  initialize(type, resource, maxHeaderSize) {
    super.initialize(type, resource)
    if (maxHeaderSize) this.maxHeaderSize = maxHeaderSize
  }

  [HTTPParser.kOnHeadersComplete]({ headers, method, url, shouldKeepAlive }) {
    const req = this.incoming = new Readable()
    req.method = HTTPParser.methods[method]
    req.url = url
    req.headers = Object.create(null)
    for (let i = 0; i < headers.length; i += 2) {
      const key = headers[i].toLowerCase()
      req.headers[key] = req.headers[key] ? req.headers[key] + ', ' + headers[i + 1] : headers[i + 1]
    }
    return this.onIncoming(req, shouldKeepAlive)
  }

  [HTTPParser.kOnBody](chunk) { this.incoming.push(chunk) }
  [HTTPParser.kOnMessageComplete]() { this.incoming.push(null) }
}

export const parsers = { alloc: () => new Parser() }
export function freeParser(parser) {
  parser.incoming = parser.onIncoming = null
}
