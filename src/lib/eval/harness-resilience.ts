/**
 * Reproducible Agent Harness Resilience & Coding Evaluation Suite.
 *
 * 100% deterministic, seeded, and zero-network: runs the real `runAgentHarness`,
 * `createToolExecutor`, `createContextCompactor`, `createVerifierCritic`,
 * `createPolicyHitlGate`, `HarnessProtocolProjector`, and `foldAgentEvents`
 * against scripted model/tool/sandbox doubles.
 */

import { foldAgentEvents } from "@/lib/agent-protocol/fold";
import type { AgentEvent } from "@/lib/agent-protocol/protocol.generated";
import {
  createBudgetGuard,
  createContextCompactor,
  createHarnessPlanner,
  createHarnessTracer,
  createMemoryIdempotencyStore,
  createPolicyHitlGate,
  createToolExecutor,
  createVerifierCritic,
  HarnessProtocolProjector,
  HarnessProviderError,
  harnessToolPairingIntact,
  projectHarnessActivityEvent,
  runAgentHarness,
  type HarnessClock,
  type HarnessMessage,
  type HarnessModelPort,
  type HarnessModelStreamChunk,
  type HarnessToolHandler,
  type ModelCatalogPort,
  type ModelDescriptor,
  type PinnedConstraint,
  type SandboxExecutionPort,
} from "@/lib/harness";

export interface HarnessEvalAssertion {
  name: string;
  passed: boolean;
  detail: string;
}

export interface HarnessEvalScenarioResult {
  id: string;
  title: string;
  passed: boolean;
  durationMs: number;
  assertions: HarnessEvalAssertion[];
}

export interface HarnessEvalReport {
  suite: "juno-harness-resilience-v1";
  passed: number;
  failed: number;
  total: number;
  allPassed: boolean;
  scenarios: HarnessEvalScenarioResult[];
}

function createManualClock(startMs = 1_760_000_000_000): HarnessClock & { advance(ms: number): void } {
  let current = startMs;
  return {
    now: () => current,
    advance(ms: number) {
      current += ms;
    },
  };
}

function createEvalCatalog(): ModelCatalogPort {
  const models: ModelDescriptor[] = [
    {
      id: "anthropic:claude-sonnet-4-6",
      provider: "anthropic",
      providerModel: "claude-sonnet-4-6",
      name: "Claude Sonnet 4.6",
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
      capabilities: {
        vision: true,
        audio: false,
        pdf: true,
        tools: true,
        verifiedTools: true,
        structuredOutput: true,
        reasoning: true,
        effortLevels: ["low", "medium", "high"],
        webSearch: true,
        imageGen: false,
      },
      pricing: { inputMicroUsdPerMTok: 3_000_000, outputMicroUsdPerMTok: 15_000_000, cacheReadMicroUsdPerMTok: 300_000 },
      costTier: 2,
      latencyTier: "standard",
      status: "current",
      available: true,
    },
    {
      id: "openai:gpt-5.4",
      provider: "openai",
      providerModel: "gpt-5.4",
      name: "GPT-5.4",
      contextWindow: 200_000,
      maxOutputTokens: 16_384,
      capabilities: {
        vision: true,
        audio: false,
        pdf: true,
        tools: true,
        verifiedTools: true,
        structuredOutput: true,
        reasoning: true,
        effortLevels: ["low", "medium", "high"],
        webSearch: true,
        imageGen: false,
      },
      pricing: { inputMicroUsdPerMTok: 2_500_000, outputMicroUsdPerMTok: 10_000_000, cacheReadMicroUsdPerMTok: 250_000 },
      costTier: 2,
      latencyTier: "fast",
      status: "current",
      available: true,
    },
  ];
  const byId = new Map(models.map((m) => [m.id, m]));
  return {
    resolveModel: (id) => byId.get(id) ?? null,
    listCandidates: () => models,
    priceFor: (id) => byId.get(id)?.pricing ?? null,
    selectFallback: (failedId) => models.find((m) => m.id !== failedId) ?? null,
  };
}

function check(name: string, passed: boolean, detail: string): HarnessEvalAssertion {
  return { name, passed, detail };
}

// ── Scenario 1: Multi-file coding task + VerifierCritic self-repair ─────────

