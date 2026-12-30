import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { setImmediate } from 'node:timers/promises'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

// Exercise the shipped loader bundle with controlled slot props, timers and fetch.
function mount(delay, bindings = new Map(), service = "std:timer") {
  const slots = new Map()
  const requests = []
  const drafts = []
  const card = { getAttribute: () => 's1', querySelector: () => editor }
  const editor = { closest: selector => selector === '[data-composer-card]' ? card : editor }
  let keydown, dispose, plugin
  const timers = new Map()
  const document = {
    activeElement: editor,
    head: { appendChild() {} },
    createElement: () => ({ dataset: {} }),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: (_, fn) => { keydown = fn },
    removeEventListener: (_, fn) => { if (fn === keydown) keydown = null },
  }
  const react = {
    Component: class {},
    useState: () => [0, () => {}],
    useEffect() {},
    createElement: (type, props, ...children) => ({ type, props, children }),
  }
  runInNewContext(source, {
    window: { __ModuleLoader__: { load: mod => { plugin = mod.factory(() => react) } } },
    document, AbortController,
    localStorage: { getItem: key => key.includes('delayMs') ? delay : null },
    fetch: (_, opts) => new Promise(resolve => requests.push({
      ...JSON.parse(opts.body), signal: opts.signal,
      fail: () => resolve({ json: () => ({ ok: false }) }),
      reply: text => resolve({ json: () => ({ ok: true, text }) }),
    })),
  })
  plugin.apply({
    get(key) { return key === service ? this : undefined },
    inject([key], activate) { if (key === service) activate(this) },
    effect(fn) { dispose = [...fn()].pop() },
    sessions: { binding: id => bindings.get(id) },
    locale: { register() {}, bind: () => key => key },
    slots: { inject: (_, fn) => fn(), register: (def, fn) => slots.set(def.name, fn) },
    timeout(fn, ms) { requests.delay = ms; timers.set(fn, ms); return () => timers.delete(fn) },
  })
  const props = {
    sessionId: 's1', input: { draft: '' }, running: false,
    inputActions: { setDraft: text => drafts.push(text) },
    useSession: select => select(props),
  }
  function render(slot) {
    const child = slots.get('conversation.input.' + slot)(props).children[0]
    return child.type(child.props)
  }
  function sync(changes) {
    Object.assign(props, changes)
    render('right')
    return render('dock')
  }
  function flush(limit = 500) { for (const [fn, ms] of [...timers]) if (ms <= limit && timers.delete(fn)) fn() }
  function turn() { sync({ running: true }); sync({ running: false }); flush() }
  function press(key, overrides) {
    let prevented = false
    keydown?.({ key, preventDefault() { prevented = true }, stopPropagation() {}, ...overrides })
    return prevented
  }
  return { timers, requests, drafts, document, editor, card, sync, flush, turn, press, dispose,
    toggle: () => render('right').props.onClick() }
}

test('idle mount, switching sessions and enabling do not predict, one completed turn predicts once', () => {
  const c = mount()
  c.sync()
  c.toggle()
  c.toggle()
  c.flush()
  c.sync({ sessionId: 's2' })
  c.flush()
  assert.equal(c.requests.length, 0)
  c.turn()
  assert.equal(c.requests.length, 1)
  c.dispose()
  assert.ok(c.requests[0].signal.aborted)
})

test('Tab only fills the current composer and respects IME, modifiers and visible popups', async () => {
  const c = mount()
  c.turn()
  c.requests[0].reply('继续')
  await setImmediate()
  assert.equal(c.sync().children[0].props.title, '继续')
  c.document.activeElement = { closest: () => null, getAttribute: () => 'true' }
  assert.equal(c.press('Tab'), false)
  c.document.activeElement = { closest: sel => sel === '[data-composer-card]' ? c.card : null }
  assert.equal(c.press('Tab'), false)
  c.document.activeElement = c.editor
  c.card.getAttribute = () => 'other'
  assert.equal(c.press('Tab'), false)
  c.card.getAttribute = () => 's1'
  for (const flags of [{ isComposing: true }, { keyCode: 229 }, { shiftKey: true }, { defaultPrevented: true }]) {
    assert.equal(c.press('Tab', flags), false)
  }
  c.document.querySelectorAll = () => [0, 12].map(height => ({ getBoundingClientRect: () => ({ height }) }))
  assert.equal(c.press('Escape'), false)
  assert.equal(c.press('Tab'), false)
  c.document.querySelectorAll = () => []
  assert.equal(c.press('Tab'), true)
  assert.equal(c.press('Tab'), false)
  assert.deepEqual(c.drafts, ['继续'])
})

