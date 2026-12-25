/**
 * Juno Production Agent Harness — Shared Core Contracts & Types.
 *
 * Pure and `server-only`-free so web turns, Orbit/Work runners, offline unit
 * tests, and reproducible evals all build against the exact same interfaces.
 *
 * Cross-phase integration points exported here:
 * - `ModelCatalogPort` (consumed by Planner/BudgetGuard; bound to `models-lead`)
 * - `SandboxExecutionPort` (consumed by ToolExecutor/VerifierCritic; bound to `orbit-lead`)
 * - `HarnessEvent` & `WorkspaceActivityPayload` (projected onto Agent Protocol v1.1
 *   and `workspace-lead`'s additive `plan` / `patch` / `verification` stream shapes)
 */

import type { HardFloorCategory, PermissionTier } from "@/lib/permissions/taxonomy";
import type { PortableSchema, ToolErrorCode, ToolOutcomeStatus, ToolRisk } from "@/lib/tools/types";
import type { ReasoningEffort } from "@/types/chat";

export type HarnessMode = "chat" | "code" | "work" | "orbit";

// ── Clock & Determinism ─────────────────────────────────────────────────────

export interface HarnessClock {
  now(): number;
}

export const systemHarnessClock: HarnessClock = {
  now: () => Date.now(),
};

// ── Model Catalog Port (Phase 4 / models-lead contract) ─────────────────────

export type ModelCapabilityFlag =
  | "vision"
  | "audio"
  | "pdf"
  | "tools"
  | "verified_tools"
  | "structured_output"
  | "reasoning"
  | "web_search"
  | "image_gen";

export interface ModelPricingRates {
  /** Integer micro-USD per 1,000,000 uncached input tokens. */
  inputMicroUsdPerMTok: number;
  /** Integer micro-USD per 1,000,000 output (including reasoning) tokens. */
  outputMicroUsdPerMTok: number;
  /** Integer micro-USD per 1,000,000 cached input read tokens. */
  cacheReadMicroUsdPerMTok?: number;
  /** Integer micro-USD per 1,000,000 cached input write tokens (default / 5m / 1h). */
  cacheWriteMicroUsdPerMTok?: number;
  cacheWrite5mMicroUsdPerMTok?: number;
  cacheWrite1hMicroUsdPerMTok?: number;
  /** Optional long-context surcharge threshold (tokens). */
  longContext?: {
    thresholdTokens: number;
    inclusive?: boolean;
    inputMultiplier: number;
    outputMultiplier: number;
  };
  source?: string;
}

export interface ModelDescriptor {
  id: string;
  provider: string;
  providerModel: string;
  name: string;
  contextWindow: number;
  maxOutputTokens: number;
  capabilities: {
    vision: boolean;
    audio: boolean;
    pdf: boolean;
    tools: boolean;
    verifiedTools: boolean;
    structuredOutput: boolean;
    reasoning: boolean;
    effortLevels: readonly ReasoningEffort[];
    webSearch: boolean;
    imageGen: boolean;
  };
  pricing: ModelPricingRates;
  costTier: 1 | 2 | 3;
  latencyTier: "fast" | "standard" | "slow";
  status: "current" | "legacy" | "deprecated" | "discovered";
  replacedBy?: string | null;
  trainsOnPrompts?: boolean;
  available: boolean;
  minPlan?: string;
}

export interface ModelCapabilityRequirements {
  vision?: boolean;
  audio?: boolean;
  pdf?: boolean;
  tools?: boolean;
  verifiedTools?: boolean;
  structuredOutput?: boolean;
  reasoning?: boolean;
  webSearch?: boolean;
  minContextTokens?: number;
  minMaxOutputTokens?: number;
  noTraining?: boolean;
  requestedEffort?: ReasoningEffort | null;
}

export interface ModelCapabilityCheckResult {
  compatible: boolean;
  missing: readonly string[];
  clampedEffort: ReasoningEffort | null;
  fallbackCandidate?: ModelDescriptor | null;
}

