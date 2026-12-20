import Buffer from '../buffer.js';

export async function buffer(readable) {
  const chunks = [];
  for await (const chunk of readable) {
    if (chunk instanceof Uint8Array) chunks.push(chunk);
    else if (chunk instanceof ArrayBuffer || ArrayBuffer.isView(chunk)) chunks.push(Buffer.from(chunk));
    else chunks.push(Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks);
}

export async function text(readable) {
  const buf = await buffer(readable);
  return buf.toString('utf-8');
}

export async function json(readable) {
  const txt = await text(readable);
  return JSON.parse(txt);
}

export async function arrayBuffer(readable) {
  const buf = await buffer(readable);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
}

export default { buffer, text, json, arrayBuffer };
