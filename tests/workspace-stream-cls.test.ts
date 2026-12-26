import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  foldActivityStreamEvents,
  foldTurnItemsToStreamViews,
  type ExtendedActivityEvent,
  type OrbitPaneAdapter,
} from "../src/lib/workspace/stream-events";
import { StreamingTechnicalTray } from "../src/components/workspace/plan-stream-card";
import { WorkspaceTerminalPane } from "../src/components/workspace/workspace-terminal-pane";
import type { TurnItem } from "../src/lib/code-v2/contracts";

// Classic JSX support for tsx test runner (mirrors tests/right-column-shell.test.ts).
const scope = globalThis as { React?: typeof React };
scope.React ??= React;

test("foldActivityStreamEvents folds additive harness plan, patch, verification, and tool_run events", () => {
  const events: ExtendedActivityEvent[] = [
    {
      id: "e1",
      kind: "context",
      title: "Refactor auth",
      createdAt: "2026-12-25T10:00:00.000Z",
      plan: {
        planId: "plan-1",
        title: "Refactor auth",
        awaitingApproval: true,
        steps: [
          { id: "s1", text: "Audit token validator", status: "completed" },
          { id: "s2", text: "Update refresh handler", status: "in_progress" },
          { id: "s3", text: "Run unit tests", status: "pending" },
        ],
      },
    },
    {
      id: "e2",
      kind: "write",
      title: "Patched files",
      createdAt: "2026-12-25T10:01:00.000Z",
      patch: {
        callId: "call-1",
        files: [
          { path: "src/auth.ts", change: "modify", diff: "@@ -1 +1 @@\n-old\n+new", additions: 1, deletions: 1 },
        ],
      },
    },
    {
      id: "e3",
      kind: "tool",
      title: "Unit tests",
      createdAt: "2026-12-25T10:02:00.000Z",
      verification: {
        runId: "ver-1",
        kind: "test",
        status: "passed",
        summary: "npx tsx --test tests/auth.test.ts",
        passed: 14,
        failed: 0,
        durationMs: 820,
        output: "✔ all 14 auth tests passed",
      },
    },
  ];

  const folded = foldActivityStreamEvents(events);
  assert.equal(folded.hasTechnicalContent, true);
  assert.equal(folded.plans.length, 1);
  assert.equal(folded.plans[0].completedCount, 1);
  assert.equal(folded.plans[0].totalCount, 3);
  assert.equal(folded.plans[0].awaitingApproval, true);
  assert.equal(folded.patches.length, 1);
  assert.equal(folded.patches[0].totalAdditions, 1);
  assert.equal(folded.verifications.length, 1);
  assert.equal(folded.verifications[0].passed, 14);
});

test("foldTurnItemsToStreamViews folds Code v2 TurnItems into the same normalized technical models", () => {
  const items: TurnItem[] = [
    {
      id: "p1",
      kind: "plan",
      createdAt: "2026-12-25T10:00:00.000Z",
      text: "Fix checkout rounding",
      steps: [
        { text: "Update cent math", status: "completed" },
        { text: "Verify totals", status: "in_progress" },
      ],
    },
    {
      id: "fc1",
      kind: "file_change",
      callId: "c1",
      createdAt: "2026-12-25T10:00:10.000Z",
      status: "completed",
      changes: [{ path: "src/cart.ts", change: "modify", additions: 4, deletions: 2 }],
    },
    {
      id: "cmd1",
      kind: "command_execution",
      callId: "c2",
      createdAt: "2026-12-25T10:00:20.000Z",
      command: "npm test",
      status: "completed",
      exitCode: 0,
      durationMs: 1240,
      output: "ok 12 tests",
    },
  ];

  const folded = foldTurnItemsToStreamViews(items);
  assert.equal(folded.plans.length, 1);
  assert.equal(folded.patches.length, 1);
  assert.equal(folded.verifications.length, 1);
  assert.equal(folded.verifications[0].status, "passed");
  assert.equal(folded.verifications[0].kind, "test");
});

test("PlanStreamCard, TestOutputCard, and StreamingTechnicalTray render zero-CLS tabular markup", () => {
  const html = renderToStaticMarkup(
    React.createElement(StreamingTechnicalTray, {
      state: {
        hasTechnicalContent: true,
        plans: [
          {
            planId: "p1",
            title: "Ship Phase 2",
            awaitingApproval: true,
            completedCount: 1,
            totalCount: 2,
            steps: [
              { id: "1", text: "Build patch session reducer", status: "completed" },
              { id: "2", text: "Verify split layout", status: "in_progress" },
            ],
          },
        ],
        patches: [
          {
            callId: "c1",
            files: [{ path: "src/lib/workspace/patch-session.ts", change: "add", diff: "", additions: 120, deletions: 0 }],
            totalAdditions: 120,
            totalDeletions: 0,
          },
        ],
        verifications: [
          {
            runId: "v1",
            kind: "test",
            status: "failed",
            summary: "tests/workspace.test.ts",
            passed: 9,
            failed: 1,
            durationMs: 410,
            output: "AssertionError: expected 1 to equal 2",
          },
        ],
      },
      onApprovePlan: () => {},
      onDeclinePlan: () => {},
      onOpenDiff: () => {},
      onOpenTerminal: () => {},
    })
  );

  assert.match(html, /data-ws-plan-card/);
  assert.match(html, /1\/2/);
  assert.match(html, /Approve plan/);
  assert.match(html, /data-ws-patch-summary/);
  assert.match(html, /\+120/);
  assert.match(html, /data-ws-test-card="" data-status="failed"/);
  assert.match(html, /ws-log-scroller/);
  assert.match(html, /tabular-nums/);
  assert.match(html, /AssertionError: expected 1 to equal 2/);
});

