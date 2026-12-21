/**
 * Unit tests for lib/context.js and host /api/prompt-optimizer/predict route.
 * Uses node:test + node:assert/strict (no external framework).
 * Run: node --test test/predict.test.js
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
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

test('cleanPrediction strips outer quotes and code fences', () => {
  assert.equal(cleanPrediction('"运行 npm test 验证"', 'next'), '运行 npm test 验证')
  assert.equal(cleanPrediction('「继续重构 client.js」', 'next'), '继续重构 client.js')
  assert.equal(cleanPrediction('```\n帮我补充单元测试\n```', 'next'), '帮我补充单元测试')
  assert.equal(cleanPrediction('   ', 'next'), null)
})

test('cleanPrediction deduplicates echoed draft prefix in continue mode', () => {
  assert.equal(cleanPrediction('帮我写一个单元测试覆盖边界情况', 'continue', '帮我写一个'), '单元测试覆盖边界情况')
  assert.equal(cleanPrediction('单元测试覆盖边界情况', 'continue', '帮我写一个'), '单元测试覆盖边界情况')
  assert.equal(cleanPrediction('帮我写一个', 'continue', '帮我写一个'), null)
})

test('predict route rejects non-loopback (403) and non-POST (405)', async () => {
  const routes = mountHost({})
  const handler = routes.get('/api/tab-predict/predict')
  assert.equal(typeof handler, 'function')

  const res403 = mockRes()
  await handler(mockReq('POST', { mode: 'next' }, { socket: { remoteAddress: '10.0.0.2' }, headers: { host: '127.0.0.1:3000' } }), res403)
  assert.equal(res403.statusCode, 403)

  const res405 = mockRes()
  await handler(mockReq('GET'), res405)
  assert.equal(res405.statusCode, 405)
})

test('predict route uses dedicated fast model config and omits reasoningEffort', async () => {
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
          yield { type: 'text-delta', text: '运行测试并检查结果' }
          yield { type: 'finish', reason: { kind: 'stop' } }
        },
      },
    },
    { predict: { provider: 'fast-provider', model: 'mini-chat' } }
  )

  const res = mockRes()
  await routes.get('/api/tab-predict/predict')(mockReq('POST', { sessionId: 's1', mode: 'next' }), res)
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), { ok: true, mode: 'next', text: '运行测试并检查结果', suffix: '运行测试并检查结果' })
  assert.equal(seenOpts.provider, 'fast-provider')
  assert.equal(seenOpts.model, 'mini-chat')
  assert.equal(seenOpts.maxTokens, 160)
  assert.equal('reasoningEffort' in seenOpts, false)
})

test('predict route falls back to agentDefaultModel without reasoningEffort and strips draft prefix in continue mode', async () => {
  let seenOpts = null
  const routes = mountHost({
    agentDefaultModel: {
      currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-reasoner', reasoningEffort: 'high' }),
    },
    llm: {
      async *stream(opts) {
        seenOpts = opts
        yield { type: 'text-delta', text: '请帮我写一段简短的变更总结' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  })

  const res = mockRes()
  await routes.get('/api/tab-predict/predict')(
    mockReq('POST', { sessionId: '', mode: 'continue', draft: '请帮我写一段' }),
    res
  )
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), {
    ok: true,
    mode: 'continue',
    text: '请帮我写一段简短的变更总结',
    suffix: '简短的变更总结',
  })
  assert.equal(seenOpts.provider, 'deepseek')
  assert.equal(seenOpts.model, 'deepseek-reasoner')
  assert.equal(seenOpts.maxTokens, 160)
  assert.equal('reasoningEffort' in seenOpts, false)
})
