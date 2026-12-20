import { HTTPParser } from 'http-parser-js'
import { IncomingMessage } from './http.js'

export { HTTPParser }

// Adapt the incremental JS parser to Node's _http_common callback interface.
class Parser extends HTTPParser {
  initialize(type, resource, maxHeaderSize) {
    super.initialize(type, resource)
    if (maxHeaderSize) this.maxHeaderSize = maxHeaderSize
  }

  [HTTPParser.kOnHeadersComplete](info) {
    this.incoming = IncomingMessage.fromParser(info)
    return this.onIncoming(this.incoming, info.shouldKeepAlive)
  }

  [HTTPParser.kOnBody](chunk) { this.incoming.push(chunk) }
  [HTTPParser.kOnMessageComplete]() { this.incoming.push(null) }
}

export const parsers = { alloc: () => new Parser() }
export function freeParser(parser) {
  parser.incoming = parser.onIncoming = null
}
