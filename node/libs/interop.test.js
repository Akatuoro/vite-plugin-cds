import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { build } from 'vite';
import { cap, node } from '../../index.js';

test('CommonJS gets callable shims without modifying unrelated ESM defaults', async () => {
  const sources = {
    'entry.cjs': `
      const fs = require('fs')
      const { writeFileSync, readFileSync } = Object.assign({}, fs)
      writeFileSync('book', 'Dune')
      globalThis.result = {
        book: readFileSync('book'),
        express: require('express'),
        promises: require('fs/promises'),
        other: require('other.mjs')
      }
    `,
    'other.mjs': 'export default Object.freeze({ value: 42 }); export const named = true',
  };
  const { output } = await build({
    configFile: false,
    logLevel: 'silent',
    plugins: [node(), cap(), {
      name: 'interop-fixtures',
      config() {
        return { build: { rolldownOptions: { output: { codeSplitting: false } } } };
      },
      resolveId(id) { if (Object.hasOwn(sources, id)) return id },
      load(id) { return sources[id] },
    }],
    build: {
      write: false,
      minify: false,
      rolldownOptions: { input: 'entry.cjs', output: { format: 'iife' } },
    },
  });
  const context = { EventTarget, setTimeout };
  runInNewContext(output[0].code, context);
  const { book, express, promises, other } = context.result;
  assert.equal(book, 'Dune');
  assert.equal(typeof express, 'function');
  assert.equal(await promises.readFile('book'), 'Dune');
  assert.equal(other.default.value, 42);
  assert.equal(other.named, true);
  assert.equal(other.value, undefined);
});
