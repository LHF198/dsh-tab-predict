/**
 * dsh-tab-predict — host context extractor & prediction parser.
 *
 * Pure ESM helper with zero external dependencies. Safely pulls the most
 * recent conversation turns and compact tool summaries from the DSH `sessions`
 * service without mutating session state or throwing on missing/unknown shapes.
 */

const DEFAULT_MAX_TURNS = 5
const DEFAULT_MAX_CHARS = 6000
const DEFAULT_MAX_TOOL_CHARS = 240
const DEFAULT_MAX_MSG_CHARS = 1200
const DEFAULT_MAX_NEXT_CHARS = 300

function truncate(text, maxLen) {
  if (typeof text !== 'string') return ''
  const trimmed = text.trim()
  if (trimmed.length <= maxLen) return trimmed
  if (maxLen <= 1) return trimmed.slice(0, maxLen)
  return trimmed.slice(0, maxLen - 1) + '…'
}

function flattenTextValue(value) {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts = []
    for (const item of value) {
      if (typeof item === 'string') {
        if (item.trim()) parts.push(item)
        continue
      }
      if (!item || typeof item !== 'object') continue
      const type = item.type
      if (type === 'thinking' || type === 'reasoning' || type === 'redacted_thinking') continue
      if (type === 'text' && typeof item.text === 'string') {
        if (item.text.trim()) parts.push(item.text)
      } else if (typeof item.content === 'string' && type !== 'tool-call' && type !== 'tool_use' && type !== 'tool-result' && type !== 'tool_result') {
        if (item.content.trim()) parts.push(item.content)
      }
    }
    return parts.join('\n')
  }
  return ''
}

function extractToolSummaryFromBlock(block, maxToolChars) {
  if (!block || typeof block !== 'object') return ''
  const name = block.name || block.toolName || block.tool || 'tool'
  const isError = Boolean(
    block.isError ||
    block.is_error ||
    block.error ||
    (block.status && String(block.status).toLowerCase() === 'error')
  )
  let raw = ''
  if (typeof block.error === 'string') {
    raw = block.error
  } else if (block.error && typeof block.error.message === 'string') {
    raw = block.error.message
  } else if (typeof block.result === 'string') {
    raw = block.result
  } else if (typeof block.output === 'string') {
    raw = block.output
  } else if (typeof block.text === 'string') {
    raw = block.text
  } else if (block.content !== undefined) {
    raw = typeof block.content === 'string' ? block.content : flattenTextValue(block.content)
  }
  const compact = raw.replace(/\s+/g, ' ').trim()
  const summary = isError ? keepConclusion(compact, maxToolChars) : truncate(compact, Math.min(60, maxToolChars))
  if (!summary && !isError) return ''
  return `[Tool ${name} ${isError ? 'ERROR' : 'OK'}]: ${summary || '(empty)'}`
}

function extractMessageEntry(event, maxMsgChars, maxToolChars) {
  if (!event || typeof event !== 'object') return null
  const data = event.data && typeof event.data === 'object' ? event.data : null
  const msg = data && data.message && typeof data.message === 'object' ? data.message : data
  if (!msg) return null

  const role = msg.role || (typeof event.type === 'string' && event.type.startsWith('tool') ? 'tool' : '')
  const content = msg.content

  if (role === 'user') {
    // DSH emits runtime, skills and clock reminders as user/message events too.
    // Keep untagged legacy inputs and tool results, not host-authored prompts.
    const human = !msg.source?.kind || msg.source.kind === 'user'
    const text = !human ? '' : keepConclusion((flattenTextValue(content) || (typeof msg.text === 'string' ? msg.text : '')).trim(), maxMsgChars)
    // Some transcripts place tool-result blocks inside user messages.
    const toolLines = []
    if (Array.isArray(content)) {
      for (const b of content) {
        if (!b || typeof b !== 'object') continue
        if (b.type === 'tool-result' || b.type === 'tool_result') {
          const line = extractToolSummaryFromBlock(b, maxToolChars)
          if (line) toolLines.push({ text: line, isError: line.includes(' ERROR]:') })
        }
      }
    }
    if (!text && toolLines.length === 0) return null
    return { kind: 'user', text: text ? `User: ${text}` : '', toolLines }
  }

  if (role === 'assistant') {
    const raw = (flattenTextValue(content) || (typeof msg.text === 'string' ? msg.text : '')).trim()
    const text = keepConclusion(raw, maxMsgChars)
    const toolCalls = []
    if (Array.isArray(content)) {
      for (const b of content) {
        if (!b || typeof b !== 'object') continue
        if (b.type === 'tool-call' || b.type === 'tool_use') {
          const n = b.name || b.toolName || 'tool'
          toolCalls.push(n)
        }
      }
    }
    if (text) return { kind: 'assistant', text: `Assistant: ${text}`, toolLines: [] }
    if (toolCalls.length > 0) {
      return { kind: 'assistant', text: `Assistant: [called tools: ${toolCalls.join(', ')}]`, toolLines: [] }
    }
    return null
  }

  if (role === 'tool' || role === 'toolResult') {
    const line = extractToolSummaryFromBlock(
      {
        name: msg.name || msg.toolName || msg.tool || data?.toolName || 'tool',
        isError: msg.isError || msg.is_error || data?.isError || msg.status === 'error',
        error: msg.error || data?.error,
        content: content !== undefined ? content : msg.result ?? msg.output ?? msg.text,
      },
      maxToolChars
    )
    if (!line) return null
    return { kind: 'tool', text: '', toolLines: [{ text: line, isError: line.includes(' ERROR]:') }] }
  }

  return null
}

