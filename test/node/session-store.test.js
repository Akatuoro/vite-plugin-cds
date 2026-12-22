import assert from 'node:assert/strict'
import test from 'node:test'
import { guardSession } from './session-store.js'

test('deleting a session requires the other editors to release it, including after a failed attempt',
  { skip: !globalThis.navigator?.locks }, async () => {
    const current = { id: crypto.randomUUID() }
    const a = new EventTarget(), b = new EventTarget()
    const first = guardSession(current, a)
    const second = guardSession(current, b)
    try {
      const wrong = () => assert.fail('Deleted a session in use')
      await assert.rejects(first(current.id, wrong), /other tabs/)
      await assert.rejects(second(current.id, wrong), /other tabs/)
      assert.equal(await first('another-session', () => 'ok'), 'ok')
      b.dispatchEvent(new Event('pagehide'))
      await assert.rejects(first(current.id, () => { throw Error('Storage failed') }), /Storage failed/)
      const outsider = guardSession(undefined, new EventTarget())
      await assert.rejects(outsider(current.id, wrong), /other tabs/)
      assert.equal(await first(current.id, () => 'deleted'), 'deleted')
    } finally {
      a.dispatchEvent(new Event('pagehide'))
      b.dispatchEvent(new Event('pagehide'))
    }
  })