export interface ModelCatalogPort {
  resolveModel(modelId: string): ModelDescriptor | null;
  listCandidates(filter?: {
    plan?: string;
    capabilities?: readonly ModelCapabilityFlag[];
    allowTraining?: boolean;
    includeUnavailable?: boolean;
  }): readonly ModelDescriptor[];
  priceFor(modelId: string, tier?: "standard" | "fast"): ModelPricingRates | null;
  checkCapabilities?(modelId: string, requirements: ModelCapabilityRequirements): ModelCapabilityCheckResult;
  selectFallback?(
    failedModelId: string,
    errorClass: string,
    requirements?: ModelCapabilityRequirements,
  ): ModelDescriptor | null;
}

// ── Sandbox Execution Port (Phase 5 / orbit-lead contract) ──────────────────

export interface SandboxModifiedFile {
  path: string;
  change: "created" | "modified" | "deleted" | "moved";
  linesAdded?: number;
  linesRemoved?: number;
  patch?: string;
  checkpointId?: string;
}

export interface SandboxArtifactRef {
  name: string;
  mimeType: string;
  sizeBytes: number;
  ref: string;
}

export interface SandboxExecRequest {
  sandboxId: string;
  runId: string;
  callId: string;
  command?: string;
  language?: "python" | "javascript" | "bash";
  code?: string;
  cwd?: string;
  timeoutMs: number;
  networkPolicy: "none" | "allowlist";
  allowedDomains?: readonly string[];
  signal: AbortSignal;
  onOutput?: (chunk: { stream: "stdout" | "stderr"; text: string }) => void;
}

export interface SandboxExecResult {
  status: "succeeded" | "failed" | "timed_out" | "cancelled" | "blocked" | "outcome_unknown";
  exitCode: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  modifiedFiles?: readonly SandboxModifiedFile[];
  artifacts?: readonly SandboxArtifactRef[];
}

export interface SandboxExecutionPort {
  exec(req: SandboxExecRequest): Promise<SandboxExecResult>;
  available?(): Promise<{ ok: boolean; reason?: string }>;
}

// ── Budget ──────────────────────────────────────────────────────────────────

export interface BudgetLimits {
  /** Total model tokens (input + output + reasoning). */
  maxTokens?: number;
  /** Spend cap in integer micro-USD ($1 = 1_000_000). */
  maxCostMicroUsd?: number;
  /** Active wall-clock milliseconds (excludes HITL approval waits). */
  maxWallClockMs?: number;
  /** Maximum model step iterations. */
  maxIterations?: number;
  /** Maximum total tool executions. */
  maxToolCalls?: number;
}

export type BudgetAxis = "tokens" | "cost" | "time" | "iterations" | "tool_calls";

export interface BudgetUsageCounts {
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  costMicroUsd: number;
  activeMs: number;
  iterations: number;
  toolCalls: number;
}

export interface BudgetWarning {
  axis: BudgetAxis;
  fraction: number;
  used: number;
  limit: number;
  detail: string;
}

export interface BudgetSnapshot {
  used: BudgetUsageCounts;
  limits: BudgetLimits;
  exhausted: boolean;
  breachedAxis?: BudgetAxis;
  reason?: string;
}

export interface TokenUsageReport {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
  reasoningTokens?: number;
  /** True when `inputTokens` already includes cached read/write tokens (OpenAI/Gemini). */
  inputIncludesCache?: boolean;
}

// ── Pinned Constraints & Messages ───────────────────────────────────────────

export interface PinnedConstraint {
  id: string;
  source: "system" | "user" | "policy" | "plan" | "memory";
  text: string;
  /** Immutable constraints are never dropped or paraphrased across compactions. */
  immutable: boolean;
}

export type HarnessContentPart =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string }
  | { type: "image"; mediaType: string; data: string; label?: string }
  | { type: "tool_call"; callId: string; name: string; argsText: string }
  | {
      type: "tool_result";
      callId: string;
      toolName?: string;
      content: string;
      isError?: boolean;
      status?: ToolOutcomeStatus;
    };

