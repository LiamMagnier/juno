import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  applyHunkDecisionsToFile,
  applyUnifiedPatchToText,
  buildMultiFileDiff,
  extractFencedCodeBlocks,
  inferPathForCodeBlock,
  sanitizeWorkspacePath,
} from "../src/lib/workspace/patch-apply";
import {
  addWorkingFile,
  commitWorkingEdits,
  createPatchSessionFromArtifact,
  createPatchSessionFromCodeBlock,
  createPatchSessionFromMessage,
  diffSessionRevisions,
  discardWorkingEdits,
  hydratePatchSessionFromStoredArtifact,
  PATCH_SESSION_IDENTIFIER_PREFIX,
  patchSessionReducer,
  rollbackPatchSession,
  serializePatchRevisionPayload,
  toggleHunkDecision,
  updateWorkingFile,
} from "../src/lib/workspace/patch-session";
import type { ClientArtifact } from "../src/types/chat";

test("sanitizeWorkspacePath allows clean relative paths and rejects traversal/absolute paths", () => {
  assert.equal(sanitizeWorkspacePath("src/utils/math.ts"), "src/utils/math.ts");
  assert.equal(sanitizeWorkspacePath("./src\\components//Button.tsx"), "src/components/Button.tsx");
  assert.equal(sanitizeWorkspacePath("../secret.env"), null);
  assert.equal(sanitizeWorkspacePath("src/../../etc/passwd"), null);
  assert.equal(sanitizeWorkspacePath("/etc/hosts"), null);
  assert.equal(sanitizeWorkspacePath("C:\\Windows\\System32\\cmd.exe"), null);
  assert.equal(sanitizeWorkspacePath("bad\0path.ts"), null);
  assert.equal(sanitizeWorkspacePath("   "), null);
});

test("extractFencedCodeBlocks extracts named, colon-prefixed, plain, and diff fences in order", () => {
  const md = [
    "Here is the fix:",
    "```ts:src/math.ts",
    "export const add = (a: number, b: number) => a + b;",
    "```",
    "",
    '```tsx title="src/Counter.tsx"',
    "export function Counter() { return <button>1</button>; }",
    "```",
    "",
    "```python",
    "print('hello')",
    "```",
    "",
    "```diff",
    "--- a/src/math.ts",
    "+++ b/src/math.ts",
    "@@ -1,1 +1,1 @@",
    "-export const add = (a, b) => a - b;",
    "+export const add = (a, b) => a + b;",
    "```",
  ].join("\n");

  const blocks = extractFencedCodeBlocks(md);
  assert.equal(blocks.length, 4);
  assert.equal(blocks[0].inferredPath, "src/math.ts");
  assert.equal(blocks[0].language, "ts");
  assert.equal(blocks[1].inferredPath, "src/Counter.tsx");
  assert.equal(blocks[1].language, "tsx");
  assert.equal(blocks[2].inferredPath, "snippet-3.py");
  assert.equal(blocks[3].isDiff, true);
});

test("inferPathForCodeBlock deduplicates colliding filenames cleanly", () => {
  const used = new Set<string>(["src/index.ts"]);
  assert.equal(inferPathForCodeBlock("ts", "src/index.ts", 1, used), "src/index-2.ts");
});

