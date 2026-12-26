/**
 * Unified Production Harness Turn Runtime.
 *
 * Wires the core `src/lib/harness/` kernel directly into Alevr's live turn
 * pipeline (`src/lib/chat/turn/run-turn.ts` + `src/lib/chat/turn/prompt.ts`)
 * so Chat, Code, and Work/Orbit execute on ONE shared runtime:
 *   - `classifyUnifiedIntent`      → deterministic mode & capability routing
 *   - `adaptModelRegistryContract` → live ModelCatalogPort & exact micro-USD rates
 *   - `createBudgetGuard`          → 4-axis token/cost/time/tool budget enforcement
 *   - `createHarnessTracer`        → secret-free structured trace spans
 *   - `createContextCompactor`     → cache-aware compaction & pinned-constraint audit
 *   - `projectHarnessActivityEvent`→ additive `plan` / `patch` / `verification` SSE rows
 *
 * Non-negotiable production invariants:
 *   1. NEVER mutates `baseSystemSections.stable` (cached prompt prefix stays 100% intact).
 *   2. Mode-aware execution guidance rides ONLY in the volatile turn context (`dynamicContext`).
 *   3. Zero raw tool/MCP dispatch sinks (`scripts/check-approval-dispatch.mjs` invariant).
 *   4. Zero module-level mutable state (`tests/process-state-guard.test.ts` invariant).
 *   5. Additive `ClientActivityEvent` metadata preserves `juno-chat-wire-v1.schema.json`.
 */

import type { StreamEffect } from "@/lib/chat/stream-accumulator";
import {
  createModelCatalogPort,
  resolveModelEntry,
  selectFallbackModel,
} from "@/lib/model-registry/harness-contract";
import { extractFencedCodeBlocks } from "@/lib/workspace/patch-apply";
import type {
  AdditivePatchPayload,
  AdditiveWorkspaceCommandPayload,
  AdditiveWorkspaceStepPayload,
  WorkspaceFileOperation,
  WorkspaceOperationStatus,
} from "@/lib/workspace/stream-events";
import type { ClientActivityEvent } from "@/types/chat";
import type { MessageForModel } from "@/types/llm";
import { createBudgetGuard, type BudgetGuard } from "./budget";
import {
  compactionTriggerTokens,
  createContextCompactor,
  type ContextCompactor,
  type ContextPrepareResult,
} from "./compactor";
import {
  classifyUnifiedIntent,
  extractRecentModesFromHistory,
  hasCodeFenceInText,
  readUnifiedHarnessActivityMeta,
  type UnifiedAttachmentHint,
  type UnifiedHarnessActivityMeta,
  type UnifiedIntentDecision,
  type UnifiedMode,
} from "./intent-router";
import { adaptModelRegistryContract, createHarnessPlanner, isBoilerplatePlanSteps } from "./planner";
import { projectHarnessActivityEvent } from "./protocol-bridge";
import { createHarnessTracer, type HarnessTracer } from "./trace";
import type {
  BudgetSnapshot,
  HarnessClock,
  HarnessEvent,
  HarnessMessage,
  HarnessPlan,
  ModelCatalogPort,
  ModelDescriptor,
  ModelPricingRates,
  PinnedConstraint,
  SandboxModifiedFile,
  TraceEvent,
  VerificationCheckKind,
  WorkspacePatchActivity,
  WorkspacePlanActivity,
  WorkspaceVerificationActivity,
} from "./types";

// ── Additive Activity Metadata (Wire-Safe) ──────────────────────────────────

export { readUnifiedHarnessActivityMeta, type UnifiedHarnessActivityMeta };

export interface OrbitMissionActivityMeta {
  sessionId: string;
  title: string;
  status: "queued" | "running" | "waiting_approval" | "paused" | "completed" | "failed" | "cancelled";
  where?: string | null;
  orbitUrl: string;
  agentName?: string | null;
  activeStep?: string | null;
  sandboxPosture?: string | null;
}

export type UnifiedAdditiveActivityEvent = Omit<ClientActivityEvent, "id" | "createdAt" | "patch"> & {
  plan?: WorkspacePlanActivity;
  patch?: string | WorkspacePatchActivity | AdditivePatchPayload;
  workspaceStep?: AdditiveWorkspaceStepPayload;
  workspaceCommand?: AdditiveWorkspaceCommandPayload;
  verification?: WorkspaceVerificationActivity;
  harness?: UnifiedHarnessActivityMeta;
  orbitMission?: OrbitMissionActivityMeta;
};

/**
 * Adapts an additive harness activity payload to `SseSender.sendActivity`'s
 * signature without modifying `src/types/chat.ts` or `juno-chat-wire-v1.schema.json`.
 * Shipped native Swift clients ignore unknown keys cleanly; web `ChatView` and
 * `foldActivityStreamEvents` consume `plan`, `patch`, `verification`, and `harness`.
 */
export function toAdditiveActivityEvent(
  event: UnifiedAdditiveActivityEvent,
): Omit<ClientActivityEvent, "id" | "createdAt"> {
  return event as Omit<ClientActivityEvent, "id" | "createdAt">;
}

// ── Volatile Mode-Aware Execution Guidance (Cache-Safe) ─────────────────────

export interface VolatileGuidanceOptions {
  workspaceName?: string | null;
  hasLocalFolder?: boolean;
  hasActiveSandbox?: boolean;
  workspaceToolsOn?: boolean;
  taskToolOn?: boolean;
  routineToolOn?: boolean;
}

/**
 * Builds concise mode-aware execution guidance for the turn's VOLATILE context
 * (`dynamicContext` — NEVER inserted into `baseSystemSections.stable`).
 *
 * Returns `""` in default `chat` mode so plain chat adds zero prompt overhead.
 */