export interface HarnessMessage {
  id: string;
  role: "user" | "assistant";
  content: HarnessContentPart[];
  /** When true, marks a message containing non-droppable attachments or anchors. */
  pinned?: boolean;
}

// ── Planner & Routing ───────────────────────────────────────────────────────

export type HarnessPlanStepStatus = "pending" | "in_progress" | "completed" | "blocked" | "cancelled";

export interface HarnessPlanStep {
  id: string;
  title: string;
  status: HarnessPlanStepStatus;
  verificationHint?: string;
}

export interface HarnessRouteSummary {
  modelId: string;
  provider: string;
  effort: ReasoningEffort | null;
  expectedCostMicroUsd: number;
  reasons: readonly string[];
  alternates: readonly string[];
  degraded?: "all_providers_unavailable" | "over_budget" | null;
}

export interface HarnessPlan {
  planId: string;
  objective: string;
  steps: readonly HarnessPlanStep[];
  route: HarnessRouteSummary;
  awaitingApproval?: boolean;
}

export interface PlanRequest {
  goal: string;
  mode: HarnessMode;
  planTier?: string;
  contextTokens: number;
  toolsOffered: readonly string[];
  constraints: readonly PinnedConstraint[];
  budgetRemaining: BudgetLimits;
  requestedModelId?: string;
  requestedEffort?: ReasoningEffort | null;
  hasImages?: boolean;
  wantsWebSearch?: boolean;
  structuredOutput?: boolean;
  preferVerifiedTools?: boolean;
}

export interface HarnessPlanner {
  plan(req: PlanRequest, signal: AbortSignal): Promise<HarnessPlan>;
  revise?(current: HarnessPlan, feedback: string, signal: AbortSignal): Promise<HarnessPlan>;
}

// ── Tool Execution ──────────────────────────────────────────────────────────

export interface ToolCallRequest {
  callId: string;
  providerCallId?: string;
  name: string;
  argsText: string;
  round: number;
  index: number;
  /** Optional explicit idempotency key override; defaults to sha256(sessionId, name, callId). */
  idempotencyKey?: string;
}

export interface ToolExecutionOutcome {
  callId: string;
  providerCallId?: string;
  name: string;
  status: ToolOutcomeStatus;
  /** Model-facing output (already bounded and redacted). */
  text: string;
  /** UI/panel-facing output (redacted). */
  body: string;
  isError: boolean;
  errorCode?: ToolErrorCode;
  durationMs?: number;
  feeMicroUsd?: number;
  attempts: number;
  cached?: boolean;
  replayed?: boolean;
  modifiedFiles?: readonly SandboxModifiedFile[];
  artifacts?: readonly SandboxArtifactRef[];
}

export interface ToolRetryPolicy {
  /** Max total attempts (1 = no retry). Forced to 1 for non-idempotent mutating tools. */
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  retryableCodes: readonly ToolErrorCode[];
}

export interface HarnessToolHandler {
  readonly name: string;
  readonly title: string;
  readonly description?: string;
  readonly risk: ToolRisk;
  readonly origin: "alevr" | "connector" | "sandbox" | "native";
  /** True only when repeating identical arguments produces no duplicate side effects. */
  readonly idempotent: boolean;
  readonly parallelSafe: boolean;
  readonly timeoutMs: number;
  readonly dedupe?: boolean;
  readonly retryPolicy?: Partial<ToolRetryPolicy>;
  /** Strict portable schema (for Alevr/sandbox tools). */
  readonly input?: PortableSchema;
  /** Shallow JSON schema (for external connectors). */
  readonly inputSchema?: Record<string, unknown>;
  /**
   * Executes the validated tool input. Intentionally named `run` (not
   * `tool.execute` / `spec.execute` / `client.callTool`) so static
   * approval-dispatch inventories remain exact.
   */
  run(
    args: Record<string, unknown>,
    ctx: {
      runId: string;
      sessionId: string;
      callId: string;
      round: number;
      signal: AbortSignal;
      reportProgress: (chunk: { stream: "stdout" | "stderr"; text: string }) => void;
    },
  ): Promise<Omit<ToolExecutionOutcome, "callId" | "providerCallId" | "name" | "attempts">>;
}

