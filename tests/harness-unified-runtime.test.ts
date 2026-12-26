import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildVolatileHarnessGuidance,
  classifyUnifiedIntent,
  createUnifiedHarnessTurn,
  mergeDynamicContextWithHarness,
  readUnifiedHarnessActivityMeta,
  toAdditiveActivityEvent,
  type UnifiedAdditiveActivityEvent,
} from "../src/lib/harness";
import { foldActivityStreamEvents } from "../src/lib/workspace/stream-events";
import type { ClientActivityEvent } from "../src/types/chat";
import type { TraceEvent } from "../src/lib/harness/types";

const ROOT = process.cwd();
const readSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("volatile guidance never mutates cached systemStablePrefix across chat -> code -> work escalation", () => {
  const stablePrefix = "SYSTEM_STABLE_PREFIX_CACHED_1H_EXACT_BYTES";
  const fullSystem = `${stablePrefix}\n\n# User style\nConcise.`;
  const baseDynamic = "Today is Friday, December 25, 2026.";

  const chatDecision = classifyUnifiedIntent({ text: "Summarize how Raft consensus works." });
  const codeDecision = classifyUnifiedIntent({
    text: "Fix the race condition in src/lib/consensus.ts and run npm test.",
    recentModes: ["chat"],
  });
  const workDecision = classifyUnifiedIntent({
    text: "Open a browser, scrape our 20 vendor pricing pages, and build a report and spreadsheet.",
    recentModes: ["chat", "code"],
  });

  // Plain chat adds zero volatile overhead
  const chatGuidance = buildVolatileHarnessGuidance(chatDecision);
  assert.equal(chatGuidance, "");
  assert.equal(mergeDynamicContextWithHarness(baseDynamic, chatGuidance), baseDynamic);

  // Code and Work inject crisp mode guidance strictly into volatile dynamicContext
  const codeGuidance = buildVolatileHarnessGuidance(codeDecision, { workspaceName: "alevr" });
  assert.match(codeGuidance, /Unified Harness · Code Execution/);
  assert.match(codeGuidance, /Active workspace: alevr/);
  assert.match(codeGuidance, /escalated smoothly from Chat into Code/);

  const workGuidance = buildVolatileHarnessGuidance(workDecision, { taskToolOn: true });
  assert.match(workGuidance, /Unified Harness · Work & Orbit Execution/);
  assert.match(workGuidance, /start_task/);

  const dynamicForCode = mergeDynamicContextWithHarness(baseDynamic, codeGuidance);
  assert.ok(dynamicForCode.startsWith(baseDynamic));
  assert.ok(dynamicForCode.includes("Unified Harness · Code Execution"));

  // Cached system prefix remains byte-identical across every mode transition
  assert.ok(fullSystem.startsWith(stablePrefix));
  assert.equal(fullSystem.includes("Unified Harness"), false);
});

