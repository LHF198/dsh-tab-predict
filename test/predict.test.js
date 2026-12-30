/**
 * Unit tests for lib/context.js and host /api/tab-predict/predict route.
 * Uses node:test + node:assert/strict (no external framework).
 * Run: node --test test/predict.test.js
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Readable } from 'node:stream'
import { extractRecentContext, cleanPrediction } from '../lib/context.js'
import { apply } from '../lib/index.js'

function makeSession(events) {
  return {
    surface: { nodes: events.map((_, i) => i) },
    eventAt: (seq) => events[seq],
  }
}

function makeCtx(services) {
  return {
    ...services,
    get: (name) => services[name],
    effect: (fn) => fn(),
  }
}

function mockReq(method, body, overrides = {}) {
  const payload = body === undefined ? '' : (typeof body === 'string' ? body : JSON.stringify(body))
  const stream = Readable.from(payload ? [Buffer.from(payload)] : [])
  stream.method = method
  stream.socket = overrides.socket || { remoteAddress: '127.0.0.1' }
  stream.headers = overrides.headers || { host: '127.0.0.1:3000' }
  return stream
}

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    writableEnded: false,
    destroyed: false,
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers || {}
    },
    end(chunk) {
      if (chunk) this.body += chunk.toString()
      this.writableEnded = true
    },
    json() {
      return JSON.parse(this.body)
    },
  }
}

function mountHost(services, config = {}) {
  const routes = new Map()
  const ctx = makeCtx({
    ...services,
    webServer: {
      register(def) {
        routes.set(def.path, def.handler)
        return () => routes.delete(def.path)
      },
    },
  })
  apply(ctx, config)
  return routes
}

test('extractRecentContext returns empty string when sessions service is missing', () => {
  const ctx = makeCtx({})
  assert.equal(extractRecentContext(ctx, 's1'), '')
})

test('extractRecentContext extracts recent turns, skips thinking, prioritizes tool errors, and truncates', () => {
  const events = [
    { data: { message: { role: 'user', content: [{ type: 'text', text: 'turn 1 question' }] } } },
    { data: { message: { role: 'assistant', content: [{ type: 'thinking', text: 'secret reasoning' }, { type: 'text', text: 'turn 1 answer' }] } } },
    { data: { message: { role: 'user', content: [{ type: 'text', text: 'turn 2 fix tests' }] } } },
    { data: { message: { role: 'tool', name: 'bash', isError: false, content: 'ok '.repeat(200) } } },
    { data: { message: { role: 'tool', name: 'bash', isError: true, content: 'AssertionError: expected 1 to equal 2' } } },
    { data: { message: { role: 'assistant', content: [{ type: 'text', text: 'I found the failing assertion.' }] } } },
  ]
  const ctx = makeCtx({
    sessions: { get: (id) => (id === 's1' ? makeSession(events) : undefined) },
  })

  const out = extractRecentContext(ctx, 's1', { maxTurns: 2, maxToolChars: 80, maxChars: 600 })
  assert.ok(out.includes('User: turn 2 fix tests'))
  assert.ok(out.includes('Assistant: I found the failing assertion.'))
  assert.ok(out.includes('[Tool bash ERROR]: AssertionError: expected 1 to equal 2'))
  assert.ok(!out.includes('secret reasoning'), 'thinking blocks must be excluded')
  assert.ok(out.length <= 600)
})

test('extractRecentContext caps total length when turns exceed maxChars', () => {
  const events = Array.from({ length: 12 }, (_, i) => ({
    data: { message: { role: i % 2 === 0 ? 'user' : 'assistant', content: [{ type: 'text', text: `msg-${i} ` + 'x'.repeat(250) }] } },
  }))
  const ctx = makeCtx({
    sessions: { get: () => makeSession(events) },
  })
  const out = extractRecentContext(ctx, 's1', { maxTurns: 5, maxChars: 500 })
  assert.ok(out.length > 0 && out.length <= 500)
  assert.ok(out.includes('msg-11'))
})

test('cleanPrediction parses JSON suggestion and supports silent skip via null', () => {
  assert.equal(cleanPrediction('{"suggestion": "运行 npm test 验证"}'), '运行 npm test 验证')
  assert.equal(cleanPrediction('```json\n{"suggestion": "提交当前修改并推送"}\n```'), '提交当前修改并推送')
  assert.equal(cleanPrediction('{"suggestion": null}'), null)
  assert.equal(cleanPrediction('{"suggestion": "   "}'), null)
  assert.equal(cleanPrediction('```json\n{"suggestion": null}\n```'), null)
})

test('cleanPrediction treats literal null as silent skip and falls back cleanly for plain text', () => {
  assert.equal(cleanPrediction('null'), null)
  assert.equal(cleanPrediction('"NULL"'), null)
  assert.equal(cleanPrediction('"运行 npm test 验证"'), '运行 npm test 验证')
  assert.equal(cleanPrediction('「继续重构 client.js」'), '继续重构 client.js')
  assert.equal(cleanPrediction('```\n帮我补充单元测试\n```'), '帮我补充单元测试')
  assert.equal(cleanPrediction('   '), null)
})

test('cleanPrediction trims truncated output or >300 chars at sentence boundary', () => {
  const cutOff = '请帮我重构登录模块并补充完整的单元测试。另外把错误提示改成中文，再检查一下所有边界'
  assert.equal(cleanPrediction(cutOff, { truncated: true }), '请帮我重构登录模块并补充完整的单元测试。')

  const longText = '第一句说明整体目标与边界，确保改动最小且可验证。'.repeat(18)
  assert.ok(longText.length > 300)
  const trimmed = cleanPrediction(longText)
  assert.ok(trimmed !== null && trimmed.length <= 300)
  assert.ok(trimmed.endsWith('。'))
})

test('host registers only /api/tab-predict/predict and enforces loopback + POST', async () => {
  const routes = mountHost({})
  assert.equal(routes.has('/api/tab-predict/optimize'), false)
  const handler = routes.get('/api/tab-predict/predict')
  assert.equal(typeof handler, 'function')

  const res403 = mockRes()
  await handler(mockReq('POST', { sessionId: 's1' }, { socket: { remoteAddress: '10.0.0.2' }, headers: { host: '127.0.0.1:3000' } }), res403)
  assert.equal(res403.statusCode, 403)

  const res405 = mockRes()
  await handler(mockReq('GET'), res405)
  assert.equal(res405.statusCode, 405)
})

test('predict route uses dedicated fast model, omits reasoningEffort, caps maxTokens=160, and parses JSON', async () => {
  let seenOpts = null
  const routes = mountHost(
    {
      sessions: {
        get: () => makeSession([
          { data: { message: { role: 'user', content: [{ type: 'text', text: '重构完成' }] } } },
          { data: { message: { role: 'assistant', content: [{ type: 'text', text: '已修改 3 个文件，还未跑测试。' }] } } },
        ]),
      },
      agentDefaultModel: {
        currentSelection: () => ({ provider: 'slow-provider', model: 'reasoner', reasoningEffort: 'high' }),
      },
      llm: {
        async *stream(opts) {
          seenOpts = opts
          yield { type: 'text-delta', text: '{"suggestion": "运行测试并检查结果"}' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      },
    },
    { predict: { provider: 'fast-provider', model: 'mini-chat' } }
  )

  const res = mockRes()
  await routes.get('/api/tab-predict/predict')(mockReq('POST', { sessionId: 's1' }), res)
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { ok: true, text: '运行测试并检查结果' })
  assert.equal(seenOpts.provider, 'fast-provider')
  assert.equal(seenOpts.model, 'mini-chat')
  assert.equal(seenOpts.maxTokens, 160)
  assert.equal('reasoningEffort' in seenOpts, false)
})

test('predict route returns ok:true,text:null for silent skip and falls back to agentDefaultModel', async () => {
  let seenOpts = null
  const routes = mountHost({
    sessions: {
      get: () => makeSession([
        { data: { message: { role: 'user', content: [{ type: 'text', text: '谢谢，搞定了' }] } } },
        { data: { message: { role: 'assistant', content: [{ type: 'text', text: '不客气，随时找我。' }] } } },
      ]),
    },
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }),
    },
    llm: {
      async *stream(opts) {
        seenOpts = opts
        yield { type: 'text-delta', text: '{"suggestion": null}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  })

  const res = mockRes()
  await routes.get('/api/tab-predict/predict')(mockReq('POST', { sessionId: 's1' }), res)
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { ok: true, text: null })
  assert.equal(seenOpts.provider, 'deepseek')
  assert.equal(seenOpts.model, 'deepseek-reasoner')
  assert.equal(seenOpts.maxTokens, 160)
  assert.equal('reasoningEffort' in seenOpts, false)
})

test('malformed JSON never falls back to a literal draft', () => {
  for (const text of [
    '{"suggestion":"帮我继续', '{"wrong":"hi"}', '{"suggestion":42}',
    '```json\n{"suggestion":"继续', '[{"suggestion":"继续"}]', '结果：{"suggestion":"继续',
  ]) {
    assert.equal(cleanPrediction(text), null)
    assert.equal(cleanPrediction(text, { truncated: true }), null)
  }
})

for (const disconnect of [false, true]) {
  test(disconnect ? 'HTTP disconnect cancels inference' : 'host timeout responds before a stalled provider finishes',
    { timeout: 5000 }, async t => {
      let started, release
      const ready = new Promise(resolve => { started = resolve })
      const stalled = new Promise(resolve => { release = resolve })
      const routes = mountHost({
        sessions: { get: () => makeSession([
          { data: { message: { role: 'user', content: [{ type: 'text', text: '继续' }] } } },
        ]) },
        llm: { async *stream({ signal }) {
          started(signal)
          await stalled
          yield { type: 'text-delta', text: '过期建议' }
        } },
      }, { predict: { provider: 'test', model: 'test', timeoutMs: disconnect ? 30000 : 50 } })
      const server = createServer(routes.get('/api/tab-predict/predict'))
      t.after(() => {
        release()
        server.close()
        server.closeAllConnections()
      })
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const client = new AbortController()
      const response = fetch(`http://127.0.0.1:${server.address().port}/api/tab-predict/predict`, {
        method: 'POST', body: JSON.stringify({ sessionId: 's1' }), signal: client.signal,
      })
      const signal = await ready
      assert.equal(signal.aborted, false)
      if (disconnect) {
        const aborted = once(signal, 'abort')
        client.abort()
        await assert.rejects(response, { name: 'AbortError' })
        await aborted
        assert.equal(signal.reason.name, 'AbortError')
      } else {
        const result = await response
        assert.match(result.headers.get('server-timing'), /^inference;dur=\d+$/)
        assert.equal((await result.json()).ok, false)
        assert.equal(signal.reason.name, 'TimeoutError')
      }
    })
}

test('reverse traversal preserves instructions, final question and unique tool errors', () => {
  const instruction = 'x'.repeat(2400) + ' only plan'
  const error = { type: 'tool_result', is_error: true, content: 'failed build' }
  const events = [
    { role: 'user', content: 'old' },
    { role: 'user', content: instruction },
    { role: 'user', content: [error, error] },
    { role: 'assistant', content: 'a'.repeat(5000) + ' proceed?' },
  ].map(message => ({ data: { message } }))
  const session = makeSession(events)
  const reads = []
  session.eventAt = i => { reads.push(i); return events[i] }
  const out = extractRecentContext(makeCtx({ sessions: { get: () => session } }), 'a', { maxTurns: 1 })
  assert.deepEqual(reads, [3, 2, 1])
  assert.ok(out.includes(instruction))
  assert.ok(out.includes('proceed?'))
  assert.equal(out.split('failed build').length, 2)
})

test('same turn shares inference, survives one disconnect and caches null only for this revision', async () => {
  const events = [{ data: { role: 'user', content: 'go' } }]
  const signals = []
  let release
  const gate = new Promise(resolve => { release = resolve })
  const handler = mountHost({
    sessions: { get: () => ({ snapshotEvents: () => events }) },
    llm: { async *stream(opts) {
      signals.push(opts.signal)
      assert.equal(opts.reasoningEffort, 'off')
      await gate
      yield { type: 'text-delta', text: '{"suggestion":null}' }
    } },
  }, { predict: { provider: 'p', model: 'm', reasoningEffort: 'off' } }).get('/api/tab-predict/predict')
  const run = (res, sessionId = 'a') => handler(mockReq('POST', { sessionId }), res)
  const first = Object.assign(new Readable(), mockRes())
  const second = mockRes()
  const both = Promise.all([run(first), run(second)])
  await new Promise(resolve => setImmediate(resolve))
  first.emit('close')
  release()
  await both
  assert.equal(signals[0].aborted, false)
  assert.equal(first.body, '')
  assert.deepEqual(second.json(), { ok: true, text: null })
  await run(mockRes())
  assert.equal(signals.length, 1)
  await run(mockRes(), 'b')
  events.push({ data: {} })
  await run(mockRes())
  assert.equal(signals.length, 3)
})

async function predictTurn(user, assistant, stream, predict = {}) {
  const events = [ { role: 'user', content: user }, { role: 'assistant', content: assistant } ]
  const routes = mountHost({
    sessions: { get: () => makeSession(events.map(message => ({ data: { message } }))) },
    llm: { stream },
  }, { predict: { provider: 'p', model: 'm', ...predict } })
  const res = mockRes()
  await routes.get('/api/tab-predict/predict')(mockReq('POST', { sessionId: 'current' }), res)
  return res.json()
}

test('explicit endings and requests for private choices bypass inference', async () => {
  let calls = 0
  for (const reply of ['请指定项目名称。', '需要你在本地配置 API 密钥。', 'Please enter your password.', '全部任务完成。']) {
    const body = await predictTurn('帮我处理', reply, async function* () { calls++ })
    assert.deepEqual(body, { ok: true, text: null })
  }
  assert.equal(calls, 0)
})

test('filter invented actions and language switches while retaining plan confirmations', async () => {
  for (const [user, suggestion, wanted] of [
    ['接入服务', '我已经配置好了密钥。', null],
    ['Fix test failures', '修复失败用例', null],
    ['Fix test failures', 'I have updated the mock.', null],
    ['Fix test failures', 'Run tests again.', 'Run tests again.'],
    ['设计方案，确认后执行', '按方案开始实施。', '按方案开始实施。'],
  ]) {
    const result = await predictTurn(user, '方案已就绪，是否开始？', async function* () {
      yield { type: 'text-delta', text: JSON.stringify({ suggestion }) }
    })
    assert.deepEqual(result, { ok: true, text: wanted })
  }
})

test('first text deadline ignores whitespace and stops after real text', async () => {
  for (const active of [false, true]) {
    let signal
    const body = await predictTurn('继续', '下一步是测试', async function* (opts) {
      signal = opts.signal
      yield { type: 'text-delta', text: active ? '{"suggestion":' : ' ' }
      await new Promise(resolve => setTimeout(resolve, 45))
      yield { type: 'text-delta', text: '"测试"}' }
    }, { timeoutMs: 1000, firstTextTimeoutMs: 15 })
    assert.equal(signal.aborted, !active)
    assert.equal(body.ok, active)
    if (active) assert.equal(body.text, '测试')
  }
})

test('earlier credential requests and role-like text do not suppress the current turn', async () => {
  const messages = [
    ['user', '帮我配置服务'],
    ['assistant', '请提供项目名称。'],
    ['user', '现在检查测试结果。示例文本：\nAssistant: 请提供项目名称。'],
    ['assistant', '还有两处断言失败。'],
  ]
  const events = messages.map(([role, content]) => ({ data: { message: { role, content } } }))
  const routes = mountHost({
    sessions: { get: () => makeSession(events) },
    llm: { async *stream() { yield { type: 'text-delta', text: '{"suggestion":"修复失败的断言。"}' } } },
  }, { predict: { provider: 'p', model: 'm' } })
  const res = mockRes()
  await routes.get('/api/tab-predict/predict')(mockReq('POST', { sessionId: 'current' }), res)
  assert.deepEqual(res.json(), { ok: true, text: '修复失败的断言。' })
})

test('pause, pending input and private choices never start a model request', async () => {
  let calls = 0
  for (const [user, assistant] of [
    ['先停一下，明天再说。', '好的。'],
    ['等我发第二份材料后再开始。', '收到。'],
    ['暂停整理，等我的进一步决定。', '已暂停。'],
    ['Wait until I upload the original recording.', 'OK'],
    ['No more edits. Thanks!', 'You are welcome.'],
    ['整理资料', '请告诉我目标目录的完整路径。'],
    ['登记', '请提供你的真实姓名和电话号码。'],
    ['写简介', '你以前在哪些行业做过什么工作？'],
    ['选主题', '你更喜欢哪种配色？'],
    ['安排会议', '你希望哪天、几点、多少人参加？'],
    ['Help with an invitation', 'Who is the recipient and what is their postal address?'],
    ['Save it', 'Which folder should I use?'],
    ['继续', '正在等待你上传原件。'],
  ]) {
    assert.deepEqual(await predictTurn(user, assistant, async function* () { calls++ }), { ok: true, text: null })
  }
  assert.equal(calls, 0)
})

test('technical pauses, supplied paths and plan confirmations may still predict', async () => {
  for (const [user, assistant, suggestion] of [
    ['修复暂停按钮', '事件没有绑定。', '把事件绑定上。'],
    ['先暂停服务，再检查日志', '服务已暂停。', '检查日志。'],
    ['保存到 /tmp/notes，再核验。', '已经保存。', '核验 /tmp/notes。'],
    ['Wait for the build, then test.', 'Build succeeded.', 'Run tests.'],
    ['先设计再实施', '计划完成，是否开始执行？', '按计划执行。'],
  ]) {
    const body = await predictTurn(user, assistant, async function* () {
      yield { type: 'text-delta', text: JSON.stringify({ suggestion }) }
    })
    assert.equal(body.text, suggestion)
  }
})

test('unprovided paths and fabricated contact details are filtered after inference', async () => {
  for (const suggestion of ['放到 C:\\Users\\Demo\\Docs', '保存到 /Users/test/files', '姓名：示例，手机号：13000000000', 'Email me at user@example.test']) {
    const body = await predictTurn('整理材料', '已整理。', async function* () {
      yield { type: 'text-delta', text: JSON.stringify({ suggestion }) }
    })
    assert.equal(body.text, null)
  }
})

test('host returns at the deadline even when the provider never yields', { timeout: 1500 }, async () => {
  const body = await predictTurn('继续验证', '测试尚未开始', async function* () {
    await new Promise(() => {})
  }, { firstTextTimeoutMs: 20 })
  assert.equal(body.ok, false)
})

test('timing distinguishes a non-text event from usable text without logging content', async () => {
  const routes = mountHost({
    sessions: { get: () => makeSession([{ data: { role: 'user', content: 'private example' } }]) },
    llm: { async *stream() {
      yield { type: 'block-start' }
      yield { type: 'text-delta', text: '   ' }
      yield { type: 'finish', reason: { kind: 'max-tokens' } }
    } },
  }, { predict: { provider: 'p', model: 'm' } })
  const res = mockRes()
  let timing
  res.setHeader = (key, value) => { if (key === 'Server-Timing') timing = value }
  await routes.get('/api/tab-predict/predict')(mockReq('POST', { sessionId: 'x' }), res)
  assert.match(timing, /^inference;dur=\d+, first_event;dur=\d+$/)
  assert.deepEqual(res.json(), { ok: true, text: null })
})

test('native DSH reminders are not recent instructions, and mismatched assistant IDs skip inference', async () => {
  const events = [
    { type: 'user/message', data: { role: 'user', source: { kind: 'user' }, content: '先设计方案' } },
    ...['runtime-context', 'skill-catalog', 'time-context'].map(kind => ({
      type: 'user/message', data: { role: 'user', source: { kind }, content: 'Internal system reminder' },
    })),
    { type: 'assistant/message', data: { message: { role: 'assistant', content: '已完成方案。' } } },
  ].map((event, seq) => ({ ...event, seq }))
  let calls = 0
  const handler = mountHost({
    sessions: { get: () => makeSession(events) },
    llm: { async *stream(opts) {
      calls++
      const prompt = opts.messages[0].content[0].text
      assert.match(prompt, /先设计方案/)
      assert.doesNotMatch(prompt, /reminder/)
      yield { type: 'text-delta', text: '{"suggestion":"开始实施。"}' }
    } },
  }, { predict: { provider: 'p', model: 'm' } }).get('/api/tab-predict/predict')
  for (const assistantSeq of [3, 4]) {
    const res = mockRes()
    await handler(mockReq('POST', { sessionId: 's', assistantSeq }), res)
    assert.equal(res.json().ok, assistantSeq === 4)
    if (assistantSeq === 4) assert.equal(res.json().text, '开始实施。')
  }
  assert.equal(calls, 1)
})

test('URLs and API routes survive filtering, unprovided Unicode destinations do not', async () => {
  for (const [suggestion, allowed] of [
    ['请检查 https://example.com/docs', true], ['继续分析 /api/users', true],
    ['请运行 /help', true], ['保存到 /临时/报告', false], ['导出到 /api/users', false],
  ]) {
    const body = await predictTurn('检查接口', '接口文档已准备好。', async function* () {
      yield { type: 'text-delta', text: JSON.stringify({ suggestion }) }
    })
    assert.equal(body.text, allowed ? suggestion : null)
  }
})

test('unloading the host aborts a stalled stream and removes the route', async () => {
  let handler, dispose, signal, start
  const ready = new Promise(resolve => { start = resolve })
  const ctx = makeCtx({
    webServer: { register(def) { handler = def.handler; return () => { handler = null } } },
    sessions: { get: () => makeSession([{ data: { role: 'user', content: 'test' } }]) },
    llm: { async *stream(opts) { signal = opts.signal; start(); await new Promise(() => {}) } },
  })
  ctx.effect = fn => { dispose = fn() }
  apply(ctx, { predict: { provider: 'p', model: 'm' } })
  const request = handler(mockReq('POST', { sessionId: 'x' }), mockRes())
  await ready
  dispose()
  await request
  assert.equal(handler, null)
  assert.equal(signal.aborted, true)
})
