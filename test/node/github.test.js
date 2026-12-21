import { test } from 'node:test'
import assert from 'node:assert/strict'
import { githubParams } from './github.js'

test('convert pasted GitHub links into playground query parameters', () => {
  const parse = url => Object.fromEntries(githubParams(url))
  assert.deepEqual(parse('https://github.com/org/demo.git'), { github: 'org/demo' })
  assert.deepEqual(parse('https://github.com/org/demo/tree/main/test/a%20b'), { github: 'org/demo', ref: 'main', path: 'test/a b' })
  assert.deepEqual(parse('https://gist.github.com/user/abcd/0123#file-x'), { gist: 'abcd', ref: '0123' })
  assert.deepEqual(parse('https://gist.github.com/abcd'), { gist: 'abcd' })
  for (const url of ['https://other.example/org/foo', 'https://github.com/org/repo/issues/1',
    'https://github.com/org/..', 'https://github.com/org/demo/tree/main/%2e%2e']) assert.throws(() => parse(url))
})
