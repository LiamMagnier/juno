/**
 * Typed frontend stream-event folding adapter for Phase 2 + Phase 3 (`harness-lead`)
 * + Phase 5 (`orbit-lead`).
 *
 * Folds additive `plan`, `patch`, and `verification` payloads carried on
 * `ClientActivityEvent` (without breaking `juno-chat-wire-v1.schema.json`) as
 * well as Code v2 `TurnItem`s into normalized, zero-CLS view models, and defines
 * the `OrbitPaneAdapter` interface consumed by `WorkspaceTerminalPane` and
 * `WorkspaceRightPane`.
 */

import type { ClientActivityEvent } from "@/types/chat";
import type { FileChangeEntry, TurnItem } from "@/lib/code-v2/contracts";

// ── Harness structured stream views (Phase 3 contract) ───────────────────────

export type PlanStepState = "pending" | "in_progress" | "completed" | "failed" | "skipped";

export interface PlanStreamStep {
  id: string;
  text: string;
  status: PlanStepState;
}

export interface PlanStreamView {
  planId: string;
  title?: string;
  steps: PlanStreamStep[];
  awaitingApproval?: boolean;
  completedCount: number;
  totalCount: number;
}

export type VerificationKind = "test" | "lint" | "typecheck" | "build" | "check";
export type VerificationStatus = "running" | "passed" | "failed" | "skipped";

export interface VerificationStreamView {
  runId: string;
  kind: VerificationKind;
  status: VerificationStatus;
  summary: string;
  passed?: number;
  failed?: number;
  skipped?: number;
  durationMs?: number;
  output?: string;
  command?: string;
}

export interface PatchStreamFile {
  path: string;
  change: "add" | "modify" | "delete" | "rename";
  operation?: "create" | "modify" | "delete";
  diff: string;
  additions: number;
  deletions: number;
  addedLines?: number;
  removedLines?: number;
  /** Optional full file content for live multi-file PatchSession hydration & preview. */
  content?: string;
  /** Optional language tag for syntax highlighting in PatchFilesPane. */
  language?: string | null;
}

export type WorkspaceOperationStatus =
  | "running"
  | "created"
  | "modified"
  | "deleted"
  | "read"
  | "error";

export type WorkspaceFileOperation = "enter" | "list" | "read" | "create" | "modify" | "delete";

export interface WorkspaceStepStreamView {
  id: string;
  callId?: string;
  toolName?: string;
  operation: WorkspaceFileOperation;
  status: WorkspaceOperationStatus;
  label: string;
  path?: string;
  addedLines?: number;
  removedLines?: number;
  detail?: string;
  durationMs?: number;
}

