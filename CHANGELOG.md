# Changelog

All notable changes to dsh-tab-predict (formerly dsh-prompt-optimizer) are recorded here.
Format follows [Keep a Changelog](https://keepachangelog.com/); this project
adheres to [Semantic Versioning](https://semver.org/). See the
[releases page][releases] for tagged versions.

## [Unreleased]

### 0.5.1

- Restore suggestions by session and assistant sequence, complete in-flight predictions in the background and catch up on missed replies after 500 ms.
- Keep up to 50 sessions, expire inactive suggestions after 10 minutes and allow one re-entry retry on failure. Respect dismissal, acceptance, draft text and silent results.
- Discard unverified suggestions on session exit and retry failed predictions only after returning to the session.
- Exclude DSH runtime reminders from user intent, guard against stale replies and clean up subscriptions, requests and timers on unload.
- Support both Cordis timer service names. Improve URL and Unicode path handling and add opt-in request diagnostics.

## [0.5.0] - 2026-12-29

### Changed

- Suppress suggestions while paused or awaiting user input. Check generated contact details and file destinations.
- Expose stream milestones via Server-Timing and release stalled request handlers at the deadline.

- Skip explicit endings and missing private inputs locally, improve plan and language guidance, and reject unsupported completion claims.
- Bound the wait for initial text to 4 seconds by default while preserving explicit legacy timeouts.

- Read recent turns backwards and prioritize the latest instruction, assistant conclusion and distinct tool failures.
- Ask the predictor to skip completed tasks and avoid inventing permissions or preferences.
- Reduce the default post-turn delay from 250 to 100 ms and allow per-browser adjustment.
- Share pending inference, reuse successful results for 30 seconds and cancel when the last listener disconnects.
- Support explicit `predict.reasoningEffort: "off"` on compatible models.

### Fixed

- Migrate the browser half to DSH 0.4's `std:timer` service and `ctx.timeout()`, restoring the Tab toggle and prediction bar on DSH 0.4.x.

## [0.4.2] - 2026-12-28

### Fixed

- Skip malformed suggestion objects and incomplete JSON instead of displaying them as drafts.
- Limit Tab and Escape to the active composer editor and respect IME, modifiers and open listboxes.
- Wait for a turn to finish after re-enabling prediction.
- Honor the host timeout even above 12 seconds and cancel inference on client disconnect.

### Tests

- Exercise the loader bundle with simulated DSH slots and check timeout and disconnect behavior over loopback HTTP.

## [0.4.1] - 2026-12-28

### Changed

- Extend DSH and dsh-llm compatibility to 0.4.x starting at 0.4.0-rc.1.

## [0.4.0] - 2026-12-24

### Changed

- **Pure Codex-style post-turn prediction**: converged the plugin to trigger
  only after an agent turn finishes (`running: true → false`) when the
  composer is empty, ignoring already-idle session switches and cancelling
  immediately when the user types or starts a new turn.
- **Silent JSON skipping & concise output**: `POST /api/tab-predict/predict`
  now asks the model for `{"suggestion": string | null}` with
  `maxTokens: 160` (`timeoutMs: 12000`), returning `{ ok: true, text: null }`
  when the conversation has concluded or no clear follow-up exists. Keeps
  plain-text fallback and sentence-boundary trimming (`300` chars cap).
- **Minimal UI**: `conversation.input.dock` shows the prediction bar quietly
  only when ready (no loading spinner, no source badge), with clickable text
  and compact `Tab` / `Esc` buttons; `conversation.input.right` keeps only the
  single `Tab` toggle pill.

### Removed

- Legacy on-demand prompt optimizer (`/api/tab-predict/optimize`, `Alt+O`,
  dual-column comparison dock, style/language hints, and undo/retry/cancel
  controls).
- While-typing L1 local history prefix matcher (`localStorage` history) and
  L2 debounced AI continuation (`continue` mode).
- `conversation.session.header.actions` button slot.

## [0.3.0] - 2026-12-22

### Changed / Added

- **Renamed package & repo** from `@joe0001/dsh-prompt-optimizer` to
  `@joe0001/dsh-tab-predict` (`LHF198/dsh-tab-predict`), reflecting the pivot to
  a Codex-style dual-layer Tab intent predictor and prompt autocomplete.
- **Dual-layer Tab prediction**:
  - **Empty composer (after turn end)**: automatically predicts one concise next
    prompt from recent session context (`lib/context.js`: up to 5 turns, skips
    thinking blocks, prioritizes compact tool error summaries, capped at 6000
    chars).
  - **While typing (L1, 0ms / 0 token)**: local prompt history prefix/recency
    matcher (`localStorage`, up to 200 entries).
  - **While typing (L2, debounced 550ms)**: fast AI continuation when L1 misses,
    cancellable with `AbortController`.
- **Host route `POST /api/tab-predict/predict`** (and renamed legacy optimizer
  route to `/api/tab-predict/optimize`): loopback-only, supports optional
  dedicated fast model config (`config.predict`), falls back to
  `agentDefaultModel` while intentionally omitting `reasoningEffort`, and caps
  `maxTokens: 160` (`timeoutMs: 12000`).
- **Ghost Prediction Bar UI** in `conversation.input.dock`: displays source
  badge (`本地` / `AI 续写` / `下一句`), prediction text, and `Tab` / `Esc`
  hints. Safe IME-aware `Tab` interception skips popups and `/command`
  prefixes. Legacy prompt optimizer remains reachable via `Alt+O` or the compact
  sparkles icon.
- **DSH `0.3.x` compatibility**: added `engines.dsh` and widened
  `peerDependencies` (`@deepseek-ai/dsh-llm`, `react`) for `0.1.1-rc.2` –
  `0.3.x`, and updated `dsh.client.inject` to `@deepseek-ai/dsh-client-locale`,
  `@deepseek-ai/dsh-client-ui-slots`, and `@deepseek-ai/dsh-client-ui-conversation`.
- **Tests**: added `test/predict.test.js` and updated `test/verify.js` (27 checks
  + 16 unit tests).

## [0.2.2] - 2026-08-29

### Fixed

- Client bundle now registers under the fully-qualified package name
  `@joe0001/dsh-prompt-optimizer` (`window.__ModuleLoader__.load` id and the
  module export name). After the package was renamed from the unscoped
  `dsh-prompt-optimizer`, the client side kept the old unscoped id while the
  loader requires the full package name — this surfaced as
  `loaded without registering ... via ModuleLoader.load` on clean installs.
  README loader example updated to match.

## [0.2.1] - 2026-08-29

### Fixed

- Bundle patch row `name` now carries the `@joe0001/` scope prefix, matching
  package.json `name`. The patch layer treats `name` as both matching key and
  anti-squat protection, so the unscoped `dsh-prompt-optimizer` made the row
  unresolvable after any clean reinstall (the loader cannot fix it from the
  profile layer). This fixes installs from npm / the market for everyone.

## [0.2.0] - 2026-08-26

### Engineering / hardening

- Hardened the client: functional-tick re-render (avoids `setState` bail-out),
  90s request timeout with per-session reset and generation guard, an error
  boundary per seat, and `--dsw-alias-*` theme tokens.
- Added AbortController enhancement (`lib/abort.js`): `TimedAbortController`
  and `createTimedController` for timeout / cancel / composed signals; the host
  passes `opts.signal` to `llm.stream`, and the client inlines a real
  `AbortController` so cancel/timeout aborts the in-flight fetch.
- Added `test/abort.test.js` (fake timers) and an `abort:` group in
  `test/verify.js`; `npm run test` now runs verify (21 checks) + abort (8).
- Added release SOP and maintenance backlog (`docs/release.md`,
  `docs/maintenance.md`); recorded the change decision as ADR-0005.
- Added `SECURITY.md` (privacy & loopback-only notes) and submitted the
  package to the awesome-dsh-plugin registry (PR #3358, pending merge).
- Added competitor-informed features (see `docs/market-analysis.md`):
  output **style** (general / professional / concise / coding), output
  **language** (auto / zh / en), **undo** after adopt, and **retry** on
  error; the host composes the system prompt from the selection
  (`buildSystem`).
- UI: the optimize control is now an **icon-only ✨ button** next to the model
  selector (`conversation.input.right`), with compact style/language selects,
  an undo icon after adopt, and a retry icon on error; the header action is
  icon-only too (market-aligned, see `docs/market-analysis.md`).

## [0.1.0] - 2026-08-25

Initial release of the prompt-optimizer market package.

### Added

- **Host half** (`lib/index.js`): a loopback-only HTTP route
  (`/api/prompt-optimizer/optimize`) that runs the optimization through DSH's
  official `llm` service using the session's current default model
  (`agentDefaultModel`); no storage, no session writes, no third-party calls.
- **Client half** (`lib/client.js`): a `window.__ModuleLoader__` browser bundle
  with three official entry points that share one module-level state machine —
  - a 优化 / Optimize button in the composer tool row
    (`conversation.input.left`);
  - a 优化 action in the session header
    (`conversation.session.header.actions`);
  - an `/optimize` slash command (`inputTriggers`, when available).
- **Confirm-before-apply comparison bar** in `conversation.input.dock` showing
  原始输入 / 优化结果 side by side, with 采用优化结果 / 放弃, and a stacking
  layout on narrow windows (see [ADR-0001](./docs/adr/0001-use-input-dock-instead-of-overlay-modal.md)).
- **Cancellable requests** — an in-flight request shows a spinner + 取消, and
  cancelling discards a late result via a request-sequence guard.
- **Changed-draft guard** — editing while the request is in flight disables
  adopt and warns, so a late result never clobbers new content.
- **Localized & accessible UI** — zh / en locale strings through the DSH locale
  service, aria-labels, keyboard-operable buttons.
- **Safe degradation** — missing model, model error, empty result and request
  failure surface a friendly message and never lose the draft.
- **Market package files** — `cordis.patch.yml` patch layer,
  `dsh.bundle`/`dsh.client` manifest, `README.md`, `MARKET.md`,
  Apache-2.0 `LICENSE`, `.gitignore`.

[Unreleased]: https://github.com/LHF198/dsh-tab-predict/compare/v0.5.0...HEAD
[0.5.0]: https://github.com/LHF198/dsh-tab-predict/releases/tag/v0.5.0
[0.4.2]: https://github.com/LHF198/dsh-tab-predict/releases/tag/v0.4.2
[0.4.1]: https://github.com/LHF198/dsh-tab-predict/releases/tag/v0.4.1
[0.4.0]: https://github.com/LHF198/dsh-tab-predict/releases/tag/v0.4.0
[0.3.0]: https://github.com/LHF198/dsh-tab-predict/releases/tag/v0.3.0
[0.1.0]: https://github.com/LHF198/dsh-prompt-optimizer/releases/tag/v0.1.0
[releases]: https://github.com/LHF198/dsh-tab-predict/releases

<!--
The links above point at the `LHF198` owner; create the remote repo and tag the
first release before publishing (see docs/release.md).
-->
