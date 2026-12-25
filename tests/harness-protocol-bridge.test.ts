import test from "node:test";
import assert from "node:assert/strict";
import { foldAgentEvents } from "@/lib/agent-protocol/fold";
import {
  HarnessProtocolProjector,
  projectHarnessActivityEvent,
  type HarnessEvent,
} from "@/lib/harness";

test("HarnessProtocolProjector emits valid canonical v1.1 AgentEvents folded cleanly by foldAgentEvents", () => {
  const projector = new HarnessProtocolProjector({
    sessionId: "sess-bridge",
    runId: "run-bridge",
    target: "cloud",
    workspaceName: "alevr",
  });
  const ts = "2026-12-25T16:00:00.000Z";

  const stream: HarnessEvent[] = [
    { type: "run.started", runId: "run-bridge", sessionId: "sess-bridge", mode: "code", modelId: "anthropic:claude-sonnet-4-6", ts },
    { type: "model.turn_started", turnId: "t1", iteration: 1, origin: "user", ts },
    {
      type: "plan.updated",
      plan: {
        planId: "p1",
        objective: "Add dark mode toggle",
        steps: [
          { id: "s1", title: "Inspect theme provider", status: "completed" },
          { id: "s2", title: "Run tests", status: "in_progress" },
        ],
        route: {
          modelId: "anthropic:claude-sonnet-4-6",
          provider: "anthropic",
          effort: "medium",
          expectedCostMicroUsd: 25_000,
          reasons: ["coding"],
          alternates: [],
        },
      },
      ts,
    },
    { type: "tool.queued", callId: "tc1", toolName: "edit_file", title: "Edit theme.tsx", risk: "write", ts },
    {
      type: "file.changed",
      callId: "tc1",
      file: { path: "src/theme.tsx", change: "modified", linesAdded: 12, linesRemoved: 3, patch: "@@ -1,3 +1,12 @@", checkpointId: "chk-1" },
      ts,
    },
    {
      type: "tool.finished",
      outcome: { callId: "tc1", name: "edit_file", status: "succeeded", text: "ok", body: "ok", isError: false, attempts: 1, durationMs: 25 },
      ts,
    },
    {
      type: "verify.result",
      runId: "run-bridge",
      result: { checkId: "unit", kind: "test", command: "npm test", passed: true, exitCode: 0, durationMs: 420, revision: 1, redactedExcerpt: "passed: 8 failed: 0", testsRun: 8, failures: 0 },
      ts,
    },
    { type: "model.text_delta", itemId: "txt1", text: "Done and verified.", ts },
    {
      type: "run.outcome",
      endReason: "done_checked",
      summary: "Verified: 1/1 checks passed.",
      checks: [{ checkId: "unit", kind: "test", command: "npm test", passed: true, exitCode: 0, durationMs: 420, revision: 1, redactedExcerpt: "" }],
      filesChanged: 1,
      durationMs: 900,
      usage: {
        tokens: 1_500,
        inputTokens: 1_000,
        outputTokens: 500,
        cacheReadTokens: 200,
        cacheWriteTokens: 0,
        reasoningTokens: 0,
        costMicroUsd: 10_500,
        activeMs: 900,
        iterations: 1,
        toolCalls: 1,
      },
      ts,
    },
  ];

  const protocolEvents = stream.flatMap((e) => projector.project(e));
  assert.ok(protocolEvents.every((e) => e.v === "1.1" && e.sessionId === "sess-bridge"));

  const view = foldAgentEvents(protocolEvents);
  assert.equal(view.workspaceName, "alevr");
  assert.equal(view.plan?.steps.length, 2);
  assert.equal(view.turns.length, 1);
  assert.equal(view.turns[0].status, "completed");
  assert.ok(view.items.some((i) => i.kind === "file_change" && i.path === "src/theme.tsx" && i.checkpointId === "chk-1"));
  assert.ok(view.items.some((i) => i.kind === "test_run" && i.passed === true && i.testsRun === 8));
  assert.equal(view.usage.outputTokens, 500);
  assert.equal(view.usage.costMicroUsd, 10_500);

  // Also verify additive workspace-lead (#12) projections
  const activities = stream.map((e) => projectHarnessActivityEvent(e, "sess-bridge")).filter((x) => x !== null);
  const planAct = activities.find((a) => a.plan);
  const patchAct = activities.find((a) => a.patch);
  const verAct = activities.find((a) => a.verification);

  assert.equal(planAct?.plan?.planId, "p1");
  assert.equal(planAct?.plan?.steps.length, 2);
  assert.equal(patchAct?.patch?.files[0].path, "src/theme.tsx");
  assert.equal(patchAct?.patch?.files[0].additions, 12);
  assert.equal(patchAct?.patch?.files[0].checkpointId, "chk-1");
  assert.equal(verAct?.verification?.kind, "test");
  assert.equal(verAct?.verification?.status, "passed");
  assert.equal(verAct?.verification?.passed, 8);
});
