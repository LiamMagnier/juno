import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  dispatchFocusMode,
  initialWorkspacePaneState,
  resolveActiveWorkspaceTab,
  visibleWorkspaceTabs,
  workspacePaneReducer,
} from "../src/lib/workspace/workspace-pane-state";
import { SPLIT_MIN_WIDTH } from "../src/components/chat/split-layout";

test("visibleWorkspaceTabs hides irrelevant tabs and carries numeric badges only when non-zero", () => {
  const minimal = visibleWorkspaceTabs({
    hasFiles: true,
    hasDiff: true,
    hasPreview: false,
    hasTerminal: false,
    hasActivity: false,
    changedFilesCount: 0,
  });
  assert.deepEqual(
    minimal.map((t) => [t.id, t.count]),
    [
      ["files", undefined],
      ["diff", undefined],
    ]
  );

  const full = visibleWorkspaceTabs({
    hasFiles: true,
    hasDiff: true,
    hasPreview: true,
    hasTerminal: true,
    hasActivity: true,
    changedFilesCount: 3,
    terminalErrorCount: 2,
    activityCount: 5,
  });
  assert.deepEqual(
    full.map((t) => [t.id, t.count]),
    [
      ["files", undefined],
      ["diff", 3],
      ["preview", undefined],
      ["terminal", 2],
      ["activity", 5],
    ]
  );
  assert.equal(resolveActiveWorkspaceTab("preview", minimal), "files");
  assert.equal(resolveActiveWorkspaceTab("terminal", full), "terminal");
});

test("workspacePaneReducer tracks open/close, Focus-mode reason, per-conversation tabs, and fullscreen", () => {
  let state = initialWorkspacePaneState();
  assert.equal(state.open, false);
  assert.equal(state.focusModeActive, false);

  state = workspacePaneReducer(state, {
    type: "open_workspace",
    tab: "diff",
    filePath: "src/app.ts",
    conversationId: "conv_a",
  });
  assert.equal(state.open, true);
  assert.equal(state.tab, "diff");
  assert.equal(state.activeFilePath, "src/app.ts");
  assert.equal(state.focusModeActive, true);
  assert.equal(state.focusReason, "code");

  // Toggle same tab closes pane & releases focus mode
  state = workspacePaneReducer(state, { type: "toggle_tab", tab: "diff", conversationId: "conv_a" });
  assert.equal(state.open, false);
  assert.equal(state.focusModeActive, false);
  assert.equal(state.focusReason, null);

  // Open preview tab sets canvas focus reason and supports fullscreen toggle
  state = workspacePaneReducer(state, { type: "open_workspace", tab: "preview", conversationId: "conv_b" });
  assert.equal(state.focusReason, "canvas");
  state = workspacePaneReducer(state, { type: "toggle_fullscreen" });
  assert.equal(state.fullscreen, true);

  // Switching back to conv_a closes pane and restores conv_a's remembered tab ("diff")
  state = workspacePaneReducer(state, { type: "conversation_changed", conversationId: "conv_a" });
  assert.equal(state.open, false);
  assert.equal(state.fullscreen, false);
  assert.equal(state.tab, "diff");
});

test("dispatchFocusMode emits non-destructive Phase 1 juno:enter-focus / juno:exit-focus events", () => {
  const seen: Array<{ type: string; detail: unknown }> = [];
  const fakeTarget = {
    dispatchEvent(event: Event) {
      seen.push({ type: event.type, detail: (event as CustomEvent).detail });
      return true;
    },
  };

  dispatchFocusMode(true, "canvas", fakeTarget);
  dispatchFocusMode(false, "canvas", fakeTarget);
  dispatchFocusMode(true, "code", fakeTarget);
  dispatchFocusMode(true, "agent", fakeTarget);

  assert.deepEqual(seen, [
    { type: "juno:enter-focus", detail: { reason: "canvas" } },
    { type: "juno:exit-focus", detail: { reason: "canvas" } },
    { type: "juno:enter-focus", detail: { reason: "canvas" } },
    { type: "juno:enter-focus", detail: { reason: "agent" } },
  ]);
});

test("WorkspaceRightPane obeys container-query split invariant (@[50rem]/split:, zero lg: viewport classes)", () => {
  const src = fs.readFileSync(
    path.join(process.cwd(), "src/components/workspace/workspace-right-pane.tsx"),
    "utf8"
  );
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const expectedRem = `${SPLIT_MIN_WIDTH / 16}rem`;
  const steps = [...new Set([...src.matchAll(/@\[([\d.]+rem)\]\/split:/g)].map((m) => m[1]))];
  assert.deepEqual(steps, [expectedRem], "WorkspaceRightPane must use the exact shared split step");
  assert.ok(!/\blg:/.test(noComments), "WorkspaceRightPane must not key layout on window lg: breakpoint");
  assert.ok(!src.includes("(max-width: 1023px)"), "WorkspaceRightPane must not check window 1023px media query");
});
