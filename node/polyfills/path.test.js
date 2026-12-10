import assert from 'node:assert/strict';
import { posix } from 'node:path';
import test from 'node:test';
import Path from './path.js';

test('join and normalize resolve dot segments while preserving relative paths', () => {
  for (const parts of [
    [], ['x', '../srv/books.js'], ['/project', 'x/../srv/books.js'],
    ['../..', 'srv', './books.js'], ['/', '..', 'books'], ['a//b', '../'],
    ['a', '..'], ['.', '/srv'], ['srv', 'a # b.js'],
  ]) {
    assert.equal(Path.join(...parts), posix.join(...parts));
    const input = parts.join('/');
    assert.equal(Path.normalize(input), posix.normalize(input));
  }
});
