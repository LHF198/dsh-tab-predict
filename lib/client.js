/* dsh-prompt-optimizer client bundle — Codex-style dual-layer Tab predictor.
 * Browser half:
 *   - Ghost Prediction Bar in `conversation.input.dock`:
 *       * Empty composer after turn end -> AI `next` prompt prediction
 *       * While typing -> L1 local history prefix match (0ms, 0 token),
 *         falling back to debounced L2 fast AI continuation
 *       * Safe `Tab` to accept (editable in composer), `Esc` to dismiss
 *   - Compact controls in `conversation.input.right`:
 *       * Tab auto-predict toggle pill
 *       * On-demand Optimize button (also triggered by `Alt+O`) + Cancel/Undo/Retry
 *   - Header action in `conversation.session.header.actions`:
 *       * Empty draft -> trigger `next` prediction; non-empty -> optimize draft
 *   - Legacy inline original-vs-result comparison bar shares `conversation.input.dock`
 *     when an explicit Optimize request completes.
 *
 * Design notes (see docs/adr):
 *  - State is a module-level singleton shared by every entry point so all
 *    controls stay in sync; listeners use a functional tick (setTick(t=>t+1))
 *    so every emit re-renders.
 *  - An ErrorBoundary wraps each slot as an ancestor of the component.
 *  - Every side effect (style element, slots, keydown listener) is torn down in ctx.effect. */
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
    var API = "/api/tab-predict/optimize";
    var PREDICT_API = "/api/tab-predict/predict";
    var TIMEOUT_MS = 90000;
    var PREDICT_TIMEOUT_MS = 12000;
    var PREDICT_DEBOUNCE_MS = 550;
    var TURN_END_DELAY_MS = 250;
    var HISTORY_STORAGE_KEY = "dsh-tab-predict:history:v1";
    var ENABLED_STORAGE_KEY = "dsh-tab-predict:enabled:v1";
    var MAX_HISTORY_ITEMS = 200;

    var zh = {
      "button.optimize": "优化",
      "button.cancel": "取消优化",
      "title": "提示词优化",
      "original": "原始输入",
      "result": "优化结果",
      "adopt": "采用优化结果",
      "discard": "关闭",
      "close": "关闭",
      "changed.warn": "输入已变化，采用不会覆盖当前输入",
      "empty.hint": "请输入内容后再优化（Alt+O）",
      "desc": "优化当前输入（Alt+O）",
      "running": "优化中…",
      "cancelled": "已取消优化",
      "render.error": "优化组件渲染异常",
      "error.generic": "优化失败，请稍后重试。",
      "error.timeout": "优化超时，请检查模型后重试。",
      "undo": "撤回",
      "retry": "重试",
      "predict.badge.local": "本地",
      "predict.badge.ai": "AI 续写",
      "predict.badge.next": "下一句",
      "predict.loading": "预测中…",
      "predict.accept": "采纳",
      "predict.dismiss": "忽略",
      "predict.toggle.on": "Tab 预测已开启（点击关闭）",
      "predict.toggle.off": "Tab 预测已关闭（点击开启）",
      "predict.header.next": "预测下一句意图"
    };
    var en = {
      "button.optimize": "Optimize",
      "button.cancel": "Cancel",
      "title": "Prompt Optimizer",
      "original": "Original",
      "result": "Optimized",
      "adopt": "Use optimized",
      "discard": "Close",
      "close": "Close",
      "changed.warn": "Draft changed; adopting will not overwrite it",
      "empty.hint": "Type something first (Alt+O)",
      "desc": "Optimize current draft (Alt+O)",
      "running": "Optimizing…",
      "cancelled": "Optimization cancelled",
      "render.error": "Optimizer UI failed to render",
      "error.generic": "Optimization failed. Please try again.",
      "error.timeout": "Optimization timed out. Check the model and retry.",
      "undo": "Undo",
      "retry": "Retry",
      "predict.badge.local": "Local",
      "predict.badge.ai": "AI",
      "predict.badge.next": "Next",
      "predict.loading": "Predicting…",
      "predict.accept": "Accept",
      "predict.dismiss": "Dismiss",
      "predict.toggle.on": "Tab predict ON (click to pause)",
      "predict.toggle.off": "Tab predict OFF (click to enable)",
      "predict.header.next": "Predict next prompt"
    };

    var CSS =
      ".prompt-optimizer-control{display:flex;align-items:center;gap:5px}" +
      ".prompt-optimizer-tab-pill{display:inline-flex;align-items:center;gap:3px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.35));background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-overlay,#fff));color:var(--dsw-alias-label-secondary,#6b7280);border-radius:6px;padding:2px 6px;font-size:11px;font-weight:600;cursor:pointer;line-height:1.4;transition:all .15s}" +
      ".prompt-optimizer-tab-pill.is-on{border-color:var(--dsw-alias-brand-primary,#3b82f6);color:var(--dsw-alias-brand-primary,#3b82f6)}" +
      ".prompt-optimizer-tab-pill:hover{filter:brightness(1.04)}" +
      ".prompt-optimizer-tab-pill:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}" +
      ".prompt-optimizer-icon-btn,.prompt-optimizer-header-action{display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.4));background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-overlay,#fff));color:var(--dsw-alias-label-primary,#1f2328);border-radius:6px;padding:4px;cursor:pointer;line-height:0}" +
      ".prompt-optimizer-icon-btn:hover:not(:disabled),.prompt-optimizer-header-action:hover{filter:brightness(1.04)}" +
      ".prompt-optimizer-icon-btn:focus-visible,.prompt-optimizer-header-action:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}" +
      ".prompt-optimizer-icon-btn:disabled{opacity:.45;cursor:not-allowed}" +
      ".prompt-optimizer-icon{display:block}" +
      ".prompt-optimizer-spinner{width:11px;height:11px;border:2px solid var(--dsw-alias-border-l1,rgba(128,128,128,.4));border-top-color:var(--dsw-alias-brand-primary,#3b82f6);border-radius:50%;display:inline-block;animation:po-spin .8s linear infinite;flex-shrink:0}" +
      ".prompt-optimizer-error{font-size:11px;color:var(--dsw-alias-state-error-primary,#d44);max-width:190px;line-height:1.3}" +
      ".prompt-optimizer-render-error{font-size:12px;color:var(--dsw-alias-state-error-primary,#d44);max-width:220px;line-height:1.3}" +
      ".prompt-optimizer-toast{font-size:11px;color:var(--dsw-alias-state-success-primary,#2a8a4a);max-width:160px}" +
      ".prompt-optimizer-ghost-bar{display:flex;align-items:center;gap:8px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.32));border-radius:10px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-overlay,#fff));color:var(--dsw-alias-label-primary,#1f2328);padding:6px 10px;margin:0 0 8px;font-size:12.5px;line-height:1.45;box-shadow:0 2px 10px rgba(0,0,0,.06)}" +
      ".prompt-optimizer-ghost-bar.is-loading{opacity:.78}" +
      ".prompt-optimizer-ghost-badge{font-size:10px;font-weight:600;letter-spacing:.03em;border-radius:4px;padding:1px 6px;flex-shrink:0;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.35));color:var(--dsw-alias-label-secondary,#6b7280);background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-overlay,#f4f4f4))}" +
      ".prompt-optimizer-ghost-badge.is-local{color:var(--dsw-alias-state-success-primary,#2a8a4a);border-color:var(--dsw-alias-state-success-primary,#2a8a4a)}" +
      ".prompt-optimizer-ghost-badge.is-ai,.prompt-optimizer-ghost-badge.is-next{color:var(--dsw-alias-brand-primary,#3b82f6);border-color:var(--dsw-alias-brand-primary,#3b82f6)}" +
      ".prompt-optimizer-ghost-text{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;color:var(--dsw-alias-label-secondary,#6b7280);cursor:pointer;white-space:pre-wrap;overflow-wrap:anywhere}" +
      ".prompt-optimizer-ghost-prefix{color:var(--dsw-alias-label-tertiary,#9ca3af)}" +
      ".prompt-optimizer-ghost-suffix{color:var(--dsw-alias-label-primary,#1f2328)}" +
      ".prompt-optimizer-ghost-actions{display:flex;align-items:center;gap:6px;flex-shrink:0}" +
      ".prompt-optimizer-kbd-btn{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.4));background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-overlay,#f4f4f4));color:var(--dsw-alias-label-primary,#1f2328);border-radius:6px;padding:2px 7px;font-size:11px;cursor:pointer;line-height:1.4}" +
      ".prompt-optimizer-kbd-btn:hover{filter:brightness(0.97)}" +
      ".prompt-optimizer-kbd-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}" +
      ".prompt-optimizer-kbd-btn.is-primary{border-color:var(--dsw-alias-brand-primary,#3b82f6);color:var(--dsw-alias-brand-primary,#3b82f6)}" +
      ".prompt-optimizer-kbd{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:10px;opacity:.85}" +
      ".prompt-optimizer-dock{border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.4));border-radius:12px;background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-overlay,#fff));color:var(--dsw-alias-label-primary,#1f2328);padding:14px 16px;margin:0 0 10px;box-shadow:0 6px 22px rgba(0,0,0,.14)}" +
      ".prompt-optimizer-dock-head{display:flex;align-items:center;gap:8px}" +
      ".prompt-optimizer-dock-badge{font-size:10px;font-weight:600;letter-spacing:.05em;color:#fff;background:var(--dsw-alias-brand-primary,#3b82f6);border-radius:5px;padding:2px 7px}" +
      ".prompt-optimizer-dock-close{margin-left:auto;border:none;background:transparent;color:var(--dsw-alias-label-secondary,#6b7280);cursor:pointer;font-size:18px;line-height:1;border-radius:6px;padding:2px 6px}" +
      ".prompt-optimizer-dock-close:hover{color:var(--dsw-alias-label-primary,#1f2328);background:var(--dsw-alias-border-l1,rgba(128,128,128,.3))}" +
      ".prompt-optimizer-dock-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6)}" +
      ".prompt-optimizer-columns{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0}" +
      ".prompt-optimizer-col{min-width:0}" +
      ".prompt-optimizer-col h3{margin:0 0 6px;font-size:12px;font-weight:600;color:var(--dsw-alias-label-secondary,#6b7280);text-transform:uppercase;letter-spacing:.04em}" +
      ".prompt-optimizer-col pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:32vh;overflow:auto;padding:10px 12px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,var(--dsw-alias-bg-overlay,#f4f4f4));border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.3));margin:0;font-size:13px;line-height:1.55}" +
      ".prompt-optimizer-warning{color:var(--dsw-alias-state-warn-primary,#b8860b);font-size:12px;margin-left:4px}" +
      ".prompt-optimizer-actions{display:flex;justify-content:flex-start;gap:8px;margin-top:6px}" +
      ".prompt-optimizer-dock-btn{border:1px solid var(--dsw-alias-border-l1,rgba(128,128,128,.4));background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-bg-overlay,#fff));color:var(--dsw-alias-label-primary,#1f2328);border-radius:8px;padding:6px 14px;cursor:pointer;font:inherit;transition:filter .15s}" +
      ".prompt-optimizer-dock-btn:hover:not(:disabled){filter:brightness(1.04)}" +
      ".prompt-optimizer-dock-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#3b82f6);outline-offset:1px}" +
      ".prompt-optimizer-dock-btn:disabled{opacity:.45;cursor:not-allowed}" +
      ".prompt-optimizer-dock-primary{background:var(--dsw-alias-brand-primary,#3b82f6);border-color:var(--dsw-alias-brand-primary,#3b82f6);color:#fff}" +
      ".prompt-optimizer-dock-primary:hover:not(:disabled){filter:brightness(.95)}" +
      "@keyframes po-spin{to{transform:rotate(360deg)}}" +
      "@media(max-width:640px){.prompt-optimizer-columns{grid-template-columns:1fr}.prompt-optimizer-ghost-bar{flex-wrap:wrap}}";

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

    function loadHistory() {
      try {
        if (typeof localStorage === "undefined") return [];
        var raw = localStorage.getItem(HISTORY_STORAGE_KEY);
        if (!raw) return [];
        var parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(function (it) {
          return it && typeof it.text === "string" && it.text.trim().length >= 4;
        }).slice(0, MAX_HISTORY_ITEMS);
      } catch (e) {
        return [];
      }
    }
    function saveHistory(items) {
      try {
        if (typeof localStorage !== "undefined") {
          localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_HISTORY_ITEMS)));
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

        var history = loadHistory();

        var state = {
          sessionId: undefined,
          open: false,
          busy: false,
          phase: "idle",
          original: "",
          result: "",
          error: "",
          request: 0,
          lastDraft: "",
          lastObservedDraft: "",
          inputActions: null,
          timerDisposer: null,
          controller: null,
          abortTimer: null,
          style: "general",
          language: "auto",
          lastAdopt: null,
          listeners: new Set()
        };

        var predict = {
          enabled: loadEnabledPref(),
          loading: false,
          mode: "next",
          source: "ai",
          text: "",
          suffix: "",
          forDraft: "",
          dismissedKey: "",
          request: 0,
          debounceDisposer: null,
          controller: null,
          abortTimer: null,
          prevRunning: false,
          lastProcessedDraft: null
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

        function recordHistory(rawText) {
          var text = typeof rawText === "string" ? rawText.trim() : "";
          if (text.length < 4 || text.length > 500 || text.charAt(0) === "/") return;
          var now = Date.now();
          var found = -1;
          for (var i = 0; i < history.length; i++) {
            if (history[i].text === text) { found = i; break; }
          }
          if (found >= 0) {
            var item = history.splice(found, 1)[0];
            item.count = (item.count || 1) + 1;
            item.ts = now;
            history.unshift(item);
          } else {
            history.unshift({ text: text, count: 1, ts: now });
          }
          if (history.length > MAX_HISTORY_ITEMS) history.length = MAX_HISTORY_ITEMS;
          saveHistory(history);
        }

        function matchLocalHistory(draft) {
          if (!draft || draft.trim().length < 2) return null;
          var lower = draft.toLowerCase();
          var best = null;
          var bestScore = -1;
          for (var i = 0; i < history.length; i++) {
            var item = history[i];
            if (!item || typeof item.text !== "string") continue;
            if (item.text.length <= draft.length + 2) continue;
            if (item.text.toLowerCase().indexOf(lower) !== 0) continue;
            var recencyBonus = Math.max(0, 50 - i);
            var score = (item.count || 1) * 10 + recencyBonus;
            if (score > bestScore) {
              bestScore = score;
              best = item;
            }
          }
          if (!best) return null;
          return {
            source: "local",
            mode: "continue",
            text: best.text,
            suffix: best.text.slice(draft.length)
          };
        }

        function clearTimer() {
          if (state.timerDisposer) { try { state.timerDisposer(); } catch (e) {} state.timerDisposer = null; }
        }
        function abortCtrl() {
          if (state.abortTimer) { try { clearTimeout(state.abortTimer); } catch (e) {} state.abortTimer = null; }
          if (state.controller) { try { state.controller.abort(); } catch (e) {} state.controller = null; }
        }

        function clearPredictDebounce() {
          if (predict.debounceDisposer) { try { predict.debounceDisposer(); } catch (e) {} predict.debounceDisposer = null; }
        }
        function abortPredictCtrl() {
          if (predict.abortTimer) { try { clearTimeout(predict.abortTimer); } catch (e) {} predict.abortTimer = null; }
          if (predict.controller) { try { predict.controller.abort(); } catch (e) {} predict.controller = null; }
        }
        function clearPrediction(keepDismissed) {
          ++predict.request;
          clearPredictDebounce();
          abortPredictCtrl();
          predict.loading = false;
          predict.text = "";
          predict.suffix = "";
          predict.forDraft = "";
          if (!keepDismissed) predict.dismissedKey = "";
        }

        function dismissKeyOf(mode, draft) {
          return mode + "::" + (draft || "");
        }

        function hasActivePrediction() {
          if (!predict.enabled || state.open || !predict.text) return false;
          var cur = state.lastObservedDraft || "";
          if (predict.mode === "next") return cur.trim() === "";
          return cur === predict.forDraft && cur.trim().length >= 2;
        }

        function acceptPrediction() {
          if (!hasActivePrediction()) return false;
          if (!state.inputActions || typeof state.inputActions.setDraft !== "function") return false;
          var prevDraft = state.lastObservedDraft || "";
          var nextText = predict.text;
          clearPrediction(false);
          predict.dismissedKey = dismissKeyOf("accepted", nextText);
          predict.lastProcessedDraft = nextText;
          state.lastDraft = nextText;
          state.lastObservedDraft = nextText;
          state.lastAdopt = { original: prevDraft, result: nextText };
          state.inputActions.setDraft(nextText);
          state.emit();
          return true;
        }

        function dismissPrediction() {
          var key = dismissKeyOf(predict.mode, predict.forDraft);
          clearPrediction(true);
          predict.dismissedKey = key;
          state.emit();
        }

        function togglePredictEnabled() {
          predict.enabled = !predict.enabled;
          saveEnabledPref(predict.enabled);
          if (!predict.enabled) {
            clearPrediction(false);
          } else {
            predict.lastProcessedDraft = null;
            predict.dismissedKey = "";
            if ((state.lastObservedDraft || "").trim() === "" && !predict.prevRunning && state.sessionId) {
              schedulePredict("next", "", TURN_END_DELAY_MS);
            }
          }
          state.emit();
        }

        function requestPredict(mode, draft, forceManual) {
          if (!forceManual && !predict.enabled) return;
          if (mode === "continue" && (!draft || draft.trim().length < 2)) return;
          if (mode === "continue" && draft.trim().charAt(0) === "/") return;
          if (!forceManual && predict.dismissedKey === dismissKeyOf(mode, draft)) return;
          if (!state.sessionId && mode === "next") return;

          var reqId = ++predict.request;
          clearPredictDebounce();
          abortPredictCtrl();
          predict.loading = true;
          predict.mode = mode;
          predict.source = "ai";
          predict.forDraft = draft;
          predict.text = "";
          predict.suffix = "";
          state.emit();

          if (typeof AbortController !== "undefined" && typeof setTimeout !== "undefined") {
            predict.controller = new AbortController();
            predict.abortTimer = setTimeout(function () {
              try { if (predict.controller) predict.controller.abort(); } catch (e) {}
            }, PREDICT_TIMEOUT_MS);
          }

          var opts = {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              sessionId: state.sessionId || "",
              mode: mode,
              draft: draft || ""
            })
          };
          if (predict.controller) opts.signal = predict.controller.signal;

          fetch(PREDICT_API, opts)
            .then(function (res) { return res.json(); })
            .then(function (r) {
              if (reqId !== predict.request) return;
              abortPredictCtrl();
              predict.loading = false;
              var curDraft = state.lastObservedDraft || "";
              var stillMatches = mode === "next" ? curDraft.trim() === "" : curDraft === draft;
              if (r && r.ok === true && typeof r.text === "string" && r.text.trim() && stillMatches) {
                predict.text = r.text;
                predict.suffix = typeof r.suffix === "string" ? r.suffix : r.text;
                predict.source = "ai";
                predict.forDraft = draft;
                predict.mode = mode;
              } else {
                predict.text = "";
                predict.suffix = "";
              }
              state.emit();
            })
            .catch(function () {
              if (reqId !== predict.request) return;
              abortPredictCtrl();
              predict.loading = false;
              predict.text = "";
              predict.suffix = "";
              state.emit();
            });
        }

        function schedulePredict(mode, draft, delayMs) {
          clearPredictDebounce();
          abortPredictCtrl();
          var targetDraft = draft || "";
          predict.debounceDisposer = ctx.timer.timeout(function () {
            predict.debounceDisposer = null;
            var cur = state.lastObservedDraft || "";
            if (mode === "next" && cur.trim() !== "") return;
            if (mode === "continue" && cur !== targetDraft) return;
            requestPredict(mode, targetDraft, false);
          }, delayMs);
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
          return predict.prevRunning;
        }

        function syncFrom(p) {
          var sid = p && p.sessionId;
          var d = draftOf(p);
          var running = runningOf(p);

          if (sid && sid !== state.sessionId) {
            ++state.request;
            clearTimer();
            abortCtrl();
            clearPrediction(false);
            state.sessionId = sid;
            state.open = false;
            state.busy = false;
            state.phase = "idle";
            state.original = "";
            state.result = "";
            state.error = "";
            state.lastAdopt = null;
            state.lastDraft = d || "";
            state.lastObservedDraft = d || "";
            predict.prevRunning = running;
            predict.lastProcessedDraft = d || "";
          }

          if (p && p.inputActions) state.inputActions = p.inputActions;

          var prevDraft = state.lastObservedDraft || "";
          var curDraft = typeof d === "string" ? d : "";
          var wasRunning = predict.prevRunning;
          state.lastObservedDraft = curDraft;
          if (curDraft) state.lastDraft = curDraft;
          predict.prevRunning = running;

          // Detect submission: draft cleared after being non-empty while agent became running.
          if (prevDraft.trim().length >= 4 && curDraft.trim() === "" && running) {
            recordHistory(prevDraft);
          }

          // Clear stale prediction while agent starts running.
          if (!wasRunning && running && (predict.text || predict.loading)) {
            clearPrediction(false);
          }

          // Turn-end transition -> trigger empty-composer `next` intent prediction.
          if (wasRunning && !running && curDraft.trim() === "" && predict.enabled && !state.open) {
            predict.dismissedKey = "";
            predict.lastProcessedDraft = "";
            schedulePredict("next", "", TURN_END_DELAY_MS);
          }

          // Draft changed -> L1 local match first, else debounced L2 AI continuation.
          if (curDraft !== predict.lastProcessedDraft) {
            predict.lastProcessedDraft = curDraft;
            if (curDraft.trim() === "") {
              if (predict.mode === "continue") clearPrediction(false);
            } else if (!predict.enabled || state.open || curDraft.trim().charAt(0) === "/" || curDraft.trim().length < 2) {
              if (predict.text || predict.loading) clearPrediction(true);
            } else if (predict.dismissedKey === dismissKeyOf("accepted", curDraft)) {
              // Just accepted this exact text via Tab; keep quiet.
            } else {
              var localHit = matchLocalHistory(curDraft);
              if (localHit) {
                clearPredictDebounce();
                abortPredictCtrl();
                ++predict.request;
                predict.loading = false;
                predict.mode = "continue";
                predict.source = "local";
                predict.forDraft = curDraft;
                predict.text = localHit.text;
                predict.suffix = localHit.suffix;
              } else {
                if (predict.text || predict.loading) {
                  clearPrediction(true);
                }
                schedulePredict("continue", curDraft, PREDICT_DEBOUNCE_MS);
              }
            }
          }
        }

        function reset(cancelled) {
          ++state.request; clearTimer(); abortCtrl();
          state.busy = false; state.open = false; state.original = ""; state.result = ""; state.error = "";
          state.phase = cancelled ? "cancelled" : "idle"; state.emit();
          if (cancelled) ctx.timer.timeout(function () { if (state.phase === "cancelled") { state.phase = "idle"; state.emit(); } }, 2000);
        }

        function start() {
          var draft = (state.lastObservedDraft || state.lastDraft || "").trim();
          if (!draft || state.busy) return;
          clearPrediction(false);
          var n = ++state.request;
          state.busy = true; state.phase = "running"; state.error = ""; state.original = draft; state.result = ""; state.open = false; state.emit();
          clearTimer(); abortCtrl();
          if (typeof AbortController !== "undefined" && typeof setTimeout !== "undefined") {
            state.controller = new AbortController();
            state.abortTimer = setTimeout(function () { try { if (state.controller) state.controller.abort(); } catch (e) {} }, TIMEOUT_MS);
          }
          state.timerDisposer = ctx.timer.timeout(function () {
            if (n === state.request && state.busy && state.phase === "running") {
              ++state.request; clearTimer(); abortCtrl(); state.busy = false; state.open = false; state.phase = "error"; state.error = t("error.timeout"); state.emit();
            }
          }, TIMEOUT_MS);
          var reqOpts = { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: draft, style: state.style, language: state.language }) };
          if (state.controller) reqOpts.signal = state.controller.signal;
          fetch(API, reqOpts)
            .then(function (res) { return res.json(); })
            .then(function (r) {
              if (n !== state.request) return;
              clearTimer(); abortCtrl(); state.busy = false;
              if (r && r.ok === true) { state.result = r.text; state.phase = "success"; state.open = true; }
              else { state.phase = "error"; state.error = r && r.message ? r.message : t("error.generic"); }
              state.emit();
            })
            .catch(function () {
              if (n !== state.request) return;
              clearTimer(); abortCtrl(); state.busy = false; state.phase = "error"; state.error = t("error.generic"); state.emit();
            });
        }

        function undo() {
          if (state.lastAdopt && state.inputActions && typeof state.inputActions.setDraft === "function") {
            var restored = state.lastAdopt.original;
            predict.lastProcessedDraft = restored;
            state.lastObservedDraft = restored;
            state.lastDraft = restored;
            state.inputActions.setDraft(restored);
          }
          state.lastAdopt = null;
          state.emit();
        }

        // Safe global keyboard handler: Tab accepts ghost prediction, Esc dismisses, Alt+O optimizes.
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
            } else if (state.open) {
              e.preventDefault();
              reset(false);
            }
            return;
          }

          if (e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "o" || e.key === "O" || e.code === "KeyO")) {
            e.preventDefault();
            start();
          }
        }
        if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
          document.addEventListener("keydown", onKeyDown, true);
        }

        function Sparkles() {
          return createElement("svg", { className: "prompt-optimizer-icon", width: 14, height: 14, viewBox: "0 0 24 24", fill: "currentColor", "aria-hidden": "true" },
            createElement("path", { d: "M12 3l1.9 4.1L18 9l-4.1 1.9L12 15l-1.9-4.1L6 9l4.1-1.9z" }),
            createElement("path", { d: "M18.5 13l.9 2.1 2.1.9-2.1.9-.9 2.1-.9-2.1-2.1-.9 2.1-.9z" }));
        }
        function CancelIcon() {
          return createElement("svg", { className: "prompt-optimizer-icon", width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", "aria-hidden": "true" },
            createElement("path", { d: "M6 6l12 12M18 6L6 18" }));
        }

        function Button(p) {
          listen(); syncFrom(p);
          var running = state.phase === "running";
          var hasDraft = Boolean((state.lastObservedDraft || state.lastDraft || "").trim());
          var disabled = running || !hasDraft;
          return createElement("div", { className: "prompt-optimizer-control" },
            createElement("button", {
              type: "button",
              onClick: togglePredictEnabled,
              className: "prompt-optimizer-tab-pill" + (predict.enabled ? " is-on" : ""),
              "aria-pressed": predict.enabled,
              "aria-label": predict.enabled ? t("predict.toggle.on") : t("predict.toggle.off"),
              title: predict.enabled ? t("predict.toggle.on") : t("predict.toggle.off")
            }, "Tab"),
            createElement("button", {
              type: "button",
              onClick: running ? function () { reset(true); } : start,
              disabled: running ? false : disabled,
              className: "prompt-optimizer-icon-btn",
              "aria-label": running ? t("button.cancel") : t("desc"),
              "aria-live": "polite",
              title: disabled ? t("empty.hint") : running ? t("button.cancel") : t("desc")
            }, running ? createElement(CancelIcon, null) : createElement(Sparkles, null)),
            state.lastAdopt ? createElement("button", { type: "button", className: "prompt-optimizer-icon-btn", onClick: undo, "aria-label": t("undo"), title: t("undo") },
              createElement("svg", { className: "prompt-optimizer-icon", width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", "aria-hidden": "true" },
                createElement("path", { d: "M3 12a9 9 0 1 0 3-6.7L3 8" }),
                createElement("path", { d: "M3 3v5h5" })
              )
            ) : null,
            state.error ? createElement("span", { className: "prompt-optimizer-error", role: "status" }, state.error) : null,
            state.error ? createElement("button", { type: "button", className: "prompt-optimizer-icon-btn", onClick: start, "aria-label": t("retry"), title: t("retry") },
              createElement("svg", { className: "prompt-optimizer-icon", width: 14, height: 14, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", "aria-hidden": "true" },
                createElement("path", { d: "M20 11a8 8 0 1 0-2.3 5.7" }),
                createElement("path", { d: "M20 4v7h-7" })
              )
            ) : null,
            state.phase === "cancelled" ? createElement("span", { className: "prompt-optimizer-toast", role: "status" }, t("cancelled")) : null);
        }

        function Header(p) {
          listen(); syncFrom(p);
          var running = state.phase === "running";
          var hasDraft = Boolean((state.lastObservedDraft || "").trim());
          function onHeaderClick() {
            if (running) { reset(true); return; }
            if (hasDraft) { start(); return; }
            requestPredict("next", "", true);
          }
          var label = running ? t("button.cancel") : hasDraft ? t("desc") : t("predict.header.next");
          return createElement("button", {
            type: "button",
            onClick: onHeaderClick,
            className: "prompt-optimizer-header-action",
            "aria-label": label,
            title: label
          }, running ? createElement(CancelIcon, null) : createElement(Sparkles, null));
        }

        function Compare(p) {
          listen(); syncFrom(p);
          if (state.open) {
            var changed = (state.lastObservedDraft || state.lastDraft) !== state.original;
            function close() { reset(false); }
            function adopt() {
              if (!changed && state.inputActions && typeof state.inputActions.setDraft === "function") {
                predict.lastProcessedDraft = state.result;
                state.lastObservedDraft = state.result;
                state.lastDraft = state.result;
                state.inputActions.setDraft(state.result);
                state.lastAdopt = { original: state.original, result: state.result };
              }
              close();
            }
            return createElement("div", { className: "prompt-optimizer-dock", role: "region", "aria-label": t("title") },
              createElement("div", { className: "prompt-optimizer-dock-head" },
                createElement("span", { className: "prompt-optimizer-dock-badge" }, "AI"),
                createElement("strong", null, t("title")),
                createElement("button", { type: "button", onClick: close, "aria-label": t("close"), className: "prompt-optimizer-dock-close" }, "×"),
                changed ? createElement("span", { className: "prompt-optimizer-warning", role: "alert" }, t("changed.warn")) : null),
              createElement("div", { className: "prompt-optimizer-columns" },
                createElement("section", { className: "prompt-optimizer-col" }, createElement("h3", null, t("original")), createElement("pre", null, state.original)),
                createElement("section", { className: "prompt-optimizer-col" }, createElement("h3", null, t("result")), createElement("pre", null, state.result))),
              createElement("div", { className: "prompt-optimizer-actions" },
                createElement("button", { type: "button", onClick: close, className: "prompt-optimizer-dock-btn" }, t("discard")),
                createElement("button", { type: "button", onClick: adopt, disabled: changed, className: "prompt-optimizer-dock-btn prompt-optimizer-dock-primary" }, t("adopt"))));
          }

          if (hasActivePrediction()) {
            var badgeKey = predict.source === "local"
              ? "predict.badge.local"
              : (predict.mode === "next" ? "predict.badge.next" : "predict.badge.ai");
            var badgeCls = "prompt-optimizer-ghost-badge " + (predict.source === "local" ? "is-local" : (predict.mode === "next" ? "is-next" : "is-ai"));
            var textNode = predict.mode === "continue"
              ? createElement("div", { className: "prompt-optimizer-ghost-text", onClick: acceptPrediction, title: predict.text },
                  createElement("span", { className: "prompt-optimizer-ghost-prefix" }, predict.forDraft),
                  createElement("span", { className: "prompt-optimizer-ghost-suffix" }, predict.suffix))
              : createElement("div", { className: "prompt-optimizer-ghost-text", onClick: acceptPrediction, title: predict.text },
                  createElement("span", { className: "prompt-optimizer-ghost-suffix" }, predict.text));
            return createElement("div", { className: "prompt-optimizer-ghost-bar", role: "status", "aria-live": "polite" },
              createElement("span", { className: badgeCls }, t(badgeKey)),
              textNode,
              createElement("div", { className: "prompt-optimizer-ghost-actions" },
                createElement("button", { type: "button", className: "prompt-optimizer-kbd-btn is-primary", onClick: acceptPrediction },
                  createElement("span", { className: "prompt-optimizer-kbd" }, "Tab"),
                  t("predict.accept")),
                createElement("button", { type: "button", className: "prompt-optimizer-kbd-btn", onClick: dismissPrediction },
                  createElement("span", { className: "prompt-optimizer-kbd" }, "Esc"),
                  t("predict.dismiss"))));
          }

          if (predict.enabled && predict.loading) {
            return createElement("div", { className: "prompt-optimizer-ghost-bar is-loading", role: "status", "aria-live": "polite" },
              createElement("span", { className: "prompt-optimizer-spinner", "aria-hidden": "true" }),
              createElement("span", { className: "prompt-optimizer-ghost-prefix" }, t("predict.loading")));
          }

          return null;
        }

        // Error boundary as a class component (React requires a class for error boundaries).
        var ErrBoundary = (function () {
          function E(props) { Component.call(this, props); this.state = { failed: false }; }
          E.prototype = Object.create(Component.prototype);
          E.prototype.constructor = E;
          E.prototype.getDerivedStateFromError = function () { return { failed: true }; };
          E.prototype.componentDidCatch = function () {};
          E.prototype.render = function () {
            if (this.state.failed) return createElement("div", { className: "prompt-optimizer-render-error" }, this.props.fallback);
            return this.props.children;
          };
          return E;
        })();
        function guarded(render, fallback) {
          return function (p) { return createElement(ErrBoundary, { fallback: fallback }, createElement(render, p)); };
        }

        yield slots.inject("conversation.input.right", function () {
          return slots.register({ name: "conversation.input.right", id: "tab-predict-button", order: 50, label: function () { return t("desc"); } }, guarded(Button, t("render.error")));
        });
        yield slots.inject("conversation.session.header.actions", function () {
          return slots.register({ name: "conversation.session.header.actions", id: "tab-predict-header", order: 50, label: function () { return t("desc"); } }, guarded(Header, t("render.error")));
        });
        yield slots.inject("conversation.input.dock", function () {
          return slots.register({ name: "conversation.input.dock", id: "tab-predict-dock", order: 50, label: function () { return t("title"); } }, guarded(Compare, t("render.error")));
        });

        yield function () {
          clearTimer();
          abortCtrl();
          clearPredictDebounce();
          abortPredictCtrl();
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