export interface PatchStreamView {
  callId: string;
  sessionId?: string;
  title?: string;
  version?: number;
  files: PatchStreamFile[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface HarnessTransitionView {
  mode: "code" | "work";
  /** Target mode alias (`"code" | "work"`) matching `mode`. */
  to: "code" | "work";
  label: string;
  title?: string;
  stack?: string;
  detail: string;
  modelChosen: boolean;
  escalatedFrom: "chat" | "code" | "work" | null;
  suggestedPaneTab: "files" | "diff" | "terminal" | "preview" | "activity" | null;
}

export type OrbitMissionStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export interface OrbitMissionStreamView {
  sessionId: string;
  title: string;
  status: OrbitMissionStatus;
  where?: string | null;
  orbitUrl: string;
  agentName?: string | null;
  activeStep?: string | null;
  sandboxPosture?: string | null;
}

export interface FoldedStreamTechnicalState {
  plans: PlanStreamView[];
  verifications: VerificationStreamView[];
  patches: PatchStreamView[];
  workspaceSteps?: WorkspaceStepStreamView[];
  modeTransition?: HarnessTransitionView | null;
  orbitMissions?: OrbitMissionStreamView[];
  hasTechnicalContent: boolean;
}

export interface AdditivePatchPayload {
  callId?: string;
  sessionId?: string;
  title?: string;
  version?: number;
  files?: Array<{
    path: string;
    change?: "add" | "modify" | "delete" | "rename" | "created" | "modified" | "deleted" | "moved";
    operation?: "create" | "modify" | "delete";
    diff?: string;
    additions?: number;
    deletions?: number;
    addedLines?: number;
    removedLines?: number;
    content?: string;
    language?: string | null;
  }>;
}

export interface AdditiveWorkspaceStepPayload {
  id?: string;
  callId?: string;
  toolName?: string;
  operation?: WorkspaceFileOperation;
  status?: WorkspaceOperationStatus;
  label?: string;
  path?: string;
  addedLines?: number;
  removedLines?: number;
  detail?: string;
  durationMs?: number;
}

/**
 * Optional additive fields that `harness-lead` may attach onto `ClientActivityEvent`
 * without altering any required `StreamChunk` or native-decoded key.
 */
export interface AdditiveActivityStreamFields {
  plan?: {
    planId?: string;
    title?: string;
    steps?: Array<{ id?: string; text: string; status: string }>;
    awaitingApproval?: boolean;
  };
  patch?: string | AdditivePatchPayload;
  workspaceStep?: AdditiveWorkspaceStepPayload;
  verification?: {
    runId?: string;
    kind?: string;
    status?: string;
    summary?: string;
    passed?: number;
    failed?: number;
    skipped?: number;
    durationMs?: number;
    output?: string;
    command?: string;
  };
  harness?: {
    mode?: string;
    harnessMode?: string;
    confidence?: number;
    escalatedFrom?: string | null;
    overridden?: boolean;
    modelChosen?: boolean;
    suggestedPaneTab?: string | null;
    autoOpenPane?: boolean;
    wantsProjectWorkspace?: boolean;
  };
  orbitMission?: {
    sessionId?: string;
    title?: string;
    status?: string;
    where?: string | null;
    orbitUrl?: string;
    agentName?: string | null;
    activeStep?: string | null;
    sandboxPosture?: string | null;
  };
}

export type ExtendedActivityEvent = Omit<ClientActivityEvent, "patch"> &
  Partial<AdditiveActivityStreamFields>;

function normalizeStepStatus(raw: string): PlanStepState {
  if (raw === "completed" || raw === "done") return "completed";
  if (raw === "in_progress" || raw === "active" || raw === "running") return "in_progress";
  if (raw === "failed" || raw === "error") return "failed";
  if (raw === "skipped" || raw === "cancelled") return "skipped";
  return "pending";
}

function normalizeVerificationKind(raw: string | undefined): VerificationKind {
  if (raw === "test" || raw === "lint" || raw === "typecheck" || raw === "build") return raw;
  return "check";
}

function normalizePatchChange(
  raw: string | undefined,
): PatchStreamFile["change"] {
  if (raw === "add" || raw === "created") return "add";
  if (raw === "delete" || raw === "deleted") return "delete";
  if (raw === "rename" || raw === "moved") return "rename";
  return "modify";
}

function normalizeVerificationStatus(raw: string | undefined): VerificationStatus {
  if (raw === "passed" || raw === "ok" || raw === "succeeded") return "passed";
  if (raw === "failed" || raw === "error") return "failed";
  if (raw === "skipped") return "skipped";
  return "running";
}

function normalizeOrbitMissionStatus(raw: string | undefined): OrbitMissionStatus {
  if (
    raw === "queued" ||
    raw === "running" ||
    raw === "waiting_approval" ||
    raw === "paused" ||
    raw === "completed" ||
    raw === "failed" ||
    raw === "cancelled"
  ) {
    return raw;
  }
  if (raw === "waiting_input") return "waiting_approval";
  if (raw === "preparing") return "queued";
  return "running";
}

function normalizePaneTab(
  raw: string | null | undefined,
): HarnessTransitionView["suggestedPaneTab"] {
  if (
    raw === "files" ||
    raw === "diff" ||
    raw === "terminal" ||
    raw === "preview" ||
    raw === "activity"
  ) {
    return raw;
  }
  return null;
}

const BOILERPLATE_PLAN_TITLES: ReadonlySet<string> = new Set([
  "Inspect relevant files and existing tests",
  "Apply targeted edits while preserving invariants",
  "Verify changes with lint, typecheck, and test suite",
  "Gather required context and validate constraints",
  "Execute bounded tool actions under approval policy",
  "Verify deliverables against goal criteria",
  "Analyze request and constraints",
  "Produce verified response",
]);

/**
 * Returns true when every step in a plan matches the hardcoded deterministic
 * boilerplate template strings from `planner.ts`.
 */
export function isBoilerplateStreamPlan(
  plan: Pick<PlanStreamView, "steps">,
): boolean {
  if (!plan.steps || plan.steps.length === 0) return true;
  return plan.steps.every((s) => BOILERPLATE_PLAN_TITLES.has(s.text.trim()));
}

function normalizeWorkspaceOperation(
  raw: string | undefined,
  toolName?: string,
): WorkspaceFileOperation {
  if (
    raw === "enter" ||
    raw === "list" ||
    raw === "read" ||
    raw === "create" ||
    raw === "modify" ||
    raw === "delete"
  ) {
    return raw;
  }
  if (toolName === "enter_code_workspace") return "enter";
  if (toolName === "workspace_list_files") return "list";
  if (toolName === "workspace_read_file") return "read";
  if (toolName === "workspace_edit_file") return "modify";
  if (toolName === "workspace_delete_file") return "delete";
  return "create";
}

function normalizeWorkspaceStepStatus(
  raw: string | undefined,
  operation: WorkspaceFileOperation,
): WorkspaceOperationStatus {
  if (
    raw === "running" ||
    raw === "created" ||
    raw === "modified" ||
    raw === "deleted" ||
    raw === "read" ||
    raw === "error"
  ) {
    return raw;
  }
  if (operation === "delete") return "deleted";
  if (operation === "modify") return "modified";
  if (operation === "read" || operation === "list" || operation === "enter") return "read";
  return "created";
}

function formatWorkspaceStepLabel(
  operation: WorkspaceFileOperation,
  status: WorkspaceOperationStatus,
  path?: string,
  addedLines?: number,
  removedLines?: number,
): string {
  const delta =
    addedLines !== undefined || removedLines !== undefined
      ? (() => {
          const a = addedLines ?? 0;
          const r = removedLines ?? 0;
          if (a > 0 && r > 0) return ` (+${a} / -${r})`;
          if (a > 0) return ` (+${a})`;
          if (r > 0) return ` (-${r})`;
          return "";
        })()
      : "";
  if (status === "running") {
    if (operation === "enter") return path ? `Opening ${path}` : "Opening Code Workspace";
    if (operation === "list") return "Listing workspace files";
    if (operation === "read") return path ? `Reading ${path}` : "Reading workspace file";
    if (operation === "delete") return path ? `Deleting ${path}` : "Deleting file";
    if (operation === "modify") return path ? `Editing ${path}` : "Editing file";
    return path ? `Creating ${path}` : "Writing file";
  }
  if (status === "error") {
    return path ? `Failed on ${path}` : "Workspace action failed";
  }
  if (operation === "enter") return path ? `Opened ${path}` : "Code Workspace ready";
  if (operation === "list") return "Listed workspace files";
  if (operation === "read") return path ? `Read ${path}` : "Read workspace file";
  if (operation === "delete") return path ? `Deleted ${path}${delta}` : `Deleted file${delta}`;
  if (operation === "modify" || status === "modified") {
    return path ? `Modified ${path}${delta}` : `Modified file${delta}`;
  }
  return path ? `Created ${path}${delta}` : `Created file${delta}`;
}

function extractPathFromToolArgs(rawArgs: string | undefined): string | undefined {
  if (!rawArgs) return undefined;
  try {
    const parsed = JSON.parse(rawArgs) as { path?: unknown; title?: unknown };
    if (typeof parsed.path === "string" && parsed.path.trim()) return parsed.path.trim();
    if (typeof parsed.title === "string" && parsed.title.trim()) return parsed.title.trim();
  } catch {
    const match = rawArgs.match(/"path"\s*:\s*"([^"]+)"/);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

const WORKSPACE_TOOL_NAMES: ReadonlySet<string> = new Set([
  "enter_code_workspace",
  "workspace_list_files",
  "workspace_read_file",
  "workspace_write_file",
  "workspace_edit_file",
  "workspace_delete_file",
]);

function extractWorkspaceTitleAndStack(
  title: string | undefined,
  detail: string | undefined,
): { title?: string; stack?: string } {
  let cleanTitle: string | undefined;
  let stack: string | undefined;
  if (title && title.startsWith("Code Workspace · ")) {
    cleanTitle = title.slice("Code Workspace · ".length).trim() || undefined;
  }
  if (detail && detail.includes("· multi-file project workspace")) {
    stack = detail.split("· multi-file project workspace")[0]?.trim() || undefined;
  }
  return { title: cleanTitle, stack };
}

/**
 * Fold an array of `ClientActivityEvent` rows (including additive harness
 * `plan`, `patch`, `verification`, `harness`, and `orbitMission` entries)
 * into deduplicated, ordered view models for zero-CLS technical UI rendering.
 */
export function foldActivityStreamEvents(
  events: readonly (ClientActivityEvent | ExtendedActivityEvent)[] | undefined
): FoldedStreamTechnicalState {
  if (!events || events.length === 0) {
    return {
      plans: [],
      verifications: [],
      patches: [],
      workspaceSteps: [],
      modeTransition: null,
      orbitMissions: [],
      hasTechnicalContent: false,
    };
  }

  const plansById = new Map<string, PlanStreamView>();
  const verificationsById = new Map<string, VerificationStreamView>();
  const patchesById = new Map<string, PatchStreamView>();
  const orbitMissionsById = new Map<string, OrbitMissionStreamView>();
  const workspaceSteps: WorkspaceStepStreamView[] = [];
  let modeTransition: HarnessTransitionView | null = null;
  let lastModeTitle: string | undefined;
  let lastModeStack: string | undefined;

  const upsertWorkspaceStep = (incoming: WorkspaceStepStreamView) => {
    // 1. Exact id or callId match updates in place.
    const byCallOrId = workspaceSteps.findIndex(
      (s) =>
        s.id === incoming.id ||
        (incoming.callId !== undefined && s.callId !== undefined && s.callId === incoming.callId),
    );
    if (byCallOrId !== -1) {
      const prev = workspaceSteps[byCallOrId];
      // Never downgrade a settled step (with line counts) back to running.
      if (prev.status !== "running" && incoming.status === "running") return;
      workspaceSteps[byCallOrId] = {
        ...prev,
        ...incoming,
        id: prev.id,
        path: incoming.path ?? prev.path,
        addedLines: incoming.addedLines ?? prev.addedLines,
        removedLines: incoming.removedLines ?? prev.removedLines,
        detail: incoming.detail ?? prev.detail,
        durationMs: incoming.durationMs ?? prev.durationMs,
      };
      return;
    }

    // 2. When a completed workspaceStep/patch arrives with a different callId
    //    (e.g. tool-internal `wsc_...` vs provider `call_...`), reconcile the
    //    most recent running entry for the same path or operation in place.
    if (incoming.status !== "running") {
      for (let i = workspaceSteps.length - 1; i >= 0; i -= 1) {
        const prev = workspaceSteps[i];
        if (prev.status !== "running") continue;
        const samePath = Boolean(incoming.path && prev.path && prev.path === incoming.path);
        const sameOpNoPath =
          !incoming.path && !prev.path && prev.operation === incoming.operation;
        const sameTool = Boolean(
          incoming.toolName && prev.toolName && prev.toolName === incoming.toolName && (!prev.path || prev.path === incoming.path),
        );
        if (samePath || sameOpNoPath || sameTool) {
          workspaceSteps[i] = {
            ...prev,
            ...incoming,
            id: prev.id,
            callId: prev.callId ?? incoming.callId,
            path: incoming.path ?? prev.path,
          };
          return;
        }
      }
    }

    // 3. Avoid duplicate settled step if an identical settled entry was just recorded
    //    (e.g. both workspace-code-tools `onPatchActivity` and standard `evt.tool` row).
    if (incoming.status !== "running") {
      const last = workspaceSteps[workspaceSteps.length - 1];
      if (
        last &&
        last.status === incoming.status &&
        last.operation === incoming.operation &&
        last.path === incoming.path &&
        (last.addedLines ?? 0) === (incoming.addedLines ?? 0) &&
        (last.removedLines ?? 0) === (incoming.removedLines ?? 0)
      ) {
        return;
      }
    }

    workspaceSteps.push(incoming);
  };

  for (const evt of events) {
    const ext = evt as ExtendedActivityEvent;

    if (ext.harness && (ext.harness.mode === "code" || ext.harness.mode === "work")) {
      const mode = ext.harness.mode;
      const escalatedFrom =
        ext.harness.escalatedFrom === "chat" ||
        ext.harness.escalatedFrom === "code" ||
        ext.harness.escalatedFrom === "work"
          ? ext.harness.escalatedFrom
          : null;
      const extracted = extractWorkspaceTitleAndStack(evt.title, evt.detail);
      if (extracted.title) lastModeTitle = extracted.title;
      if (extracted.stack) lastModeStack = extracted.stack;
      modeTransition = {
        mode,
        to: mode,
        label: mode === "code" ? "Code Workspace" : "Work · Orbit",
        ...(lastModeTitle ? { title: lastModeTitle } : {}),
        ...(lastModeStack ? { stack: lastModeStack } : {}),
        detail:
          evt.detail ||
          evt.title ||
          (mode === "code" ? "Multi-file project workspace engaged" : "Autonomous Orbit execution engaged"),
        modelChosen: ext.harness.modelChosen === true,
        escalatedFrom,
        suggestedPaneTab: normalizePaneTab(ext.harness.suggestedPaneTab),
      };
    }

    if (ext.orbitMission && typeof ext.orbitMission.sessionId === "string" && ext.orbitMission.sessionId.trim()) {
      const sessionId = ext.orbitMission.sessionId.trim();
      orbitMissionsById.set(sessionId, {
        sessionId,
        title: ext.orbitMission.title?.trim() || evt.title || "Orbit mission",
        status: normalizeOrbitMissionStatus(ext.orbitMission.status),
        where: ext.orbitMission.where ?? null,
        orbitUrl: ext.orbitMission.orbitUrl || `/work/${sessionId}`,
        agentName: ext.orbitMission.agentName ?? null,
        activeStep: ext.orbitMission.activeStep ?? null,
        sandboxPosture: ext.orbitMission.sandboxPosture ?? null,
      });
    }

    if (ext.plan && Array.isArray(ext.plan.steps) && ext.plan.steps.length > 0) {
      const planId = ext.plan.planId || evt.id;
      const steps: PlanStreamStep[] = ext.plan.steps.map((s, idx) => ({
        id: s.id || `${planId}:${idx}`,
        text: s.text,
        status: normalizeStepStatus(s.status),
      }));
      plansById.set(planId, {
        planId,
        title: ext.plan.title || evt.title || undefined,
        steps,
        awaitingApproval: Boolean(ext.plan.awaitingApproval),
        completedCount: steps.filter((s) => s.status === "completed").length,
        totalCount: steps.length,
      });
    }

    if (ext.verification) {
      const runId = ext.verification.runId || evt.id;
      verificationsById.set(runId, {
        runId,
        kind: normalizeVerificationKind(ext.verification.kind),
        status: normalizeVerificationStatus(ext.verification.status),
        summary: ext.verification.summary || evt.title || "Verification",
        passed: ext.verification.passed,
        failed: ext.verification.failed,
        skipped: ext.verification.skipped,
        durationMs: ext.verification.durationMs,
        output: ext.verification.output,
        command: ext.verification.command,
      });
    } else if (evt.tool?.run && (evt.tool.name === "check_run" || evt.tool.name === "run_code")) {
      const run = evt.tool.run;
      const status: VerificationStatus =
        evt.tool.phase === "running" || evt.tool.phase === "queued"
          ? "running"
          : run.exitCode === 0 || evt.tool.status === "ok"
            ? "passed"
            : "failed";
      verificationsById.set(run.runId || evt.id, {
        runId: run.runId || evt.id,
        kind: evt.tool.name === "check_run" ? "check" : "test",
        status,
        summary: evt.title || (run.language ? `${run.language} run` : "Command run"),
        durationMs: run.durationMs ?? evt.tool.durationMs,
        output:
          evt.tool.progress?.lines.map((l) => l.text).join("\n") ||
          evt.tool.result ||
          undefined,
      });
    }

    const rawPatch = ext.patch;
    if (rawPatch && typeof rawPatch === "object" && Array.isArray(rawPatch.files)) {
      const callId = rawPatch.callId || evt.id;
      const files: PatchStreamFile[] = rawPatch.files.map((f) => {
        const change = normalizePatchChange(f.change);
        const additions = f.addedLines ?? f.additions ?? 0;
        const deletions = f.removedLines ?? f.deletions ?? 0;
        const operation =
          f.operation ??
          (change === "add" ? "create" : change === "delete" ? "delete" : "modify");
        return {
          path: f.path,
          change,
          operation,
          diff: f.diff ?? "",
          additions,
          deletions,
          addedLines: additions,
          removedLines: deletions,
          ...(typeof f.content === "string" ? { content: f.content } : {}),
          ...(f.language !== undefined ? { language: f.language } : {}),
        };
      });
      patchesById.set(callId, {
        callId,
        sessionId: rawPatch.sessionId,
        ...(rawPatch.title ? { title: rawPatch.title } : {}),
        ...(typeof rawPatch.version === "number" ? { version: rawPatch.version } : {}),
        files,
        totalAdditions: files.reduce((sum, f) => sum + f.additions, 0),
        totalDeletions: files.reduce((sum, f) => sum + f.deletions, 0),
      });

      // If no explicit workspaceStep rode alongside this patch, synthesize clean live file steps.
      if (!ext.workspaceStep) {
        for (const f of files) {
          const op: WorkspaceFileOperation = f.operation ?? (f.change === "add" ? "create" : f.change === "delete" ? "delete" : "modify");
          const status: WorkspaceOperationStatus =
            op === "create" ? "created" : op === "delete" ? "deleted" : "modified";
          upsertWorkspaceStep({
            id: `${callId}:${f.path}`,
            callId,
            operation: op,
            status,
            label: formatWorkspaceStepLabel(op, status, f.path, f.additions, f.deletions),
            path: f.path,
            addedLines: f.additions,
            removedLines: f.deletions,
          });
        }
      }
    }

    if (ext.workspaceStep) {
      const ws = ext.workspaceStep;
      const operation = normalizeWorkspaceOperation(ws.operation, ws.toolName);
      const status = normalizeWorkspaceStepStatus(ws.status, operation);
      upsertWorkspaceStep({
        id: ws.id || ws.callId || evt.id,
        callId: ws.callId,
        toolName: ws.toolName,
        operation,
        status,
        label:
          ws.label?.trim() ||
          evt.title?.trim() ||
          formatWorkspaceStepLabel(operation, status, ws.path, ws.addedLines, ws.removedLines),
        path: ws.path,
        addedLines: ws.addedLines,
        removedLines: ws.removedLines,
        detail: ws.detail ?? evt.detail,
        durationMs: ws.durationMs,
      });
    } else if (evt.tool && WORKSPACE_TOOL_NAMES.has(evt.tool.name)) {
      const toolName = evt.tool.name;
      const operation = normalizeWorkspaceOperation(undefined, toolName);
      const path = extractPathFromToolArgs(evt.tool.args);
      const isPending =
        evt.tool.phase === "queued" ||
        evt.tool.phase === "running" ||
        evt.tool.resultNote === "pending";
      const status: WorkspaceOperationStatus = isPending
        ? "running"
        : evt.tool.status === "failed"
          ? "error"
          : normalizeWorkspaceStepStatus(undefined, operation);
      upsertWorkspaceStep({
        id: evt.id,
        toolName,
        operation,
        status,
        label: evt.title?.trim() || formatWorkspaceStepLabel(operation, status, path),
        path,
        detail: evt.detail,
        durationMs: evt.tool.durationMs,
      });
    }
  }

  const plans = [...plansById.values()];
  const verifications = [...verificationsById.values()];
  const patches = [...patchesById.values()];
  const orbitMissions = [...orbitMissionsById.values()];
  return {
    plans,
    verifications,
    patches,
    workspaceSteps,
    modeTransition,
    orbitMissions,
    hasTechnicalContent:
      plans.length > 0 ||
      verifications.length > 0 ||
      patches.length > 0 ||
      workspaceSteps.length > 0 ||
      modeTransition !== null ||
      orbitMissions.length > 0,
  };
}

/**
 * Fold Code v2 `TurnItem`s into the exact same normalized plan/verification/patch
 * view models so Chat and Code render identical zero-CLS technical components.
 */
export function foldTurnItemsToStreamViews(items: readonly TurnItem[]): FoldedStreamTechnicalState {
  const plans: PlanStreamView[] = [];
  const verifications: VerificationStreamView[] = [];
  const patches: PatchStreamView[] = [];

  for (const item of items) {
    if (item.kind === "plan" && item.steps && item.steps.length > 0) {
      const steps: PlanStreamStep[] = item.steps.map((s, idx) => ({
        id: `${item.id}:${idx}`,
        text: s.text,
        status: normalizeStepStatus(s.status),
      }));
      plans.push({
        planId: item.id,
        title: item.text?.split("\n")[0] || "Plan",
        steps,
        awaitingApproval: item.awaitingApproval,
        completedCount: steps.filter((s) => s.status === "completed").length,
        totalCount: steps.length,
      });
    } else if (item.kind === "todo_list" && item.todos.length > 0) {
      const steps: PlanStreamStep[] = item.todos.map((t, idx) => ({
        id: t.id || `${item.id}:${idx}`,
        text: t.text,
        status: normalizeStepStatus(t.status),
      }));
      plans.push({
        planId: item.id,
        title: "Tasks",
        steps,
        completedCount: steps.filter((s) => s.status === "completed").length,
        totalCount: steps.length,
      });
    } else if (item.kind === "command_execution" && /\b(test|vitest|jest|pytest|tsc|eslint|lint|build|check)\b/i.test(item.command)) {
      const kind: VerificationKind = /\blint|eslint\b/i.test(item.command)
        ? "lint"
        : /\btsc|typecheck\b/i.test(item.command)
          ? "typecheck"
          : /\bbuild\b/i.test(item.command)
            ? "build"
            : "test";
      const status: VerificationStatus =
        item.status === "running" || item.status === "pending"
          ? "running"
          : item.exitCode === 0 || item.status === "completed"
            ? "passed"
            : "failed";
      verifications.push({
        runId: item.id,
        kind,
        status,
        summary: item.command,
        command: item.command,
        durationMs: item.durationMs,
        output: item.output,
      });
    } else if (item.kind === "file_change" && item.changes.length > 0) {
      const files: PatchStreamFile[] = item.changes.map((c: FileChangeEntry) => ({
        path: c.path,
        change: c.change,
        diff: c.diff ?? "",
        additions: c.additions ?? 0,
        deletions: c.deletions ?? 0,
      }));
      patches.push({
        callId: item.callId,
        files,
        totalAdditions: files.reduce((sum, f) => sum + f.additions, 0),
        totalDeletions: files.reduce((sum, f) => sum + f.deletions, 0),
      });
    }
  }

  return {
    plans,
    verifications,
    patches,
    workspaceSteps: [],
    hasTechnicalContent: plans.length > 0 || verifications.length > 0 || patches.length > 0,
  };
}

// ── Orbit live sandbox pane contract (Phase 5) ──────────────────────────────

export type OrbitSandboxStatus =
  | "provisioning"
  | "running"
  | "paused"
  | "stopped"
  | "killed"
  | "error"
  | "offline";

export interface OrbitSandboxTelemetry {
  cpuPct?: number;
  memoryMb?: number;
  memoryLimitMb?: number;
  pids?: number;
  diskMb?: number;
  ttlRemainingSec?: number;
  egressCutOff?: boolean;
}

export interface OrbitLogChunk {
  id?: string;
  stream: "stdout" | "stderr" | "system";
  text: string;
  ts: string;
}

export interface OrbitFileChangeEvent {
  path: string;
  change: "add" | "modify" | "delete";
  diff?: string;
  ts?: string;
}

export interface OrbitPaneControls {
  pause(): Promise<void>;
  resume(): Promise<void>;
  snapshot?(): Promise<string>;
  destroy(): Promise<void>;
  sendTerminalInput?(data: string): void;
  resizeTerminal?(cols: number, rows: number): void;
}

/**
 * Contract consumed by `WorkspaceTerminalPane` and `WorkspaceRightPane` for
 * live Orbit isolated sandbox integration (Phase 5 `orbit-lead`).
 */
export interface OrbitPaneAdapter {
  sandboxId: string;
  label?: string;
  status: OrbitSandboxStatus;
  telemetry?: OrbitSandboxTelemetry;
  initialLogs?: readonly OrbitLogChunk[];
  subscribeLogs(cb: (chunk: OrbitLogChunk) => void): () => void;
  subscribeFileEvents?(cb: (evt: OrbitFileChangeEvent) => void): () => void;
  controls: OrbitPaneControls;
  previewUrl?: string | null;
}
