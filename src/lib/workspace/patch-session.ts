/**
 * Reversible Patch Session state model, reducer, version history, and
 * one-click rollback mechanics for Phase 2 (Chat + Code native fusion).
 *
 * Key invariants:
 *   1. Revisions are strictly append-only and immutable (`v1`, `v2`, …).
 *   2. Rolling back to `vN` appends a NEW revision `v(head + 1)` with
 *      `origin: "rollback"` and `restoredFromVersion: N`, so every rollback is
 *      itself reversible in one click and history is never destroyed.
 *   3. Optimistic concurrency: commits carrying `expectedBaseVersion` fail
 *      honestly with conflict state if `currentVersion` advanced.
 *   4. Multi-file patch sessions serialize cleanly to JSON for persistence inside
 *      existing owned `Artifact` rows (`identifier: "patch-session:<id>"`),
 *      requiring zero Prisma schema mutations and preserving `src/lib/db.ts`
 *      ownership guards.
 */

import type { ClientArtifact, ClientArtifactVersion } from "@/types/chat";
import type { PatchStreamView } from "./stream-events";
import {
  applyHunkDecisionsToFile,
  applyUnifiedPatchToText,
  buildMultiFileDiff,
  computeContentChecksum,
  extractFencedCodeBlocks,
  inferPathForCodeBlock,
  sanitizeWorkspacePath,
  type MultiFileDiffResult,
} from "./patch-apply";

export type PatchTargetKind = "artifact" | "virtual_workspace" | "code_repo";

export type PatchRevisionOrigin = "promoted" | "manual_edit" | "ai_patch" | "hunk_revert" | "rollback";

export type PatchHunkDecision = "kept" | "reverted";

export interface PatchFileSnapshot {
  path: string;
  language?: string | null;
  content: string;
  checksum: string;
}

export interface PatchRevision {
  id: string;
  version: number;
  parentVersion: number | null;
  restoredFromVersion?: number | null;
  origin: PatchRevisionOrigin;
  summary: string;
  sourceMessageId?: string | null;
  sourceBlockIndex?: number | null;
  files: Record<string, PatchFileSnapshot>;
  unifiedDiff: string;
  stats: { added: number; removed: number; filesChanged: number };
  createdAt: string;
}

export interface PatchSession {
  id: string;
  conversationId: string | null;
  title: string;
  targetKind: PatchTargetKind;
  artifactId?: string | null;
  artifactIdentifier?: string | null;
  codeSessionId?: string | null;
  baseVersion: number;
  currentVersion: number;
  revisions: PatchRevision[];
  workingFiles: Record<string, PatchFileSnapshot>;
  hunkDecisions: Record<string, PatchHunkDecision>;
  dirty: boolean;
  status: "idle" | "applying" | "rolling_back" | "conflict";
  conflictVersion?: number | null;
  createdAt: string;
  updatedAt: string;
}

export const PATCH_SESSION_IDENTIFIER_PREFIX = "patch-session:";

export function isPatchSessionIdentifier(identifier: string | null | undefined): boolean {
  return typeof identifier === "string" && identifier.startsWith(PATCH_SESSION_IDENTIFIER_PREFIX);
}

export function makeFileSnapshot(path: string, content: string, language?: string | null): PatchFileSnapshot {
  const safePath = sanitizeWorkspacePath(path) ?? "snippet.txt";
  return {
    path: safePath,
    language: language ?? null,
    content,
    checksum: computeContentChecksum(content),
  };
}

function cloneFileMap(files: Readonly<Record<string, PatchFileSnapshot>>): Record<string, PatchFileSnapshot> {
  const out: Record<string, PatchFileSnapshot> = {};
  for (const [k, v] of Object.entries(files)) {
    out[k] = { ...v };
  }
  return out;
}

function filesDiffer(
  a: Readonly<Record<string, PatchFileSnapshot>>,
  b: Readonly<Record<string, PatchFileSnapshot>>
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return true;
  for (const k of keysA) {
    const fa = a[k];
    const fb = b[k];
    if (!fb || fa.checksum !== fb.checksum || fa.content !== fb.content) return true;
  }
  return false;
}

