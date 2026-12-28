/**
 * dsh-tab-predict — host half.
 *
 * Exposes one loopback-only HTTP route:
 *   POST /api/tab-predict/predict — Codex-style post-turn next-prompt prediction.
 *     Reads recent conversation context via `sessions` when available,
 *     prefers a configured dedicated fast model, omits `reasoningEffort`
 *     for low latency and token efficiency, and supports silent skipping
 *     via `{"suggestion": null}`.
 *
 * Privacy: all traffic is loopback-only and goes exclusively through DSH's own
 * `llm` service; nothing is persisted or sent to third-party endpoints.
 */
export const name = 'dsh-tab-predict'

import { TimedAbortController } from './abort.js'
import { extractRecentContext, cleanPrediction } from './context.js'

/** Hard dependency: the web route carrier. `llm`/`agentDefaultModel`/`sessions` are read optionally per request. */
export const inject = ['webServer']

const PREDICT_API_PATH = '/api/tab-predict/predict'
const MAX_JSON_BODY_BYTES = 256 * 1024
const DEFAULT_PREDICT_TIMEOUT_MS = 12000
const PREDICT_MAX_TOKENS = 160

const PREDICT_NEXT_SYSTEM =
  '你是一个 Codex 风格的下一句意图预测器。根据 <recent_conversation> 中的最近几轮对话和工具结果摘要，预测用户最可能发送的下一条简短、可执行的指令。' +
  '要求：紧贴当前上下文，使用与用户最近消息相同的语言，只写 1 句话左右。' +
  '如果对话已经明显收尾、用户下一步意图不明确或开放性过强、或者没有明显有价值的后续操作，请静默跳过。' +
  '只输出严格 JSON：{"suggestion": "..."} 或 {"suggestion": null}，不要解释，不要输出多余字段。'

function userMessage(text, id = 'tab-predict-input') {
  return {
    id,
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }
}

/** Loopback-only gate, mirroring the shared fence used by other DSH web plugins. */
function isLoopbackRequest(request) {
  const address = request.socket.remoteAddress
  if (address !== '127.0.0.1' && address !== '::1' && address !== '::ffff:127.0.0.1') return false
  const host = request.headers.host
  if (typeof host !== 'string') return false
  let hostUrl
  try {
    hostUrl = new URL('http://' + host)
  } catch {
    return false
  }
  if (hostUrl.hostname !== '127.0.0.1' && hostUrl.hostname !== 'localhost' && hostUrl.hostname !== '[::1]') return false
  if (request.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = request.headers.origin
  if (origin === undefined) return true
  try {
    return new URL(origin).host === hostUrl.host
  } catch {
    return false
  }
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > MAX_JSON_BODY_BYTES) return undefined
    chunks.push(buffer)
  }
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    return typeof parsed === 'object' && parsed !== null ? parsed : undefined
  } catch {
    return undefined
  }
}

function writeJson(res, status, body) {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'referrer-policy': 'no-referrer',
  })
  res.end(JSON.stringify(body))
}

function writeError(res, status, message) {
  writeJson(res, status, { ok: false, message })
}

function resolvePredictModel(ctx, config) {
  const cfgProvider =
    (config && config.predict && typeof config.predict.provider === 'string' && config.predict.provider.trim()) ||
    (config && typeof config.predictProvider === 'string' && config.predictProvider.trim()) ||
    ''
  const cfgModel =
    (config && config.predict && typeof config.predict.model === 'string' && config.predict.model.trim()) ||
    (config && typeof config.predictModel === 'string' && config.predictModel.trim()) ||
    ''
  if (cfgProvider && cfgModel) {
    return { provider: cfgProvider, model: cfgModel }
  }
  const modelService = ctx.get('agentDefaultModel')
  if (modelService === undefined || typeof modelService.currentSelection !== 'function') return undefined
  const pick = modelService.currentSelection()
  if (pick === undefined || typeof pick.provider !== 'string' || typeof pick.model !== 'string') return undefined
  return { provider: pick.provider, model: pick.model }
}

function resolvePredictTimeout(config) {
  const raw = config && config.predict && typeof config.predict.timeoutMs === 'number'
    ? config.predict.timeoutMs
    : DEFAULT_PREDICT_TIMEOUT_MS
  return Number.isInteger(raw) && raw > 0 && raw <= 2147483647 ? raw : DEFAULT_PREDICT_TIMEOUT_MS
}

function apply(ctx, config = {}) {
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: PREDICT_API_PATH,
    handler: async (req, res) => {
      if (!isLoopbackRequest(req)) return writeError(res, 403, 'forbidden: loopback-only')
      if (req.method !== 'POST') return writeError(res, 405, 'method not allowed')
      const body = await readJsonBody(req)
      if (body === undefined) return writeError(res, 400, 'invalid JSON body')

      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''
      const contextText = extractRecentContext(ctx, sessionId)
      if (!contextText) {
        return writeJson(res, 200, { ok: false, message: 'no session context' })
      }

      const llm = ctx.get('llm')
      const pick = resolvePredictModel(ctx, config)
      if (llm === undefined || pick === undefined) {
        return writeJson(res, 200, { ok: false, message: '当前没有可用的预测模型。' })
      }

      const prompt =
        '<recent_conversation>\n' + contextText + '\n</recent_conversation>\n\n' +
        '请按 JSON 格式输出 {"suggestion": "..."} 或 {"suggestion": null}：'

      // Intentionally omit `reasoningEffort` so prediction stays fast and cheap.
      const opts = {
        provider: pick.provider,
        model: pick.model,
        messages: [userMessage(prompt, 'tab-predict-next')],
        system: PREDICT_NEXT_SYSTEM,
        maxTokens: PREDICT_MAX_TOKENS,
      }

      if (res.destroyed) return
      const ctrl = new TimedAbortController(resolvePredictTimeout(config))
      opts.signal = ctrl.signal
      // Reading the request body can close req even while the client is waiting.
      const onClose = () => {
        if (!res.writableEnded) ctrl.cancel('cancel')
      }
      // Finish the HTTP response even if a provider is slow to honor cancellation.
      const onAbort = () => {
        if (ctrl.signal.reason?.name === 'TimeoutError') {
          writeJson(res, 200, { ok: false, message: '预测已取消或超时' })
        }
      }
      ctrl.signal.addEventListener('abort', onAbort, { once: true })
      res.once?.('close', onClose)

      let out = ''
      let hitMaxTokens = false
      try {
        for await (const chunk of llm.stream(opts)) {
          if (ctrl.signal.aborted) return
          if (chunk.type === 'text-delta') out += chunk.text
          if (chunk.type === 'finish' && chunk.reason) {
            if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
              return writeJson(res, 200, { ok: false, message: '预测暂不可用' })
            }
            if (chunk.reason.kind === 'max-tokens') {
              hitMaxTokens = true
            }
          }
        }
      } catch (error) {
        if (ctrl.signal.aborted) return
        console.error('[dsh-tab-predict] predict request failed', error)
        return writeJson(res, 200, { ok: false, message: '预测请求失败' })
      } finally {
        res.off?.('close', onClose)
        ctrl.signal.removeEventListener('abort', onAbort)
        ctrl.dispose()
      }

      if (ctrl.signal.aborted) return
      const cleaned = cleanPrediction(out, { truncated: hitMaxTokens })
      if (cleaned === null) {
        return writeJson(res, 200, { ok: true, text: null })
      }
      return writeJson(res, 200, { ok: true, text: cleaned })
    },
  }))
}

export { apply }
