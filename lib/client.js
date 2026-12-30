/* dsh-tab-predict client bundle — pure Codex-style post-turn Tab predictor.
 * Browser half:
 *   - Prediction Bar in `conversation.input.dock`:
 *       * Shown silently only when a post-turn next-prompt suggestion is ready
 *         and the composer is empty (no loading indicator, no source badge).
 *       * Safe `Tab` (or clicking the text/button) accepts as an editable draft
 *         without auto-sending; `Esc` dismisses; typing immediately clears.
 *   - Compact `Tab` toggle pill in `conversation.input.right`.
 *
 * Design notes (see docs/adr):
 *  - State is a module-level singleton shared by both slots so they stay in
 *    sync; listeners use a functional tick (setTick(t=>t+1)) so every emit
 *    re-renders.
 *  - An ErrorBoundary wraps each slot as an ancestor of the component.
 *  - Every side effect (style element, slots, keydown listener, timers,
 *    in-flight AbortController) is torn down in ctx.effect. */
window.__ModuleLoader__.load({
  id: "@joe0001/dsh-tab-predict",
  factory: (require) => {
    var module = { exports: {} };

    var react = require("react");
    var createElement = react.createElement;
    var Component = react.Component;
    var useState = react.useState;
    var useEffect = react.useEffect;

    var name = "@joe0001/dsh-tab-predict";
    var inject = ["slots", "locale", "sessions"];
    var NS = "tab-predict";
    var PREDICT_API = "/api/tab-predict/predict";
    function turnEndDelay() {
      try {
        var raw = localStorage.getItem("dsh-tab-predict:delayMs:v1");
        if (raw && /^\d+$/.test(raw) && Number(raw) <= 2000) return Number(raw);
      } catch (e) {}
      return 100;
    }
    var ENABLED_STORAGE_KEY = "dsh-tab-predict:enabled:v1";

    var zh = {
      "toggle.on": "Tab 预测已开启（点击关闭）",
      "toggle.off": "Tab 预测已关闭（点击开启）",
      "accept": "采纳",
      "dismiss": "忽略",
      "slot.toggle": "Tab 预测开关",
      "slot.dock": "下一句预测",
      "render.error": "预测组件渲染异常"
    };
    var en = {
      "toggle.on": "Tab predict ON (click to pause)",
      "toggle.off": "Tab predict OFF (click to enable)",
      "accept": "Accept",
      "dismiss": "Dismiss",
      "slot.toggle": "Tab prediction toggle",
      "slot.dock": "Next prompt prediction",
      "render.error": "Prediction UI failed to render"
    };

    var CSS =
      ".tab-predict-pill{display:inline-flex;align-items:center;gap:3px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.35));background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-overlay,#fff));color:var(--dsw-alias-label-secondary,#6b7280);border-radius:6px;padding:2px 7px;font-size:11px;font-weight:600;cursor:pointer;line-height:1.4;transition:border-color .15s,color .15s,filter .15s}" +
      ".tab-predict-pill.is-on{border-color:var(--dsw-alias-brand-primary,#3b82f6);color:var(--dsw-alias-brand-primary,#3b82f6)}" +
      ".tab-predict-pill:hover{filter:brightness(1.04)}" +
      ".tab-predict-pill:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}" +
      ".tab-predict-bar{display:flex;align-items:center;gap:10px;width:100%;max-width:760px;margin:0 auto 8px;box-sizing:border-box;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.3));border-radius:10px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-overlay,#fff));color:var(--dsw-alias-label-secondary,#6b7280);padding:7px 10px;font-size:12.5px;line-height:1.45;box-shadow:0 2px 10px rgba(0,0,0,.05)}" +
      ".tab-predict-text{flex:1;min-width:0;max-height:96px;overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;white-space:pre-wrap;word-break:break-word;overflow-wrap:anywhere;color:var(--dsw-alias-label-secondary,#6b7280);cursor:pointer;scrollbar-width:thin}" +
      ".tab-predict-text:hover{color:var(--dsw-alias-label-primary,#1f2328)}" +
      ".tab-predict-actions{display:flex;align-items:center;gap:6px;flex-shrink:0}" +
      ".tab-predict-kbd-btn{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.38));background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-overlay,#f4f4f4));color:var(--dsw-alias-label-primary,#1f2328);border-radius:6px;padding:2px 7px;font-size:11px;cursor:pointer;line-height:1.4}" +
      ".tab-predict-kbd-btn:hover{filter:brightness(0.97)}" +
      ".tab-predict-kbd-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}" +
      ".tab-predict-kbd-btn.is-primary{border-color:var(--dsw-alias-brand-primary,#3b82f6);color:var(--dsw-alias-brand-primary,#3b82f6)}" +
      ".tab-predict-kbd{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;opacity:.85}" +
      ".tab-predict-render-error{font-size:12px;color:var(--dsw-alias-state-error-primary,#d44);max-width:220px;line-height:1.3}" +
      "@media(max-width:640px){.tab-predict-bar{flex-wrap:wrap}}";

    function loadEnabledPref() {
      try {
        if (typeof localStorage === "undefined") return true;
        var v = localStorage.getItem(ENABLED_STORAGE_KEY);
        if (v === "0" || v === "false") return false;
        return true;
      } catch (e) {
        return true;
      }
    }
    function saveEnabledPref(flag) {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(ENABLED_STORAGE_KEY, flag ? "1" : "0");
        }
      } catch (e) {}
    }

    function apply(ctx) {
      // Cordis renamed the service in DSH 0.4. Both expose the timeout mixin.
      ctx.inject(["std:timer"], mount);
      ctx.inject(["timer"], function (legacy) {
        if (!legacy.get("std:timer")) mount(legacy);
      });
    }

    function mount(ctx) {
      ctx.effect(function* () {
        yield ctx.locale.register(NS, { zh, en });
        var t = ctx.locale.bind(NS);
        var slots = ctx.slots;

        var style = document.createElement("style");
        style.dataset.plugin = "dsh-tab-predict";
        style.textContent = CSS;
        document.head.appendChild(style);

        var sessions = new Map();
        var enabled = loadEnabledPref();
        var listeners = new Set();
        var active = null;
        // ADR 0006: keep results per visited session, never the background composer.
        var CACHE_MS = 600000;
        var MAX_SESSIONS = 50;

        function debug(event) {
          try {
            if (localStorage.getItem("dsh-tab-predict:debug:v1") === "1")
              console.debug("[dsh-tab-predict]", event);
          } catch (e) {}
        }
        function emit(state) {
          if (state === active) listeners.forEach(function (fn) { fn(); });
        }
        function listen() {
          var pair = useState(0);
          useEffect(function () {
            var inc = function () { pair[1](function (tick) { return tick + 1; }); };
            listeners.add(inc);
            return function () { listeners.delete(inc); };
          }, []);
        }

        function clearDelay(state) {
          if (state.delayDisposer) state.delayDisposer();
          state.delayDisposer = null;
        }
        function abortCtrl(state) {
          ++state.request;
          if (state.controller) state.controller.abort();
          state.controller = null;
        }
        function clearPrediction(state, status) {
          clearDelay(state);
          abortCtrl(state);
          if (state.expiry) state.expiry();
          state.expiry = null;
          state.text = "";
          state.retryOnEntry = false;
          state.status = status;
        }
        function unbind(state) {
          state.stops.forEach(function (stop) { stop(); });
          state.stops = [];
          state.binding = null;
        }
        function disposeSession(state) {
          unbind(state);
          clearPrediction(state, "disposed");
          sessions.delete(state.sessionId);
        }
        function getSession(sid) {
          var state = sessions.get(sid);
          if (!state) {
            state = { sessionId: sid, request: 0, status: "idle", text: "", stops: [],
              running: false, draft: false, seq: null, retries: 0, live: false };
          }
          sessions.delete(sid);
          sessions.set(sid, state);
          if (sessions.size > MAX_SESSIONS) disposeSession(sessions.values().next().value);
          return state;
        }

        // A session snapshot has no turn ID. The durable assistant event sequence
        // identifies the response even if the session finished off-screen.
        function latestReply(binding) {
          var entries = binding && binding.eventSource && binding.eventSource.getSnapshot().entries;
          if (!entries) return null;
          for (var i = entries.length - 1; i >= 0; --i) {
            var event = entries[i].event;
            if (!event) continue;
            if (event.type === "turn/end" && event.data?.reason?.kind &&
                event.data.reason.kind !== "completed") return null;
            if (event.type === "user/message" || event.type === "turn/start") return null;
            if (event.type === "assistant/message") return event.seq;
          }
          return null;
        }

        function eligible(state) {
          return enabled && state.sessionId && !state.running && !state.draft && state.ready;
        }
        function currentTurn(state) {
          if (!eligible(state) || (state.seq == null && state !== active)) return false;
          if (!state.binding) return state.seq == null;
          var snapshot = state.binding.session.getSnapshot();
          return !snapshot.running && !snapshot.removed && !snapshot.blank &&
            latestReply(state.binding) === state.seq;
        }
        function hasActivePrediction(state) {
          return state && state === active && state.status === "ready" && currentTurn(state);
        }
        function acceptPrediction(state) {
          if (!hasActivePrediction(state) || typeof state.inputActions?.setDraft !== "function") return false;
          var nextText = state.text;
          clearPrediction(state, "accepted");
          state.draft = true;
          state.inputActions.setDraft(nextText);
          emit(state);
          return true;
        }
        function dismissPrediction(state) {
          if (!hasActivePrediction(state)) return;
          clearPrediction(state, "dismissed");
          emit(state);
        }
        function expireInactive(state) {
          if (state === active || state.status !== "ready" || state.expiry) return;
          state.expiresAt = Date.now() + CACHE_MS;
          state.expiry = ctx.timeout(function () {
            state.expiry = null;
            if (state !== active) clearPrediction(state, "idle");
          }, CACHE_MS);
        }

        function requestPredict(state) {
          if (!currentTurn(state)) return;
          var reqId = ++state.request;
          debug(state.retries ? "retry" : state.live ? "live" : "catch_up");
          state.status = "predicting";
          state.controller = new AbortController();
          fetch(PREDICT_API, {
            method: "POST", headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId: state.sessionId, assistantSeq: state.seq }),
            signal: state.controller.signal
          }).then(function (res) {
            if (reqId === state.request) debug(res.headers?.get("X-Tab-Predict") || "response");
            return res.json();
          }).catch(function () { return null; })
            .then(function (r) {
              if (reqId !== state.request) return;
              state.controller = null;
              if (!currentTurn(state)) {
                state.status = "idle";
                return;
              }
              if (!r || r.ok !== true) {
                state.status = "failed";
              } else if (typeof r.text === "string" && r.text.trim()) {
                state.text = r.text.trim();
                state.status = "ready";
                expireInactive(state);
              } else {
                state.status = "skipped";
              }
              emit(state);
            });
        }
        function schedulePredict(state, live) {
          if (!eligible(state) || state.delayDisposer) return;
          var retry = state.status === "failed" && state.retryOnEntry &&
            state === active && state.retries === 0;
          if (state.status !== "idle" && !retry) return;
          state.live = live;
          state.delayDisposer = ctx.timeout(function () {
            state.delayDisposer = null;
            if ((!live && state !== active) || !currentTurn(state)) return;
            if (retry) {
              state.retryOnEntry = false;
              ++state.retries;
            }
            requestPredict(state);
          }, live ? turnEndDelay() : 500);
        }

        function toggleEnabled() {
          enabled = !enabled;
          saveEnabledPref(enabled);
          if (!enabled) sessions.forEach(function (state) {
            if (state.status !== "accepted" && state.status !== "dismissed" && state.status !== "skipped")
              clearPrediction(state, "idle");
          });
          emit(active);
        }

        function draftOf(p) {
          if (p && p.input && typeof p.input.draft === "string") return p.input.draft;
          if (p && typeof p.useInput === "function") return p.useInput(function (s) { return s?.draft; });
          return "";
        }
        function observe(state, snapshot, entering) {
          var running = !!snapshot?.running;
          var wasRunning = state.running;
          var wasReady = state.ready;
          state.running = running;
          state.ready = !!snapshot && !snapshot.removed && !snapshot.blank &&
            !snapshot.awaitingFirstTurn && !snapshot.pendingSubmissions?.length &&
            !snapshot.lastAgentError && (!snapshot.openState || snapshot.openState === "open");
          if (running) {
            if (!wasRunning) {
              clearPrediction(state, "idle");
              state.retries = 0;
              state.seq = null;
              state.awaitingLive = true;
            }
            return;
          }
          if (!state.ready) return;
          var seq = latestReply(state.binding);
          if (state.binding?.eventSource && seq == null) {
            state.ready = false;
            return;
          }
          var changed = seq !== state.seq;
          if (changed) {
            clearPrediction(state, "idle");
            state.seq = seq;
            state.retries = 0;
          }
          var live = state.awaitingLive || wasRunning;
          state.awaitingLive = false;
          if (live) schedulePredict(state, true);
          else if (state === active && (entering || changed || !wasReady) &&
                   (seq != null || snapshot.blank === false)) schedulePredict(state, false);
        }

        function bindSession(state) {
          var binding = ctx.sessions?.binding?.(state.sessionId);
          if (state.binding === binding || (!binding && !state.binding)) return;
          unbind(state);
          if (!binding) return;
          state.binding = binding;
          function update() {
            if (state.binding !== binding) return;
            var before = state.status;
            observe(state, binding.session.getSnapshot(), false);
            if (before !== state.status) emit(state);
          }
          state.stops.push(binding.session.subscribe(update));
          if (binding.eventSource) state.stops.push(binding.eventSource.subscribe(update));
        }

        function syncFrom(p) {
          var sid = p.sessionId;
          var draft = draftOf(p);
          var snapshot = p.useSession?.(function (s) { return s; });
          var entering = !active || sid !== active.sessionId;
          if (entering && active) {
            var previous = active;
            active = null;
            previous.inputActions = null;
            previous.retryOnEntry = false;
            // Without a reply sequence, background changes cannot be verified.
            if (previous.seq == null && (previous.status === "ready" || previous.controller)) {
              clearPrediction(previous, "idle");
            } else if (!previous.live || previous.seq == null) {
              clearDelay(previous);
            }
            expireInactive(previous);
          }
          if (entering) {
            active = getSession(sid);
            active.retryOnEntry = active.status === "failed" && active.retries === 0;
          }
          var state = active;
          if (entering && state.expiry) {
            state.expiry();
            state.expiry = null;
            if (Date.now() >= state.expiresAt) clearPrediction(state, "idle");
          }
          state.inputActions = p.inputActions;
          state.draft = !!draft?.trim();
          if (sid) bindSession(state);
          observe(state, snapshot, entering);
          if (entering && hasActivePrediction(state)) debug("restore");
          if (state.draft && (state.status === "ready" || state.controller || state.delayDisposer))
            clearPrediction(state, "dismissed");
          return state;
        }

        function isInsideComposer(el) {
          if (!el || typeof el.closest !== "function") return false;
          var card = el.closest("[data-composer-card]");
          if (!card) return false;
          var sid = card.getAttribute("data-composer-session");
          if (sid && sid !== active.sessionId) return false;
          // Older DSH composers may lack the dedicated input marker.
          return !!el.closest("[data-composer-input]") ||
            (!card.querySelector("[data-composer-input]") &&
              el.matches('textarea, [contenteditable="true"]'));
        }
        function isPopupListboxOpen() {
          return Array.from(document.querySelectorAll('[role="listbox"]')).some(function (list) {
            return list.getBoundingClientRect().height > 0;
          });
        }
        function onKeyDown(e) {
          if (!e || e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
          if (e.key !== "Tab" && e.key !== "Escape") return;
          if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || !hasActivePrediction(active)) return;
          var focused = typeof document !== "undefined" ? document.activeElement : null;
          if (!isInsideComposer(focused) || isPopupListboxOpen()) return;
          if (e.key === "Tab") {
            if (!acceptPrediction(active)) return;
            e.stopPropagation();
          } else {
            dismissPrediction(active);
          }
          e.preventDefault();
        }
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("keydown", onKeyDown, true);
        }

        function ToggleButton(p) {
          listen(); syncFrom(p);
          return createElement("button", {
            type: "button",
            onClick: toggleEnabled,
            className: "tab-predict-pill" + (enabled ? " is-on" : ""),
            "aria-pressed": enabled,
            "aria-label": enabled ? t("toggle.on") : t("toggle.off"),
            title: enabled ? t("toggle.on") : t("toggle.off")
          }, "Tab");
        }

        function getComposerWidth() {
          try {
            if (typeof document === "undefined" || typeof document.querySelector !== "function") return 0;
            var card = document.querySelector("[data-composer-card]");
            if (!card || typeof card.getBoundingClientRect !== "function") return 0;
            var w = Math.round(card.getBoundingClientRect().width);
            return w >= 240 ? w : 0;
          } catch (e) {
            return 0;
          }
        }

        function PredictionBar(p) {
          listen(); var state = syncFrom(p);
          if (!hasActivePrediction(state)) return null;
          var composerW = getComposerWidth();
          var barStyle = composerW ? { maxWidth: composerW + "px" } : undefined;
          return createElement("div", { className: "tab-predict-bar", style: barStyle, role: "status", "aria-live": "polite" },
            createElement("div", {
              className: "tab-predict-text",
              onClick: function () { acceptPrediction(state); },
              title: state.text
            }, state.text),
            createElement("div", { className: "tab-predict-actions" },
              createElement("button", {
                type: "button",
                className: "tab-predict-kbd-btn is-primary",
                onClick: function () { acceptPrediction(state); }
              },
                createElement("span", { className: "tab-predict-kbd" }, "Tab"),
                t("accept")),
              createElement("button", {
                type: "button",
                className: "tab-predict-kbd-btn",
                onClick: function () { dismissPrediction(state); }
              },
                createElement("span", { className: "tab-predict-kbd" }, "Esc"),
                t("dismiss"))));
        }

        // Error boundary as a class component (React requires a class for error boundaries).
        var ErrBoundary = (function () {
          function E(props) { Component.call(this, props); this.state = { failed: false }; }
          E.prototype = Object.create(Component.prototype);
          E.prototype.constructor = E;
          E.prototype.getDerivedStateFromError = function () { return { failed: true }; };
          E.prototype.componentDidCatch = function () {};
          E.prototype.render = function () {
            if (this.state.failed) return createElement("div", { className: "tab-predict-render-error" }, this.props.fallback);
            return this.props.children;
          };
          return E;
        })();
        function guarded(render, fallback) {
          return function (p) { return createElement(ErrBoundary, { fallback: fallback }, createElement(render, p)); };
        }

        yield slots.inject("conversation.input.right", function () {
          return slots.register({
            name: "conversation.input.right",
            id: "tab-predict-toggle",
            order: 50,
            label: function () { return t("slot.toggle"); }
          }, guarded(ToggleButton, t("render.error")));
        });
        yield slots.inject("conversation.input.dock", function () {
          return slots.register({
            name: "conversation.input.dock",
            id: "tab-predict-dock",
            order: 50,
            label: function () { return t("slot.dock"); }
          }, guarded(PredictionBar, t("render.error")));
        });

        yield function () {
          sessions.forEach(disposeSession);
          active = null;
          if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
            document.removeEventListener("keydown", onKeyDown, true);
          }
          if (style.parentNode) style.parentNode.removeChild(style);
        };
      });
    }

    module.exports = { name: name, inject: inject, apply: apply };
    return module.exports;
  }
});