test('Esc dismisses without filling, missing input actions do not swallow Tab', async () => {
  const c = mount()
  c.sync({ sessionId: 's2', inputActions: null })
  c.card.getAttribute = () => 's2'
  c.turn()
  c.requests[0].reply('继续')
  await setImmediate()
  assert.equal(c.press('Tab'), false)
  assert.equal(c.press('Escape'), true)
  assert.equal(c.sync(), null)
  assert.deepEqual(c.drafts, [])
})

test('typing cancels a scheduled prediction before fetch', () => {
  const c = mount()
  c.sync({ running: true })
  c.sync({ running: false })
  c.sync({ input: { draft: '/help' } })
  c.flush()
  assert.equal(c.requests.length, 0)
})

test('cancellation discards late results even after the composer becomes idle again', async () => {
  for (const change of [{ input: { draft: '我' } }, { running: true }]) {
    const c = mount()
    c.turn()
    c.sync(change)
    assert.ok(c.requests[0].signal.aborted)
    c.sync({ input: { draft: '' }, running: false })
    c.requests[0].reply('迟到的建议')
    await setImmediate()
    assert.equal(c.sync(), null)
  }
})

test('turn delay accepts zero and falls back on invalid preferences', () => {
  for (const [raw, expected] of [['0', 0], ['600', 600], ['-1', 100], ['2001', 100], [null, 100]]) {
    const c = mount(raw)
    c.turn()
    assert.equal(c.requests.delay, expected)
    c.dispose()
  }
})

function binding(seq, running = false) {
  const listeners = new Set()
  const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
  const snapshot = { blank: false, running, openState: 'open' }
  return {
    session: { subscribe, getSnapshot: () => snapshot },
    eventSource: { subscribe, getSnapshot: () => ({ entries: seq == null ? [] : [
      { event: { type: 'assistant/message', seq } },
      { event: { type: 'turn/end', data: { reason: { kind: 'completed' } } } },
    ] }) },
    update(next, busy = false) {
      seq = next
      snapshot.running = busy
      for (const fn of listeners) fn()
    },
    listeners,
  }
}

test('catch-up waits 500 ms, cancels fast switches, restores by session and expires only inactive text', async () => {
  const a = binding(8), b = binding(9)
  const c = mount(null, new Map([['s1', a], ['s2', b]]))
  c.sync()
  assert.equal(c.requests.delay, 500)
  c.sync({ sessionId: 's2' })
  c.flush()
  assert.deepEqual(c.requests.map(r => r.assistantSeq), [9])
  c.requests[0].reply('second')
  await setImmediate()
  const staleClick = c.sync().children[0].props.onClick
  c.sync({ sessionId: 's1' })
  c.flush()
  c.requests[1].reply('first')
  await setImmediate()
  staleClick()
  assert.deepEqual(c.drafts, [])
  assert.equal(c.sync().children[0].props.title, 'first')
  assert.equal(c.sync({ sessionId: 's2' }).children[0].props.title, 'second')
  assert.equal(c.requests.length, 2)
  c.flush(600000)
  assert.equal(c.sync({ sessionId: 's1' }), null)
  c.flush()
  assert.equal(c.requests.length, 3)
  c.dispose()
  assert.equal(c.timers.size + a.listeners.size + b.listeners.size, 0)
})

test('completion while away warms only the original session and newer events invalidate old results', async () => {
  const a = binding(null, true)
  const c = mount(null, new Map([['s1', a]]))
  c.sync({ running: true })
  c.sync({ sessionId: 's2', running: false })
  a.update(20)
  c.flush(100)
  assert.equal(c.requests[0].sessionId, 's1')
  c.requests[0].reply('A')
  await setImmediate()
  assert.equal(c.sync(), null)
  assert.equal(c.sync({ sessionId: 's1' }).children[0].props.title, 'A')
  a.update(null, true)
  a.update(30)
  c.flush()
  a.update(null, true)
  assert.equal(c.requests[1].signal.aborted, true)
  c.requests[1].reply('late')
  a.update(42)
  c.flush()
  await setImmediate()
  assert.equal(c.sync(), null)
  assert.equal(c.requests[2].assistantSeq, 42)
  c.dispose()
})