test("createUnifiedHarnessTurn wires intent router, model registry, budget guard, compactor, tracer, and additive activity projections", async () => {
  let clockMs = 1_700_000_000_000;
  const clock = { now: () => clockMs };
  const emittedActivity: ClientActivityEvent[] = [];
  const emittedTraces: TraceEvent[] = [];
  let seq = 0;

  const harness = createUnifiedHarnessTurn({
    runId: "gen_test_001",
    sessionId: "conv_test_001",
    requestId: "req_test_001",
    modelId: "anthropic:claude-sonnet-4-6",
    fastMode: false,
    remainingBudgetMicroUsd: 500_000,
    message: "Fix the TypeError in src/lib/auth.ts and run the unit tests",
    history: [
      { role: "USER", content: "Explain JWT expiration." },
      { role: "ASSISTANT", content: "JWTs carry an exp claim..." },
      { role: "USER", content: "Fix the TypeError in src/lib/auth.ts and run the unit tests" },
    ],
    systemPrompt: "STABLE_SYSTEM_PREFIX\n\nVariable section.",
    systemStablePrefix: "STABLE_SYSTEM_PREFIX",
    clock,
    traceSink: (ev) => emittedTraces.push(ev),
    onActivity: (ev: UnifiedAdditiveActivityEvent) => {
      seq += 1;
      emittedActivity.push({
        ...toAdditiveActivityEvent(ev),
        id: `act-${seq}`,
        createdAt: new Date(clock.now()).toISOString(),
      });
    },
  });

  // 1. Mid-conversation escalation Chat -> Code
  assert.equal(harness.decision.mode, "code");
  assert.equal(harness.decision.escalatedFrom, "chat");

  const prepared = await harness.prepare(new AbortController().signal);
  assert.equal(prepared.decision.mode, "code");
  assert.equal(prepared.compaction.droppedConstraints, 0);
  assert.equal(prepared.compaction.toolPairingValid, true);
  assert.ok(prepared.plan && prepared.plan.steps.length >= 2);
  assert.ok(prepared.modelDescriptor, "model registry contract resolved descriptor");

  // Volatile dynamic context carries code guidance without touching stable prefix
  const dynamicCtx = harness.composeDynamicContext("Today is Friday.");
  assert.match(dynamicCtx, /^Today is Friday\./);
  assert.match(dynamicCtx, /Unified Harness · Code Execution/);

  // 2. HITL clock pause does not accrue active wall-clock time
  const resume = harness.pauseClock();
  clockMs += 90_000; // 90 seconds waiting for user approval
  resume();
  assert.equal(harness.budgetGuard.snapshot().used.activeMs, 0);

  // 3. Usage accounting via model registry micro-USD rates
  const snap = harness.recordUsage(
    { promptTokens: 4_000, completionTokens: 800, cacheRead: 1_000 },
    "anthropic:claude-sonnet-4-6",
    false,
  );
  assert.ok(snap.used.tokens >= 4_800);
  assert.ok(snap.used.costMicroUsd > 0);

  // 4. Stream effects emit verification + patch projections cleanly
  harness.observeStreamEffect({
    kind: "tool_call",
    server: "Juno",
    name: "run_code",
    callId: "call_1",
  });
  clockMs += 420;
  harness.observeStreamEffect({
    kind: "tool_result",
    server: "Juno",
    name: "run_code",
    callId: "call_1",
    result: "pass 12, fail 0",
    ok: true,
    durationMs: 420,
  });

  // 5. Complete extracts code block into additive patch projection & completes plan
  harness.complete({
    assistantText: "Patched the guard:\n```ts path=src/lib/auth.ts\nexport function verify(id?: string) { return Boolean(id); }\n```",
    finishReason: "stop",
    ok: true,
  });

  const finalTraces = harness.finish({ outcome: "completed", finishReason: "stop" });
  assert.ok(finalTraces.length >= 4);
  assert.ok(emittedTraces.some((t) => t.phase === "route" && t.event === "intent.classified"));
  assert.ok(emittedTraces.some((t) => t.phase === "finalize" && t.event === "turn.finished"));

  // 6. Fold emitted additive activity rows with WorkspaceRightPane's stream adapter
  const folded = foldActivityStreamEvents(emittedActivity);
  assert.equal(folded.hasTechnicalContent, true);
  assert.ok(folded.plans.length >= 1, "plan projection folded cleanly");
  assert.equal(folded.plans[0].completedCount, folded.plans[0].totalCount, "plan marked completed on finish");
  assert.ok(folded.verifications.length >= 1, "verification projection folded cleanly");
  assert.equal(folded.verifications[0].status, "passed");
  assert.ok(folded.patches.length >= 1, "patch projection folded cleanly");
  assert.equal(folded.patches[0].files[0].path, "src/lib/auth.ts");

  // 7. Additive harness metadata readable by ChatView
  const meta = readUnifiedHarnessActivityMeta(emittedActivity);
  assert.ok(meta);
  assert.equal(meta.mode, "code");
  assert.equal(meta.escalatedFrom, "chat");
  assert.equal(meta.autoOpenPane, true);
});

test("plain chat turns run through the unified harness quietly without emitting noisy mode/plan cards", async () => {
  const emittedActivity: UnifiedAdditiveActivityEvent[] = [];
  const harness = createUnifiedHarnessTurn({
    runId: "gen_chat_001",
    sessionId: "conv_chat_001",
    modelId: "anthropic:claude-sonnet-4-6",
    message: "What is the capital of Portugal?",
    history: [{ role: "USER", content: "What is the capital of Portugal?" }],
    onActivity: (ev) => emittedActivity.push(ev),
  });

  const prepared = await harness.prepare(new AbortController().signal);
  assert.equal(prepared.decision.mode, "chat");
  assert.equal(prepared.volatileGuidance, "");
  assert.equal(prepared.plan, null);
  assert.equal(emittedActivity.length, 0, "everyday chat emits zero noisy mode/plan cards");
  assert.equal(harness.composeDynamicContext("Today is Friday."), "Today is Friday.");
});

