import { sha1 } from '@noble/hashes/legacy.js';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js';
import { Buffer } from './buffer.js';

const crypto = globalThis.crypto;

function getRandomBytes() {
  if (crypto?.getRandomValues) {
    return crypto.getRandomValues(new Uint8Array(16));
  }

  const bytes = new Uint8Array(16);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

export function randomUUID() {
  if (crypto?.randomUUID) {
    return crypto.randomUUID();
  }

  const bytes = getRandomBytes();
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

export default { getHashes, randomUUID, createHash };