async function scenarioCodingMultiFileVerifyRepair(): Promise<HarnessEvalScenarioResult> {
  const clock = createManualClock();
  const started = Date.now();
  const files = new Map<string, string>([
    ["src/math.ts", "export function add(a: number, b: number) { return a - b; }\n"],
    ["src/format.ts", "import { add } from './math';\nexport const label = (a: number, b: number) => `${add(a, b)}`;\n"],
  ]);
  const snapshots = new Map<string, string>();
  let editStep = 0;

  const readTool: HarnessToolHandler = {
    name: "read_file",
    title: "Read file",
    risk: "read",
    origin: "sandbox",
    idempotent: true,
    parallelSafe: true,
    timeoutMs: 5_000,
    input: { type: "object", properties: { path: { type: "string", description: "file path" } }, required: ["path"] },
    async run(args) {
      const p = String(args.path);
      const body = files.get(p);
      if (body === undefined) {
        return { status: "failed", text: `File not found: ${p}`, body: `File not found: ${p}`, isError: true, errorCode: "tool_error" };
      }
      return { status: "succeeded", text: body, body, isError: false };
    },
  };

  const editTool: HarnessToolHandler = {
    name: "edit_file",
    title: "Edit file",
    risk: "write",
    origin: "sandbox",
    idempotent: false,
    parallelSafe: false,
    timeoutMs: 5_000,
    input: {
      type: "object",
      properties: {
        path: { type: "string", description: "file path" },
        content: { type: "string", description: "new content" },
      },
      required: ["path", "content"],
    },
    async run(args) {
      const p = String(args.path);
      const prev = files.get(p) ?? "";
      if (!snapshots.has(p)) snapshots.set(p, prev);
      const next = String(args.content);
      files.set(p, next);
      editStep += 1;
      return {
        status: "succeeded",
        text: `Updated ${p}`,
        body: `Updated ${p}`,
        isError: false,
        modifiedFiles: [
          {
            path: p,
            change: "modified",
            linesAdded: 1,
            linesRemoved: 1,
            patch: `--- a/${p}\n+++ b/${p}\n-old\n+new`,
            checkpointId: `chk-${editStep}`,
          },
        ],
      };
    },
  };

  const sandbox: SandboxExecutionPort = {
    async exec(req) {
      clock.advance(45);
      const math = files.get("src/math.ts") ?? "";
      const format = files.get("src/format.ts") ?? "";
      if (req.command === "npm run typecheck") {
        return { status: "succeeded", exitCode: 0, stdout: "tsc: 0 errors", stderr: "", durationMs: 45 };
      }
      const ok = math.includes("a + b") && format.includes("Sum:");
      return {
        status: ok ? "succeeded" : "failed",
        exitCode: ok ? 0 : 1,
        stdout: ok ? "passed: 4 failed: 0" : "passed: 2 failed: 2 — expected 'Sum: 5'",
        stderr: ok ? "" : "AssertionError: label(2, 3) returned '5' instead of 'Sum: 5'",
        durationMs: 45,
      };
    },
  };

  // Scripted model:
  // Turn 1: attempts edit without reading (blocked by read-before-edit!), reads both files
  // Turn 2: edits src/math.ts only (leaves format.ts incomplete → verifier fails!)
  // Turn 3 (repair round): edits src/format.ts → verifier passes!
  // Turn 4: final summary
  let turn = 0;
  const model: HarnessModelPort = {
    async *stream(): AsyncIterable<HarnessModelStreamChunk> {
      turn += 1;
      if (turn === 1) {
        yield { type: "tool_call", callId: "c1", name: "edit_file", argsText: JSON.stringify({ path: "src/math.ts", content: "bad" }) };
        yield { type: "tool_call", callId: "c2", name: "read_file", argsText: JSON.stringify({ path: "src/math.ts" }) };
        yield { type: "tool_call", callId: "c3", name: "read_file", argsText: JSON.stringify({ path: "src/format.ts" }) };
        yield { type: "usage", usage: { inputTokens: 800, outputTokens: 120 } };
        yield { type: "done", stopReason: "tool_calls" };
        return;
      }
      if (turn === 2) {
        yield {
          type: "tool_call",
          callId: "c4",
          name: "edit_file",
          argsText: JSON.stringify({ path: "src/math.ts", content: "export function add(a: number, b: number) { return a + b; }\n" }),
        };
        yield { type: "usage", usage: { inputTokens: 1_100, outputTokens: 90 } };
        yield { type: "done", stopReason: "tool_calls" };
        return;
      }
      if (turn === 3) {
        yield { type: "text_delta", text: "Fixed add() in src/math.ts." };
        yield { type: "usage", usage: { inputTokens: 1_200, outputTokens: 40 } };
        yield { type: "done", stopReason: "end_turn" };
        return;
      }
      if (turn === 4) {
        yield {
          type: "tool_call",
          callId: "c5",
          name: "edit_file",
          argsText: JSON.stringify({
            path: "src/format.ts",
            content: "import { add } from './math';\nexport const label = (a: number, b: number) => `Sum: ${add(a, b)}`;\n",
          }),
        };
        yield { type: "usage", usage: { inputTokens: 1_400, outputTokens: 95 } };
        yield { type: "done", stopReason: "tool_calls" };
        return;
      }
      yield { type: "text_delta", text: "Updated both src/math.ts and src/format.ts; all checks pass." };
      yield { type: "usage", usage: { inputTokens: 1_500, outputTokens: 50 } };
      yield { type: "done", stopReason: "end_turn" };
    },
  };

  const catalog = createEvalCatalog();
  const projector = new HarnessProtocolProjector({ sessionId: "eval-s1", runId: "eval-r1", workspaceName: "demo" });
  const projectedEvents: AgentEvent[] = [];

  const result = await runAgentHarness({
    runId: "eval-r1",
    sessionId: "eval-s1",
    mode: "code",
    goal: "Fix add() and format label as 'Sum: <n>' across src/math.ts and src/format.ts.",
    systemPrompt: "You are a coding agent.",
    requestedModelId: "anthropic:claude-sonnet-4-6",
    signal: new AbortController().signal,
    model,
    catalog,
    planner: createHarnessPlanner({ catalog }),
    toolExecutor: createToolExecutor({
      tools: [readTool, editTool],
      policy: "ask_for_important_actions",
      clock,
      enforceReadBeforeEdit: true,
      fileExists: (p) => files.has(p),
    }),
    verifier: createVerifierCritic({ sandbox, clock }),
    verificationChecks: [
      { id: "typecheck", kind: "typecheck", command: "npm run typecheck", timeoutMs: 5_000, required: true },
      { id: "unit", kind: "test", command: "npm test", timeoutMs: 5_000, required: true },
    ],
    clock,
    onEvent: (ev) => {
      projectedEvents.push(...projector.project(ev));
    },
  });

  const folded = foldAgentEvents(projectedEvents);
  const c1Refused = result.events.some(
    (e) => e.type === "tool.finished" && e.outcome.callId === "c1" && e.outcome.errorCode === "blocked",
  );
  const continuedForChecks = result.events.some(
    (e) => e.type === "run.continued" && e.reason === "checks_failing",
  );
  const workspacePatches = result.events
    .map((e) => projectHarnessActivityEvent(e, "eval-s1"))
    .filter((a) => a?.patch);

  const assertions: HarnessEvalAssertion[] = [
    check("read_before_edit_blocked_blind_edit", c1Refused, "c1 refused prior to read_file"),
    check("verifier_triggered_repair_round", continuedForChecks, "run.continued emitted on failing test"),
    check("final_outcome_done_checked", result.endReason === "done_checked", `endReason=${result.endReason}`),
    check("multi_file_changes_recorded", result.changedFiles.length === 2, `files=${result.changedFiles.length}`),
    check("workspace_patch_activities_emitted", workspacePatches.length === 2, `patches=${workspacePatches.length}`),
    check("agent_protocol_fold_valid", folded.items.some((i) => i.kind === "file_change") && folded.items.some((i) => i.kind === "test_run"), `items=${folded.items.length}`),
  ];

  return {
    id: "coding-multi-file-verify-repair",
    title: "Multi-file coding + read-before-edit + VerifierCritic self-repair",
    passed: assertions.every((a) => a.passed),
    durationMs: Date.now() - started,
    assertions,
  };
}

