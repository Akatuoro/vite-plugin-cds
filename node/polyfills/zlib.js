import { Decompress, Gunzip as Decoder, Gzip as Encoder, gunzipSync as decode, gzipSync as encode } from 'fflate';
import { Buffer } from './buffer.js';
import { Transform } from './stream.js';

export const constants = { Z_NO_FLUSH: 0, Z_SYNC_FLUSH: 2, Z_FULL_FLUSH: 3, Z_FINISH: 4 };
export const gunzipSync = data => Buffer.from(decode(Buffer.from(data)));
export const gzipSync = data => Buffer.from(encode(Buffer.from(data)));

class Codec extends Transform {
  constructor(Codec, options) {
    super();
    this._handle = new Codec(options, data => this.chunks.push(Buffer.from(data)));
    this._handle.close = () => this.close();
  }

  _processChunk(chunk, flush) {
    this.chunks = [];
    this._handle.push(Buffer.from(chunk), flush === constants.Z_FINISH);
    return Buffer.concat(this.chunks);
  }

  write(chunk, encoding, callback) {
    const data = this._processChunk(chunk, constants.Z_NO_FLUSH);
    if (typeof encoding === 'function') callback = encoding;
    callback?.();
    return !data.length || this.push(data);
  }

  end(chunk) {
    const data = this._processChunk(chunk ?? Buffer.alloc(0), constants.Z_FINISH);
    if (data.length) this.push(data);
    this.push(null);
    this.emit('finish');
  }

  close() { this._handle = null; }
}

export class Gunzip extends Codec { constructor(options = {}) { super(Decoder, options); } }
export class Gzip extends Codec { constructor(options = {}) { super(Encoder, options); } }
export const createGunzip = options => new Gunzip(options);
export const createGzip = options => new Gzip(options);
export class Unzip extends Codec { constructor(options = {}) { super(Decompress, options); } }
export const createUnzip = options => new Unzip(options);
