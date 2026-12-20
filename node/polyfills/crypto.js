import { sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js';
import { Buffer } from './buffer.js';

const crypto = globalThis.crypto;

export function randomFillSync(value, offset = 0, size = value.byteLength - offset) {
  if (offset < 0 || size < 0 || offset + size > value.byteLength) throw new RangeError('Outside buffer');
  const bytes = new Uint8Array(value.buffer, value.byteOffset + offset, size);
  for (let i = 0; i < size; i += 65536) crypto.getRandomValues(bytes.subarray(i, i + 65536));
  return value;
}

export function randomBytes(size) {
  return randomFillSync(Buffer.alloc(size));
}

export function randomUUID() {
  if (crypto?.randomUUID) {
    return crypto.randomUUID();
  }

  const bytes = randomBytes(16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // Set version to 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // Set variant to RFC 4122

  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`;
}

// Node callers (including Arborist's temporary path generator) need synchronous digests.
const algorithms = { sha1, sha256, sha384, sha512 };

export function createHash(algorithm) {
  const name = algorithm.toLowerCase().replace('-', '');
  if (!Object.hasOwn(algorithms, name)) throw new Error('Unsupported hash: ' + algorithm);
  const hash = algorithms[name].create();
  return {
    update(data, encoding) {
      hash.update(Buffer.from(data, encoding));
      return this;
    },
    digest(encoding) {
      const bytes = Buffer.from(hash.digest());
      return encoding ? bytes.toString(encoding) : bytes;
    },
  };
}

export function getHashes() {
  return Object.keys(algorithms);
}

export function hash(algorithm, data, encoding = 'hex') {
  return createHash(algorithm).update(data).digest(encoding);
}

export function getRandomValues(value) {
  return crypto.getRandomValues(value);
}

export default { hash, getRandomValues, getHashes, randomUUID, randomBytes, randomFillSync, createHash };