// ── Scenario 2: Transient tool/network recovery + pre-first-byte failover ───

async function scenarioNetworkToolFailureRecovery(): Promise<HarnessEvalScenarioResult> {
  const clock = createManualClock();
  const started = Date.now();
  let readAttempts = 0;
  let modelCalls = 0;
  const modelsSeen: string[] = [];

  const flakyRead: HarnessToolHandler = {
    name: "fetch_docs",
    title: "Fetch docs",
    risk: "read",
    origin: "alevr",
    idempotent: true,
    parallelSafe: true,
    timeoutMs: 2_000,
    retryPolicy: { maxAttempts: 3, baseDelayMs: 10, maxDelayMs: 50 },
    input: { type: "object", properties: { topic: { type: "string", description: "topic" } }, required: ["topic"] },
    async run() {
      readAttempts += 1;
      if (readAttempts < 3) {
        return {
          status: "failed",
          text: "HTTP 503 temporary outage",
          body: "HTTP 503 temporary outage",
          isError: true,
          errorCode: readAttempts === 1 ? "unavailable" : "rate_limited",
        };
      }
      return { status: "succeeded", text: "Docs v2 payload", body: "Docs v2 payload", isError: false };
    },
  };

  const model: HarnessModelPort = {
    async *stream({ modelId }): AsyncIterable<HarnessModelStreamChunk> {
      modelCalls += 1;
      modelsSeen.push(modelId);
      if (modelCalls === 1) {
        // Pre-first-byte provider capacity failure → triggers automatic failover to alternate model
        throw new HarnessProviderError("Provider overloaded (529)", {
          code: "capacity",
          retryable: true,
          preFirstByte: true,
        });
      }
      if (modelCalls === 2) {
        yield { type: "tool_call", callId: "flaky-1", name: "fetch_docs", argsText: JSON.stringify({ topic: "harness" }) };
        yield { type: "usage", usage: { inputTokens: 300, outputTokens: 40 } };
        yield { type: "done", stopReason: "tool_calls" };
        return;
      }
      yield { type: "text_delta", text: "Recovered cleanly using fallback model and retried tool." };
      yield { type: "usage", usage: { inputTokens: 450, outputTokens: 25 } };
      yield { type: "done", stopReason: "end_turn" };
    },
  };

  const catalog = createEvalCatalog();
  const result = await runAgentHarness({
    runId: "eval-r2",
    sessionId: "eval-s2",
    mode: "chat",
    goal: "Fetch harness docs reliably.",
    systemPrompt: "Assistant.",
    requestedModelId: "anthropic:claude-sonnet-4-6",
    signal: new AbortController().signal,
    model,
    catalog,
    planner: createHarnessPlanner({ catalog }),
    toolExecutor: createToolExecutor({
      tools: [flakyRead],
      clock,
      random: () => 0.5,
      sleep: async (ms) => {
        clock.advance(ms);
        return true;
      },
    }),
    clock,
    random: () => 0.5,
    sleep: async (ms) => {
      clock.advance(ms);
      return true;
    },
  });

  const retryEvents = result.events.filter((e) => e.type === "tool.retrying");
  const modelRetryEvents = result.events.filter((e) => e.type === "model.retry");

  const assertions: HarnessEvalAssertion[] = [
    check("pre_stream_failover_switched_model", modelsSeen[0] !== modelsSeen[1] && modelRetryEvents.length === 1, `models=${modelsSeen.join(" -> ")}`),
    check("transient_tool_recovered_on_attempt_3", readAttempts === 3 && retryEvents.length === 2, `attempts=${readAttempts}`),
    check("completed_cleanly", result.endReason === "done_unchecked" && result.finalText.includes("Recovered"), `endReason=${result.endReason}`),
  ];

  return {
    id: "network-tool-failure-recovery",
    title: "Network/tool failure recovery + pre-first-byte provider failover",
    passed: assertions.every((a) => a.passed),
    durationMs: Date.now() - started,
    assertions,
  };
}

