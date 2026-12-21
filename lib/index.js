/**
 * dsh-prompt-optimizer — host half.
 *
 * Exposes two loopback-only HTTP routes:
 *   1. POST /api/prompt-optimizer/predict  — fast Codex-style intent prediction
 *      (`next` prompt on turn end, or `continue` draft completion while typing).
 *      Reads recent conversation context via `sessions` when available,
 *      prefers a configured dedicated fast model, and omits `reasoningEffort`
 *      for low latency and token efficiency.
 *   2. POST /api/prompt-optimizer/optimize — legacy on-demand draft optimizer
 *      using the session's currently selected model through `llm`.
 *
 * Privacy: all traffic is loopback-only and goes exclusively through DSH's own
 * `llm` service; nothing is persisted or sent to third-party endpoints.
 */
export const name = 'dsh-tab-predict'

import { TimedAbortController } from './abort.js'
import { extractRecentContext, cleanPrediction } from './context.js'

/** Hard dependency: the web route carrier. `llm`/`agentDefaultModel`/`sessions` are read optionally per request. */
export const inject = ['webServer']

const API_PATH = '/api/tab-predict/optimize'
const PREDICT_API_PATH = '/api/tab-predict/predict'
const MAX_JSON_BODY_BYTES = 256 * 1024
const MODEL_TIMEOUT_MS = 90000
const DEFAULT_PREDICT_TIMEOUT_MS = 12000
const PREDICT_MAX_TOKENS = 160

const OPTIMIZER_SYSTEM_BASE =
  '你是一个提示词优化器。请将用户提供的原始输入改写成清晰、具体、可执行的提示词。' +
  '补充目标、必要的上下文、约束条件和期望输出格式，但不得虚构事实、背景、数据或用户未表达的要求。' +
  '只输出优化后的提示词，不要解释修改过程，不要加引号。'

const PREDICT_NEXT_SYSTEM =
  '你是一个极速意图预测器。根据最近几轮对话和工具结果摘要，预测用户最可能发送的下一条指令或提问。' +
  '要求：紧贴当前上下文，具体可执行，简短自然（1–2 句话以内），使用与用户最近消息相同的语言。' +
  '只输出预测的用户消息正文，不要解释，不要加引号，不要加前缀。'

const PREDICT_CONTINUE_SYSTEM =
  '你是一个极速输入框续写器。根据对话上下文（如有）和用户已输入的半句话草稿，自然地补全用户接下来想输入的内容。' +
  '要求：只输出草稿之后的续写部分，绝不要重复用户已输入的草稿；简短自然，语言与草稿保持一致。' +
  '不要解释，不要加引号，不要加前缀。'

const STYLE_HINTS = {
  general: '',
  professional: '采用更专业、正式的措辞，突出严谨与可操作性。',
  concise: '尽量精简，去除冗余修饰，保留关键信息与结构。',
  coding: '面向编程任务：明确输入/输出、约束、边界条件与验收标准。',
}

const LANG_HINTS = {
  auto: '输出语言与原始输入的主要语言保持一致。',
  zh: '一律输出中文。',
  en: '一律输出英文。',
}

/** Compose the optimizer system prompt from a style and language selection. */
function buildSystem(style, language) {
  const s = STYLE_HINTS[style] || STYLE_HINTS.general
  const l = LANG_HINTS[language] || LANG_HINTS.auto
  return OPTIMIZER_SYSTEM_BASE + s + l
}

function userMessage(text, id = 'prompt-optimizer-input') {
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
  return raw > 0 ? raw : DEFAULT_PREDICT_TIMEOUT_MS
}

