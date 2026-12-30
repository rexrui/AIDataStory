import test from 'node:test'
import assert from 'node:assert/strict'
import { bindSession, currentSession, expire, protectDraft } from '../client/sociosync/ui/session.ts'

test('dirty session isolates the tree until the same account and current cookie both verify', async (t) => {
  const win = new EventTarget()
  const doc = new EventTarget()
  const calls = []
  let mounted = true, alert, account = 'other', status = 200, interrupt = false
  const root = { querySelectorAll: () => [], remove: () => { mounted = false } }
  Object.assign(doc, {
    getElementById: () => root,
    querySelector: () => ({ content: 'original' }),
    body: { append(node) { alert = node; alert.isConnected = true } },
    createElement: () => ({
      firstChild: {}, setAttribute() {}, focus() {}, append(button) { this.button = button },
      replaceWith(node) { mounted = node === root; this.isConnected = false },
    }),
  })
  const globals = {
    window: win, document: doc, BroadcastChannel: undefined,
    location: { reload: () => calls.push('reload') },
    fetch: async (url, options) => {
      calls.push(url)
      if (url === '/assistant/bootstrap') return Response.json({ account, csrf: 'fresh' })
      assert.equal(options.headers['X-CSRF-Token'], 'fresh')
      if (interrupt) win.dispatchEvent(new Event('focus'))
      return Response.json({ ok: true }, { status })
    },
  }
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
    t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name])
  }
  bindSession('old', () => calls.push('clear'))
  const release = protectDraft(() => true)
  const old = currentSession()
  expire()
  expire()
  assert.deepEqual(calls, ['clear'])
  assert.ok(old.signal.aborted)
  assert.throws(currentSession, { name: 'AbortError' })
  await alert.button.onclick()
  assert.deepEqual(calls, ['clear', '/assistant/bootstrap'])
  assert.equal(mounted, false)
  account = 'original'
  for (status of [401, 403, 500]) {
    await alert.button.onclick()
    assert.equal(mounted, false)
  }
  status = 200
  interrupt = true
  await alert.button.onclick()
  assert.equal(mounted, false)
  interrupt = false
  await alert.button.onclick()
  assert.equal(mounted, true)
  assert.equal(currentSession().token, 'fresh')
  assert.ok(old.signal.aborted)
  release()
  expire()
  assert.equal(mounted, false)
  assert.deepEqual(calls.slice(-2), ['clear', 'reload'])
})