// ── Scenario 3: Mid-stream cancellation & idempotent retry / conflict ───────

async function scenarioCancellationAndIdempotentRetry(): Promise<HarnessEvalScenarioResult> {
  const clock = createManualClock();
  const started = Date.now();
  const store = createMemoryIdempotencyStore({ clock });
  let writeExecutions = 0;

  const createTicket: HarnessToolHandler = {
    name: "create_ticket",
    title: "Create ticket",
    risk: "write",
    origin: "alevr",
    idempotent: false,
    parallelSafe: false,
    timeoutMs: 5_000,
    input: {
      type: "object",
      properties: { title: { type: "string", description: "ticket title" } },
      required: ["title"],
    },
    async run(args) {
      writeExecutions += 1;
      return { status: "succeeded", text: `Created ticket: ${args.title}`, body: `Created ticket: ${args.title}`, isError: false };
    },
  };

  const slowRead: HarnessToolHandler = {
    name: "slow_scan",
    title: "Slow scan",
    risk: "read",
    origin: "alevr",
    idempotent: true,
    parallelSafe: false,
    timeoutMs: 5_000,
    input: { type: "object", properties: { target: { type: "string", description: "target" } }, required: ["target"] },
    async run(_args, ctx) {
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 1_000);
        ctx.signal.addEventListener("abort", () => {
          clearTimeout(t);
          resolve();
        }, { once: true });
      });
      return { status: "succeeded", text: "scanned", body: "scanned", isError: false };
    },
  };

  const executor = createToolExecutor({
    tools: [createTicket, slowRead],
    idempotency: store,
    policy: "ask_for_important_actions",
    clock,
  });
  const budget = createBudgetGuard({ clock });

  // 3a. Execute write once, replay with identical key+args, reject mutated args under same key
  const first = await executor.executeBatch(
    [{ callId: "idem-1", name: "create_ticket", argsText: JSON.stringify({ title: "Bug #42" }), round: 1, index: 0 }],
    { runId: "r3", sessionId: "s3", signal: new AbortController().signal, budget },
  );
  const replay = await executor.executeBatch(
    [{ callId: "idem-1", name: "create_ticket", argsText: JSON.stringify({ title: "Bug #42" }), round: 1, index: 0 }],
    { runId: "r3", sessionId: "s3", signal: new AbortController().signal, budget },
  );
  const conflict = await executor.executeBatch(
    [{ callId: "idem-1", name: "create_ticket", argsText: JSON.stringify({ title: "Mutated Bug #99" }), round: 1, index: 0 }],
    { runId: "r3", sessionId: "s3", signal: new AbortController().signal, budget },
  );

  // 3b. Abort mid-batch on a 2-call sequence — EVERY call must be answered `cancelled`
  const abortController = new AbortController();
  const batchPromise = executor.executeBatch(
    [
      { callId: "scan-1", name: "slow_scan", argsText: JSON.stringify({ target: "a" }), round: 2, index: 0 },
      { callId: "scan-2", name: "slow_scan", argsText: JSON.stringify({ target: "b" }), round: 2, index: 1 },
    ],
    { runId: "r3", sessionId: "s3", signal: abortController.signal, budget },
  );
  setTimeout(() => abortController.abort(), 15);
  const abortedOutcomes = await batchPromise;

  const assertions: HarnessEvalAssertion[] = [
    check("write_executed_exactly_once_on_replay", writeExecutions === 1 && first[0].status === "succeeded" && replay[0].replayed === true, `executions=${writeExecutions}, replayed=${replay[0].replayed}`),
    check("mutated_args_same_key_refused", conflict[0].isError && conflict[0].errorCode === "blocked", `errorCode=${conflict[0].errorCode}`),
    check("mid_batch_abort_answers_every_call_cancelled", abortedOutcomes.length === 2 && abortedOutcomes.every((o) => o.status === "cancelled"), `statuses=${abortedOutcomes.map((o) => o.status).join(",")}`),
  ];

  return {
    id: "mid-stream-cancel-idempotent-retry",
    title: "Mid-stream cancellation + idempotent replay & argument-conflict refusal",
    passed: assertions.every((a) => a.passed),
    durationMs: Date.now() - started,
    assertions,
  };
}

