/**
 * dsh-tab-predict — quality gate (test/verify.js)
 *
 * Read-only structural + regression verification, meant to run from a clean
 * checkout with `node test/verify.js` (no extra framework, Node builtins only).
 *
 * Verifies:
 *   1. package.json structure   — no `dependencies`; peerDeps are cordis /
 *      dsh-llm / react; `files` ships lib/ + cordis.patch.yml; `exports` correct.
 *   2. syntax                   — `node --check` on lib/index.js & lib/client.js.
 *   3. client bundle constraints— no top-level `import`, no JSX.
 *   4. slot seats               — the two minimal seats are registered.
 *   5. CSS theme vars           — every `var(--x)` is a legal `--dsw-alias-*`
 *                                 token (checked against the runtime whitelist).
 *   6. state machine            — functional tick (setTick(t=>t+1)); host timeout
 *                                 guard; per-session + generation guard; a
 *                                 cancellable/clearable marker for the request.
 *   7. hardened extras          — each seat's component is actually defined; the
 *                                 error boundary is an ANCESTOR of the component.
 *   8. abort & pure predict     — lib/abort.js + PREDICT_MAX_TOKENS = 160, no
 *                                 legacy optimize/local-history paths, safe
 *                                 IME-aware keydown handling + cleanup, and
 *                                 unit tests pass.
 *
 * Any failure prints the specific reason and this script exits non-zero.
 */

import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url))); // project root (parent of test/)
const LIB = path.join(ROOT, "lib");
const clientPath = path.join(LIB, "client.js");
const indexPath = path.join(LIB, "index.js");

// ---------------------------------------------------------------------------
// Theme alias whitelist (union of `--dsw-alias-*` tokens actually defined in the
// DSH web runtime; a reference to anything outside this set is a drift).
// ---------------------------------------------------------------------------
const ALIAS_WHITELIST = new Set([
  "dsw-alias-bg-base", "dsw-alias-bg-layer-1", "dsw-alias-bg-layer-2",
  "dsw-alias-bg-layer-3", "dsw-alias-bg-mask-1", "dsw-alias-bg-mask-2",
  "dsw-alias-bg-mask-3", "dsw-alias-bg-mask-drop", "dsw-alias-bg-mask-photo",
  "dsw-alias-bg-module-platform", "dsw-alias-bg-multi-select", "dsw-alias-bg-overlay",
  "dsw-alias-bg-skeleton", "dsw-alias-border-inverted", "dsw-alias-border-inverted2",
  "dsw-alias-border-l1", "dsw-alias-border-l2", "dsw-alias-border-l2-darkmode-thin",
  "dsw-alias-border-l3", "dsw-alias-border-l4", "dsw-alias-brand-primary",
  "dsw-alias-brand-primary-invert", "dsw-alias-brand-primary-new-colorprimary-new-color",
  "dsw-alias-brand-text", "dsw-alias-button-contrast-fill", "dsw-alias-button-elevated-fill",
  "dsw-alias-button-floating-fill", "dsw-alias-button-floating-hover",
  "dsw-alias-button-ghost-active-border", "dsw-alias-button-ghost-active-fill",
  "dsw-alias-button-ghost-active-hover", "dsw-alias-button-info-fill",
  "dsw-alias-button-info-hover", "dsw-alias-button-primary-dimmed",
  "dsw-alias-button-primary-fill", "dsw-alias-button-primary-hover",
  "dsw-alias-button-tool-bar-fill", "dsw-alias-button-tool-bar-fill-invisible",
  "dsw-alias-button-tool-bar-hover", "dsw-alias-fill-l2", "dsw-alias-fill-tsp-secondary",
  "dsw-alias-interactive-bg-active", "dsw-alias-interactive-bg-hover",
  "dsw-alias-interactive-bg-hover-accent", "dsw-alias-interactive-bg-hover-danger",
  "dsw-alias-interactive-bg-hover-solid", "dsw-alias-label-caption",
  "dsw-alias-label-dimmed", "dsw-alias-label-error", "dsw-alias-label-primary",
  "dsw-alias-label-primary-bluish", "dsw-alias-label-primary-dimmed",
  "dsw-alias-label-primary-foreground", "dsw-alias-label-primary-inverted",
  "dsw-alias-label-quaternary", "dsw-alias-label-secondary", "dsw-alias-label-tertiary",
  "dsw-alias-line-secondary", "dsw-alias-markdown-citation", "dsw-alias-markdown-code-block",
  "dsw-alias-markdown-code-block-banner", "dsw-alias-markdown-code-segment-selected",
  "dsw-alias-markdown-code-segment-unselected", "dsw-alias-markdown-inline-code",
  "dsw-alias-markdown-placeholder", "dsw-alias-markdown-tag",
  "dsw-alias-scrollbar-bg-l1", "dsw-alias-scrollbar-bg-l2",
  "dsw-alias-scrollbar-hover-l1", "dsw-alias-scrollbar-hover-l2",
  "dsw-alias-separator-primary", "dsw-alias-state-business-primary",
  "dsw-alias-state-business-tertiary", "dsw-alias-state-error-primary",
  "dsw-alias-state-error-secondary", "dsw-alias-state-success-primary",
  "dsw-alias-state-success-secondary", "dsw-alias-state-success-tertiary",
  "dsw-alias-state-warn-label", "dsw-alias-state-warn-primary",
  "dsw-alias-state-warn-secondary", "dsw-alias-state-warn-tertiary",
  "dsw-alias-toast-bg", "dsw-alias-tooltip-bg",
]);