function apply(ctx, config = {}) {
  // Legacy on-demand prompt optimizer route.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: API_PATH,
    handler: async (req, res) => {
      if (!isLoopbackRequest(req)) return writeError(res, 403, 'forbidden: loopback-only')
      if (req.method !== 'POST') return writeError(res, 405, 'method not allowed')
      const body = await readJsonBody(req)
      if (body === undefined) return writeError(res, 400, 'invalid JSON body')

      const text = typeof body.text === 'string' ? body.text.trim() : ''
      if (text === '') return writeJson(res, 200, { ok: false, message: '请输入要优化的内容。' })
      const style = typeof body.style === 'string' ? body.style : 'general'
      const language = typeof body.language === 'string' ? body.language : 'auto'

      const llm = ctx.get('llm')
      const modelService = ctx.get('agentDefaultModel')
      if (llm === undefined || modelService === undefined) {
        return writeJson(res, 200, { ok: false, message: '当前没有可用的模型。' })
      }
      const pick = modelService.currentSelection()
      if (pick === undefined || typeof pick.provider !== 'string' || typeof pick.model !== 'string') {
        return writeJson(res, 200, { ok: false, message: '当前没有可用的模型。' })
      }

      const opts = {
        provider: pick.provider,
        model: pick.model,
        messages: [userMessage(text)],
        system: buildSystem(style, language),
        maxTokens: 4096,
      }
      if (pick.reasoningEffort !== undefined) opts.reasoningEffort = pick.reasoningEffort

      const ctrl = typeof AbortController !== 'undefined' ? new TimedAbortController(MODEL_TIMEOUT_MS) : null
      if (ctrl !== null) opts.signal = ctrl.signal

      let out = ''
      try {
        for await (const chunk of llm.stream(opts)) {
          if (chunk.type === 'text-delta') out += chunk.text
          if (chunk.type === 'finish' && chunk.reason) {
            if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
              return writeJson(res, 200, { ok: false, message: '模型暂时无法完成优化，请稍后重试。' })
            }
            if (chunk.reason.kind === 'max-tokens') {
              return writeJson(res, 200, { ok: false, message: '模型输出被截断，请缩短输入后重试。' })
            }
          }
        }
      } catch (error) {
        console.error('[dsh-tab-predict] optimize request failed', error)
        return writeJson(res, 200, { ok: false, message: '优化请求失败，请检查模型配置后重试。' })
      } finally {
        if (ctrl !== null) ctrl.dispose()
      }

      out = out.trim()
      if (out === '') return writeJson(res, 200, { ok: false, message: '模型没有返回有效的优化结果。' })
      return writeJson(res, 200, { ok: true, text: out })
    },
  }))

  // Fast Codex-style intent prediction / draft continuation route.
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: PREDICT_API_PATH,
    handler: async (req, res) => {
      if (!isLoopbackRequest(req)) return writeError(res, 403, 'forbidden: loopback-only')
      if (req.method !== 'POST') return writeError(res, 405, 'method not allowed')
      const body = await readJsonBody(req)
      if (body === undefined) return writeError(res, 400, 'invalid JSON body')

      const mode = body.mode === 'continue' ? 'continue' : 'next'
      const draft = typeof body.draft === 'string' ? body.draft : ''
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId : ''

      if (mode === 'continue' && draft.trim().length < 2) {
        return writeJson(res, 200, { ok: false, message: 'empty draft' })
      }

      const llm = ctx.get('llm')
      const pick = resolvePredictModel(ctx, config)
      if (llm === undefined || pick === undefined) {
        return writeJson(res, 200, { ok: false, message: '当前没有可用的预测模型。' })
      }

      const contextText = extractRecentContext(ctx, sessionId)
      if (mode === 'next' && !contextText) {
        return writeJson(res, 200, { ok: false, message: 'no session context' })
      }

      const promptParts = []
      if (contextText) {
        promptParts.push('<recent_conversation>\n' + contextText + '\n</recent_conversation>')
      }
      if (mode === 'continue') {
        promptParts.push('<current_draft>\n' + draft + '\n</current_draft>')
        promptParts.push('请紧接 current_draft 的末尾输出续写内容（不要重复草稿）：')
      } else {
        promptParts.push('请预测用户接下来最可能发送的一条消息：')
      }

      // Intentionally omit `reasoningEffort` so prediction stays fast and cheap.
      const opts = {
        provider: pick.provider,
        model: pick.model,
        messages: [userMessage(promptParts.join('\n\n'), 'prompt-optimizer-predict')],
        system: mode === 'continue' ? PREDICT_CONTINUE_SYSTEM : PREDICT_NEXT_SYSTEM,
        maxTokens: PREDICT_MAX_TOKENS,
      }

      const ctrl = typeof AbortController !== 'undefined'
        ? new TimedAbortController(resolvePredictTimeout(config))
        : null
      const onClose = () => {
        if (ctrl !== null && !res.writableEnded) ctrl.cancel('cancel')
      }
      if (ctrl !== null) {
        opts.signal = ctrl.signal
        if (typeof req.on === 'function') req.on('close', onClose)
      }

      let out = ''
      try {
        for await (const chunk of llm.stream(opts)) {
          if (chunk.type === 'text-delta') out += chunk.text
          if (chunk.type === 'finish' && chunk.reason) {
            if (chunk.reason.kind === 'error' || chunk.reason.kind === 'aborted') {
              return writeJson(res, 200, { ok: false, message: '预测暂不可用' })
            }
          }
        }
      } catch (error) {
        if (ctrl !== null && ctrl.signal.aborted) {
          return writeJson(res, 200, { ok: false, message: '预测已取消或超时' })
        }
        console.error('[dsh-tab-predict] predict request failed', error)
        return writeJson(res, 200, { ok: false, message: '预测请求失败' })
      } finally {
        if (typeof req.off === 'function') req.off('close', onClose)
        else if (typeof req.removeListener === 'function') req.removeListener('close', onClose)
        if (ctrl !== null) ctrl.dispose()
      }

      const cleaned = cleanPrediction(out, mode, draft)
      if (!cleaned) {
        return writeJson(res, 200, { ok: false, message: '没有生成有效预测' })
      }

      const fullText = mode === 'continue' ? draft + cleaned : cleaned
      return writeJson(res, 200, { ok: true, mode, text: fullText, suffix: cleaned })
    },
  }))
}

export { apply }
