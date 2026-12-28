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
        assert.equal((await (await response).json()).ok, false)
        assert.equal(signal.reason.name, 'TimeoutError')
      }
    })
}
