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
    var inject = ["slots", "locale", "timer"];
    var NS = "tab-predict";
    var PREDICT_API = "/api/tab-predict/predict";
    var PREDICT_TIMEOUT_MS = 12000;
    var TURN_END_DELAY_MS = 250;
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
      ctx.effect(function* () {
        yield ctx.locale.register(NS, { zh, en });
        var t = ctx.locale.bind(NS);
        var slots = ctx.slots;

        var style = document.createElement("style");
        style.dataset.plugin = "dsh-tab-predict";
        style.textContent = CSS;
        document.head.appendChild(style);

        var state = {
          sessionId: undefined,
          enabled: loadEnabledPref(),
          text: "",
          dismissed: false,
          request: 0,
          delayDisposer: null,
          controller: null,
          abortTimer: null,
          prevRunning: false,
          lastObservedDraft: "",
          inputActions: null,
          listeners: new Set()
        };

        state.emit = function () {
          state.listeners.forEach(function (fn) { fn(); });
        };

        function listen() {
          var pair = useState(0);
          useEffect(function () {
            var inc = function () { pair[1](function (tick) { return tick + 1; }); };
            state.listeners.add(inc);
            return function () { state.listeners.delete(inc); };
          }, []);
          return state;
        }

        function clearDelay() {
          if (state.delayDisposer) {
            try { state.delayDisposer(); } catch (e) {}
            state.delayDisposer = null;
          }
        }
        function abortCtrl() {
          if (state.abortTimer) {
            try { clearTimeout(state.abortTimer); } catch (e) {}
            state.abortTimer = null;
          }
          if (state.controller) {
            try { state.controller.abort(); } catch (e) {}
            state.controller = null;
          }
        }
        function clearPrediction(keepDismissed) {
          ++state.request;
          clearDelay();
          abortCtrl();
          state.text = "";
          if (!keepDismissed) state.dismissed = false;
        }

        function hasActivePrediction() {
          if (!state.enabled || state.dismissed || state.prevRunning || !state.text) return false;
          return (state.lastObservedDraft || "").trim() === "";
        }

        function acceptPrediction() {
          if (!hasActivePrediction()) return false;
          if (!state.inputActions || typeof state.inputActions.setDraft !== "function") return false;
          var nextText = state.text;
          clearPrediction(false);
          state.dismissed = true;
          state.lastObservedDraft = nextText;
          state.inputActions.setDraft(nextText);
          state.emit();
          return true;
        }

        function dismissPrediction() {
          clearPrediction(true);
          state.dismissed = true;
          state.emit();
        }

        function requestPredict() {
          if (!state.enabled || state.dismissed || state.prevRunning || !state.sessionId) return;
          if ((state.lastObservedDraft || "").trim() !== "") return;

          var reqId = ++state.request;
          var targetSessionId = state.sessionId;
          clearDelay();
          abortCtrl();
          state.text = "";

          if (typeof AbortController !== "undefined" && typeof setTimeout !== "undefined") {
            state.controller = new AbortController();
            state.abortTimer = setTimeout(function () {
              try { if (state.controller) state.controller.abort(); } catch (e) {}
            }, PREDICT_TIMEOUT_MS);
          }

          var reqOpts = {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ sessionId: targetSessionId })
          };
          if (state.controller) reqOpts.signal = state.controller.signal;

          fetch(PREDICT_API, reqOpts)
            .then(function (res) { return res.json(); })
            .then(function (r) {
              if (reqId !== state.request) return;
              abortCtrl();
              if (!state.enabled || state.dismissed || state.prevRunning) return;
              if (state.sessionId !== targetSessionId) return;
              if ((state.lastObservedDraft || "").trim() !== "") return;
              if (r && r.ok === true && typeof r.text === "string" && r.text.trim()) {
                state.text = r.text.trim();
              } else {
                state.text = "";
              }
              state.emit();
            })
            .catch(function () {
              if (reqId !== state.request) return;
              abortCtrl();
              state.text = "";
            });
        }

        function schedulePredict(delayMs) {
          clearDelay();
          abortCtrl();
          state.delayDisposer = ctx.timer.timeout(function () {
            state.delayDisposer = null;
            if (!state.enabled || state.dismissed || state.prevRunning) return;
            if ((state.lastObservedDraft || "").trim() !== "") return;
            requestPredict();
          }, delayMs);
        }

        function toggleEnabled() {
          state.enabled = !state.enabled;
          saveEnabledPref(state.enabled);
          if (!state.enabled) {
            clearPrediction(false);
          } else {
            state.dismissed = false;
            if (state.sessionId && !state.prevRunning && (state.lastObservedDraft || "").trim() === "") {
              schedulePredict(TURN_END_DELAY_MS);
            }
          }
          state.emit();
        }

        function draftOf(p) {
          if (p && p.input && typeof p.input.draft === "string") return p.input.draft;
          if (p && typeof p.useInput === "function") {
            try { return p.useInput(function (st) { return st ? st.draft : ""; }); } catch (e) {}
          }
          return "";
        }

        function runningOf(p) {
          if (p && typeof p.useSession === "function") {
            try { return Boolean(p.useSession(function (s) { return s ? s.running : false; })); } catch (e) {}
          }
          return state.prevRunning;
        }

        function syncFrom(p) {
          var sid = p && p.sessionId;
          var d = draftOf(p);
          var running = runningOf(p);
          var curDraft = typeof d === "string" ? d : "";

          if (sid && sid !== state.sessionId) {
            clearPrediction(false);
            state.sessionId = sid;
            state.prevRunning = running;
            state.lastObservedDraft = curDraft;
            state.dismissed = false;
          }

          if (p && p.inputActions) state.inputActions = p.inputActions;

          var wasRunning = state.prevRunning;
          state.lastObservedDraft = curDraft;
          state.prevRunning = running;

          if (!wasRunning && running) {
            clearPrediction(false);
            return;
          }

          if (curDraft.trim() !== "") {
            if (state.text || state.delayDisposer || state.controller) {
              clearPrediction(true);
            }
            return;
          }

          if (wasRunning && !running && state.enabled && state.sessionId) {
            state.dismissed = false;
            schedulePredict(TURN_END_DELAY_MS);
          }
        }

        function isInsideComposer(el) {
          if (!el || typeof el.closest !== "function") return false;
          if (el.closest("[data-composer-card]")) return true;
          return el.getAttribute && el.getAttribute("contenteditable") === "true";
        }
        function isPopupListboxOpen() {
          if (typeof document === "undefined" || typeof document.querySelector !== "function") return false;
          var list = document.querySelector('[role="listbox"]');
          if (!list) return false;
          return list.offsetParent !== null || (list.getBoundingClientRect && list.getBoundingClientRect().height > 0);
        }
        function onKeyDown(e) {
          if (!e || e.isComposing || e.keyCode === 229) return;
          var active = typeof document !== "undefined" ? document.activeElement : null;
          if (!isInsideComposer(active)) return;

          if (e.key === "Tab" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (isPopupListboxOpen()) return;
            var cur = state.lastObservedDraft || "";
            if (cur.trim().charAt(0) === "/") return;
            if (hasActivePrediction()) {
              e.preventDefault();
              e.stopPropagation();
              acceptPrediction();
            }
            return;
          }

          if (e.key === "Escape") {
            if (hasActivePrediction()) {
              e.preventDefault();
              dismissPrediction();
            }
          }
        }
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("keydown", onKeyDown, true);
        }

        function ToggleButton(p) {
          listen(); syncFrom(p);
          return createElement("button", {
            type: "button",
            onClick: toggleEnabled,
            className: "tab-predict-pill" + (state.enabled ? " is-on" : ""),
            "aria-pressed": state.enabled,
            "aria-label": state.enabled ? t("toggle.on") : t("toggle.off"),
            title: state.enabled ? t("toggle.on") : t("toggle.off")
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
          listen(); syncFrom(p);
          if (!hasActivePrediction()) return null;
          var composerW = getComposerWidth();
          var barStyle = composerW ? { maxWidth: composerW + "px" } : undefined;
          return createElement("div", { className: "tab-predict-bar", style: barStyle, role: "status", "aria-live": "polite" },
            createElement("div", {
              className: "tab-predict-text",
              onClick: acceptPrediction,
              title: state.text
            }, state.text),
            createElement("div", { className: "tab-predict-actions" },
              createElement("button", {
                type: "button",
                className: "tab-predict-kbd-btn is-primary",
                onClick: acceptPrediction
              },
                createElement("span", { className: "tab-predict-kbd" }, "Tab"),
                t("accept")),
              createElement("button", {
                type: "button",
                className: "tab-predict-kbd-btn",
                onClick: dismissPrediction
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
          clearDelay();
          abortCtrl();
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