function createId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export interface PromoteCodeBlockInput {
  id?: string;
  conversationId: string | null;
  messageId?: string | null;
  blockIndex?: number | null;
  code: string;
  language?: string | null;
  filename?: string | null;
  title?: string;
  artifactId?: string | null;
  artifactIdentifier?: string | null;
  now?: string;
}

/**
 * Promote a single fenced code block from a chat message into a v1 reversible
 * patch session.
 */
export function createPatchSessionFromCodeBlock(input: PromoteCodeBlockInput): PatchSession {
  const now = input.now ?? new Date().toISOString();
  const path = inferPathForCodeBlock(input.language, input.filename, 0);
  const snapshot = makeFileSnapshot(path, input.code, input.language);
  const files: Record<string, PatchFileSnapshot> = { [path]: snapshot };
  const initialDiff = buildMultiFileDiff({}, files);
  const id = input.id ?? createId("ps");
  const title = input.title?.trim() || path;

  const v1: PatchRevision = {
    id: `${id}:v1`,
    version: 1,
    parentVersion: null,
    origin: "promoted",
    summary: `Promoted ${path} from chat`,
    sourceMessageId: input.messageId ?? null,
    sourceBlockIndex: input.blockIndex ?? 0,
    files: cloneFileMap(files),
    unifiedDiff: initialDiff.unifiedDiff,
    stats: initialDiff.stats,
    createdAt: now,
  };

  return {
    id,
    conversationId: input.conversationId,
    title,
    targetKind: input.artifactId ? "artifact" : "virtual_workspace",
    artifactId: input.artifactId ?? null,
    artifactIdentifier: input.artifactIdentifier ?? null,
    baseVersion: 1,
    currentVersion: 1,
    revisions: [v1],
    workingFiles: cloneFileMap(files),
    hunkDecisions: {},
    dirty: false,
    status: "idle",
    conflictVersion: null,
    createdAt: now,
    updatedAt: now,
  };
}

export interface PromoteMessageInput {
  id?: string;
  conversationId: string | null;
  messageId?: string | null;
  content: string;
  title?: string;
  now?: string;
}

/**
 * Promote an entire chat message into a reversible patch session:
 * - If the message contains 1+ non-diff fenced code blocks, each block becomes
 *   a file in a multi-file virtual workspace.
 * - Otherwise, the full markdown message becomes `response.md`.
 */
export function createPatchSessionFromMessage(input: PromoteMessageInput): PatchSession {
  const now = input.now ?? new Date().toISOString();
  const blocks = extractFencedCodeBlocks(input.content).filter((b) => !b.isDiff && b.code.trim().length > 0);
  const files: Record<string, PatchFileSnapshot> = {};

  if (blocks.length > 0) {
    for (const block of blocks) {
      files[block.inferredPath] = makeFileSnapshot(block.inferredPath, block.code, block.language);
    }
  } else {
    files["response.md"] = makeFileSnapshot("response.md", input.content, "markdown");
  }

  const paths = Object.keys(files);
  const initialDiff = buildMultiFileDiff({}, files);
  const id = input.id ?? createId("ps");
  const title =
    input.title?.trim() ||
    (paths.length === 1 ? paths[0] : `${paths[0]} (+${paths.length - 1} more)`);

  const v1: PatchRevision = {
    id: `${id}:v1`,
    version: 1,
    parentVersion: null,
    origin: "promoted",
    summary:
      paths.length === 1
        ? `Promoted ${paths[0]} from chat`
        : `Promoted ${paths.length} files from chat message`,
    sourceMessageId: input.messageId ?? null,
    sourceBlockIndex: null,
    files: cloneFileMap(files),
    unifiedDiff: initialDiff.unifiedDiff,
    stats: initialDiff.stats,
    createdAt: now,
  };

  return {
    id,
    conversationId: input.conversationId,
    title,
    targetKind: "virtual_workspace",
    baseVersion: 1,
    currentVersion: 1,
    revisions: [v1],
    workingFiles: cloneFileMap(files),
    hunkDecisions: {},
    dirty: false,
    status: "idle",
    conflictVersion: null,
    createdAt: now,
    updatedAt: now,
  };
}