test("WorkspaceTerminalPane renders OrbitPaneAdapter telemetry, egress badge, controls, and fixed-height log stream", () => {
  const orbit: OrbitPaneAdapter = {
    sandboxId: "sbx_99112233",
    label: "Orbit Sandbox",
    status: "running",
    telemetry: {
      cpuPct: 24,
      memoryMb: 512,
      memoryLimitMb: 2048,
      ttlRemainingSec: 900,
      egressCutOff: true,
    },
    initialLogs: [
      { id: "l1", stream: "stdout", text: "Running isolated verification suite...", ts: "2026-12-25T10:00:00.000Z" },
      { id: "l2", stream: "stderr", text: "warn: sandbox egress blocked", ts: "2026-12-25T10:00:01.000Z" },
    ],
    subscribeLogs: () => () => {},
    controls: {
      pause: async () => {},
      resume: async () => {},
      snapshot: async () => "snap_1",
      destroy: async () => {},
    },
  };

  const html = renderToStaticMarkup(React.createElement(WorkspaceTerminalPane, { orbit }));
  assert.match(html, /data-ws-orbit-header/);
  assert.match(html, /Orbit Sandbox · running/);
  assert.match(html, /CPU 24%/);
  assert.match(html, /RAM 512\/2048MB/);
  assert.match(html, /TTL 900s/);
  assert.match(html, /Egress locked/);
  assert.match(html, /Pause/);
  assert.match(html, /Snapshot/);
  assert.match(html, /aria-label="Kill sandbox"/);
  assert.match(html, /ws-orbit-terminal-body/);
  assert.match(html, /Running isolated verification suite\.\.\./);
});

test("StreamingTechnicalTray renders inline HarnessModeTransitionBar and OrbitInlineMissionCard cleanly", () => {
  const codeEvents: ExtendedActivityEvent[] = [
    {
      id: "h1",
      kind: "context",
      title: "Code Workspace · Dashboard",
      detail: "Model switched to multi-file Code Workspace",
      createdAt: "2026-12-26T14:00:00.000Z",
      harness: {
        mode: "code",
        harnessMode: "code",
        modelChosen: true,
        escalatedFrom: "chat",
        suggestedPaneTab: "files",
        autoOpenPane: true,
      },
    },
  ];
  const foldedCode = foldActivityStreamEvents(codeEvents);
  assert.equal(foldedCode.hasTechnicalContent, true);
  assert.equal(foldedCode.modeTransition?.mode, "code");
  assert.equal(foldedCode.modeTransition?.modelChosen, true);

  const codeHtml = renderToStaticMarkup(React.createElement(StreamingTechnicalTray, { state: foldedCode }));
  assert.match(codeHtml, /data-ws-mode-transition="code"/);
  assert.match(codeHtml, /data-model-chosen="true"/);
  assert.match(codeHtml, /Open workspace/);

  const orbitEvents: ExtendedActivityEvent[] = [
    {
      id: "o1",
      kind: "context",
      title: "Orbit mission · Market Research",
      detail: "Running in isolated Orbit sandbox",
      createdAt: "2026-12-26T14:01:00.000Z",
      harness: {
        mode: "work",
        harnessMode: "orbit",
        modelChosen: true,
        escalatedFrom: "chat",
      },
      orbitMission: {
        sessionId: "ws_orbit_99",
        title: "Market Research",
        status: "running",
        where: "Runs in the cloud.",
        orbitUrl: "/work/ws_orbit_99",
        sandboxPosture: "Isolated sandbox",
      },
    },
  ];
  const foldedOrbit = foldActivityStreamEvents(orbitEvents);
  assert.equal(foldedOrbit.hasTechnicalContent, true);
  assert.equal(foldedOrbit.orbitMissions?.length, 1);

  const orbitHtml = renderToStaticMarkup(React.createElement(StreamingTechnicalTray, { state: foldedOrbit }));
  assert.match(orbitHtml, /Market Research/);
  assert.match(orbitHtml, /\/work\/ws_orbit_99/);
});

test("workspace-pane.css and code-v2.css enforce zero-CLS containment, overflow-anchor: none, and Phase 1 token fallbacks", () => {
  const wsCss = fs.readFileSync(
    path.join(process.cwd(), "src/components/workspace/workspace-pane.css"),
    "utf8"
  );
  assert.match(wsCss, /var\(--surface-1,\s*var\(--background\)\)/);
  assert.match(wsCss, /var\(--surface-2,\s*var\(--card\)\)/);
  assert.match(wsCss, /var\(--border-hairline/);
  assert.match(wsCss, /scrollbar-gutter:\s*stable/);
  assert.match(wsCss, /overscroll-behavior:\s*contain/);
  assert.match(wsCss, /contain-intrinsic-size:/);

  const cv2Css = fs.readFileSync(
    path.join(process.cwd(), "src/components/code/v2/code-v2.css"),
    "utf8"
  );
  assert.match(cv2Css, /\.cv2-scroll\s*\{[^}]*overflow-anchor:\s*none/);
  assert.match(cv2Css, /var\(--surface-0,\s*var\(--background\)\)/);
  assert.match(cv2Css, /var\(--border-hairline/);
});