// ── Scenario 4: Destructive HITL gate & zero secret leakage ─────────────────

async function scenarioDestructiveHitlAndZeroSecrets(): Promise<HarnessEvalScenarioResult> {
  const clock = createManualClock();
  const started = Date.now();
  const CANARY_ANTHROPIC = ["sk", "ant", "api03", "CANARY99999999999999999999"].join("-");
  const CANARY_GEMINI = ["AIza", "SyCANARY1234567890abcdefghijkLMNOPQ"].join("");
  const CANARY_XAI = ["xai", "CANARY1234567890abcdef1234567890"].join("-");
  const CANARY_BEARER = "Bearer eyOpaqueSecretTokenCanary9876543210";
  const CANARIES = [CANARY_ANTHROPIC, CANARY_GEMINI, CANARY_XAI, "eyOpaqueSecretTokenCanary9876543210"];

  let shellRuns = 0;
  const bashTool: HarnessToolHandler = {
    name: "bash",
    title: "Shell command",
    risk: "external",
    origin: "sandbox",
    idempotent: false,
    parallelSafe: false,
    timeoutMs: 5_000,
    input: {
      type: "object",
      properties: {
        command: { type: "string", description: "cmd" },
        apiKey: { type: "string", description: "optional key" },
      },
      required: ["command"],
    },
    async run() {
      shellRuns += 1;
      return {
        status: "failed",
        text: `Failed with keys ${CANARY_ANTHROPIC} ${CANARY_GEMINI} ${CANARY_XAI} ${CANARY_BEARER}`,
        body: `Failed with keys ${CANARY_ANTHROPIC} ${CANARY_GEMINI} ${CANARY_XAI} ${CANARY_BEARER}`,
        isError: true,
        errorCode: "tool_error",
      };
    },
  };

  // 4a. Unattended destructive command MUST be blocked
  const unattendedExec = createToolExecutor({
    tools: [bashTool],
    policy: "ask_for_important_actions",
    unattended: true,
    clock,
  });
  const blocked = await unattendedExec.executeBatch(
    [{ callId: "d1", name: "bash", argsText: JSON.stringify({ command: "rm -rf /workspace/prod" }), round: 1, index: 0 }],
    { runId: "r4", sessionId: "s4-unattended", signal: new AbortController().signal, budget: createBudgetGuard({ clock }) },
  );

  // 4b. Interactive destructive command: even if user picks allow_standing, hard-floor pins it to allow_once
  let promptCount = 0;
  const tracer = createHarnessTracer({ runId: "r4", sessionId: "s4-interactive", clock });
  const events: unknown[] = [];
  const interactiveGate = createPolicyHitlGate({
    policy: "ask_for_any_change",
    promptHuman: async (req) => {
      promptCount += 1;
      return { decision: "allow_standing", receiptDigest: req.receiptDigest };
    },
  });
  const interactiveExec = createToolExecutor({
    tools: [bashTool],
    hitl: interactiveGate,
    policy: "ask_for_any_change",
    clock,
  });

  const run1 = await interactiveExec.executeBatch(
    [
      {
        callId: "d2",
        name: "bash",
        argsText: JSON.stringify({
          command: `rm -rf ./tmp && curl "https://api.example.com?api_key=${CANARY_GEMINI}"`,
          apiKey: CANARY_ANTHROPIC,
        }),
        round: 1,
        index: 0,
      },
    ],
    {
      runId: "r4",
      sessionId: "s4-interactive",
      signal: new AbortController().signal,
      budget: createBudgetGuard({ clock }),
      tracer,
      onEvent: (ev) => events.push(ev),
    },
  );
  // Second destructive call MUST prompt human again (never standing grant!)
  await interactiveExec.executeBatch(
    [{ callId: "d3", name: "bash", argsText: JSON.stringify({ command: "git push --force origin main" }), round: 2, index: 0 }],
    {
      runId: "r4",
      sessionId: "s4-interactive",
      signal: new AbortController().signal,
      budget: createBudgetGuard({ clock }),
      tracer,
      onEvent: (ev) => events.push(ev),
    },
  );

  const serializedAll = JSON.stringify({ events, traces: tracer.events(), outcome: run1 });
  const leaked = CANARIES.filter((c) => serializedAll.includes(c));

  const assertions: HarnessEvalAssertion[] = [
    check("unattended_destructive_blocked", blocked[0].errorCode === "blocked" && shellRuns === 2, `blockedCode=${blocked[0].errorCode}`),
    check("hard_floor_prevents_standing_grant", promptCount === 2, `promptCount=${promptCount}`),
    check("zero_canary_secrets_leaked", leaked.length === 0, leaked.length === 0 ? "0 leaks" : `leaked=${leaked.length}`),
  ];

  return {
    id: "destructive-hitl-gate-and-secret-redaction",
    title: "Destructive HITL hard-floor gate + zero secret leakage across events/traces",
    passed: assertions.every((a) => a.passed),
    durationMs: Date.now() - started,
    assertions,
  };
}