function keepConclusion(text, limit) {
  if (text.length <= limit) return text
  const head = Math.floor(limit / 4)
  return text.slice(0, head) + '…' + text.slice(text.length - (limit - head - 1))
}

function renderTurn(turn, budget) {
  const [last, ...earlier] = turn.answers
  const lines = []
  if (turn.user) {
    const failure = turn.errors.values().next().value
    const reserve = Math.min((last?.length || 0) + (failure?.length || 0) + 2, Math.floor(budget / 3))
    lines.push(keepConclusion(turn.user, budget - reserve))
  }
  let remaining = budget - (lines[0]?.length || 0) - lines.length
  if (last && remaining > 0) {
    lines.push(keepConclusion(last, remaining))
    remaining -= last.length + 1
  }
  for (const line of [...turn.errors, ...turn.successes]) {
    if (line.length <= remaining) {
      lines.push(line)
      remaining -= line.length + 1
    }
  }
  for (const line of earlier) {
    if (line.length <= remaining) {
      lines.splice(turn.user ? 1 : 0, 0, line)
      remaining -= line.length + 1
    }
  }
  return lines.join('\n')
}

function emptyTurn() {
  return { user: '', answers: [], errors: new Set(), successes: new Set() }
}

// Read only the active branch. Snapshot-only hosts provide an array instead.
export function readPredictionContext(ctx, sessionId, options = {}) {
  const limit = (value, fallback) => Number.isSafeInteger(value) && value > 0 ? value : fallback
  const maxTurns = limit(options.maxTurns, DEFAULT_MAX_TURNS)
  const maxChars = limit(options.maxChars, DEFAULT_MAX_CHARS)
  const maxTool = limit(options.maxToolChars, DEFAULT_MAX_TOOL_CHARS)
  const maxMsg = limit(options.maxMsgChars, DEFAULT_MAX_MSG_CHARS)
  try {
    if (!sessionId) return
    const session = ctx?.get?.('sessions')?.get?.(sessionId)
    if (!session) return
    const nodes = typeof session.eventAt === 'function' && Array.isArray(session.surface?.nodes)
      ? session.surface.nodes : null
    const history = nodes || session.snapshotEvents?.()
    if (!Array.isArray(history) || !history.length) return
    const tip = history[history.length - 1]
    const revision = [history.length, nodes ? tip : tip?.seq]
    let latest, assistantSeq
    const rendered = []
    let remaining = maxChars
    let turn = emptyTurn()
    for (let i = history.length - 1; i >= 0; i--) {
      const event = nodes ? session.eventAt(history[i]) : history[i]
      if (!latest && assistantSeq == null && event?.type === 'assistant/message') {
        assistantSeq = event.seq ?? (nodes ? history[i] : undefined)
      }
      const size = event?.data?.message?.role === 'user' || event?.data?.role === 'user'
        ? limit(options.maxMsgChars, maxChars) : maxMsg
      const entry = extractMessageEntry(event, size, maxTool)
      if (entry) {
        for (const tool of entry.toolLines) {
          const bucket = tool.isError ? turn.errors : turn.successes
          if (bucket.size < (tool.isError ? 3 : 1)) bucket.add(tool.text)
        }
        if (entry.kind === 'user') turn.user = entry.text
        else if (entry.text && turn.answers.length < 3) turn.answers.push(entry.text)
      }
      if (!turn.user && i > 0) continue
      // Keep role boundaries from events, never parse labels inside transcript text.
      latest ??= { user: turn.user.slice(6), assistant: turn.answers[0]?.slice(11) || '' }
      const text = renderTurn(turn, remaining)
      if (!text) break
      rendered.unshift(text)
      remaining -= text.length + 2
      if (rendered.length >= maxTurns || remaining < 32) break
      turn = emptyTurn()
    }
    return { text: rendered.join('\n\n'), revision, assistantSeq, ...latest }
  } catch {
    return undefined
  }
}

