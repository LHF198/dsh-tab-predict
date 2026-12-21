# dsh-tab-predict

Codex-style **dual-layer Tab intent predictor & prompt autocomplete** for DeepSeek Harness (DSH), with an on-demand `Alt+O` prompt optimizer retained as a secondary action.

面向 DeepSeek Harness (DSH) 的 **Codex 风格双层 Tab 意图预测与提示词补全** 插件，同时保留 `Alt+O` 按需提示词优化作为辅助功能。

> 前身：`@joe0001/dsh-prompt-optimizer`（v0.2.2）。自 `0.3.0` 起重构并更名为 `@joe0001/dsh-tab-predict`。

## Features

- **Dual-layer prediction (L1 + L2)**:
  - **Empty composer (after turn end)**: automatically predicts one concise next prompt based on recent conversation turns (up to 5 turns, thinking blocks skipped, compact error-first tool summaries, capped at 6000 chars).
  - **While typing (L1, 0ms / 0 token)**: prefix & recency matcher over your local prompt history (`localStorage`, up to 200 entries), auto-recorded when you submit.
  - **While typing (L2, debounced 550ms)**: fast LLM continuation when L1 misses, with real `AbortController` cancellation on newer keystrokes or client disconnect.
- **Fast model routing (low latency & cost)**:
  - Optionally configure a dedicated fast model under `config.predict`.
  - Falls back to the session's current `agentDefaultModel` while intentionally **omitting `reasoningEffort`** and capping `maxTokens: 160` (`timeoutMs: 12000`).
- **Official slot UI & safe keyboard handling**:
  - Ghost Prediction Bar mounted in `conversation.input.dock` (zero DOM hacking on `DraftEditor`), showing source badge (`本地` / `AI 续写` / `下一句`), suggestion text, and `Tab` / `Esc` hints.
  - Compact `Tab` toggle pill + optimize/undo/retry icons in `conversation.input.right`.
  - Session header action (`conversation.session.header.actions`): empty draft predicts next prompt; non-empty draft runs optimize.
  - Safe `Tab` interception: only inside `[data-composer-card]`, skipped during IME composition (`isComposing` / `keyCode === 229`), when a popup `[role="listbox"]` is open, or for `/command` prefixes.
- **Legacy prompt optimizer preserved**: press `Alt+O` or click the sparkles icon to run `/api/tab-predict/optimize` and review Original vs Optimized in the dock before adopting.
- **Loopback-only privacy**: both host routes (`/api/tab-predict/predict` and `/api/tab-predict/optimize`) are strictly loopback-only and route exclusively through DSH's own `llm` service.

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

## Compatibility

- `engines.dsh`: `>=0.1.1-rc.2 <0.2.0-0 || >=0.2.0-0 <0.3.0-0 || >=0.3.0-0 <0.4.0-0` (verified locally on DSH `0.3.0-rc.4`)
- `dsh.client.inject`: `@deepseek-ai/dsh-client-locale`, `@deepseek-ai/dsh-client-ui-slots`, `@deepseek-ai/dsh-client-ui-conversation`
- `@deepseek-ai/*` and `react` are `peerDependencies` only — zero runtime `dependencies`.

## Development

Hand-built ESM host (`lib/index.js`, `lib/context.js`, `lib/abort.js`) and loader client bundle (`lib/client.js`, no JSX / no `import`).

```bash
npm run lint    # node --check lib/index.js && lib/context.js && lib/client.js
npm run build   # lint + verify lib/client.js exists
npm run test    # node test/verify.js && node --test test/abort.test.js test/predict.test.js
```

## License

Apache-2.0 — see [LICENSE](./LICENSE).
