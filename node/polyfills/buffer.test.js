import test from 'node:test';
import assert from 'node:assert';

import Buffer from './buffer.js';

test('Buffer.from creates buffers from strings and hex', () => {
  const utf8 = Buffer.from('hello');
  assert.ok(Buffer.isBuffer(utf8));
  assert.ok(!Buffer.isBuffer('ok'));
  assert.strictEqual(utf8.toString(), 'hello');

  const hex = Buffer.from('6869', 'hex');
  assert.strictEqual(hex.toString('hex'), '6869');
});

test('Buffer.concat joins buffers', () => {
  const combined = Buffer.concat([Buffer.from('hi '), Buffer.from('there')]);
  assert.strictEqual(combined.toString(), 'hi there');
});

test('decodes Base64 credentials and arbitrary bytes', () => {
  assert.strictEqual(Buffer.from('YWxpY2U6', 'base64').toString(), 'alice:');
  assert.strictEqual(Buffer.from('/wA=', 'base64').toString('hex'), 'ff00');
});