function mapArtifactOrigin(origin: ClientArtifactVersion["origin"]): PatchRevisionOrigin {
  if (origin === "restore") return "rollback";
  if (origin === "edit") return "manual_edit";
  return "promoted";
}

/**
 * Hydrate an existing `ClientArtifact` and its immutable `ArtifactVersion`
 * history into a `PatchSession`, unifying Canvas artifacts with the split diff
 * & rollback pane.
 */
export function createPatchSessionFromArtifact(
  artifact: ClientArtifact,
  conversationId: string | null
): PatchSession {
  const path = inferPathForCodeBlock(artifact.language ?? artifact.type.toLowerCase(), artifact.identifier, 0);
  const versions =
    artifact.versions.length > 0
      ? [...artifact.versions].sort((a, b) => a.version - b.version)
      : [
          {
            version: artifact.currentVersion,
            content: artifact.content,
            origin: "generated" as const,
            createdAt: artifact.updatedAt,
          },
        ];

  const revisions: PatchRevision[] = [];
  let prevFiles: Record<string, PatchFileSnapshot> = {};

  for (const ver of versions) {
    const files: Record<string, PatchFileSnapshot> = {
      [path]: makeFileSnapshot(path, ver.content, artifact.language ?? artifact.type.toLowerCase()),
    };
    const diff = buildMultiFileDiff(prevFiles, files);
    const origin = mapArtifactOrigin(ver.origin);
    revisions.push({
      id: `${artifact.id}:v${ver.version}`,
      version: ver.version,
      parentVersion: revisions.length > 0 ? revisions[revisions.length - 1].version : null,
      origin,
      summary:
        origin === "rollback"
          ? `Restored v${ver.version}`
          : origin === "manual_edit"
            ? `Manual edit (v${ver.version})`
            : ver.version === 1
              ? `Created ${artifact.title}`
              : `Updated ${artifact.title} (v${ver.version})`,
      sourceMessageId: artifact.messageId ?? null,
      sourceBlockIndex: null,
      files,
      unifiedDiff: diff.unifiedDiff,
      stats: diff.stats,
      createdAt: ver.createdAt,
    });
    prevFiles = files;
  }

  const head = revisions[revisions.length - 1];
  return {
    id: `artifact:${artifact.id}`,
    conversationId,
    title: artifact.title,
    targetKind: "artifact",
    artifactId: artifact.id,
    artifactIdentifier: artifact.identifier,
    baseVersion: revisions[0]?.version ?? 1,
    currentVersion: head?.version ?? artifact.currentVersion,
    revisions,
    workingFiles: cloneFileMap(head?.files ?? {}),
    hunkDecisions: {},
    dirty: false,
    status: "idle",
    conflictVersion: null,
    createdAt: artifact.createdAt,
    updatedAt: artifact.updatedAt,
  };
}

/**
 * Apply a live streamed `PatchStreamView` (emitted by `workspace_write_file`,
 * `workspace_edit_file`, `workspace_delete_file`, or harness file events) into
 * the active `PatchSession`, creating or advancing an immutable `ai_patch`
 * revision without losing prior revisions or user working edits.
 */