const SLOT_SEATS = ["conversation.input.right", "conversation.input.dock"];

const failures = [];
const passes = [];

function ok(name) { passes.push(name); }
function fail(name, reason) { failures.push({ name, reason }); }
function check(name, cond, reason) {
  if (cond) ok(name);
  else fail(name, reason);
}

function read(rel) {
  const p = path.isAbsolute(rel) ? rel : path.join(ROOT, rel);
  if (!existsSync(p)) throw new Error(`missing file: ${p}`);
  return readFileSync(p, "utf8");
}

// ---- 1. package structure ---------------------------------------------------
function verifyPackage() {
  let pkg;
  try {
    pkg = JSON.parse(read("package.json"));
  } catch (e) {
    fail("package.json", `not valid JSON: ${e.message}`);
    return;
  }
  const noDeps = !Object.prototype.hasOwnProperty.call(pkg, "dependencies") ||
    (Array.isArray(pkg.dependencies) ? pkg.dependencies.length === 0 : Object.keys(pkg.dependencies || {}).length === 0);
  check("package:no-dependencies", noDeps, "package.json must not ship a `dependencies` block (core is peer-only)");

  const peer = pkg.peerDependencies || {};
  const range = pkg.engines?.dsh;
  check("package:dsh-range", range === peer["@deepseek-ai/dsh-llm"] &&
    range?.split(" || ").includes(">=0.4.0-rc.1 <0.5.0-0"),
    "DSH and dsh-llm must share the supported 0.4.x range starting at rc.1");
  const needPeer = ["@deepseek-ai/cordis", "@deepseek-ai/dsh-llm", "react"];
  const missingPeer = needPeer.filter((n) => !(n in peer));
  check("package:peerDeps", missingPeer.length === 0,
    `peerDependencies must include ${needPeer.join(", ")}; missing: ${missingPeer.join(", ") || "none"}`);

  const files = Array.isArray(pkg.files) ? pkg.files : [];
  const needFiles = ["lib/", "cordis.patch.yml"];
  const missingFiles = needFiles.filter((n) => !files.includes(n));
  check("package:files", missingFiles.length === 0,
    `files must include ${needFiles.join(", ")}; missing: ${missingFiles.join(", ") || "none"}`);

  const exp = pkg.exports || {};
  const dot = exp["."] || {};
  const okExports =
    dot.types === "./lib/index.d.ts" &&
    dot.default === "./lib/index.js" &&
    exp["./client"] === "./lib/client.js" &&
    exp["./package.json"] === "./package.json";
  check("package:exports", okExports,
    "exports must map \".\"→(types ./lib/index.d.ts, default ./lib/index.js), \"./client\"→./lib/client.js, \"./package.json\"→./package.json");
}