test("code-block promotion, edit, commit, conflict guard, and one-click append-only rollback", () => {
  const v1 = createPatchSessionFromCodeBlock({
    id: "ps_test",
    conversationId: "conv_1",
    messageId: "msg_1",
    code: "export const rate = 1;\nexport const tax = 0.1;\n",
    language: "ts",
    filename: "src/pricing.ts",
    now: "2026-12-25T10:00:00.000Z",
  });
  assert.equal(v1.currentVersion, 1);
  assert.equal(v1.revisions.length, 1);
  assert.equal(v1.dirty, false);

  // Edit working copy
  const edited = updateWorkingFile(v1, "src/pricing.ts", "export const rate = 2;\nexport const tax = 0.2;\n");
  assert.equal(edited.dirty, true);

  // Optimistic concurrency rejects stale baseVersion
  const stale = commitWorkingEdits(edited, { origin: "manual_edit", expectedBaseVersion: 99 });
  assert.equal(stale.ok, false);
  if (!stale.ok) {
    assert.equal(stale.reason, "conflict");
    assert.equal(stale.session.status, "conflict");
  }

  // Commit v2
  const committedV2 = commitWorkingEdits(edited, {
    origin: "manual_edit",
    summary: "Bump rate and tax",
    expectedBaseVersion: 1,
    now: "2026-12-25T10:01:00.000Z",
  });
  assert.equal(committedV2.ok, true);
  if (!committedV2.ok) return;
  assert.equal(committedV2.session.currentVersion, 2);
  assert.equal(committedV2.session.dirty, false);
  assert.equal(committedV2.revision.stats.added, 2);
  assert.equal(committedV2.revision.stats.removed, 2);

  // Add second file and commit v3
  const added = addWorkingFile(committedV2.session, "src/format.ts", "export const fmt = (n: number) => `$${n}`;\n", "ts");
  const committedV3 = commitWorkingEdits(added, {
    origin: "manual_edit",
    expectedBaseVersion: 2,
    now: "2026-12-25T10:02:00.000Z",
  });
  assert.equal(committedV3.ok, true);
  if (!committedV3.ok) return;
  assert.equal(committedV3.session.currentVersion, 3);
  assert.deepEqual(Object.keys(committedV3.session.workingFiles).sort(), ["src/format.ts", "src/pricing.ts"]);

  // One-click rollback to v1 appends v4 (non-destructive, immutable history!)
  const rolledBack = rollbackPatchSession(committedV3.session, 1, {
    expectedBaseVersion: 3,
    now: "2026-12-25T10:03:00.000Z",
  });
  assert.equal(rolledBack.ok, true);
  if (!rolledBack.ok) return;
  assert.equal(rolledBack.session.currentVersion, 4);
  assert.equal(rolledBack.session.revisions.length, 4);
  assert.equal(rolledBack.revision.origin, "rollback");
  assert.equal(rolledBack.revision.restoredFromVersion, 1);
  assert.deepEqual(Object.keys(rolledBack.session.workingFiles), ["src/pricing.ts"]);
  assert.equal(
    rolledBack.session.workingFiles["src/pricing.ts"].content,
    "export const rate = 1;\nexport const tax = 0.1;\n"
  );

  // Rolling back the rollback (restore v3) creates v5 cleanly
  const unrolled = rollbackPatchSession(rolledBack.session, 3, {
    expectedBaseVersion: 4,
    now: "2026-12-25T10:04:00.000Z",
  });
  assert.equal(unrolled.ok, true);
  if (!unrolled.ok) return;
  assert.equal(unrolled.session.currentVersion, 5);
  assert.equal(unrolled.session.workingFiles["src/format.ts"]?.content, "export const fmt = (n: number) => `$${n}`;\n");
  assert.equal(unrolled.session.workingFiles["src/pricing.ts"].content, "export const rate = 2;\nexport const tax = 0.2;\n");
});

test("promoting a multi-block chat message creates a multi-file workspace; prose-only falls back to response.md", () => {
  const multi = createPatchSessionFromMessage({
    conversationId: "conv_1",
    messageId: "msg_2",
    content: "```ts:a.ts\nexport const a = 1;\n```\n\n```ts:b.ts\nexport const b = 2;\n```",
  });
  assert.deepEqual(Object.keys(multi.workingFiles).sort(), ["a.ts", "b.ts"]);
  assert.equal(multi.targetKind, "virtual_workspace");

  const proseOnly = createPatchSessionFromMessage({
    conversationId: "conv_1",
    messageId: "msg_3",
    content: "Just a plain architecture memo without fences.",
  });
  assert.deepEqual(Object.keys(proseOnly.workingFiles), ["response.md"]);
  assert.equal(proseOnly.workingFiles["response.md"].content, "Just a plain architecture memo without fences.");
});