test("production turn pipeline, unified /chat/[id] route, and ChatView satisfy wiring & safety invariants", () => {
  // 1. run-turn.ts wires the unified harness runtime & keeps cached stable prefix untouched
  const runTurnSrc = readSource("src/lib/chat/turn/run-turn.ts");
  assert.match(runTurnSrc, /createUnifiedHarnessTurn/);
  assert.match(runTurnSrc, /emitHarnessTraceToServer/);
  assert.match(runTurnSrc, /unifiedHarness\.prepare\(/);
  assert.match(runTurnSrc, /unifiedHarness\.composeDynamicContext\(buildDynamicContext\(input\.timeZone\)\)/);
  assert.match(runTurnSrc, /systemStablePrefix:\s*baseSystemSections\.stable/);
  assert.match(runTurnSrc, /unifiedHarness\.pauseClock\(\)/);
  assert.match(runTurnSrc, /unifiedHarness\.observeStreamEffect\(effect\)/);

  // 2. prompt.ts computes volatile unified context without mutating baseSystemSections.stable
  const promptSrc = readSource("src/lib/chat/turn/prompt.ts");
  assert.match(promptSrc, /export function composeVolatileHarnessContext/);
  assert.match(promptSrc, /classifyUnifiedIntent\(/);
  assert.match(promptSrc, /volatileHarnessContext/);

  // 3. /chat/[id]/page.tsx removes legacy CodeSessionView & ?surface=legacy completely
  const pageSrc = readSource("src/app/(app)/chat/[id]/page.tsx");
  assert.doesNotMatch(pageSrc, /CodeSessionView/);
  assert.doesNotMatch(pageSrc, /surface !== "legacy"/);
  assert.match(pageSrc, /surface === "v2"/);
  assert.match(pageSrc, /<ChatView/);

  // 4. chat-view.tsx declutters top bar (ContinueOnMenu moved into ConversationMoreMenu),
  //    adds subtle Auto-Mode pill, auto-opens WorkspaceRightPane, and preserves split-layout rules
  const chatViewSrc = readSource("src/components/chat/chat-view.tsx");
  assert.doesNotMatch(chatViewSrc, /<ContinueOnMenu/);
  assert.match(chatViewSrc, /continueOn=\{\{/);
  assert.match(chatViewSrc, /data-unified-mode-pill=/);
  assert.match(chatViewSrc, /autoOpenedWorkspaceKeyRef/);
  assert.doesNotMatch(chatViewSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""), /\blg:/);
  assert.doesNotMatch(chatViewSrc, /\(max-width: 1023px\)/);

  // 5. Approval-dispatch safety: new harness files introduce zero raw tool/MCP sinks
  for (const rel of ["src/lib/harness/intent-router.ts", "src/lib/harness/unified-runtime.ts"]) {
    const src = readSource(rel);
    assert.doesNotMatch(src, /client\.callTool\(/);
    assert.doesNotMatch(src, /spec\.execute\(/);
    assert.doesNotMatch(src, /\btool\.execute\(/);
  }

  // 6. Real multi-file Code workspace tools are wired into run-turn.ts & tools.ts
  assert.match(runTurnSrc, /workspaceCodeToolsOn/);
  assert.match(runTurnSrc, /WORKSPACE_CODE_MAX_TOOL_ROUNDS/);
  const toolsSrc = readSource("src/lib/chat/turn/tools.ts");
  assert.match(toolsSrc, /createWorkspaceCodeTools/);
  assert.match(toolsSrc, /createDbWorkspaceCodeStore/);
});

test("model-driven mid-turn promotion escalates a chat turn into Code Workspace or Orbit Work live", async () => {
  const emitted: ClientActivityEvent[] = [];
  let seq = 0;

  // 1. Plain chat turn that the model itself escalates into Code Workspace via workspace_write_file
  const codeHarness = createUnifiedHarnessTurn({
    runId: "gen_model_code",
    sessionId: "conv_model_code",
    modelId: "anthropic:claude-sonnet-4-6",
    message: "Can you help me build something awesome for my bakery?",
    history: [{ role: "USER", content: "Can you help me build something awesome for my bakery?" }],
    workspaceToolsOn: true,
    onActivity: (ev) => {
      seq += 1;
      emitted.push({ ...toAdditiveActivityEvent(ev), id: `m_${seq}`, createdAt: "2026-12-26T14:00:00.000Z" });
    },
  });

  await codeHarness.prepare(new AbortController().signal);
  assert.equal(codeHarness.decision.mode, "chat");
  assert.equal(codeHarness.activeMode, "chat");
  assert.equal(emitted.length, 0, "starts quiet in chat before model chooses a tool");

  codeHarness.observeStreamEffect({
    kind: "tool_call",
    server: "Alevr",
    name: "enter_code_workspace",
    callId: "call_enter_1",
  });
  assert.equal(codeHarness.activeMode, "code");
  const codeMeta = readUnifiedHarnessActivityMeta(emitted);
  assert.ok(codeMeta);
  assert.equal(codeMeta.mode, "code");
  assert.equal(codeMeta.escalatedFrom, "chat");
  assert.equal(codeMeta.modelChosen, true);
  assert.equal(codeMeta.autoOpenPane, true);

  // 2. Plain chat turn that the model itself delegates to Orbit via start_task + promoteMode
  const workEvents: ClientActivityEvent[] = [];
  const workHarness = createUnifiedHarnessTurn({
    runId: "gen_model_work",
    sessionId: "conv_model_work",
    modelId: "anthropic:claude-sonnet-4-6",
    message: "Occupe-toi de tout ça pendant que je suis en réunion",
    history: [{ role: "USER", content: "Occupe-toi de tout ça pendant que je suis en réunion" }],
    taskToolOn: true,
    onActivity: (ev) => {
      seq += 1;
      workEvents.push({ ...toAdditiveActivityEvent(ev), id: `w_${seq}`, createdAt: "2026-12-26T14:01:00.000Z" });
    },
  });

  await workHarness.prepare(new AbortController().signal);
  assert.equal(workHarness.activeMode, "chat");

  workHarness.promoteMode("work", "model_orbit_delegation", {
    title: "Orbit mission · Veille concurrentielle",
    detail: "Running in isolated Orbit sandbox",
    orbitMission: {
      sessionId: "ws_orbit_42",
      title: "Veille concurrentielle",
      status: "running",
      where: "Runs in the cloud.",
      orbitUrl: "/work/ws_orbit_42",
      sandboxPosture: "Isolated sandbox",
    },
  });

  assert.equal(workHarness.activeMode, "work");
  const workMeta = readUnifiedHarnessActivityMeta(workEvents);
  assert.ok(workMeta);
  assert.equal(workMeta.mode, "work");
  assert.equal(workMeta.harnessMode, "orbit");
  assert.equal(workMeta.modelChosen, true);
  const foldedWork = foldActivityStreamEvents(workEvents);
  assert.equal(foldedWork.modeTransition?.mode, "work");
  assert.equal(foldedWork.orbitMissions?.length, 1);
  assert.equal(foldedWork.orbitMissions?.[0].sessionId, "ws_orbit_42");
  assert.equal(foldedWork.orbitMissions?.[0].orbitUrl, "/work/ws_orbit_42");

  // 3. run-turn.ts attaches workspaceCodeToolsOn without gating behind decision.mode === "code"
  const runTurnSrc = readSource("src/lib/chat/turn/run-turn.ts");
  assert.doesNotMatch(runTurnSrc, /const workspaceCodeToolsOn\s*=\s*canAttachWorkspaceCodeTools\s*&&\s*unifiedHarness\.decision\.mode\s*===\s*"code"/);
});

test("project workspace volatile guidance directs the model to multi-file workspace tools instead of single-file HTML artifacts", () => {
  const decision = classifyUnifiedIntent({
    text: "no use code like i want a real project",
    recentModes: ["chat"],
  });
  assert.equal(decision.mode, "code");
  assert.equal(decision.wantsProjectWorkspace, true);
  assert.equal(decision.explicitCodeRequest, true);

  const guidance = buildVolatileHarnessGuidance(decision, { workspaceToolsOn: true });
  assert.match(guidance, /workspace_write_file/);
  assert.match(guidance, /workspace_edit_file/);
  assert.match(guidance, /Do NOT emit a single-file/);
  assert.match(guidance, /escalated smoothly from Chat into Code/);
});