// ── HITL Gate ───────────────────────────────────────────────────────────────

export interface HitlApprovalRequest {
  runId: string;
  sessionId: string;
  callId: string;
  userId?: string;
  conversationId?: string | null;
  projectId?: string | null;
  connectorId: string;
  connectorLabel: string;
  toolName: string;
  riskTier: PermissionTier;
  hardFloors: readonly HardFloorCategory[];
  summary: string;
  redactedArgs: Record<string, unknown>;
  argsDigest: string;
  receiptDigest: string;
  expiresAt: string;
  unattended?: boolean;
}

export type HitlDecision =
  | { kind: "allow"; receiptId: string | null; scope: "one_time" | "task" | "standing"; by: "user" | "policy" | "rule" }
  | { kind: "replay"; receiptId: string; outcome: ToolExecutionOutcome }
  | {
      kind: "deny";
      receiptId: string | null;
      status: "denied" | "expired" | "blocked" | "superseded";
      by: "user" | "policy" | "rule" | "timeout" | "host";
      reason: string;
    };

export interface HitlGate {
  authorize(req: HitlApprovalRequest, signal: AbortSignal): Promise<HitlDecision>;
  complete(receiptId: string | null, ok: boolean, sanitizedSummary: string): Promise<void>;
}

// ── Verifier / Critic ───────────────────────────────────────────────────────

export type VerificationCheckKind = "typecheck" | "lint" | "test" | "build" | "custom";

export interface VerificationCheckSpec {
  id: string;
  kind: VerificationCheckKind;
  command: string;
  timeoutMs: number;
  required: boolean;
  networkPolicy?: "none" | "allowlist";
}

export interface VerificationResult {
  checkId: string;
  kind: VerificationCheckKind;
  command: string;
  passed: boolean;
  exitCode: number | null;
  durationMs: number;
  revision: number;
  redactedExcerpt: string;
  testsRun?: number;
  failures?: number;
  skipped?: number;
}

export interface CriticFinding {
  priority: "p0" | "p1" | "p2" | "p3";
  title: string;
  confidence?: number;
  path?: string;
  line?: number;
  body?: string;
}

export interface VerificationOutcome {
  verdict: "passed" | "failed" | "unchecked";
  results: readonly VerificationResult[];
  findings: readonly CriticFinding[];
  summary: string;
  repairPrompt?: string;
}

// ── Structured Observability TraceEvent ─────────────────────────────────────

export type TracePhase =
  | "plan"
  | "route"
  | "context"
  | "model"
  | "tool"
  | "hitl"
  | "verify"
  | "compact"
  | "finalize";

export type TraceScalar = string | number | boolean | null;

export interface TraceEvent {
  v: 1;
  traceId: string;
  spanId: string;
  parentSpanId?: string;
  runId: string;
  sessionId: string;
  requestId?: string | null;
  ts: string;
  phase: TracePhase;
  event: string;
  level: "debug" | "info" | "warn" | "error";
  durationMs?: number;
  ok?: boolean;
  errorCode?: string;
  /** Strictly allowlisted/redacted scalar metadata — never raw prompts or credentials. */
  attrs: Readonly<Record<string, TraceScalar>>;
}

// ── Harness Stream Events & Workspace Additive Projections ──────────────────

export type HarnessRunEndReason =
  | "done_checked"
  | "done_unchecked"
  | "checks_failing"
  | "budget"
  | "step_limit"
  | "cancelled"
  | "blocked"
  | "error";