test('in-flight switch does not cancel or deliver to another composer', async () => {
  const c = mount(null, new Map([['s1', binding(10)]]))
  c.sync(); c.flush()
  c.sync({ sessionId: 's2' })
  assert.equal(c.requests[0].signal.aborted, false)
  c.requests[0].reply('one')
  await setImmediate()
  assert.equal(c.sync(), null)
  assert.equal(c.sync({ sessionId: 's1' }).children[0].props.title, 'one')
  c.dispose()
})

test('legacy timer service uses the same cancellable timeout mixin', () => {
  const c = mount(null, new Map(), 'timer')
  c.turn()
  assert.equal(c.requests.length, 1)
  c.dispose()
})

for (const action of ['Tab', 'Escape', 'skip', 'fail']) {
  test(action + ' is scoped to a turn across switches, with only one retry on re-entry', async () => {
    const a = binding(7)
    const c = mount(null, new Map([['s1', a]]))
    function revisit() {
      c.sync({ sessionId: 'other' })
      c.flush(600000)
      c.sync({ sessionId: 's1' })
      c.flush()
    }
    c.sync(); c.flush()
    if (action === 'fail') c.requests[0].fail()
    else c.requests[0].reply(action === 'skip' ? null : 'suggestion')
    await setImmediate()
    if (action === 'Tab' || action === 'Escape') assert.ok(c.press(action))
    revisit()
    if (action === 'fail') {
      assert.equal(c.requests.length, 2)
      c.requests[1].fail()
      await setImmediate()
    }
    revisit()
    assert.equal(c.requests.length, action === 'fail' ? 2 : 1)
    assert.equal(c.sync(), null)
    a.update(18)
    c.flush()
    assert.equal(c.requests.at(-1).assistantSeq, 18)
    c.dispose()
  })
}

test('draft, blank and failed sessions do not start catch-up and the LRU releases old subscriptions', () => {
  const bindings = new Map(Array.from({ length: 51 }, (_, i) => ['s'+i, binding(i)]))
  const c = mount(null, bindings)
  c.sync({ input: { draft: '保留' } }); c.flush()
  c.sync({ sessionId: 's2', input: { draft: '' }, blank: true }); c.flush()
  c.sync({ sessionId: 's3', blank: false, lastAgentError: 'failed' }); c.flush()
  assert.equal(c.requests.length, 0)
  for (const id of bindings.keys()) c.sync({ sessionId: id, lastAgentError: null })
  assert.equal(bindings.get('s0').listeners.size, 0)
  assert.equal(c.timers.size, 1)
  c.dispose()
  assert.equal(c.timers.size, 0)
})

test('a host without reply sequences regenerates instead of restoring on re-entry', async () => {
  const c = mount()
  c.sync({ blank: false })
  c.flush()
  c.requests[0].reply('old reply')
  await setImmediate()
  assert.equal(c.sync().children[0].props.title, 'old reply')
  c.sync({ sessionId: 'other', blank: true })
  assert.equal(c.sync({ sessionId: 's1', blank: false }), null)
  c.flush(499)
  assert.equal(c.requests.length, 1)
  c.flush()
  assert.equal(c.requests.length, 2)
  c.requests[1].reply('new reply')
  await setImmediate()
  assert.equal(c.sync().children[0].props.title, 'new reply')
  c.dispose()
})

test('a host without reply sequences aborts an in-flight prediction on exit', async () => {
  const c = mount()
  c.sync({ blank: false })
  c.flush()
  c.sync({ sessionId: 'other', blank: true })
  assert.equal(c.requests[0].signal.aborted, true)
  c.requests[0].reply('late reply')
  await setImmediate()
  assert.equal(c.sync({ sessionId: 's1', blank: false }), null)
  c.dispose()
})

test('failure retry requires re-entry and waits for the session to become ready', async () => {
  const c = mount(null, new Map([['s1', binding(7)]]))
  c.sync()
  c.flush()
  c.requests[0].fail()
  await setImmediate()
  c.sync({ pendingSubmissions: [1] })
  c.sync({ pendingSubmissions: [] })
  c.flush()
  assert.equal(c.requests.length, 1)
  c.sync({ sessionId: 'other', blank: true })
  c.sync({ sessionId: 's1', blank: false, pendingSubmissions: [1] })
  c.flush()
  assert.equal(c.requests.length, 1)
  c.sync({ pendingSubmissions: [] })
  c.flush()
  assert.deepEqual(c.requests.map(r => r.assistantSeq), [7, 7])
  c.requests[1].fail()
  await setImmediate()
  c.sync({ sessionId: 'other', blank: true })
  c.sync({ sessionId: 's1', blank: false })
  c.flush()
  assert.equal(c.requests.length, 2)
  c.dispose()
})