// ---- 2. syntax --------------------------------------------------------------
function verifySyntax() {
  for (const f of [indexPath, clientPath]) {
    let okc = true, reason = "";
    try {
      execFileSync(process.execPath, ["--check", f], { stdio: "pipe" });
    } catch (e) {
      okc = false;
      reason = String(e.stderr || e.message).trim().split("\n").slice(0, 3).join(" ");
    }
    check(`syntax:node-check:${path.basename(f)}`, okc, `node --check failed: ${reason}`);
  }
}

// ---- 3. client bundle constraints (no import / no JSX) ----------------------
function verifyBundle() {
  const src = read("lib/client.js");
  const hasImport = /\bimport\s*[({"']|\bimport\.meta\b|^\s*import\s/m.test(src);
  check("bundle:no-import", !hasImport, "client bundle must not contain `import` statements (hand-built loader uses require)");

  const hasJSX = /\breturn\b[^{;]*<\s*[A-Za-z][A-Za-z0-9.]*|\btree\s*=\s*<\s*[A-Za-z]/m.test(src);
  check("bundle:no-jsx", !hasJSX, "client bundle must not contain JSX (use React.createElement)");
}

// ---- 4. slot seats ----------------------------------------------------------
function verifySlots() {
  const src = read("lib/client.js");
  const missing = SLOT_SEATS.filter((s) => !src.includes(s));
  const hasHeader = src.includes("conversation.session.header.actions");
  check("slots:seats", missing.length === 0 && !hasHeader,
    `must register only ${SLOT_SEATS.join(", ")}; missing: ${missing.join(", ") || "none"}, headerPresent=${hasHeader}`);
}

// ---- 5. CSS theme variables -------------------------------------------------
function verifyCssVars() {
  const src = read("lib/client.js");
  const refs = new Set();
  const re = /var\(\s*(--([a-zA-Z0-9-]+))/g;
  let m;
  while ((m = re.exec(src))) refs.add(m[2]);
  if (refs.size === 0) { ok("css:theme-vars"); return; }
  const bad = [];
  for (const tok of refs) {
    if (!ALIAS_WHITELIST.has(tok)) bad.push(`--${tok}`);
  }
  check("css:theme-vars", bad.length === 0,
    `every CSS var(--x) must be a legal --dsw-alias-* theme token; illegal/unknown: ${bad.join(", ")}`);
}

// ---- 6. state machine essentials ---------------------------------------------
function verifyStateMachine() {
  const src = read("lib/client.js");

  const hasFunctionalTick = /function\s*\(tick\)\s*\{\s*return\s*tick\s*\+\s*1\s*;?\s*\}/.test(src) ||
    /t\s*=>\s*t\s*\+\s*1\b/.test(src);
  const hasUsesState = /\buseState\s*\(\s*0\s*\)/.test(src);
  const hasBareRedraw = /\bredraw\s*\(\s*\)\s*;?/.test(src);
  check("state:functional-tick", hasFunctionalTick && hasUsesState && !hasBareRedraw,
    "listen() must use a functional tick setTick(t=>t+1) to avoid setState bail-out");

  const hasTimeoutConst = /DEFAULT_PREDICT_TIMEOUT_MS\s*=\s*12000\b/.test(read("lib/index.js")) && !src.includes("PREDICT_TIMEOUT_MS");
  const hasDelayTimer = /ctx\.(?:timeout|std\.timer\.timeout)\s*\(/.test(src) &&
    /ctx\.inject\(\["std:timer"\]/.test(src) && /ctx\.inject\(\["timer"\]/.test(src) && !/ctx\.timer\b/.test(src);
  check("state:predict-timeout", hasTimeoutConst && hasDelayTimer,
    "Only the host should set the 12s default timeout. Keep the client turn delay.");

  const hasGenCounter = /state\.request\b/.test(src);
  const hasStaleGuard = /\breqId\s*!==\s*state\.request\b/.test(src);
  const hasSessionReset = /\bsid\s*!==\s*active\.sessionId\b/.test(src);
  check("state:generation-guard", hasGenCounter && hasStaleGuard,
    "requests must carry a generation counter and drop late responses (state.request + reqId !== state.request)");
  check("state:session-reset", hasSessionReset,
    "switching sessions must reset transient state (detect sid !== active.sessionId in syncFrom)");

  const hasClearables = /state\.delayDisposer\b/.test(src) &&
    /function\s+clearDelay\s*\(/.test(src) &&
    /function\s+abortCtrl\s*\(/.test(src);
  check("state:cancellable", hasClearables,
    "the request must carry clearable delay/abort markers (state.delayDisposer + clearDelay + abortCtrl)");
}

// ---- 7. hardened extras ------------------------------------------------------
function verifyHardened() {
  const src = read("lib/client.js");

  const regs = [...src.matchAll(/guarded\(\s*([A-Za-z_$][\w$]*)\s*,/g)];
  if (regs.length === 0) {
    fail("extra:components-defined", "no guarded(<Component>, ...) registrations found");
  } else {
    const undefinedComps = [];
    for (const r of regs) {
      const name = r[1];
      if (name === "render") continue;
      if (!new RegExp(`function\\s+${name}\\s*\\(`).test(src)) undefinedComps.push(name);
    }
    check("extra:components-defined", undefinedComps.length === 0,
      `each registered component must be defined; undefined: ${undefinedComps.join(", ") || "none"}`);
  }

  const antiPattern = /createElement\(\s*ErrBoundary\s*,\s*\{[^}]*\}\s*,\s*render\(\s*p\s*\)\s*\)/.test(src);
  const correctPattern = /createElement\(\s*render\s*,\s*p\s*\)/.test(src);
  if (antiPattern) {
    fail("extra:boundary-ancestor",
      "error boundary is NOT an ancestor of the guarded component: guarded() invokes render(p) eagerly");
  } else if (correctPattern) {
    ok("extra:boundary-ancestor");
  } else {
    fail("extra:boundary-ancestor",
      "cannot determine how guarded() wraps the component; expected createElement(render, p) as an ErrBoundary child");
  }
}

// ---- 8. AbortController checks ----------------------------------------------
function verifyAbort() {
  const abortPath = path.join(LIB, "abort.js");
  const abortTestPath = path.join(ROOT, "test", "abort.test.js");
  const indexSrc = readFileSync(indexPath, "utf8");
  const clientSrc = readFileSync(clientPath, "utf8");

  if (!existsSync(abortPath)) return fail("abort:module", "lib/abort.js not found");
  try { execFileSync(process.execPath, ["--check", abortPath], { stdio: "pipe" }); ok("abort:module exists"); }
  catch (e) { return fail("abort:module", "lib/abort.js failed node --check: " + e.message); }

  if (/from ['"]\.\/abort\.js['"]/.test(indexSrc) && /opts\.signal\s*=/.test(indexSrc) && /PREDICT_MAX_TOKENS\s*=\s*160/.test(indexSrc)) {
    ok("abort:host-signal");
  } else {
    fail("abort:host-signal",
      "lib/index.js must import lib/abort.js, set opts.signal, and cap PREDICT_MAX_TOKENS = 160");
  }

  if (/new AbortController\b/.test(clientSrc) && /signal:\s*state\.controller\.signal/.test(clientSrc) && /function abortCtrl\b/.test(clientSrc)) {
    ok("abort:client-inline");
  } else {
    fail("abort:client-inline", "lib/client.js must inline AbortController, wire state.controller.signal, and define abortCtrl()");
  }

  try {
    execFileSync(process.execPath, ["--test", abortTestPath], { stdio: "pipe" });
    ok("abort:tests");
  } catch (e) {
    fail("abort:tests", "abort unit tests failed: " + (e.stdout || e.message));
  }
}

// ---- 9. Pure Codex-style post-turn predictor checks -------------------------
function verifyPredict() {
  const ctxPath = path.join(LIB, "context.js");
  const predictTestPath = path.join(ROOT, "test", "predict.test.js");
  const indexSrc = readFileSync(indexPath, "utf8");
  const clientSrc = readFileSync(clientPath, "utf8");

  if (!existsSync(ctxPath)) return fail("predict:context-module", "lib/context.js not found");
  try { execFileSync(process.execPath, ["--check", ctxPath], { stdio: "pipe" }); ok("predict:context-module"); }
  catch (e) { return fail("predict:context-module", "lib/context.js failed node --check: " + e.message); }

  const hostOk = /\/api\/tab-predict\/predict/.test(indexSrc) &&
    !/\/api\/tab-predict\/optimize/.test(indexSrc) &&
    /from ['"]\.\/context\.js['"]/.test(indexSrc) &&
    /PREDICT_MAX_TOKENS\s*=\s*160/.test(indexSrc);
  check("predict:host-pure-route", hostOk,
    "lib/index.js must import lib/context.js, expose only /api/tab-predict/predict, omit /api/tab-predict/optimize, and cap PREDICT_MAX_TOKENS = 160");

  const clientOk = /\/api\/tab-predict\/predict/.test(clientSrc) &&
    !/\/api\/tab-predict\/optimize/.test(clientSrc) &&
    !/matchLocalHistory/.test(clientSrc) &&
    /function onKeyDown\b/.test(clientSrc) &&
    /e\.isComposing/.test(clientSrc) &&
    /removeEventListener\("keydown",\s*onKeyDown/.test(clientSrc);
  check("predict:client-pure-codex", clientOk,
    "lib/client.js must call /api/tab-predict/predict, omit optimize and matchLocalHistory, and keep safe IME-aware keydown handling + cleanup");

  try {
    execFileSync(process.execPath, ["--test", predictTestPath], { stdio: "pipe" });
    ok("predict:tests");
  } catch (e) {
    fail("predict:tests", "predict unit tests failed: " + (e.stdout || e.stderr || e.message));
  }
}

// ---------------------------------------------------------------------------
try {
  verifyPackage();
} catch (e) { fail("package.json", e.message); }
try { verifySyntax(); } catch (e) { fail("syntax", e.message); }
try { verifyBundle(); } catch (e) { fail("bundle", e.message); }
try { verifySlots(); } catch (e) { fail("slots", e.message); }
try { verifyCssVars(); } catch (e) { fail("css", e.message); }
try { verifyStateMachine(); } catch (e) { fail("state-machine", e.message); }
try { verifyHardened(); } catch (e) { fail("hardened-extras", e.message); }
try { verifyAbort(); } catch (e) { fail("abort", e.message); }
try { verifyPredict(); } catch (e) { fail("predict", e.message); }

// ---------------------------------------------------------------------------
for (const p of passes) console.log(`  \u2713 ${p}`);
if (failures.length) {
  console.error("");
  console.error(`\u2717 verify failed: ${failures.length} issue(s)`);
  for (const f of failures) console.error(`  \u2717 ${f.name}: ${f.reason}`);
  console.error("");
  process.exit(1);
}
console.log(`  \u2713 all ${passes.length} checks passed`);
process.exit(0);