export function buildVolatileHarnessGuidance(
  decision: UnifiedIntentDecision,
  opts: VolatileGuidanceOptions = {},
): string {
  if (decision.mode === "chat") return "";

  if (decision.mode === "code") {
    const scopeLine = opts.workspaceName
      ? `Active workspace: ${opts.workspaceName}.`
      : opts.hasLocalFolder
        ? "A synced local folder is mounted for this turn."
        : opts.workspaceToolsOn
          ? "A real multi-file Code project workspace is attached for this turn with tools: `workspace_list_files`, `workspace_read_file`, `workspace_write_file`, `workspace_edit_file`, `workspace_delete_file`, and `workspace_run_command`."
          : "Include explicit file paths on fenced code blocks or unified diffs so reversible PatchSession review opens cleanly.";
    const projectWorkspaceRules =
      opts.workspaceToolsOn && (decision.wantsProjectWorkspace || decision.explicitCodeRequest)
        ? [
            "Build a REAL structured multi-file project using `workspace_write_file` and `workspace_edit_file` (separate entry HTML/app files, modular stylesheets, modular JS/TS/React components, and `package.json`/`README.md` as appropriate) so the Code Workspace opens live with Files, Diff, 1-click Rollback, and Live Preview.",
            "Build incrementally — one clean file per `workspace_write_file` call: write `index.html` first so Live Preview opens immediately, then `styles.css`, then modular `app.js` / components (~80–250 lines per file) so every file streams into the Workspace in seconds with zero stalls.",
            "After writing or editing code, run real verification commands via `workspace_run_command` (e.g. `node --check app.js`, `node test.js`, `npm test`, `python3 main.py`), fix any errors reported in stdout/stderr, and re-run until checks pass.",
            "CRITICAL: Do NOT emit a single-file `<juno:artifact type=\"HTML\">` or `<juno:artifact type=\"REACT\">` tag for this request — write the project's actual files via `workspace_write_file` instead, then summarize the architecture, files created, and verification results in chat.",
            "For web projects, ensure the built-in multi-file preview renders cleanly out of the box (either `index.html` linking relative CSS/JS files in the workspace, or a React/TypeScript project with `src/App.tsx` + modular `src/components/*` + stylesheets).",
          ].join("\n")
        : opts.workspaceToolsOn
          ? "Prefer `workspace_list_files` / `workspace_read_file` to inspect existing workspace files, `workspace_write_file` / `workspace_edit_file` to persist reversible multi-file changes directly to the Code Workspace (one clean file per call, starting with `index.html` for web apps), and `workspace_run_command` to verify syntax, builds, and tests."
          : "";
    const transitionLine =
      decision.escalatedFrom === "chat"
        ? "This thread escalated smoothly from Chat into Code; keep prior conversation context intact."
        : "";
    return [
      "# Unified Harness · Code Execution",
      "Work methodically: inspect relevant code/context first, apply minimal targeted edits while preserving invariants, and verify with tests, typecheck, or lint before claiming completion.",
      scopeLine,
      projectWorkspaceRules,
      transitionLine,
    ]
      .filter(Boolean)
      .join("\n");
  }

  // decision.mode === "work"
  const workflowLine = decision.recurringSignal
    ? opts.routineToolOn
      ? "The request describes a recurring workflow: prefer `propose_routine` so the user confirms schedule and scope before automation runs."
      : "The request describes a recurring workflow: clarify cadence and outline the repeatable steps."
    : opts.taskToolOn
      ? "For long multi-step deliverables, browser/sandbox execution, or multi-connector orchestration, delegate via `start_task` when appropriate so Orbit runs with live telemetry and HITL destructive gates."
      : "Break deliverables into clear verifiable milestones, respect external-action approval gates, and promote finished outputs cleanly.";
  const transitionLine =
    decision.escalatedFrom === "chat"
      ? "This thread escalated smoothly from Chat into Work/Orbit; carry all prior conversation constraints forward."
      : "";
  return [
    "# Unified Harness · Work & Orbit Execution",
    workflowLine,
    opts.hasActiveSandbox ? "An isolated Orbit sandbox is active for this conversation." : "",
    transitionLine,
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Appends volatile harness guidance after the per-request `dynamicContext`
 * (date/time zone), guaranteeing the cached `systemStablePrefix` is untouched.
 */
export function mergeDynamicContextWithHarness(baseDynamicContext: string, volatileGuidance: string): string {
  const base = baseDynamicContext.trim();
  const extra = volatileGuidance.trim();
  if (!extra) return base;
  return base ? `${base}\n\n${extra}` : extra;
}

// ── Live Production Turn Controller ─────────────────────────────────────────

export interface UnifiedHarnessTurnOptions {
  runId: string;
  sessionId: string;
  requestId?: string | null;
  modelId: string;
  fastMode?: boolean;
  remainingBudgetMicroUsd?: number | null;
  message?: string | null;
  history?: readonly Pick<MessageForModel, "role" | "content" | "volatileTail">[];
  attachments?: readonly unknown[];
  hasWorkspaceTarget?: boolean;
  hasLocalFolder?: boolean;
  hasActivePatchSession?: boolean;
  hasActiveSandbox?: boolean;
  activeConnectorCount?: number;
  conversationKind?: "chat" | "code";
  workspaceName?: string | null;
  workspaceToolsOn?: boolean;
  taskToolOn?: boolean;
  routineToolOn?: boolean;
  explicitOverride?: UnifiedMode | null;
  precomputedIntent?: UnifiedIntentDecision;
  /** Full system prompt & cached stable prefix (read-only; NEVER mutated). */
  systemPrompt?: string;
  systemStablePrefix?: string;
  catalog?: ModelCatalogPort;
  compactor?: ContextCompactor;
  clock?: HarnessClock;
  traceSink?: (event: TraceEvent) => void;
  onActivity?: (event: UnifiedAdditiveActivityEvent) => void;
}

export interface UnifiedHarnessPrepareResult {
  decision: UnifiedIntentDecision;
  volatileGuidance: string;
  compaction: ContextPrepareResult;
  plan: HarnessPlan | null;
  modelDescriptor: ModelDescriptor | null;
}

export interface UnifiedHarnessTurnRuntime {
  readonly decision: UnifiedIntentDecision;
  readonly activeMode: UnifiedMode;
  readonly volatileGuidance: string;
  readonly catalog: ModelCatalogPort;
  readonly budgetGuard: BudgetGuard;
  readonly tracer: HarnessTracer;
  prepare(signal: AbortSignal): Promise<UnifiedHarnessPrepareResult>;
  composeDynamicContext(baseDynamicContext: string): string;
  promoteMode(
    target: "code" | "work",
    reason: string,
    extra?: {
      title?: string;
      detail?: string;
      orbitMission?: OrbitMissionActivityMeta;
    },
  ): void;
  switchModel(nextModelId: string): void;
  pauseClock(): () => void;
  recordUsage(
    usage: {
      input?: number | null;
      output?: number | null;
      promptTokens?: number | null;
      completionTokens?: number | null;
      reasoningTokens?: number | null;
      cacheRead?: number | null;
      cacheWrite?: number | null;
      cacheWrite5m?: number | null;
      cacheWrite1h?: number | null;
    },
    modelId: string,
    fast?: boolean,
  ): BudgetSnapshot;
  observeStreamEffect(effect: StreamEffect): void;
  complete(input: { assistantText: string; finishReason: string | null; ok: boolean }): void;
  finish(input: {
    outcome: "completed" | "partial" | "stopped" | "failed";
    finishReason?: string | null;
    errorCode?: string | null;
  }): readonly TraceEvent[];
}

const DEFAULT_FALLBACK_RATES: ModelPricingRates = {
  inputMicroUsdPerMTok: 1_000_000,
  outputMicroUsdPerMTok: 4_000_000,
  cacheReadMicroUsdPerMTok: 100_000,
};

function toAttachmentHints(raw: readonly unknown[] | undefined): UnifiedAttachmentHint[] {
  if (!raw || raw.length === 0) return [];
  const out: UnifiedAttachmentHint[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { fileName?: unknown; mimeType?: unknown; kind?: unknown };
    out.push({
      fileName: typeof rec.fileName === "string" ? rec.fileName : null,
      mimeType: typeof rec.mimeType === "string" ? rec.mimeType : null,
      kind: typeof rec.kind === "string" ? rec.kind : null,
    });
  }
  return out;
}

function classifyVerificationTool(toolName: string): VerificationCheckKind | null {
  const lower = toolName.toLowerCase();
  if (lower === "check_run" || lower === "run_code" || lower === "code_interpreter" || lower === "bash") {
    return "test";
  }
  if (/\b(typecheck|tsc)\b/.test(lower)) return "typecheck";
  if (/\b(lint|eslint)\b/.test(lower)) return "lint";
  if (/\b(build|compile)\b/.test(lower)) return "build";
  if (/\b(test|pytest|vitest|jest)\b/.test(lower)) return "test";
  return null;
}

function isFileEditTool(toolName: string): boolean {
  return /^(?:edit_file|write_file|edit_files|apply_patch|create_file|patch_file|local_write|write_local_file)$/i.test(
    toolName,
  );
}

function isWorkspaceProjectWriteTool(toolName: string): boolean {
  return /^(?:enter_code_workspace|workspace_write_file|workspace_edit_file|workspace_delete_file|workspace_run_command)$/i.test(
    toolName,
  );
}

function isWorkspaceCodeTool(toolName: string): boolean {
  return /^(?:enter_code_workspace|workspace_list_files|workspace_read_file|workspace_write_file|workspace_edit_file|workspace_delete_file|workspace_run_command)$/i.test(
    toolName,
  );
}

function workspaceOperationForTool(toolName: string): WorkspaceFileOperation {
  switch (toolName) {
    case "enter_code_workspace":
      return "enter";
    case "workspace_list_files":
      return "list";
    case "workspace_read_file":
      return "read";
    case "workspace_edit_file":
      return "modify";
    case "workspace_delete_file":
      return "delete";
    case "workspace_run_command":
      return "command";
    default:
      return "create";
  }
}

function extractWorkspaceArgPath(argsText: string | undefined): string | undefined {
  if (!argsText) return undefined;
  try {
    const parsed = JSON.parse(argsText) as { path?: unknown; title?: unknown };
    if (typeof parsed.path === "string" && parsed.path.trim()) return parsed.path.trim();
    if (typeof parsed.title === "string" && parsed.title.trim()) return parsed.title.trim();
  } catch {
    const match = argsText.match(/"(?:path|title)"\s*:\s*"([^"]+)"/);
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function extractWorkspaceArgCommand(argsText: string | undefined): { command?: string; cwd?: string } {
  if (!argsText) return {};
  try {
    const parsed = JSON.parse(argsText) as { command?: unknown; cwd?: unknown };
    return {
      ...(typeof parsed.command === "string" && parsed.command.trim() ? { command: parsed.command.trim() } : {}),
      ...(typeof parsed.cwd === "string" && parsed.cwd.trim() ? { cwd: parsed.cwd.trim() } : {}),
    };
  } catch {
    const match = argsText.match(/"command"\s*:\s*"([^"]+)"/);
    return match?.[1] ? { command: match[1] } : {};
  }
}

function parseLineCountsFromResult(
  resultText: string,
): { addedLines?: number; removedLines?: number; modified?: boolean } {
  const modified = /^(?:Updated|Edited|Modified)\b/i.test(resultText.trim());
  const addMatch = resultText.match(/\+(\d+)/);
  const remMatch = resultText.match(/[−-](\d+)/);
  return {
    ...(addMatch ? { addedLines: Number.parseInt(addMatch[1], 10) } : {}),
    ...(remMatch ? { removedLines: Number.parseInt(remMatch[1], 10) } : {}),
    modified,
  };
}

function formatLiveDelta(added?: number, removed?: number): string {
  const a = added ?? 0;
  const r = removed ?? 0;
  if (a > 0 && r > 0) return ` (+${a} / -${r})`;
  if (a > 0) return ` (+${a})`;
  if (r > 0) return ` (-${r})`;
  return "";
}

function historyToHarnessMessages(
  history: readonly Pick<MessageForModel, "role" | "content">[] | undefined,
): HarnessMessage[] {
  if (!history || history.length === 0) return [];
  const out: HarnessMessage[] = [];
  for (let i = 0; i < history.length; i += 1) {
    const row = history[i];
    if (row.role !== "USER" && row.role !== "ASSISTANT") continue;
    out.push({
      id: `hmsg-${i}`,
      role: row.role === "ASSISTANT" ? "assistant" : "user",
      content: [{ type: "text", text: row.content ?? "" }],
      ...(i === 0 ? { pinned: true } : {}),
    });
  }
  return out;
}

function buildLiveModelCatalogPort(): ModelCatalogPort {
  return adaptModelRegistryContract({
    createModelCatalogPort: () => createModelCatalogPort(),
    resolveModelEntry: (id) => resolveModelEntry(id),
    selectFallbackModel: (failedId, errClass) => selectFallbackModel(failedId, errClass),
  });
}

function projectToAdditive(
  event: HarnessEvent,
  sessionId: string,
): UnifiedAdditiveActivityEvent | null {
  const projected = projectHarnessActivityEvent(event, sessionId);
  if (!projected) return null;
  return {
    kind: projected.kind,
    title: projected.title,
    ...(projected.detail ? { detail: projected.detail } : {}),
    ...(projected.plan ? { plan: projected.plan } : {}),
    ...(projected.patch ? { patch: projected.patch } : {}),
    ...(projected.verification ? { verification: projected.verification } : {}),
  };
}

/**
 * Instantiates the live per-turn Unified Harness kernel bridging
 * `src/lib/harness/` into `runTurn` (`src/lib/chat/turn/run-turn.ts`).
 */
export function createUnifiedHarnessTurn(options: UnifiedHarnessTurnOptions): UnifiedHarnessTurnRuntime {
  const catalog = options.catalog ?? buildLiveModelCatalogPort();
  const compactor = options.compactor ?? createContextCompactor();
  const planner = createHarnessPlanner({ catalog });
  const nowIso = () => new Date(options.clock ? options.clock.now() : Date.now()).toISOString();

  // Derive prior modes from history (excluding the newest user turn which we are classifying now).
  const rawHistory = options.history ?? [];
  const priorHistory =
    rawHistory.length > 0 && rawHistory[rawHistory.length - 1]?.role === "USER"
      ? rawHistory.slice(0, -1)
      : rawHistory;
  const recentModes = extractRecentModesFromHistory(priorHistory, {
    conversationKind: options.conversationKind,
  });

  const latestUserText =
    options.message?.trim() ||
    [...rawHistory].reverse().find((m) => m.role === "USER")?.content ||
    "";

  const decision =
    options.precomputedIntent ??
    classifyUnifiedIntent({
      text: latestUserText,
      attachments: toAttachmentHints(options.attachments),
      hasWorkspaceTarget: options.hasWorkspaceTarget,
      hasLocalFolder: options.hasLocalFolder,
      hasActivePatchSession: options.hasActivePatchSession,
      hasActiveSandbox: options.hasActiveSandbox,
      hasCodeFences: hasCodeFenceInText(latestUserText),
      recentModes,
      explicitOverride: options.explicitOverride,
      activeConnectorCount: options.activeConnectorCount,
      conversationKind: options.conversationKind,
    });

  const volatileGuidance = buildVolatileHarnessGuidance(decision, {
    workspaceName: options.workspaceName,
    hasLocalFolder: options.hasLocalFolder,
    hasActiveSandbox: options.hasActiveSandbox,
    workspaceToolsOn: options.workspaceToolsOn,
    taskToolOn: options.taskToolOn,
    routineToolOn: options.routineToolOn,
  });

  const tracer = createHarnessTracer({
    runId: options.runId,
    sessionId: options.sessionId,
    requestId: options.requestId ?? null,
    clock: options.clock,
    sink: options.traceSink,
  });

  const emitActivity = (ev: UnifiedAdditiveActivityEvent | null) => {
    if (!ev) return;
    try {
      options.onActivity?.(ev);
    } catch {
      /* Activity projection errors must never fail generation. */
    }
  };

  const budgetGuard = createBudgetGuard({
    limits: {
      ...(options.remainingBudgetMicroUsd != null && options.remainingBudgetMicroUsd > 0
        ? { maxCostMicroUsd: Math.round(options.remainingBudgetMicroUsd) }
        : {}),
      maxIterations: 24,
      maxToolCalls: 48,
    },
    clock: options.clock,
    onWarning: (warning) => {
      tracer.emit({
        phase: "finalize",
        event: "budget.warning",
        level: "warn",
        attrs: { axis: warning.axis, fraction: Math.round(warning.fraction * 100) / 100 },
      });
      emitActivity(projectToAdditive({ type: "budget.warning", warning, ts: nowIso() }, options.sessionId));
    },
  });

  let activeModelId = options.modelId;
  let activeMode: UnifiedMode = decision.mode;
  let promotedCode = decision.mode === "code";
  let promotedWork = decision.mode === "work";
  let emittedOrbitMissionId: string | null = null;
  let activePlan: HarnessPlan | null = null;
  let emittedPatchCount = 0;
  let verificationRevision = 0;
  let finalized = false;
  const openToolSpans = new Map<string, ReturnType<HarnessTracer["startSpan"]>>();
  const openWorkspaceToolPaths = new Map<string, string | undefined>();
  const openWorkspaceCommands = new Map<string, { command?: string; cwd?: string }>();

  const promoteMode: UnifiedHarnessTurnRuntime["promoteMode"] = (target, reason, extra) => {
    const previous = activeMode;
    if (target === "code") {
      activeMode = "code";
      if (promotedCode && !extra?.title) return;
      promotedCode = true;
      tracer.emit({
        phase: "route",
        event: "mode.promoted",
        ok: true,
        attrs: { from: previous, to: "code", reason },
      });
      emitActivity({
        kind: "context",
        title: extra?.title ?? "Code Workspace engaged",
        detail: extra?.detail ?? "Model switched to multi-file Code Workspace",
        harness: {
          mode: "code",
          harnessMode: "code",
          confidence: 1,
          escalatedFrom: previous !== "code" ? previous : decision.escalatedFrom,
          overridden: false,
          modelChosen: true,
          suggestedPaneTab: "files",
          autoOpenPane: true,
          wantsProjectWorkspace: true,
          capabilities: ["code_tools", "patch_session", "verifier_critic", "artifact_promotion"],
          reasons: [reason],
        },
      });
      return;
    }

    // target === "work"
    activeMode = "work";
    const mission = extra?.orbitMission;
    if (promotedWork && (!mission || emittedOrbitMissionId === mission.sessionId)) return;
    promotedWork = true;
    if (mission) emittedOrbitMissionId = mission.sessionId;
    tracer.emit({
      phase: "route",
      event: "mode.promoted",
      ok: true,
      attrs: { from: previous, to: "work", reason, ...(mission ? { sessionId: mission.sessionId } : {}) },
    });
    emitActivity({
      kind: "context",
      title: extra?.title ?? (mission ? `Orbit mission started: ${mission.title}` : "Work · Orbit engaged"),
      detail: extra?.detail ?? (mission?.where || "Model delegated autonomous task to Orbit"),
      harness: {
        mode: "work",
        harnessMode: "orbit",
        confidence: 1,
        escalatedFrom: previous !== "work" ? previous : decision.escalatedFrom,
        overridden: false,
        modelChosen: true,
        suggestedPaneTab: "activity",
        autoOpenPane: false,
        capabilities: ["orbit_sandbox", "hitl_gates", "artifact_promotion"],
        reasons: [reason],
      },
      ...(mission ? { orbitMission: mission } : {}),
    });
  };

  const pinnedConstraints: PinnedConstraint[] = [
    {
      id: "prefix-cache-immutable",
      source: "system",
      text: "Cached stable system prompt prefix remains immutable across turns.",
      immutable: true,
    },
    {
      id: "approval-broker-gated",
      source: "policy",
      text: "External and destructive tool actions remain strictly broker-gated.",
      immutable: true,
    },
  ];

  return {
    decision,
    get activeMode() {
      return activeMode;
    },
    volatileGuidance,
    catalog,
    budgetGuard,
    tracer,
    promoteMode,

    async prepare(signal: AbortSignal): Promise<UnifiedHarnessPrepareResult> {
      const modelDescriptor = catalog.resolveModel(activeModelId);
      const contextWindow = modelDescriptor?.contextWindow ?? 128_000;
      const outputReserve = Math.min(modelDescriptor?.maxOutputTokens ?? 8_192, Math.floor(contextWindow * 0.25));

      tracer.emit({
        phase: "route",
        event: "intent.classified",
        ok: true,
        attrs: {
          mode: decision.mode,
          modelId: activeModelId,
          provider: modelDescriptor?.provider ?? "unknown",
          reason: decision.reasons[0] ?? "default",
        },
      });

      const harnessMessages = historyToHarnessMessages(rawHistory);
      const compaction = await compactor.prepare({
        systemPrompt: options.systemPrompt ?? "",
        messages: harnessMessages,
        constraints: pinnedConstraints,
        contextWindowTokens: contextWindow,
        outputReserveTokens: outputReserve,
        mode: "auto",
        signal,
      });

      if (compaction.compacted || compaction.tokensBefore >= compactionTriggerTokens(contextWindow, outputReserve)) {
        tracer.emit({
          phase: "compact",
          event: "context.evaluated",
          ok: compaction.toolPairingValid,
          attrs: {
            strategy: compaction.strategy ?? "prune",
            source: compaction.source ?? "structural",
            tokensBefore: compaction.tokensBefore,
            tokensAfter: compaction.tokensAfter,
            beforeMessages: compaction.beforeMessages,
            afterMessages: compaction.afterMessages,
            droppedConstraints: compaction.droppedConstraints,
          },
        });
      }

      if (decision.mode === "code" || decision.mode === "work") {
        // Emit calm mode-engagement activity row with additive harness metadata.
        const modeTitle = decision.mode === "code" ? "Code mode engaged" : "Work · Orbit mode engaged";
        const modeDetail =
          decision.mode === "code"
            ? decision.escalatedFrom === "chat"
              ? "Escalated from Chat · patch session & verifier ready"
              : "Code tools, reversible patch session & verifier ready"
            : decision.recurringSignal
              ? "Recurring workflow & approval gates ready"
              : decision.escalatedFrom === "chat"
                ? "Escalated from Chat · Orbit sandbox & HITL gates ready"
                : "Orbit isolated sandbox & HITL gates ready";

        emitActivity({
          kind: "context",
          title: modeTitle,
          detail: modeDetail,
          harness: {
            mode: decision.mode,
            harnessMode: decision.harnessMode,
            confidence: decision.confidence,
            escalatedFrom: decision.escalatedFrom,
            overridden: decision.overridden,
            suggestedPaneTab: decision.suggestedPaneTab,
            autoOpenPane: decision.autoOpenPane,
            wantsProjectWorkspace: decision.wantsProjectWorkspace,
            explicitCodeRequest: decision.explicitCodeRequest,
            capabilities: [...decision.capabilities],
            reasons: [...decision.reasons],
          },
        });

        try {
          activePlan = await planner.plan(
            {
              goal: latestUserText || modeTitle,
              mode: decision.harnessMode,
              contextTokens: compaction.tokensAfter,
              toolsOffered: [],
              constraints: pinnedConstraints,
              budgetRemaining: budgetGuard.snapshot().limits,
              requestedModelId: activeModelId,
            },
            signal,
          );
          tracer.emit({
            phase: "plan",
            event: "plan.created",
            ok: true,
            attrs: {
              planId: activePlan.planId,
              stepCount: activePlan.steps.length,
              mode: decision.mode,
              modelId: activePlan.route.modelId,
            },
          });
          // Never spam the user-visible chat/workspace stream with static
          // deterministic 0/3 boilerplate checklists; only emit real model plans.
          if (!isBoilerplatePlanSteps(activePlan.steps)) {
            emitActivity(projectToAdditive({ type: "plan.updated", plan: activePlan, ts: nowIso() }, options.sessionId));
          }
        } catch {
          activePlan = null;
        }
      }

      return {
        decision,
        volatileGuidance,
        compaction,
        plan: activePlan,
        modelDescriptor,
      };
    },

    composeDynamicContext(baseDynamicContext: string): string {
      return mergeDynamicContextWithHarness(baseDynamicContext, volatileGuidance);
    },

    switchModel(nextModelId: string): void {
      const fromModelId = activeModelId;
      activeModelId = nextModelId;
      tracer.emit({
        phase: "route",
        event: "model.switched",
        ok: true,
        attrs: { fromModelId, toModelId: nextModelId, mode: decision.mode },
      });
    },

    pauseClock(): () => void {
      return budgetGuard.pauseClock();
    },

    recordUsage(usage, modelId, fast = false): BudgetSnapshot {
      const descriptor = catalog.resolveModel(modelId);
      const rates = catalog.priceFor(modelId, fast ? "fast" : "standard") ?? DEFAULT_FALLBACK_RATES;
      const snap = budgetGuard.chargeTokens(
        {
          inputTokens: usage.input ?? usage.promptTokens ?? 0,
          outputTokens: usage.output ?? usage.completionTokens ?? 0,
          reasoningTokens: usage.reasoningTokens ?? undefined,
          cacheReadTokens: usage.cacheRead ?? undefined,
          cacheWriteTokens: usage.cacheWrite ?? undefined,
          cacheWrite5mTokens: usage.cacheWrite5m ?? undefined,
          cacheWrite1hTokens: usage.cacheWrite1h ?? undefined,
          inputIncludesCache: descriptor ? descriptor.provider !== "anthropic" : true,
        },
        rates,
      );
      tracer.emit({
        phase: "model",
        event: "usage.charged",
        ok: !snap.exhausted,
        attrs: {
          modelId,
          inputTokens: snap.used.inputTokens,
          outputTokens: snap.used.outputTokens,
          cacheReadTokens: snap.used.cacheReadTokens,
          costMicroUsd: snap.used.costMicroUsd,
        },
      });
      return snap;
    },

    observeStreamEffect(effect: StreamEffect): void {
      if (effect.kind === "tool_call") {
        budgetGuard.recordToolCall();
        if (isWorkspaceProjectWriteTool(effect.name)) {
          promoteMode("code", `model_tool:${effect.name}`);
        }
        if (isWorkspaceCodeTool(effect.name)) {
          const op = workspaceOperationForTool(effect.name);
          const argPath = extractWorkspaceArgPath(effect.args);
          const argCmd = op === "command" ? extractWorkspaceArgCommand(effect.args) : {};
          openWorkspaceToolPaths.set(effect.callId, argPath);
          if (op === "command") openWorkspaceCommands.set(effect.callId, argCmd);
          const runningLabel =
            op === "command"
              ? argCmd.command
                ? `Running: ${argCmd.command}`
                : "Running command"
              : op === "enter"
                ? argPath
                  ? `Opening ${argPath}`
                  : "Opening Code Workspace"
                : op === "list"
                  ? "Listing workspace files"
                  : op === "read"
                    ? argPath
                      ? `Reading ${argPath}`
                      : "Reading workspace file"
                    : op === "delete"
                      ? argPath
                        ? `Deleting ${argPath}`
                        : "Deleting file"
                      : op === "modify"
                        ? argPath
                          ? `Editing ${argPath}`
                          : "Editing file"
                        : argPath
                          ? `Creating ${argPath}`
                          : "Writing file";
          emitActivity({
            kind: "tool",
            title: runningLabel,
            ...(op === "command" && argCmd.command
              ? {
                  workspaceCommand: {
                    id: `ws_step_${effect.callId}`,
                    callId: effect.callId,
                    command: argCmd.command,
                    ...(argCmd.cwd ? { cwd: argCmd.cwd } : {}),
                    status: "running",
                  },
                }
              : {}),
            workspaceStep: {
              id: `ws_step_${effect.callId}`,
              callId: effect.callId,
              toolName: effect.name,
              operation: op,
              status: "running",
              label: runningLabel,
              ...(argPath ? { path: argPath } : {}),
              ...(argCmd.command ? { command: argCmd.command } : {}),
              ...(argCmd.cwd ? { cwd: argCmd.cwd } : {}),
            },
          });
        }
        const span = tracer.startSpan("tool", "tool.call", {
          callId: effect.callId,
          toolName: effect.name,
          mode: activeMode,
        });
        openToolSpans.set(effect.callId, span);

        const verifyKind = classifyVerificationTool(effect.name);
        if (verifyKind) {
          verificationRevision += 1;
          emitActivity(
            projectToAdditive(
              {
                type: "verify.started",
                runId: `${options.runId}:v:${verificationRevision}`,
                revision: verificationRevision,
                check: {
                  id: effect.callId,
                  kind: verifyKind,
                  command: effect.name,
                  timeoutMs: 60_000,
                  required: true,
                },
                ts: nowIso(),
              },
              options.sessionId,
            ),
          );
        }
        return;
      }

      if (effect.kind === "tool_result") {
        const span = openToolSpans.get(effect.callId);
        if (span) {
          openToolSpans.delete(effect.callId);
          span.end({
            ok: effect.ok,
            errorCode: effect.errorCode,
            attrs: {
              status: effect.status ?? (effect.ok ? "succeeded" : "failed"),
              cached: Boolean(effect.cached),
            },
          });
        }

        const verifyKind = classifyVerificationTool(effect.name);
        if (verifyKind) {
          const rev = Math.max(1, verificationRevision);
          emitActivity(
            projectToAdditive(
              {
                type: "verify.result",
                runId: `${options.runId}:v:${rev}`,
                result: {
                  checkId: effect.callId,
                  kind: verifyKind,
                  command: effect.run?.language ? `${effect.name} (${effect.run.language})` : effect.name,
                  passed: effect.ok && (effect.run?.exitCode == null || effect.run.exitCode === 0),
                  exitCode: effect.run?.exitCode ?? (effect.ok ? 0 : 1),
                  durationMs: effect.durationMs ?? effect.run?.durationMs ?? 0,
                  revision: rev,
                  redactedExcerpt: effect.result.slice(0, 600),
                },
                ts: nowIso(),
              },
              options.sessionId,
            ),
          );
        }

        if (effect.ok && effect.name === "start_task") {
          promoteMode("work", "model_tool:start_task");
        }

        if (isWorkspaceCodeTool(effect.name)) {
          const baseOp = workspaceOperationForTool(effect.name);
          const argPath = openWorkspaceToolPaths.get(effect.callId) ?? extractWorkspaceArgPath(effect.args);
          const argCmd = openWorkspaceCommands.get(effect.callId) ?? (baseOp === "command" ? extractWorkspaceArgCommand(effect.args) : {});
          openWorkspaceToolPaths.delete(effect.callId);
          openWorkspaceCommands.delete(effect.callId);

          if (baseOp === "command") {
            const cmd = argCmd.command;
            const exitMatch = effect.result.match(/\bexit\s+(-?\d+)/i);
            const parsedExit = exitMatch ? Number.parseInt(exitMatch[1], 10) : effect.ok ? 0 : 1;
            const settledLabel = effect.ok
              ? cmd
                ? `Ran ${cmd}`
                : "Ran command"
              : cmd
                ? `Failed ${cmd}`
                : "Command failed";
            emitActivity({
              kind: effect.ok ? "tool" : "warning",
              title: settledLabel,
              ...(cmd
                ? {
                    workspaceCommand: {
                      id: `ws_step_${effect.callId}`,
                      callId: effect.callId,
                      command: cmd,
                      ...(argCmd.cwd ? { cwd: argCmd.cwd } : {}),
                      status: effect.ok ? "passed" : "failed",
                      exitCode: parsedExit,
                      durationMs: effect.durationMs,
                      output: effect.result.slice(0, 4_000),
                    },
                  }
                : {}),
              workspaceStep: {
                id: `ws_step_${effect.callId}`,
                callId: effect.callId,
                toolName: effect.name,
                operation: "command",
                status: effect.ok ? "completed" : "error",
                label: settledLabel,
                ...(cmd ? { command: cmd } : {}),
                ...(argCmd.cwd ? { cwd: argCmd.cwd } : {}),
                exitCode: parsedExit,
                output: effect.result.slice(0, 4_000),
                durationMs: effect.durationMs,
              },
            });
          } else if (!effect.ok) {
            const errLabel = argPath ? `Failed on ${argPath}` : `${effect.name} failed`;
            emitActivity({
              kind: "warning",
              title: errLabel,
              detail: effect.result.slice(0, 180),
              workspaceStep: {
                id: `ws_step_${effect.callId}`,
                callId: effect.callId,
                toolName: effect.name,
                operation: baseOp,
                status: "error",
                label: errLabel,
                ...(argPath ? { path: argPath } : {}),
                detail: effect.result.slice(0, 180),
                durationMs: effect.durationMs,
              },
            });
          } else {
            const parsed = parseLineCountsFromResult(effect.result);
            const effectiveOp: WorkspaceFileOperation =
              baseOp === "create" && parsed.modified ? "modify" : baseOp;
            const status: WorkspaceOperationStatus =
              effectiveOp === "delete"
                ? "deleted"
                : effectiveOp === "modify"
                  ? "modified"
                  : effectiveOp === "create"
                    ? "created"
                    : "read";
            const delta = formatLiveDelta(parsed.addedLines, parsed.removedLines);
            const settledLabel =
              effectiveOp === "enter"
                ? argPath
                  ? `Opened ${argPath}`
                  : "Code Workspace ready"
                : effectiveOp === "list"
                  ? "Listed workspace files"
                  : effectiveOp === "read"
                    ? argPath
                      ? `Read ${argPath}`
                      : "Read workspace file"
                    : effectiveOp === "delete"
                      ? argPath
                        ? `Deleted ${argPath}${delta}`
                        : `Deleted file${delta}`
                      : effectiveOp === "modify"
                        ? argPath
                          ? `Modified ${argPath}${delta}`
                          : `Modified file${delta}`
                        : argPath
                          ? `Created ${argPath}${delta}`
                          : `Created file${delta}`;
            emitActivity({
              kind: "tool",
              title: settledLabel,
              workspaceStep: {
                id: `ws_step_${effect.callId}`,
                callId: effect.callId,
                toolName: effect.name,
                operation: effectiveOp,
                status,
                label: settledLabel,
                ...(argPath ? { path: argPath } : {}),
                ...(parsed.addedLines !== undefined ? { addedLines: parsed.addedLines } : {}),
                ...(parsed.removedLines !== undefined ? { removedLines: parsed.removedLines } : {}),
                durationMs: effect.durationMs,
              },
            });
          }
        }

        if (effect.ok && isWorkspaceProjectWriteTool(effect.name)) {
          // Workspace project tools emit their own rich structured `patch`
          // activity rows carrying exact file path, diff, content, language,
          // and PatchSession id — count them here so `complete()` does not
          // emit a duplicate fenced-block patch.
          if (effect.name !== "enter_code_workspace" && effect.name !== "workspace_run_command") {
            emittedPatchCount += 1;
          }
        } else if (effect.ok && (isFileEditTool(effect.name) || (effect.run?.files && effect.run.files.length > 0))) {
          const files: SandboxModifiedFile[] =
            effect.run?.files && effect.run.files.length > 0
              ? effect.run.files.map((f) => ({
                  path: f.name,
                  change: "created",
                  linesAdded: 0,
                  linesRemoved: 0,
                }))
              : [
                  {
                    path: "workspace-edit",
                    change: "modified",
                    linesAdded: Math.max(1, effect.result.split("\n").length),
                    linesRemoved: 0,
                    patch: effect.result.slice(0, 4_000),
                  },
                ];
          for (const file of files) {
            emittedPatchCount += 1;
            emitActivity(
              projectToAdditive(
                { type: "file.changed", callId: effect.callId, file, ts: nowIso() },
                options.sessionId,
              ),
            );
          }
        }
      }
    },

    complete(input): void {
      if (activeMode === "code" && emittedPatchCount === 0 && input.assistantText.includes("```")) {
        const blocks = extractFencedCodeBlocks(input.assistantText).filter((b) => b.code.trim().length > 0);
        const codeBlocks = blocks.filter(
          (b) => !b.language || !["live-ui", "juno-live", "live-html", "mermaid"].includes(b.language.toLowerCase()),
        );
        if (codeBlocks.length > 0) {
          const first = codeBlocks[0];
          const lines = first.code.split("\n").length;
          emittedPatchCount += 1;
          emitActivity(
            projectToAdditive(
              {
                type: "file.changed",
                callId: `${options.runId}:block:0`,
                file: {
                  path: first.inferredPath,
                  change: first.isDiff ? "modified" : "created",
                  linesAdded: lines,
                  linesRemoved: 0,
                  patch: first.isDiff ? first.code.slice(0, 8_000) : "",
                },
                ts: nowIso(),
              },
              options.sessionId,
            ),
          );
        }
      }

      if (activePlan) {
        const completedPlan: HarnessPlan = {
          ...activePlan,
          steps: activePlan.steps.map((s) => ({
            ...s,
            status: input.ok ? "completed" : s.status === "completed" ? "completed" : "blocked",
          })),
        };
        activePlan = completedPlan;
        if (!isBoilerplatePlanSteps(completedPlan.steps)) {
          emitActivity(projectToAdditive({ type: "plan.updated", plan: completedPlan, ts: nowIso() }, options.sessionId));
        }
      }
    },

    finish(input): readonly TraceEvent[] {
      if (finalized) return tracer.events();
      finalized = true;
      for (const span of openToolSpans.values()) {
        span.end({ ok: false, errorCode: "cancelled" });
      }
      openToolSpans.clear();
      const snap = budgetGuard.snapshot();
      tracer.emit({
        phase: "finalize",
        event: "turn.finished",
        ok: input.outcome === "completed",
        ...(input.errorCode ? { errorCode: input.errorCode } : {}),
        attrs: {
          mode: activeMode,
          modelId: activeModelId,
          endReason: input.finishReason ?? input.outcome,
          filesChanged: emittedPatchCount,
          inputTokens: snap.used.inputTokens,
          outputTokens: snap.used.outputTokens,
          costMicroUsd: snap.used.costMicroUsd,
          activeMs: snap.used.activeMs,
        },
      });
      return tracer.events();
    },
  };
}