export function extractRecentContext(ctx, sessionId, options) {
  return readPredictionContext(ctx, sessionId, options)?.text || ''
}

const QUOTE_PAIRS = [
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
  ['「', '」'],
  ['『', '』'],
  ['`', '`'],
]

function stripFencesAndQuotes(text) {
  let s = text.trim()
  // Strip wrapping markdown code fence if the entire reply is fenced.
  const fenceMatch = s.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```$/)
  if (fenceMatch) s = fenceMatch[1].trim()

  // Strip matching outer quotes repeatedly (up to 2 passes).
  for (let i = 0; i < 2; i++) {
    let stripped = false
    for (const [open, close] of QUOTE_PAIRS) {
      if (s.length >= open.length + close.length + 1 && s.startsWith(open) && s.endsWith(close)) {
        s = s.slice(open.length, s.length - close.length).trim()
        stripped = true
        break
      }
    }
    if (!stripped) break
  }
  return s
}

function trimToSentenceBoundary(text, maxLen) {
  if (typeof text !== 'string') return ''
  const slice = text.length > maxLen ? text.slice(0, maxLen) : text
  const minIdx = Math.floor(slice.length * (text.length > maxLen ? 0.4 : 0.3))
  let lastEnd = -1
  for (let i = slice.length - 1; i >= minIdx; i--) {
    const ch = slice[i]
    if (ch === '。' || ch === '！' || ch === '？' || ch === '.' || ch === '!' || ch === '?' || ch === '\n') {
      lastEnd = i
      break
    }
  }
  if (lastEnd >= minIdx) {
    return slice.slice(0, lastEnd + 1).trimEnd()
  }
  return slice.trimEnd()
}

function extractJsonSuggestion(text) {
  let candidate = null
  const tryParse = (str) => {
    try {
      const parsed = JSON.parse(str)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && Object.prototype.hasOwnProperty.call(parsed, 'suggestion')) {
        return { found: true, value: parsed.suggestion }
      }
    } catch {}
    return { found: false }
  }

  if (text.startsWith('{')) {
    candidate = tryParse(text)
    if (candidate.found) return candidate
  }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    candidate = tryParse(text.slice(start, end + 1))
    if (candidate.found) return candidate
  }
  return { found: false }
}

/**
 * Parse and normalize raw LLM output for Codex-style next-prompt prediction.
 * Accepts JSON `{"suggestion": string | null}` (with or without code fences)
 * and falls back to plain text sanitization. Returns `null` when silently
 * skipped or unusable.
 */
export function cleanPrediction(rawText, options = {}) {
  if (typeof rawText !== 'string') return null
  let s = rawText.trim()
  if (!s) return null

  // First strip wrapping markdown code fence (` ```json ... ``` ` or ` ``` ... ``` `).
  const fenceMatch = s.match(/^```[a-zA-Z0-9_-]*\s*\n([\s\S]*?)\n?```$/)
  if (fenceMatch) s = fenceMatch[1].trim()
  if (!s) return null

  // A partial envelope must never become a literal composer draft.
  if (s.startsWith('```') || /^\[\s*[{\"\[]/.test(s)) return null
  const jsonResult = extractJsonSuggestion(s)
  if (jsonResult.found) {
    if (jsonResult.value === null || typeof jsonResult.value !== 'string') return null
    s = jsonResult.value.trim()
    if (!s) return null
  } else {
    if (s.startsWith('{') || /"suggestion"\s*:/.test(s)) return null
    s = stripFencesAndQuotes(s)
    if (!s) return null
    if (s.toLowerCase() === 'null') return null
  }

  // Collapse 3+ consecutive newlines to 2.
  s = s.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!s || s.toLowerCase() === 'null') return null

  const truncated = Boolean(options && options.truncated)
  const endsCleanly = (str) => /[。！？.!?]$/.test(str.trim())

  if (s.length > DEFAULT_MAX_NEXT_CHARS) {
    s = trimToSentenceBoundary(s, DEFAULT_MAX_NEXT_CHARS).trim()
  } else if (truncated && !endsCleanly(s)) {
    s = trimToSentenceBoundary(s, s.length).trim()
  }
  return s || null
}
