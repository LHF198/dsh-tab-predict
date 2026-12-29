import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { setImmediate } from 'node:timers/promises'

const source = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')

// Exercise the shipped loader bundle with controlled slot props, timers and fetch.
function mount(delay) {
  const slots = new Map()
  const requests = []
  const drafts = []
  const card = { getAttribute: () => 's1', querySelector: () => editor }
  const editor = { closest: selector => selector === '[data-composer-card]' ? card : editor }
  let keydown, timer, dispose, plugin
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
      signal: opts.signal,
      reply: text => resolve({ json: () => ({ ok: true, text }) }),
    })),
  })
  plugin.apply({
    effect(fn) { dispose = [...fn()].pop() },
    locale: { register() {}, bind: () => key => key },
    slots: { inject: (_, fn) => fn(), register: (def, fn) => slots.set(def.name, fn) },
    timeout(fn, ms) { requests.delay = ms; timer = fn; return () => { timer = null } },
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
  function flush() { const fn = timer; timer = null; fn?.() }
  function turn() { sync({ running: true }); sync({ running: false }); flush() }
  function press(key, overrides) {
    let prevented = false
    keydown?.({ key, preventDefault() { prevented = true }, stopPropagation() {}, ...overrides })
    return prevented
  }
  return { requests, drafts, document, editor, card, sync, flush, turn, press, dispose,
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
  for (const change of [{ input: { draft: '我' } }, { sessionId: 's2' }, { running: true }]) {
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
