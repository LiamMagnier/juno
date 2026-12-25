import test from "node:test";
import assert from "node:assert/strict";
import {
  createBudgetGuard,
  createMemoryIdempotencyStore,
  createPolicyHitlGate,
  createToolExecutor,
  type HarnessToolHandler,
} from "@/lib/harness";

function fakeClock(start = 10_000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

test("strict schema validation rejects invalid JSON, missing required fields, and unknown keys without running", async () => {
  let ran = 0;
  const tool: HarnessToolHandler = {
    name: "calc",
    title: "Calculator",
    risk: "read",
    origin: "alevr",
    idempotent: true,
    parallelSafe: true,
    timeoutMs: 2_000,
    input: {
      type: "object",
      properties: { x: { type: "number", description: "number" } },
      required: ["x"],
    },
    async run(args) {
      ran += 1;
      assert.equal(typeof args.x, "number");
      return { status: "succeeded", text: String(args.x), body: String(args.x), isError: false };
    },
  };

  const exec = createToolExecutor({ tools: [tool] });
  const budget = createBudgetGuard();
  const signal = new AbortController().signal;

  const results = await exec.executeBatch(
    [
      { callId: "1", name: "calc", argsText: "{bad json", round: 1, index: 0 },
      { callId: "2", name: "calc", argsText: JSON.stringify({ unknown: 1 }), round: 1, index: 1 },
      { callId: "3", name: "calc", argsText: JSON.stringify({}), round: 1, index: 2 },
      { callId: "4", name: "missing_tool", argsText: "{}", round: 1, index: 3 },
      { callId: "5", name: "calc", argsText: JSON.stringify({ x: "42" }), round: 1, index: 4 },
    ],
    { runId: "r1", sessionId: "s1", signal, budget },
  );

  assert.equal(ran, 1);
  assert.equal(results[0].errorCode, "invalid_args");
  assert.equal(results[1].errorCode, "invalid_args");
  assert.equal(results[2].errorCode, "invalid_args");
  assert.equal(results[3].errorCode, "unknown_tool");
  assert.equal(results[4].status, "succeeded");
  assert.equal(results[4].text, "42");
});

test("transient failures retry idempotent reads with backoff, but NEVER retry non-idempotent writes", async () => {
  const clock = fakeClock();
  let readCalls = 0;
  let writeCalls = 0;

  const readTool: HarnessToolHandler = {
    name: "lookup",
    title: "Lookup",
    risk: "read",
    origin: "alevr",
    idempotent: true,
    parallelSafe: true,
    timeoutMs: 2_000,
    retryPolicy: { maxAttempts: 3, baseDelayMs: 50, maxDelayMs: 200 },
    input: { type: "object", properties: { q: { type: "string", description: "q" } }, required: ["q"] },
    async run() {
      readCalls += 1;
      if (readCalls < 3) {
        return { status: "failed", text: "rate limited", body: "rate limited", isError: true, errorCode: "rate_limited" };
      }
      return { status: "succeeded", text: "ok", body: "ok", isError: false };
    },
  };

  const writeTool: HarnessToolHandler = {
    name: "send_webhook",
    title: "Send webhook",
    risk: "external",
    origin: "alevr",
    idempotent: false,
    parallelSafe: false,
    timeoutMs: 2_000,
    // Even if misconfigured with maxAttempts: 4, non-idempotent write MUST clamp to 1!
    retryPolicy: { maxAttempts: 4, baseDelayMs: 10, maxDelayMs: 50 },
    input: { type: "object", properties: { body: { type: "string", description: "body" } }, required: ["body"] },
    async run() {
      writeCalls += 1;
      return { status: "failed", text: "503", body: "503", isError: true, errorCode: "unavailable" };
    },
  };

  const exec = createToolExecutor({
    tools: [readTool, writeTool],
    hitl: createPolicyHitlGate({
      policy: "ask_for_any_change",
      promptHuman: async (req) => ({ decision: "allow_once", receiptDigest: req.receiptDigest }),
    }),
    clock,
    random: () => 0.5,
    sleep: async (ms) => {
      clock.advance(ms);
      return true;
    },
  });

  const out = await exec.executeBatch(
    [
      { callId: "r-1", name: "lookup", argsText: JSON.stringify({ q: "a" }), round: 1, index: 0 },
      { callId: "w-1", name: "send_webhook", argsText: JSON.stringify({ body: "hi" }), round: 1, index: 1 },
    ],
    { runId: "run", sessionId: "sess", signal: new AbortController().signal, budget: createBudgetGuard({ clock }) },
  );

  assert.equal(readCalls, 3);
  assert.equal(out[0].status, "succeeded");
  assert.equal(out[0].attempts, 3);
  assert.equal(writeCalls, 1);
  assert.equal(out[1].isError, true);
  assert.equal(out[1].attempts, 1);
});

test("post-authorization timer excludes HITL approval wait and write invalidates read dedupe cache", async () => {
  const clock = fakeClock();
  let listCount = 0;
  let state = "v1";

  const listTool: HarnessToolHandler = {
    name: "list_items",
    title: "List items",
    risk: "read",
    origin: "alevr",
    idempotent: true,
    parallelSafe: true,
    timeoutMs: 100,
    input: { type: "object", properties: {} },
    async run() {
      listCount += 1;
      return { status: "succeeded", text: state, body: state, isError: false };
    },
  };

  const mutateTool: HarnessToolHandler = {
    name: "mutate_item",
    title: "Mutate item",
    risk: "write",
    origin: "alevr",
    idempotent: false,
    parallelSafe: false,
    timeoutMs: 100,
    input: { type: "object", properties: { next: { type: "string", description: "next" } }, required: ["next"] },
    async run(args) {
      state = String(args.next);
      return { status: "succeeded", text: `set ${state}`, body: `set ${state}`, isError: false };
    },
  };

  const store = createMemoryIdempotencyStore({ clock });
  const budget = createBudgetGuard({ limits: { maxWallClockMs: 500 }, clock });
  const hitl = createPolicyHitlGate({
    policy: "ask_for_any_change",
    promptHuman: async (req) => {
      // Simulate 10 seconds of human review time — must not trip 100ms tool timeout OR 500ms wall-clock budget!
      clock.advance(10_000);
      return { decision: "allow_once", receiptDigest: req.receiptDigest };
    },
  });

  const exec = createToolExecutor({ tools: [listTool, mutateTool], idempotency: store, hitl, clock });
  const signal = new AbortController().signal;

  const r1 = await exec.executeBatch(
    [
      { callId: "l1", name: "list_items", argsText: "{}", round: 1, index: 0 },
      { callId: "l2", name: "list_items", argsText: "{}", round: 1, index: 1 },
    ],
    { runId: "r", sessionId: "s", signal, budget },
  );
  assert.equal(listCount, 1, "identical read in same batch hits cache");
  assert.equal(r1[1].cached, true);

  const r2 = await exec.executeBatch(
    [
      { callId: "m1", name: "mutate_item", argsText: JSON.stringify({ next: "v2" }), round: 2, index: 0 },
      { callId: "l3", name: "list_items", argsText: "{}", round: 2, index: 1 },
    ],
    { runId: "r", sessionId: "s", signal, budget },
  );
  assert.equal(r2[0].status, "succeeded");
  assert.equal(r2[1].text, "v2");
  assert.equal(listCount, 2, "write invalidated read cache so list_items re-ran");
  assert.equal(budget.exhausted, false, "10s HITL wait paused active budget clock");
});
