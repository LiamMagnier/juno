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
  diff: string;
  additions: number;
  deletions: number;
  /** Optional full file content for live multi-file PatchSession hydration & preview. */
  content?: string;
  /** Optional language tag for syntax highlighting in PatchFilesPane. */
  language?: string | null;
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
  label: string;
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
    diff?: string;
    additions?: number;
    deletions?: number;
    content?: string;
    language?: string | null;
  }>;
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
      modeTransition: null,
      orbitMissions: [],
      hasTechnicalContent: false,
    };
  }

  const plansById = new Map<string, PlanStreamView>();
  const verificationsById = new Map<string, VerificationStreamView>();
  const patchesById = new Map<string, PatchStreamView>();
  const orbitMissionsById = new Map<string, OrbitMissionStreamView>();
  let modeTransition: HarnessTransitionView | null = null;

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
      modeTransition = {
        mode,
        label: mode === "code" ? "Code Workspace" : "Work · Orbit",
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
      const files: PatchStreamFile[] = rawPatch.files.map((f) => ({
        path: f.path,
        change: normalizePatchChange(f.change),
        diff: f.diff ?? "",
        additions: f.additions ?? 0,
        deletions: f.deletions ?? 0,
        ...(typeof f.content === "string" ? { content: f.content } : {}),
        ...(f.language !== undefined ? { language: f.language } : {}),
      }));
      patchesById.set(callId, {
        callId,
        sessionId: rawPatch.sessionId,
        ...(rawPatch.title ? { title: rawPatch.title } : {}),
        ...(typeof rawPatch.version === "number" ? { version: rawPatch.version } : {}),
        files,
        totalAdditions: files.reduce((sum, f) => sum + f.additions, 0),
        totalDeletions: files.reduce((sum, f) => sum + f.deletions, 0),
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
    modeTransition,
    orbitMissions,
    hasTechnicalContent:
      plans.length > 0 ||
      verifications.length > 0 ||
      patches.length > 0 ||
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