export function applyStreamedPatchToSession(
  current: PatchSession | null,
  patch: PatchStreamView,
  opts: {
    conversationId: string | null;
    messageId?: string | null;
    defaultTitle?: string | null;
    now?: string;
  },
): PatchSession {
  const now = opts.now ?? new Date().toISOString();
  const baseFiles = current ? cloneFileMap(current.workingFiles) : {};
  const nextFiles = cloneFileMap(baseFiles);

  for (const file of patch.files) {
    const safePath = sanitizeWorkspacePath(file.path);
    if (!safePath) continue;
    if (file.change === "delete") {
      delete nextFiles[safePath];
      continue;
    }
    if (typeof file.content === "string") {
      nextFiles[safePath] = makeFileSnapshot(
        safePath,
        file.content,
        file.language ?? baseFiles[safePath]?.language ?? null,
      );
      continue;
    }
    if (file.diff && baseFiles[safePath]) {
      const patched = applyUnifiedPatchToText(baseFiles[safePath].content, file.diff);
      if (patched.ok) {
        nextFiles[safePath] = makeFileSnapshot(
          safePath,
          patched.content,
          file.language ?? baseFiles[safePath].language ?? null,
        );
        continue;
      }
    }
    if (!nextFiles[safePath] && file.diff) {
      nextFiles[safePath] = makeFileSnapshot(safePath, file.diff, file.language ?? null);
    }
  }

  const diff = buildMultiFileDiff(baseFiles, nextFiles);
  const paths = Object.keys(nextFiles).sort();
  const firstChanged = patch.files[0]?.path;
  const resolvedTitle =
    patch.title?.trim() ||
    current?.title ||
    opts.defaultTitle?.trim() ||
    firstChanged ||
    (paths.length > 0 ? paths[0] : "Code Project");

  const resolvedSessionId = patch.sessionId ?? current?.artifactId ?? null;
  const resolvedIdentifier =
    current?.artifactIdentifier ??
    (resolvedSessionId ? `${PATCH_SESSION_IDENTIFIER_PREFIX}${resolvedSessionId}` : null);

  if (!current) {
    const id = resolvedSessionId ?? createId("ps");
    const version = patch.version && patch.version > 0 ? patch.version : 1;
    const v1: PatchRevision = {
      id: `${id}:v${version}`,
      version,
      parentVersion: null,
      origin: "ai_patch",
      summary: firstChanged ? `Created ${firstChanged}` : `Created ${paths.length} file(s)`,
      sourceMessageId: opts.messageId ?? null,
      files: cloneFileMap(nextFiles),
      unifiedDiff: diff.unifiedDiff,
      stats: diff.stats,
      createdAt: now,
    };
    return {
      id,
      conversationId: opts.conversationId,
      title: resolvedTitle,
      targetKind: "virtual_workspace",
      artifactId: resolvedSessionId,
      artifactIdentifier: resolvedIdentifier,
      baseVersion: version,
      currentVersion: version,
      revisions: [v1],
      workingFiles: cloneFileMap(nextFiles),
      hunkDecisions: {},
      dirty: false,
      status: "idle",
      conflictVersion: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  const nextVersion =
    patch.version && patch.version > current.currentVersion
      ? patch.version
      : current.currentVersion + 1;
  const verb =
    patch.files[0]?.change === "add"
      ? "Created"
      : patch.files[0]?.change === "delete"
        ? "Deleted"
        : "Updated";
  const rev: PatchRevision = {
    id: `${current.id}:v${nextVersion}`,
    version: nextVersion,
    parentVersion: current.currentVersion,
    origin: "ai_patch",
    summary: firstChanged ? `${verb} ${firstChanged}` : `Updated ${diff.stats.filesChanged} file(s)`,
    sourceMessageId: opts.messageId ?? null,
    files: cloneFileMap(nextFiles),
    unifiedDiff: diff.unifiedDiff,
    stats: diff.stats,
    createdAt: now,
  };

  return {
    ...current,
    title: resolvedTitle,
    artifactId: resolvedSessionId ?? current.artifactId,
    artifactIdentifier: resolvedIdentifier ?? current.artifactIdentifier,
    currentVersion: nextVersion,
    revisions: [...current.revisions, rev],
    workingFiles: cloneFileMap(nextFiles),
    hunkDecisions: {},
    dirty: false,
    status: "idle",
    conflictVersion: null,
    updatedAt: now,
  };
}

export function getRevision(session: PatchSession, version: number): PatchRevision | undefined {
  return session.revisions.find((r) => r.version === version);
}

export function getHeadRevision(session: PatchSession): PatchRevision {
  return getRevision(session, session.currentVersion) ?? session.revisions[session.revisions.length - 1];
}

/** Update a single working file in memory (marks session dirty if changed vs head). */
export function updateWorkingFile(
  session: PatchSession,
  path: string,
  content: string,
  language?: string | null
): PatchSession {
  const safePath = sanitizeWorkspacePath(path);
  if (!safePath) return session;
  const existing = session.workingFiles[safePath];
  const nextSnapshot = makeFileSnapshot(safePath, content, language ?? existing?.language ?? null);
  const workingFiles = { ...session.workingFiles, [safePath]: nextSnapshot };
  const head = getHeadRevision(session);
  return {
    ...session,
    workingFiles,
    dirty: filesDiffer(head.files, workingFiles),
    status: session.status === "conflict" ? "idle" : session.status,
  };
}

/** Add a brand new file to the working tree. */
export function addWorkingFile(
  session: PatchSession,
  path: string,
  content = "",
  language?: string | null
): PatchSession {
  const safePath = sanitizeWorkspacePath(path);
  if (!safePath || session.workingFiles[safePath]) return session;
  return updateWorkingFile(session, safePath, content, language);
}

/** Delete a file from the working tree. */
export function deleteWorkingFile(session: PatchSession, path: string): PatchSession {
  if (!session.workingFiles[path]) return session;
  const workingFiles = { ...session.workingFiles };
  delete workingFiles[path];
  const head = getHeadRevision(session);
  return {
    ...session,
    workingFiles,
    dirty: filesDiffer(head.files, workingFiles),
  };
}

/** Discard unsaved working edits and revert workingFiles back to the current head revision. */
export function discardWorkingEdits(session: PatchSession): PatchSession {
  const head = getHeadRevision(session);
  return {
    ...session,
    workingFiles: cloneFileMap(head.files),
    hunkDecisions: {},
    dirty: false,
    status: "idle",
    conflictVersion: null,
  };
}

export interface CommitRevisionOptions {
  origin: PatchRevisionOrigin;
  summary?: string;
  expectedBaseVersion?: number;
  sourceMessageId?: string | null;
  now?: string;
}

export type CommitRevisionResult =
  | { ok: true; session: PatchSession; revision: PatchRevision }
  | { ok: false; reason: "conflict" | "no_changes"; session: PatchSession };

/**
 * Commit the current `workingFiles` as a new immutable revision `v(current + 1)`.
 * Enforces optimistic concurrency when `expectedBaseVersion` is supplied.
 */
export function commitWorkingEdits(
  session: PatchSession,
  opts: CommitRevisionOptions
): CommitRevisionResult {
  if (opts.expectedBaseVersion != null && opts.expectedBaseVersion !== session.currentVersion) {
    return {
      ok: false,
      reason: "conflict",
      session: {
        ...session,
        status: "conflict",
        conflictVersion: session.currentVersion,
      },
    };
  }

  const head = getHeadRevision(session);
  if (!filesDiffer(head.files, session.workingFiles)) {
    return { ok: false, reason: "no_changes", session };
  }

  const now = opts.now ?? new Date().toISOString();
  const nextVersion = session.currentVersion + 1;
  const diff = buildMultiFileDiff(head.files, session.workingFiles);
  const summary =
    opts.summary?.trim() ||
    (opts.origin === "ai_patch"
      ? `Applied AI patch (${diff.stats.filesChanged} ${diff.stats.filesChanged === 1 ? "file" : "files"})`
      : opts.origin === "hunk_revert"
        ? `Reverted selected hunk (${diff.stats.filesChanged} ${diff.stats.filesChanged === 1 ? "file" : "files"})`
        : `Saved edits as v${nextVersion}`);

  const revision: PatchRevision = {
    id: `${session.id}:v${nextVersion}`,
    version: nextVersion,
    parentVersion: session.currentVersion,
    origin: opts.origin,
    summary,
    sourceMessageId: opts.sourceMessageId ?? null,
    files: cloneFileMap(session.workingFiles),
    unifiedDiff: diff.unifiedDiff,
    stats: diff.stats,
    createdAt: now,
  };

  return {
    ok: true,
    revision,
    session: {
      ...session,
      currentVersion: nextVersion,
      revisions: [...session.revisions, revision],
      workingFiles: cloneFileMap(session.workingFiles),
      hunkDecisions: {},
      dirty: false,
      status: "idle",
      conflictVersion: null,
      updatedAt: now,
    },
  };
}

export interface RollbackOptions {
  expectedBaseVersion?: number;
  summary?: string;
  now?: string;
}

export type RollbackResult =
  | { ok: true; session: PatchSession; revision: PatchRevision }
  | { ok: false; reason: "not_found" | "conflict" | "already_at_target"; session: PatchSession };

/**
 * One-click append-only rollback to any earlier revision `targetVersion`.
 * Appends `v(head + 1)` with `origin: "rollback"` and `restoredFromVersion: targetVersion`,
 * preserving full linear history so rolling back is itself reversible in one click.
 */
export function rollbackPatchSession(
  session: PatchSession,
  targetVersion: number,
  opts: RollbackOptions = {}
): RollbackResult {
  if (opts.expectedBaseVersion != null && opts.expectedBaseVersion !== session.currentVersion) {
    return {
      ok: false,
      reason: "conflict",
      session: {
        ...session,
        status: "conflict",
        conflictVersion: session.currentVersion,
      },
    };
  }

  const target = getRevision(session, targetVersion);
  if (!target) {
    return { ok: false, reason: "not_found", session };
  }

  const head = getHeadRevision(session);
  if (!session.dirty && target.version === head.version) {
    return { ok: false, reason: "already_at_target", session };
  }

  const now = opts.now ?? new Date().toISOString();
  const nextVersion = session.currentVersion + 1;
  const restoredFiles = cloneFileMap(target.files);
  const diff = buildMultiFileDiff(head.files, restoredFiles);

  const revision: PatchRevision = {
    id: `${session.id}:v${nextVersion}`,
    version: nextVersion,
    parentVersion: session.currentVersion,
    restoredFromVersion: targetVersion,
    origin: "rollback",
    summary: opts.summary?.trim() || `Rolled back to v${targetVersion}`,
    files: restoredFiles,
    unifiedDiff: diff.unifiedDiff,
    stats: diff.stats,
    createdAt: now,
  };

  return {
    ok: true,
    revision,
    session: {
      ...session,
      currentVersion: nextVersion,
      revisions: [...session.revisions, revision],
      workingFiles: cloneFileMap(restoredFiles),
      hunkDecisions: {},
      dirty: false,
      status: "idle",
      conflictVersion: null,
      updatedAt: now,
    },
  };
}

/**
 * Toggle a hunk decision (`"reverted"` vs `"kept"`) between `compareBaseVersion`
 * and the current target files, updating `workingFiles` for that file so the
 * user can immediately preview or save selective hunk reverts.
 */
export function toggleHunkDecision(
  session: PatchSession,
  filePath: string,
  hunkId: string,
  baseVersion: number,
  explicitDecision?: PatchHunkDecision
): PatchSession {
  const baseRev = getRevision(session, baseVersion);
  const headRev = getHeadRevision(session);
  if (!baseRev) return session;

  const nextDecision: PatchHunkDecision =
    explicitDecision ?? (session.hunkDecisions[hunkId] === "reverted" ? "kept" : "reverted");
  const nextDecisions: Record<string, PatchHunkDecision> = {
    ...session.hunkDecisions,
    [hunkId]: nextDecision,
  };
  if (nextDecision === "kept") {
    delete nextDecisions[hunkId];
  }

  const diff = buildMultiFileDiff(baseRev.files, headRev.files);
  const diffFile = diff.files.find((f) => f.path === filePath);
  if (!diffFile) return { ...session, hunkDecisions: nextDecisions };

  const baseContent = baseRev.files[filePath]?.content ?? "";
  const recomputed = applyHunkDecisionsToFile(baseContent, diffFile, nextDecisions);
  const lang = headRev.files[filePath]?.language ?? baseRev.files[filePath]?.language ?? null;
  const workingFiles = {
    ...session.workingFiles,
    [filePath]: makeFileSnapshot(filePath, recomputed, lang),
  };

  return {
    ...session,
    workingFiles,
    hunkDecisions: nextDecisions,
    dirty: filesDiffer(headRev.files, workingFiles),
  };
}

/**
 * Compare any two revisions (or compare `baseVersion` against live unsaved
 * `workingFiles` when `targetVersion === "working"`).
 */
export function diffSessionRevisions(
  session: PatchSession,
  baseVersion: number,
  targetVersion: number | "working"
): MultiFileDiffResult {
  const baseFiles = baseVersion === 0 ? {} : (getRevision(session, baseVersion)?.files ?? {});
  const targetFiles =
    targetVersion === "working"
      ? session.workingFiles
      : (getRevision(session, targetVersion)?.files ?? {});
  return buildMultiFileDiff(baseFiles, targetFiles);
}

// ── Reducer ─────────────────────────────────────────────────────────────────

export type PatchSessionAction =
  | { type: "hydrate"; session: PatchSession }
  | { type: "edit_file"; path: string; content: string; language?: string | null }
  | { type: "add_file"; path: string; content?: string; language?: string | null }
  | { type: "delete_file"; path: string }
  | { type: "discard_working" }
  | { type: "toggle_hunk"; path: string; hunkId: string; baseVersion: number; decision?: PatchHunkDecision }
  | { type: "commit"; origin: PatchRevisionOrigin; summary?: string; expectedBaseVersion?: number; now?: string }
  | { type: "rollback"; targetVersion: number; expectedBaseVersion?: number; summary?: string; now?: string }
  | { type: "set_status"; status: PatchSession["status"]; conflictVersion?: number | null };

export function patchSessionReducer(state: PatchSession, action: PatchSessionAction): PatchSession {
  switch (action.type) {
    case "hydrate":
      return action.session;
    case "edit_file":
      return updateWorkingFile(state, action.path, action.content, action.language);
    case "add_file":
      return addWorkingFile(state, action.path, action.content, action.language);
    case "delete_file":
      return deleteWorkingFile(state, action.path);
    case "discard_working":
      return discardWorkingEdits(state);
    case "toggle_hunk":
      return toggleHunkDecision(state, action.path, action.hunkId, action.baseVersion, action.decision);
    case "commit":
      return commitWorkingEdits(state, {
        origin: action.origin,
        summary: action.summary,
        expectedBaseVersion: action.expectedBaseVersion,
        now: action.now,
      }).session;
    case "rollback":
      return rollbackPatchSession(state, action.targetVersion, {
        expectedBaseVersion: action.expectedBaseVersion,
        summary: action.summary,
        now: action.now,
      }).session;
    case "set_status":
      return {
        ...state,
        status: action.status,
        conflictVersion: action.conflictVersion === undefined ? state.conflictVersion : action.conflictVersion,
      };
  }
}

// ── Serialization for Artifact-backed persistence (zero Prisma schema drift) ─

export interface StoredPatchRevisionPayload {
  schema: "alevr.patch-session.v1";
  title: string;
  targetKind: PatchTargetKind;
  origin: PatchRevisionOrigin;
  summary: string;
  restoredFromVersion?: number | null;
  sourceMessageId?: string | null;
  sourceBlockIndex?: number | null;
  files: Record<string, { path: string; language?: string | null; content: string }>;
}

export function serializePatchRevisionPayload(payload: StoredPatchRevisionPayload): string {
  return JSON.stringify(payload);
}

export function parsePatchRevisionPayload(raw: string): StoredPatchRevisionPayload | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredPatchRevisionPayload>;
    if (!parsed || parsed.schema !== "alevr.patch-session.v1" || !parsed.files || typeof parsed.files !== "object") {
      return null;
    }
    return {
      schema: "alevr.patch-session.v1",
      title: typeof parsed.title === "string" && parsed.title.trim() ? parsed.title : "Patch session",
      targetKind: parsed.targetKind === "code_repo" || parsed.targetKind === "artifact" ? parsed.targetKind : "virtual_workspace",
      origin:
        parsed.origin === "manual_edit" ||
        parsed.origin === "ai_patch" ||
        parsed.origin === "hunk_revert" ||
        parsed.origin === "rollback"
          ? parsed.origin
          : "promoted",
      summary: typeof parsed.summary === "string" ? parsed.summary : "",
      restoredFromVersion: typeof parsed.restoredFromVersion === "number" ? parsed.restoredFromVersion : null,
      sourceMessageId: typeof parsed.sourceMessageId === "string" ? parsed.sourceMessageId : null,
      sourceBlockIndex: typeof parsed.sourceBlockIndex === "number" ? parsed.sourceBlockIndex : null,
      files: parsed.files,
    };
  } catch {
    return null;
  }
}

