# 0006. Scope predictions to a session and its latest reply

**Status** Accepted

## Context

The composer can unmount before a turn ends. A single running bit loses that transition. Clearing all state on navigation also loses a ready suggestion or an explicit dismissal.

## Decision

Both slots share one in-memory map per plugin instance. Each visited session owns its own reply sequence, request generation, subscriptions and timers. Use the DSH binding while resident, without retaining sessions or opening arbitrary history. Background completion starts a live prediction. Re-entry checks the latest assistant event, restores a matching suggestion or schedules catch-up after 500 ms. A mismatched sequence is rejected by the host. A new turn invalidates pending results.

The browser keeps 50 recently visited sessions. Inactive text expires after ten minutes. Acceptance, dismissal and silent outcomes remain terminal within a retained turn. One failure retry is allowed after re-entry, once the session is ready. The host independently coalesces concurrent requests and caches successful results for 30 seconds. No additional conversation history is written to disk.

## Consequences

Previously completed sessions may now incur model calls. New tabs, client reloads and eviction reset browser state. When a host cannot provide an assistant reply sequence, the client discards ready suggestions and cancels unverified in-flight predictions on exit. It can predict from a visible turn or schedule catch-up on re-entry into an eligible nonblank session. Only the active composer can accept text. Unloading releases all subscriptions and timers.
