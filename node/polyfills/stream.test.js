import test from 'node:test';
import assert from 'node:assert';

import { Readable, Transform } from './stream.js';

test('Readable pushes data and signals end', () => {
  const readable = new Readable();
  const chunks = [];
  let ended = false;

  readable.on('data', (chunk) => chunks.push(chunk));
  readable.on('end', () => {
    ended = true;
  });

  readable.push('a');
  readable.push('b');
  readable.push(null);

  assert.deepStrictEqual(chunks, ['a', 'b']);
  assert.strictEqual(ended, true);
});

test('Transform applies mapping before piping to destination', async () => {
  const upper = new Transform({
    transform(chunk) {
      this.push(String(chunk).toUpperCase());
    }
  });

  const results = [];
  const destination = {
    write(chunk) {
      results.push(chunk);
    },
    end() {
      results.push('done');
    }
  };

  upper.pipe(destination);

  await upper.write('hello');
  await upper.write('world');
  await upper.end();

  assert.deepStrictEqual(results, ['HELLO', 'WORLD', 'done']);
});

test('async iteration drains buffered data and finishes on empty streams', async () => {
  const readable = new Readable();
  readable.push('first');
  readable.push(null);
  assert.deepStrictEqual(await Array.fromAsync(readable), ['first']);
  assert.deepStrictEqual(await Array.fromAsync(Readable.from([])), []);
});
