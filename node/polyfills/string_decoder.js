export class StringDecoder {
  constructor(encoding = 'utf8') {
    this.decoder = new TextDecoder(encoding, { ignoreBOM: true });
    this.encoding = encoding;
  }
  write(chunk) { return this.decoder.decode(chunk, { stream: true }); }
  end(chunk) { return this.decoder.decode(chunk); }
}
