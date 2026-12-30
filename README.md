# dsh-tab-predict

Minimal Codex-style **post-turn next-prompt Tab predictor** for DeepSeek Harness (DSH).

面向 DeepSeek Harness (DSH) 的极简 **Codex 风格回合后下一句 Tab 预测** 插件。

> 前身：`@joe0001/dsh-prompt-optimizer`（v0.2.2）。现已移除提示词优化与打字续写，聚焦于低侵入的回合后下一句预测。

## Features

- **Post-turn next-prompt prediction only (Codex style)**:
  - **Live**: predicts on completion in visited sessions with an empty draft, including off-screen sessions while DSH keeps their binding active.
  - **Restore**: returning to the same assistant reply immediately reuses a ready suggestion when its sequence can be verified. Without a reply sequence, re-entry can start catch-up instead. The browser keeps up to 50 sessions in memory. Inactive suggestion text expires after 10 minutes.
  - **Catch-up**: opening an eligible idle session can request a missing prediction after 500 ms, including existing conversations. Switching away before that delay cancels the scheduled catch-up. A failed request gets at most one retry after re-entry, when the session is ready.
  - Reads recent conversation turns via `sessions` (up to 5 turns, thinking blocks skipped, compact error-first tool summaries, capped at 6000 chars).
  - Reads the active branch newest first, keeping the latest instruction, the end of long replies and unique failures ahead of routine logs.
  - Tab, Esc and silent results suppress further requests for that turn until the next reply, session eviction or client reload. No draft is auto-sent. See [ADR 0006](docs/adr/0006-session-predictions.md).
- **Silent skipping & concise output**:
  - Asks the model for strict JSON `{"suggestion": string | null}` with `maxTokens: 160` (`timeoutMs: 12000`).
  - Returns `{ ok: true, text: null }` and stays hidden when the conversation has concluded or no clear follow-up exists.
  - Locally skips explicit pauses, pending uploads and requests for missing choices, paths or contact details. Suppresses apparent contact details and unrequested absolute paths in drafts. These language rules are heuristic. Filters first-person completion claims and Chinese replies to clear ASCII English instructions.
  - Skips incomplete JSON and malformed suggestion objects. Plain-text replies still use sentence-boundary trimming.
- **Fast model routing (low latency & cost)**:
  - Optionally configure a dedicated fast model under `config.predict`.
  - Falls back to the session's current `agentDefaultModel` without inheriting the session’s reasoning effort. Provider defaults can still enable thinking.
  - Concurrent requests for the same session revision, context and model share one inference. Successful results (including silent skips) stay in host memory for up to 30 seconds, limited to 64 entries.
- **Minimal UI & safe keyboard handling**:
  - **No loading spinner and no source badge**: the bar in `conversation.input.dock` appears quietly only when a suggestion is ready and the composer is empty.
  - Single compact `Tab` toggle pill in `conversation.input.right` (persisted in `localStorage`).
  - Safe `Tab` / `Esc` interception: only in the current composer editor, skipped during IME composition (`isComposing` / `keyCode === 229`), when a popup `[role="listbox"]` is open, or for `/command` prefixes.
  - Accepting via `Tab` (or click) only fills the editable composer draft — it never auto-sends.
- **Loopback-only privacy**: the single host route (`POST /api/tab-predict/predict`) is strictly loopback-only and goes exclusively through DSH's own `llm` service.

## Install

```bash
# From local checkout or private repo
pnpm --dir ~/.dsh/profiles/desktop add file:/path/to/dsh-tab-predict
# Or via dsh CLI (for non-Electron profiles such as web/tui)
dsh plugin --profile web add git+https://github.com/LHF198/dsh-tab-predict.git
```

Enable the bundle in `cordis.patch.yml` (optional fast-model config shown below):

```yaml
- id: dsh-tab-predict
  name: '@joe0001/dsh-tab-predict'
  config:
    predict:
      provider: deepseek
      model: deepseek-chat
      firstTextTimeoutMs: 4000
      timeoutMs: 12000
      # reasoningEffort: "off"  # Only for adapters and models supporting off
```

The host waits up to 4000 ms for nonblank text and 12000 ms overall. Set `predict.firstTextTimeoutMs` for slower models. If only `predict.timeoutMs` is explicitly set, it governs both limits. Timeouts remain failures and are never cached. Typing, a new turn or disabling prediction clears stale work. Changing sessions allows an existing request to finish for its original session. Background and catch-up calls can incur model usage.

The browser waits 100 ms after a turn ends. To adjust this for the current browser profile, run `localStorage.setItem("dsh-tab-predict:delayMs:v1", "150")` in the DSH console. Whole milliseconds from 0 to 2000 take effect on the next turn. Use `localStorage.removeItem("dsh-tab-predict:delayMs:v1")` to restore the default. The host aborts the model signal when the last waiting browser disconnects.

For uncached model calls, the loopback response includes `Server-Timing` durations in milliseconds relative to inference start. `first_event` covers any stream event, `first_text` requires nonblank output, and `inference` covers the full wait. An absent milestone means the host did not observe it. A deadline releases the HTTP handler even if the provider ignores cancellation. No conversation content goes into these metrics.

To diagnose a missing suggestion, set `localStorage.setItem("dsh-tab-predict:debug:v1", "1")` in the DSH console. Look for `[dsh-tab-predict]` events such as `live`, `catch_up`, `restore`, `retry`, `local-skip`, `filtered`, `silent`, `token-limit` and `timeout`. This opt-in trace omits session IDs and message content. Remove the key to turn it off.

## Compatibility

- `engines.dsh`: `>=0.1.1-rc.2 <0.2.0-0 || >=0.2.0-0 <0.3.0-0 || >=0.3.0-0 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0` (manifest and bundled API checks on DSH Desktop `0.4.0-rc.1`)
- `dsh.client.inject`: `@deepseek-ai/dsh-client-locale`, `@deepseek-ai/dsh-client-ui-slots`, `@deepseek-ai/dsh-client-ui-conversation`
- `@deepseek-ai/*` and `react` are `peerDependencies` only — zero runtime `dependencies`.

## Development

Hand-built ESM host (`lib/index.js`, `lib/context.js`, `lib/intent.js`, `lib/abort.js`) and loader client bundle (`lib/client.js`, no JSX / no `import`).

```bash
npm run lint    # node --check lib/index.js && lib/context.js && lib/intent.js && lib/client.js
npm run build   # lint + verify lib/client.js exists
npm run test    # structural, host, loopback HTTP and simulated client tests
```

## License

Apache-2.0 — see [LICENSE](./LICENSE).
