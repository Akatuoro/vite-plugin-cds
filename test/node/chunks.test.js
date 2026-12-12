import assert from 'node:assert/strict'
import test from 'node:test'
import { components, generateChunks } from './chunks.js'

test('components order independent cycles, shared leaves and self-references', () => {
  const edges = new Map([
    ['entry', ['a', 'leaf', 'self']],
    ['a', ['b', 'c']], ['b', ['a', 'leaf']],
    ['c', ['d']], ['d', ['e']], ['e', ['c', 'leaf']],
    ['leaf', ['runtime:external']], ['self', ['self']],
  ])
  assert.deepEqual(components(edges), [['leaf'], ['e', 'd', 'c'], ['b', 'a'], ['self'], ['entry']])
})

test('regenerate a circular Rolldown output and return dependencies first', async t => {
  const { rolldown } = await import('@rolldown/browser')
  const sources = new Map([
    ['/a.mjs', 'import { read } from "/b.mjs"; export const value = 42; export { read }'],
    ['/b.mjs', 'import { value } from "/a.mjs"; export function read() { return value }'],
  ])
  const build = await rolldown({
    input: [...sources.keys()], platform: 'neutral', preserveEntrySignatures: 'strict',
    plugins: [{ name: 'fixture', resolveId: id => id, load: id => sources.get(id) }],
  })
  t.after(() => build.close())
  let attempts = 0
  const chunks = await generateChunks({
    generate(options) {
      // Force one chunk per module on the first attempt to exercise the retry.
      if (++attempts === 1) options.codeSplitting.groups[0].name = id => sources.has(id) ? id.slice(1) : null
      return build.generate(options)
    },
  }, new Map([['/a.mjs', ['/b.mjs']], ['/b.mjs', ['/a.mjs']]]))
  assert.equal(attempts, 2)
  const ready = new Set()
  for (const chunk of chunks) {
    for (const dep of chunk.imports) assert(ready.has(dep), dep)
    ready.add(chunk.fileName)
  }
  assert(chunks.some(chunk => [...sources.keys()].every(id => chunk.moduleIds.includes(id))))
})