export type HarnessEvent =
  | { type: "run.started"; runId: string; sessionId: string; mode: HarnessMode; modelId: string; ts: string }
  | { type: "plan.updated"; plan: HarnessPlan; ts: string }
  | { type: "plan.proposed"; planId: string; text: string; ts: string }
  | { type: "plan.resolved"; planId: string; decision: "approved" | "rejected"; ts: string }
  | { type: "route.selected"; route: HarnessRouteSummary; ts: string }
  | {
      type: "context.compacted";
      strategy: "prune" | "offload" | "summarize";
      source: "model" | "structural";
      tokensBefore: number;
      tokensAfter: number;
      beforeMessages: number;
      afterMessages: number;
      ts: string;
    }
  | { type: "model.turn_started"; turnId: string; iteration: number; origin: "user" | "gate" | "retry"; ts: string }
  | { type: "model.text_delta"; itemId: string; text: string; ts: string }
  | { type: "model.text"; itemId: string; text: string; ts: string }
  | { type: "model.thinking_delta"; itemId: string; text: string; ts: string }
  | { type: "model.thinking"; itemId: string; summary: string; ts: string }
  | {
      type: "model.retry";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      fromModelId: string;
      toModelId: string;
      reason: string;
      ts: string;
    }
  | {
      type: "tool.queued";
      callId: string;
      toolName: string;
      title: string;
      risk: ToolRisk;
      inputSummary?: string;
      ts: string;
    }
  | { type: "tool.awaiting_approval"; request: HitlApprovalRequest; ts: string }
  | {
      type: "tool.approval_resolved";
      callId: string;
      approvalId: string;
      decision: "allow_once" | "allow_always" | "deny";
      by: "user" | "policy" | "rule" | "timeout" | "host";
      feedback?: string;
      ts: string;
    }
  | { type: "tool.started"; callId: string; toolName: string; attempt: number; timeoutMs: number; ts: string }
  | { type: "tool.progress"; callId: string; toolName: string; stream: "stdout" | "stderr"; text: string; ts: string }
  | {
      type: "tool.retrying";
      callId: string;
      toolName: string;
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorCode: ToolErrorCode;
      ts: string;
    }
  | { type: "tool.finished"; outcome: ToolExecutionOutcome; ts: string }
  | { type: "file.changed"; callId: string; file: SandboxModifiedFile; ts: string }
  | { type: "verify.started"; runId: string; check: VerificationCheckSpec; revision: number; ts: string }
  | { type: "verify.result"; runId: string; result: VerificationResult; ts: string }
  | { type: "review.findings"; round: number; overall: "correct" | "incorrect"; findings: readonly CriticFinding[]; summary: string; revision: number; ts: string }
  | { type: "budget.warning"; warning: BudgetWarning; ts: string }
  | { type: "budget.reached"; snapshot: BudgetSnapshot; ts: string }
  | { type: "run.continued"; reason: "checks_failing" | "unverified" | "review_findings" | "retry"; detail: string; revision?: number; ts: string }
  | {
      type: "run.outcome";
      endReason: HarnessRunEndReason;
      summary: string;
      checks: readonly VerificationResult[];
      filesChanged: number;
      durationMs: number;
      usage: BudgetUsageCounts;
      ts: string;
    }
  | { type: "run.error"; code: string; message: string; retryable: boolean; ts: string };

/**
 * Additive `ClientActivityEvent` extensions aligned with `workspace-lead` (#12).
 * Shipped native builds ignore unknown keys on activity events.
 */
export interface WorkspacePlanActivity {
  planId: string;
  title?: string;
  steps: Array<{ id: string; text: string; status: HarnessPlanStepStatus }>;
  awaitingApproval?: boolean;
}

export interface WorkspacePatchActivity {
  callId: string;
  sessionId?: string;
  files: Array<{
    path: string;
    change: "created" | "modified" | "deleted" | "moved";
    diff: string;
    additions: number;
    deletions: number;
    checkpointId?: string;
  }>;
}

export interface WorkspaceVerificationActivity {
  runId: string;
  kind: "test" | "lint" | "typecheck" | "build";
  status: "running" | "passed" | "failed";
  summary: string;
  passed?: number;
  failed?: number;
  skipped?: number;
  durationMs?: number;
  output?: string;
}

export interface HarnessActivityProjection {
  kind: "context" | "model" | "reasoning" | "tool" | "warning" | "done";
  title: string;
  detail?: string;
  plan?: WorkspacePlanActivity;
  patch?: WorkspacePatchActivity;
  verification?: WorkspaceVerificationActivity;
}