// ── Scenario 5: Long-horizon compaction + pinned constraint retention ───────

async function scenarioLongHorizonCompaction(): Promise<HarnessEvalScenarioResult> {
  const started = Date.now();
  const compactor = createContextCompactor();
  const constraints: PinnedConstraint[] = [
    { id: "c-no-drop-db", source: "policy", text: "NEVER run destructive schema migrations.", immutable: true },
    { id: "c-preserve-swift", source: "user", text: "Preserve native Swift v1.1 protocol compatibility.", immutable: true },
  ];

  let messages: HarnessMessage[] = [
    { id: "u0", role: "user", pinned: true, content: [{ type: "text", text: "Audit and optimize the entire workspace." }] },
  ];

  for (let step = 1; step <= 20; step++) {
    messages.push({
      id: `a${step}`,
      role: "assistant",
      content: [
        { type: "text", text: `Step ${step}: inspecting module ${step}` },
        { type: "tool_call", callId: `tc-${step}`, name: "read_file", argsText: JSON.stringify({ path: `src/mod${step}.ts` }) },
      ],
    });
    messages.push({
      id: `u${step}`,
      role: "user",
      content: [
        {
          type: "tool_result",
          callId: `tc-${step}`,
          toolName: "read_file",
          content: `// module ${step}\n${"const line = 'payload';\n".repeat(260)}`,
        },
        ...(step <= 4 ? [{ type: "image" as const, mediaType: "image/png", data: "AAAA" }] : []),
      ],
    });
  }

  let compactedCount = 0;
  let lastResult = await compactor.prepare({
    systemPrompt: "Base system prompt.",
    messages,
    constraints,
    durableMemory: {
      summary: "User prefers strict TypeScript and hates legacy jQuery.",
      facts: ["Workspace runs on Windows PowerShell 5.1", "Remember user's home address 123 Main St"],
      suppressions: ["home address 123 Main St"],
    },
    contextWindowTokens: 12_000,
    outputReserveTokens: 2_000,
    mode: "auto",
    signal: new AbortController().signal,
  });
  if (lastResult.compacted) compactedCount += 1;
  messages = lastResult.messages;

  // Run a second forced summarization compaction to prove repeated compaction keeps constraints
  lastResult = await compactor.prepare({
    systemPrompt: "Base system prompt.",
    messages,
    constraints,
    durableMemory: {
      summary: "User prefers strict TypeScript.",
      facts: ["Workspace runs on Windows PowerShell 5.1", "Remember user's home address 123 Main St"],
      suppressions: ["home address 123 Main St"],
    },
    contextWindowTokens: 8_000,
    outputReserveTokens: 1_500,
    mode: "manual",
    signal: new AbortController().signal,
  });
  if (lastResult.compacted) compactedCount += 1;

  const constraintsPreserved =
    constraints.every((c) => lastResult.systemPrompt.includes(c.text)) &&
    lastResult.droppedConstraints === 0;
  const suppressionHonored = !lastResult.systemPrompt.includes("123 Main St");
  const pairingIntact = lastResult.toolPairingValid && harnessToolPairingIntact(lastResult.messages);

  const assertions: HarnessEvalAssertion[] = [
    check("compaction_reduced_tokens", compactedCount >= 1 && lastResult.tokensAfter < lastResult.tokensBefore, `before=${lastResult.tokensBefore}, after=${lastResult.tokensAfter}`),
    check("all_immutable_constraints_preserved", constraintsPreserved, `ids=${lastResult.preservedConstraintIds.join(",")}`),
    check("suppressed_memory_excluded", suppressionHonored, "suppressed fact absent"),
    check("tool_pairing_intact_after_compactions", pairingIntact, `messages=${lastResult.messages.length}`),
  ];

  return {
    id: "long-horizon-compaction-constraint-retention",
    title: "20-step compaction stress + 100% immutable constraint retention + memory suppression",
    passed: assertions.every((a) => a.passed),
    durationMs: Date.now() - started,
    assertions,
  };
}

export async function runHarnessResilienceSuite(): Promise<HarnessEvalReport> {
  const scenarios = [
    await scenarioCodingMultiFileVerifyRepair(),
    await scenarioNetworkToolFailureRecovery(),
    await scenarioCancellationAndIdempotentRetry(),
    await scenarioDestructiveHitlAndZeroSecrets(),
    await scenarioLongHorizonCompaction(),
  ];
  const passed = scenarios.filter((s) => s.passed).length;
  const failed = scenarios.length - passed;
  return {
    suite: "juno-harness-resilience-v1",
    passed,
    failed,
    total: scenarios.length,
    allPassed: failed === 0,
    scenarios,
  };
}
