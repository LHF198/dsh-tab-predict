# dsh-tab-predict

Minimal Codex-style **post-turn next-prompt Tab predictor** for DeepSeek Harness (DSH).

面向 DeepSeek Harness (DSH) 的极简 **Codex 风格回合后下一句 Tab 预测** 插件。

> 前身：`@joe0001/dsh-prompt-optimizer`（v0.2.2）。现已移除提示词优化与打字续写，聚焦于低侵入的回合后下一句预测。

## Features

- **Post-turn next-prompt prediction only (Codex style)**:
  - Triggers automatically only when an agent turn finishes (`running: true → false`) and the composer is empty.
  - Reads recent conversation turns via `sessions` (up to 5 turns, thinking blocks skipped, compact error-first tool summaries, capped at 6000 chars).
  - Never triggers on re-enabling or switching to an already-idle session, and immediately cancels/clears when you start typing or start a new turn.
- **Silent skipping & concise output**:
  - Asks the model for strict JSON `{"suggestion": string | null}` with `maxTokens: 160` (`timeoutMs: 12000`).
  - Returns `{ ok: true, text: null }` and stays hidden when the conversation has concluded or no clear follow-up exists.
  - Skips incomplete JSON and malformed suggestion objects. Plain-text replies still use sentence-boundary trimming.
- **Fast model routing (low latency & cost)**:
  - Optionally configure a dedicated fast model under `config.predict`.
  - Falls back to the session's current `agentDefaultModel` while intentionally **omitting `reasoningEffort`**.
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
      timeoutMs: 12000
```

The host controls inference timeouts through `predict.timeoutMs` (default 12000 ms). The browser cancels stale requests when you type, switch sessions or disable prediction.

## Compatibility

- `engines.dsh`: `>=0.1.1-rc.2 <0.2.0-0 || >=0.2.0-0 <0.3.0-0 || >=0.3.0-0 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0` (manifest and bundled API checks on DSH Desktop `0.4.0-rc.1`)
- `dsh.client.inject`: `@deepseek-ai/dsh-client-locale`, `@deepseek-ai/dsh-client-ui-slots`, `@deepseek-ai/dsh-client-ui-conversation`
- `@deepseek-ai/*` and `react` are `peerDependencies` only — zero runtime `dependencies`.

## Development

Hand-built ESM host (`lib/index.js`, `lib/context.js`, `lib/abort.js`) and loader client bundle (`lib/client.js`, no JSX / no `import`).

```bash
npm run lint    # node --check lib/index.js && lib/context.js && lib/client.js
npm run build   # lint + verify lib/client.js exists
npm run test    # structural, host, loopback HTTP and simulated client tests
```

## License

Apache-2.0 — see [LICENSE](./LICENSE).