/** Rehydrate a `PatchSession` from an owned `Artifact` row whose versions store `StoredPatchRevisionPayload`. */
export function hydratePatchSessionFromStoredArtifact(row: {
  id: string;
  identifier: string;
  title: string;
  conversationId: string | null;
  currentVersion: number;
  createdAt: Date | string;
  updatedAt: Date | string;
  versions: Array<{ version: number; content: string; origin: string | null; createdAt: Date | string }>;
}): PatchSession | null {
  const sorted = [...row.versions].sort((a, b) => a.version - b.version);
  if (sorted.length === 0) return null;

  const revisions: PatchRevision[] = [];
  let prevFiles: Record<string, PatchFileSnapshot> = {};
  let targetKind: PatchTargetKind = "virtual_workspace";

  for (const ver of sorted) {
    const parsed = parsePatchRevisionPayload(ver.content);
    if (!parsed) return null;
    targetKind = parsed.targetKind;
    const files: Record<string, PatchFileSnapshot> = {};
    for (const [k, f] of Object.entries(parsed.files)) {
      const safe = sanitizeWorkspacePath(f.path || k);
      if (!safe) continue;
      files[safe] = makeFileSnapshot(safe, f.content, f.language);
    }
    const diff = buildMultiFileDiff(prevFiles, files);
    const createdAt = typeof ver.createdAt === "string" ? ver.createdAt : ver.createdAt.toISOString();
    revisions.push({
      id: `${row.id}:v${ver.version}`,
      version: ver.version,
      parentVersion: revisions.length > 0 ? revisions[revisions.length - 1].version : null,
      restoredFromVersion: parsed.restoredFromVersion ?? null,
      origin: parsed.origin,
      summary: parsed.summary || `Version ${ver.version}`,
      sourceMessageId: parsed.sourceMessageId ?? null,
      sourceBlockIndex: parsed.sourceBlockIndex ?? null,
      files,
      unifiedDiff: diff.unifiedDiff,
      stats: diff.stats,
      createdAt,
    });
    prevFiles = files;
  }

  const head = revisions[revisions.length - 1];
  const createdIso = typeof row.createdAt === "string" ? row.createdAt : row.createdAt.toISOString();
  const updatedIso = typeof row.updatedAt === "string" ? row.updatedAt : row.updatedAt.toISOString();

  return {
    id: row.id,
    conversationId: row.conversationId,
    title: row.title,
    targetKind,
    artifactId: row.id,
    artifactIdentifier: row.identifier,
    baseVersion: revisions[0].version,
    currentVersion: head.version,
    revisions,
    workingFiles: cloneFileMap(head.files),
    hunkDecisions: {},
    dirty: false,
    status: "idle",
    conflictVersion: null,
    createdAt: createdIso,
    updatedAt: updatedIso,
  };
}