test("selective hunk revert reverts only the rejected hunk while preserving other hunks", () => {
  const baseText = [
    "line 1",
    "line 2",
    "line 3",
    "line 4",
    "line 5",
    "line 6",
    "line 7",
    "line 8",
    "line 9",
    "line 10",
    "line 11",
    "line 12",
  ].join("\n");

  const nextText = [
    "line 1 CHANGED",
    "line 2",
    "line 3",
    "line 4",
    "line 5",
    "line 6",
    "line 7",
    "line 8",
    "line 9",
    "line 10",
    "line 11",
    "line 12 CHANGED",
  ].join("\n");

  const s1 = createPatchSessionFromCodeBlock({
    id: "ps_hunk",
    conversationId: "c1",
    code: baseText,
    language: "txt",
    filename: "notes.txt",
  });
  const s2Res = commitWorkingEdits(updateWorkingFile(s1, "notes.txt", nextText), { origin: "manual_edit" });
  assert.equal(s2Res.ok, true);
  if (!s2Res.ok) return;

  const diff = diffSessionRevisions(s2Res.session, 1, 2);
  assert.equal(diff.files.length, 1);
  assert.equal(diff.files[0].hunks.length, 2, "two well-separated changes form two distinct hunks");

  const firstHunkId = diff.files[0].hunks[0].id;
  const reverted = toggleHunkDecision(s2Res.session, "notes.txt", firstHunkId, 1, "reverted");
  assert.equal(reverted.dirty, true);
  const content = reverted.workingFiles["notes.txt"].content;
  assert.ok(content.startsWith("line 1\n"), "first hunk is reverted back to base");
  assert.ok(content.endsWith("line 12 CHANGED"), "second hunk remains kept");

  // Re-keeping restores exact v2 content and clears dirty
  const keptAgain = toggleHunkDecision(reverted, "notes.txt", firstHunkId, 1, "kept");
  assert.equal(keptAgain.workingFiles["notes.txt"].content, nextText);
  assert.equal(keptAgain.dirty, false);

  // Direct applyHunkDecisionsToFile check
  const direct = applyHunkDecisionsToFile(baseText, diff.files[0], { [diff.files[0].hunks[1].id]: "reverted" });
  assert.ok(direct.startsWith("line 1 CHANGED\n"));
  assert.ok(direct.endsWith("\nline 12"));
});

test("applyUnifiedPatchToText applies forward, reverses cleanly, and refuses mismatched anchors", () => {
  const before = "alpha\nbeta\ngamma\n";
  const after = "alpha\nBETA\ngamma\n";
  const diff = buildMultiFileDiff(
    { "demo.txt": { path: "demo.txt", content: before } },
    { "demo.txt": { path: "demo.txt", content: after } }
  );

  const fwd = applyUnifiedPatchToText(before, diff.unifiedDiff);
  assert.equal(fwd.ok, true);
  if (fwd.ok) assert.equal(fwd.content, after);

  const rev = applyUnifiedPatchToText(after, diff.unifiedDiff, { reverse: true });
  assert.equal(rev.ok, true);
  if (rev.ok) assert.equal(rev.content, before);

  const mismatch = applyUnifiedPatchToText("completely different\n", diff.unifiedDiff);
  assert.equal(mismatch.ok, false);
});

test("artifact hydration and serialized patch-session persistence round-trip cleanly", () => {
  const artifact: ClientArtifact = {
    id: "art_1",
    identifier: "app-ts",
    type: "CODE",
    title: "App",
    language: "ts",
    currentVersion: 2,
    content: "export const v = 2;",
    versions: [
      { version: 1, content: "export const v = 1;", origin: "generated", createdAt: "2026-12-25T10:00:00.000Z" },
      { version: 2, content: "export const v = 2;", origin: "edit", createdAt: "2026-12-25T10:05:00.000Z" },
    ],
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:05:00.000Z",
  };
  const hydrated = createPatchSessionFromArtifact(artifact, "conv_1");
  assert.equal(hydrated.targetKind, "artifact");
  assert.equal(hydrated.currentVersion, 2);
  assert.equal(hydrated.revisions.length, 2);

  // Reducer discard resets dirty flag
  const edited = patchSessionReducer(hydrated, {
    type: "edit_file",
    path: Object.keys(hydrated.workingFiles)[0],
    content: "export const v = 3;",
  });
  assert.equal(edited.dirty, true);
  const discarded = discardWorkingEdits(edited);
  assert.equal(discarded.dirty, false);

  // Multi-file Artifact-backed JSON persistence round-trip
  const v1Payload = serializePatchRevisionPayload({
    schema: "alevr.patch-session.v1",
    title: "Refactor bundle",
    targetKind: "virtual_workspace",
    origin: "promoted",
    summary: "Promoted 2 files",
    files: {
      "a.ts": { path: "a.ts", language: "ts", content: "export const a = 1;" },
      "b.ts": { path: "b.ts", language: "ts", content: "export const b = 2;" },
    },
  });
  const v2Payload = serializePatchRevisionPayload({
    schema: "alevr.patch-session.v1",
    title: "Refactor bundle",
    targetKind: "virtual_workspace",
    origin: "rollback",
    summary: "Rolled back to v1",
    restoredFromVersion: 1,
    files: {
      "a.ts": { path: "a.ts", language: "ts", content: "export const a = 1;" },
      "b.ts": { path: "b.ts", language: "ts", content: "export const b = 2;" },
    },
  });
  const stored = hydratePatchSessionFromStoredArtifact({
    id: "art_ps_1",
    identifier: `${PATCH_SESSION_IDENTIFIER_PREFIX}abc123`,
    title: "Refactor bundle",
    conversationId: "conv_1",
    currentVersion: 2,
    createdAt: "2026-12-25T10:00:00.000Z",
    updatedAt: "2026-12-25T10:10:00.000Z",
    versions: [
      { version: 1, content: v1Payload, origin: "generated", createdAt: "2026-12-25T10:00:00.000Z" },
      { version: 2, content: v2Payload, origin: "restore", createdAt: "2026-12-25T10:10:00.000Z" },
    ],
  });
  assert.ok(stored);
  assert.equal(stored.currentVersion, 2);
  assert.equal(stored.revisions[1].origin, "rollback");
  assert.equal(stored.revisions[1].restoredFromVersion, 1);
  assert.deepEqual(Object.keys(stored.workingFiles).sort(), ["a.ts", "b.ts"]);
});

test("new workspace and promotion API routes enforce auth, ownership scoping, and never bypass prisma guard", () => {
  const routes = [
    "src/app/api/artifacts/promote/route.ts",
    "src/app/api/workspace/patch-sessions/route.ts",
    "src/app/api/workspace/patch-sessions/[id]/route.ts",
    "src/app/api/workspace/patch-sessions/[id]/revisions/route.ts",
    "src/app/api/workspace/patch-sessions/[id]/rollback/route.ts",
  ];
  for (const rel of routes) {
    const src = fs.readFileSync(path.join(process.cwd(), rel), "utf8");
    assert.match(src, /getCurrentUser\(\)/, `${rel} must authenticate via getCurrentUser()`);
    assert.doesNotMatch(src, /prismaUnguarded/, `${rel} must never bypass ownership guard`);
    assert.match(src, /userId:\s*user\.id|ownedArtifactWhere\(user\.id/, `${rel} must scope to user.id`);
  }
  const rollbackSrc = fs.readFileSync(
    path.join(process.cwd(), "src/app/api/workspace/patch-sessions/[id]/rollback/route.ts"),
    "utf8"
  );
  assert.match(rollbackSrc, /status:\s*409/, "rollback route must surface optimistic conflict as 409");
  assert.match(rollbackSrc, /appendLocked\(/, "rollback route must append an immutable version, never overwrite");
});
