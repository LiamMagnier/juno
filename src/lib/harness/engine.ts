/**
 * AgentHarness — Production Composable Execution Kernel.
 *
 * Composes every Phase 3 subsystem with strict separation of concerns:
 *   1. Planner / Router (`HarnessPlanner`)
 *   2. Context / Memory Compactor (`ContextCompactor`)
 *   3. Model Stream with pre-first-byte retry + cross-provider failover
 *   4. Bounded Tool Execution Loop (`HarnessToolExecutor` + `IdempotencyStore` + `HitlGate`)
 *   5. 4-Axis Hierarchical Budget Guard (`BudgetGuard`)
 *   6. Closed-Loop Automated Verifier / Critic (`VerifierCritic`) with bounded self-repair
 *   7. Structured Secret-Free Observability (`HarnessTracer` + `HarnessEvent` stream)
 */

import { scanAndRedact } from "@/lib/security/dlp";
import type { ReasoningEffort } from "@/types/chat";
import { createBudgetGuard, type BudgetGuard } from "./budget";
import { createContextCompactor, type ContextCompactor, type DurableMemoryInput } from "./compactor";
import { createDefaultModelCatalogPort, createHarnessPlanner } from "./planner";
import { computeBackoffDelayMs, sleepAbortable } from "./retry";
import { createToolExecutor, type HarnessToolExecutor } from "./tool-executor";
import { createHarnessTracer, type HarnessTracer } from "./trace";
import {
  systemHarnessClock,
  type BudgetLimits,
  type BudgetUsageCounts,
  type HarnessClock,
  type HarnessContentPart,
  type HarnessEvent,
  type HarnessMessage,
  type HarnessMode,
  type HarnessPlan,
  type HarnessPlanner,
  type HarnessRunEndReason,
  type ModelCatalogPort,
  type PinnedConstraint,
  type SandboxModifiedFile,
  type TokenUsageReport,
  type ToolCallRequest,
  type TraceEvent,
  type VerificationCheckSpec,
  type VerificationOutcome,
  type VerificationResult,
} from "./types";
import type { VerifierCritic } from "./verifier";

// ── Model Adapter Port ──────────────────────────────────────────────────────

export type HarnessModelStreamChunk =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "tool_call"; callId: string; name: string; argsText: string }
  | { type: "usage"; usage: TokenUsageReport }
  | { type: "done"; stopReason: "end_turn" | "tool_calls" | "max_tokens" | "refusal" };

export class HarnessProviderError extends Error {
  constructor(
    message: string,
    readonly options: {
      code: "rate_limit" | "capacity" | "network" | "auth" | "billing" | "context_overflow" | "content_filter" | "internal";
      retryable: boolean;
      retryAfterMs?: number | null;
      preFirstByte?: boolean;
    },
  ) {
    super(message);
    this.name = "HarnessProviderError";
  }
}

export interface HarnessModelPort {
  stream(input: {
    modelId: string;
    effort: ReasoningEffort | null;
    systemPrompt: string;
    messages: readonly HarnessMessage[];
    tools: readonly { name: string; title: string; description?: string; schema?: Record<string, unknown> }[];
    signal: AbortSignal;
  }): AsyncIterable<HarnessModelStreamChunk>;
}

// ── Engine Input & Output ───────────────────────────────────────────────────

export interface RunAgentHarnessInput {
  runId: string;
  sessionId: string;
  mode: HarnessMode;
  goal: string;
  systemPrompt: string;
  initialMessages?: readonly HarnessMessage[];
  constraints?: readonly PinnedConstraint[];
  durableMemory?: DurableMemoryInput;
  requestedModelId?: string;
  requestedEffort?: ReasoningEffort | null;
  planTier?: string;
  userId?: string;
  conversationId?: string | null;
  projectId?: string | null;
  sandboxId?: string;
  budget?: BudgetLimits;
  /** Maximum model retry attempts before first byte (default 2). */
  maxModelPreStreamRetries?: number;
  /** Maximum verification repair rounds after checks fail (default 2). */
  maxRepairRounds?: number;
  /** Verification checks run before declaring completion. */
  verificationChecks?: readonly VerificationCheckSpec[];
  /** Optional diff provider (e.g. git diff / CheckpointStore diff) for the critic. */
  getDiff?: () => Promise<string> | string;
  signal: AbortSignal;

  // Injected modular subsystems
  model: HarnessModelPort;
  toolExecutor?: HarnessToolExecutor;
  planner?: HarnessPlanner;
  catalog?: ModelCatalogPort;
  compactor?: ContextCompactor;
  verifier?: VerifierCritic;
  budgetGuard?: BudgetGuard;
  tracer?: HarnessTracer;
  clock?: HarnessClock;
  random?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<boolean>;
  onEvent?: (event: HarnessEvent) => void;
}

export interface AgentHarnessResult {
  runId: string;
  endReason: HarnessRunEndReason;
  finalText: string;
  plan: HarnessPlan;
  messages: HarnessMessage[];
  changedFiles: SandboxModifiedFile[];
  verification: VerificationOutcome | null;
  usage: BudgetUsageCounts;
  durationMs: number;
  events: HarnessEvent[];
  traces: readonly TraceEvent[];
  error?: string;
}

const DEFAULT_FALLBACK_RATES = {
  inputMicroUsdPerMTok: 1_000_000,
  outputMicroUsdPerMTok: 4_000_000,
  cacheReadMicroUsdPerMTok: 100_000,
};

export async function runAgentHarness(input: RunAgentHarnessInput): Promise<AgentHarnessResult> {
  const clock = input.clock ?? systemHarnessClock;
  const startedAt = clock.now();
  const ts = () => new Date(clock.now()).toISOString();
  const sleep = input.sleep ?? sleepAbortable;

  const events: HarnessEvent[] = [];
  const emit = (ev: HarnessEvent) => {
    events.push(ev);
    input.onEvent?.(ev);
  };

  const tracer =
    input.tracer ??
    createHarnessTracer({
      runId: input.runId,
      sessionId: input.sessionId,
      clock,
    });

  const budget =
    input.budgetGuard ??
    createBudgetGuard({
      limits: {
        maxIterations: 16,
        maxToolCalls: 64,
        ...input.budget,
      },
      clock,
      onWarning: (warning) => {
        tracer.emit({
          phase: "finalize",
          event: "budget.warning",
          level: "warn",
          attrs: { axis: warning.axis, fraction: Math.round(warning.fraction * 100) / 100 },
        });
        emit({ type: "budget.warning", warning, ts: ts() });
      },
    });

  const catalog = input.catalog ?? createDefaultModelCatalogPort();
  const planner = input.planner ?? createHarnessPlanner({ catalog });
  const compactor = input.compactor ?? createContextCompactor();
  const toolExecutor = input.toolExecutor ?? createToolExecutor({ tools: [], clock });

  const constraints: PinnedConstraint[] = [...(input.constraints ?? [])];
  const messages: HarnessMessage[] =
    input.initialMessages && input.initialMessages.length > 0
      ? input.initialMessages.map((m) => ({ ...m, content: m.content.map((p) => ({ ...p })) }))
      : [{ id: `msg-user-0`, role: "user", pinned: true, content: [{ type: "text", text: input.goal }] }];

  const changedFilesMap = new Map<string, SandboxModifiedFile>();
  let workspaceRevision = 0;

  // 1. Plan & Route
  const planSpan = tracer.startSpan("plan", "harness.plan", { mode: input.mode });
  const plan = await planner.plan(
    {
      goal: input.goal,
      mode: input.mode,
      planTier: input.planTier,
      contextTokens: Math.ceil(
        (input.systemPrompt.length + messages.reduce((sum, m) => sum + JSON.stringify(m.content).length, 0)) / 4,
      ),
      toolsOffered: toolExecutor.tools.map((t) => t.name),
      constraints,
      budgetRemaining: budget.snapshot().limits,
      requestedModelId: input.requestedModelId,
      requestedEffort: input.requestedEffort,
    },
    input.signal,
  );
  planSpan.end({
    ok: true,
    attrs: { planId: plan.planId, stepCount: plan.steps.length, modelId: plan.route.modelId, provider: plan.route.provider },
  });

  let activeModelId = plan.route.modelId;
  const activeEffort = plan.route.effort;
  const candidateModels = [plan.route.modelId, ...plan.route.alternates];
  let modelCursor = 0;

  emit({ type: "run.started", runId: input.runId, sessionId: input.sessionId, mode: input.mode, modelId: activeModelId, ts: ts() });
  emit({ type: "route.selected", route: plan.route, ts: ts() });
  emit({ type: "plan.updated", plan, ts: ts() });

  const maxModelRetries = Math.max(1, input.maxModelPreStreamRetries ?? 2);
  const maxRepairRounds = Math.max(0, input.maxRepairRounds ?? 2);
  const checks = input.verificationChecks ?? [];

  let finalText = "";
  let endReason: HarnessRunEndReason = "done_unchecked";
  let terminalError: string | undefined;
  let lastVerification: VerificationOutcome | null = null;
  let repairRoundsUsed = 0;
  let iteration = 0;
  let nextTurnOrigin: "user" | "gate" | "retry" = "user";

  const toolDescriptions = toolExecutor.tools.map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    schema: (t.input ?? t.inputSchema) as Record<string, unknown> | undefined,
  }));

  try {
    outer: for (;;) {
      if (input.signal.aborted) {
        endReason = "cancelled";
        break;
      }

      const preCheck = budget.check();
      if (preCheck.exhausted) {
        emit({ type: "budget.reached", snapshot: preCheck, ts: ts() });
        endReason = preCheck.breachedAxis === "iterations" ? "step_limit" : "budget";
        break;
      }

      const iterBudget = budget.beginIteration();
      if (iterBudget.exhausted) {
        emit({ type: "budget.reached", snapshot: iterBudget, ts: ts() });
        endReason = iterBudget.breachedAxis === "iterations" ? "step_limit" : "budget";
        break;
      }
      iteration += 1;

      const modelDescriptor = catalog.resolveModel(activeModelId);
      const contextWindowTokens = modelDescriptor?.contextWindow ?? 128_000;
      const outputReserveTokens = Math.min(modelDescriptor?.maxOutputTokens ?? 8_192, Math.floor(contextWindowTokens * 0.25));

      // 2. Context & Memory Compaction (auto threshold)
      let prepared = await compactor.prepare({
        systemPrompt: input.systemPrompt,
        messages,
        constraints,
        durableMemory: input.durableMemory,
        contextWindowTokens,
        outputReserveTokens,
        mode: "auto",
        signal: input.signal,
      });
      if (prepared.compacted) {
        messages.splice(0, messages.length, ...prepared.messages);
        tracer.emit({
          phase: "compact",
          event: "context.compacted",
          ok: true,
          attrs: {
            strategy: prepared.strategy ?? "summarize",
            source: prepared.source ?? "structural",
            tokensBefore: prepared.tokensBefore,
            tokensAfter: prepared.tokensAfter,
            beforeMessages: prepared.beforeMessages,
            afterMessages: prepared.afterMessages,
            droppedConstraints: prepared.droppedConstraints,
          },
        });
        emit({
          type: "context.compacted",
          strategy: prepared.strategy ?? "summarize",
          source: prepared.source ?? "structural",
          tokensBefore: prepared.tokensBefore,
          tokensAfter: prepared.tokensAfter,
          beforeMessages: prepared.beforeMessages,
          afterMessages: prepared.afterMessages,
          ts: ts(),
        });
      }

      const turnId = `${input.runId}:turn:${iteration}`;
      emit({ type: "model.turn_started", turnId, iteration, origin: nextTurnOrigin, ts: ts() });
      nextTurnOrigin = "user";

      // 3. Model Call with strict pre-first-byte retry/failover & overflow compaction
      let textAcc = "";
      let thinkingAcc = "";
      const toolCalls: ToolCallRequest[] = [];
      let stopReason: "end_turn" | "tool_calls" | "max_tokens" | "refusal" = "end_turn";
      let stepUsage: TokenUsageReport | null = null;
      let compactedOnOverflow = false;
      let modelAttempt = 0;

      const textItemId = `${turnId}:text`;
      const thinkingItemId = `${turnId}:thinking`;

      for (;;) {
        modelAttempt += 1;
        textAcc = "";
        thinkingAcc = "";
        toolCalls.length = 0;
        stepUsage = null;
        let receivedAnyChunk = false;

        const modelSpan = tracer.startSpan("model", "model.stream", {
          modelId: activeModelId,
          iteration,
          attempt: modelAttempt,
        });

        try {
          for await (const chunk of input.model.stream({
            modelId: activeModelId,
            effort: activeEffort,
            systemPrompt: prepared.systemPrompt,
            messages,
            tools: toolDescriptions,
            signal: input.signal,
          })) {
            if (input.signal.aborted) break;
            receivedAnyChunk = true;
            if (chunk.type === "text_delta") {
              textAcc += chunk.text;
              emit({ type: "model.text_delta", itemId: textItemId, text: chunk.text, ts: ts() });
            } else if (chunk.type === "thinking_delta") {
              thinkingAcc += chunk.text;
              emit({ type: "model.thinking_delta", itemId: thinkingItemId, text: chunk.text, ts: ts() });
            } else if (chunk.type === "tool_call") {
              toolCalls.push({
                callId: chunk.callId,
                name: chunk.name,
                argsText: chunk.argsText,
                round: iteration,
                index: toolCalls.length,
              });
            } else if (chunk.type === "usage") {
              stepUsage = chunk.usage;
            } else if (chunk.type === "done") {
              stopReason = chunk.stopReason;
            }
          }
          modelSpan.end({
            ok: !input.signal.aborted,
            attrs: {
              inputTokens: stepUsage?.inputTokens ?? 0,
              outputTokens: stepUsage?.outputTokens ?? 0,
              cacheReadTokens: stepUsage?.cacheReadTokens ?? 0,
            },
          });
          break;
        } catch (err) {
          modelSpan.end({
            ok: false,
            errorCode: err instanceof HarnessProviderError ? err.options.code : "internal",
          });

          if (input.signal.aborted) {
            endReason = "cancelled";
            break outer;
          }

          // Context overflow recovery before any chunk was streamed
          if (
            err instanceof HarnessProviderError &&
            err.options.code === "context_overflow" &&
            !receivedAnyChunk &&
            !compactedOnOverflow
          ) {
            compactedOnOverflow = true;
            prepared = await compactor.prepare({
              systemPrompt: input.systemPrompt,
              messages,
              constraints,
              durableMemory: input.durableMemory,
              contextWindowTokens,
              outputReserveTokens,
              mode: "overflow",
              signal: input.signal,
            });
            if (prepared.compacted) {
              messages.splice(0, messages.length, ...prepared.messages);
              emit({
                type: "context.compacted",
                strategy: prepared.strategy ?? "summarize",
                source: prepared.source ?? "structural",
                tokensBefore: prepared.tokensBefore,
                tokensAfter: prepared.tokensAfter,
                beforeMessages: prepared.beforeMessages,
                afterMessages: prepared.afterMessages,
                ts: ts(),
              });
              modelAttempt -= 1;
              continue;
            }
          }

          // Strict zero-double-billing pre-first-byte retry / cross-provider failover
          const canRetryPreFirstByte =
            err instanceof HarnessProviderError &&
            err.options.retryable &&
            err.options.preFirstByte !== false &&
            err.options.code !== "content_filter" &&
            !receivedAnyChunk &&
            modelAttempt <= maxModelRetries;

          if (canRetryPreFirstByte) {
            const fromModel = activeModelId;
            let toModel = activeModelId;
            // Fail over to next alternate candidate when available (or catalog fallback)
            if (modelCursor + 1 < candidateModels.length) {
              modelCursor += 1;
              toModel = candidateModels[modelCursor];
            } else {
              const alt = catalog.selectFallback?.(activeModelId, err.options.code, {
                tools: toolExecutor.tools.length > 0,
                noTraining: true,
              });
              if (alt && alt.id !== activeModelId) {
                toModel = alt.id;
              }
            }
            const delayMs = computeBackoffDelayMs({
              attempt: modelAttempt,
              baseDelayMs: toModel !== fromModel ? 200 : 500,
              maxDelayMs: 6_000,
              retryAfterMs: toModel === fromModel ? err.options.retryAfterMs : null,
              random: input.random,
            });
            tracer.emit({
              phase: "model",
              event: "model.retry",
              level: "warn",
              ok: false,
              errorCode: err.options.code,
              attrs: { attempt: modelAttempt, maxAttempts: maxModelRetries, delayMs, fromModelId: fromModel, toModelId: toModel },
            });
            emit({
              type: "model.retry",
              attempt: modelAttempt,
              maxAttempts: maxModelRetries,
              delayMs,
              fromModelId: fromModel,
              toModelId: toModel,
              reason: err.options.code,
              ts: ts(),
            });
            activeModelId = toModel;
            const waited = await sleep(delayMs, input.signal);
            if (!waited || input.signal.aborted) {
              endReason = "cancelled";
              break outer;
            }
            continue;
          }

          terminalError = scanAndRedact(err instanceof Error ? err.message : String(err)).sanitizedText;
          emit({
            type: "run.error",
            code: err instanceof HarnessProviderError ? err.options.code : "internal",
            message: terminalError,
            retryable: false,
            ts: ts(),
          });
          endReason = "error";
          break outer;
        }
      }

      if (thinkingAcc) emit({ type: "model.thinking", itemId: thinkingItemId, summary: thinkingAcc, ts: ts() });
      if (textAcc) {
        finalText = textAcc;
        emit({ type: "model.text", itemId: textItemId, text: textAcc, ts: ts() });
      }

      // Charge model usage to 4-axis BudgetGuard
      if (stepUsage) {
        const rates = catalog.priceFor(activeModelId) ?? DEFAULT_FALLBACK_RATES;
        const postUsage = budget.chargeTokens(stepUsage, rates);
        if (postUsage.exhausted && toolCalls.length === 0) {
          emit({ type: "budget.reached", snapshot: postUsage, ts: ts() });
          endReason = "budget";
          break;
        }
      }

      if (input.signal.aborted) {
        endReason = "cancelled";
        break;
      }

      // Append assistant message to transcript
      const assistantParts: HarnessContentPart[] = [];
      if (thinkingAcc) assistantParts.push({ type: "thinking", text: thinkingAcc });
      if (textAcc) assistantParts.push({ type: "text", text: textAcc });
      for (const tc of toolCalls) {
        assistantParts.push({ type: "tool_call", callId: tc.callId, name: tc.name, argsText: tc.argsText });
      }
      if (assistantParts.length > 0) {
        messages.push({ id: `${turnId}:assistant`, role: "assistant", content: assistantParts });
      }

      // 4. Execute tool calls if any
      if (toolCalls.length > 0) {
        const outcomes = await toolExecutor.executeBatch(toolCalls, {
          runId: input.runId,
          sessionId: input.sessionId,
          userId: input.userId,
          conversationId: input.conversationId,
          projectId: input.projectId,
          signal: input.signal,
          budget,
          tracer,
          onEvent: (ev) => {
            if (ev.type === "file.changed") {
              changedFilesMap.set(ev.file.path, ev.file);
              workspaceRevision += 1;
            }
            emit(ev);
          },
        });

        // Always append a matching tool_result for EVERY tool_call so transcript stays valid even on abort!
        messages.push({
          id: `${turnId}:tools`,
          role: "user",
          content: outcomes.map((o) => ({
            type: "tool_result" as const,
            callId: o.callId,
            toolName: o.name,
            content: o.text,
            isError: o.isError,
            status: o.status,
          })),
        });

        if (input.signal.aborted) {
          endReason = "cancelled";
          break;
        }
        const postTool = budget.check();
        if (postTool.exhausted) {
          emit({ type: "budget.reached", snapshot: postTool, ts: ts() });
          endReason = postTool.breachedAxis === "iterations" ? "step_limit" : "budget";
          break;
        }
        continue;
      }

      if (stopReason === "refusal") {
        endReason = "blocked";
        break;
      }

      // 5. Automated Verifier / Critic Gate before declaring completion
      if (input.verifier && checks.length > 0) {
        const diff = input.getDiff ? await input.getDiff() : undefined;
        const verification = await input.verifier.verify({
          runId: input.runId,
          sandboxId: input.sandboxId ?? `sbx:${input.sessionId}`,
          revision: workspaceRevision,
          round: repairRoundsUsed + 1,
          changedFiles: [...changedFilesMap.keys()],
          diff,
          checks,
          constraints,
          signal: input.signal,
          tracer,
          onEvent: emit,
        });
        lastVerification = verification;

        if (verification.verdict === "passed") {
          endReason = "done_checked";
          break;
        }
        if (verification.verdict === "unchecked") {
          endReason = "done_unchecked";
          break;
        }

        // Verification failed: trigger bounded self-repair round if allowance remains
        if (repairRoundsUsed < maxRepairRounds && verification.repairPrompt && !budget.exhausted) {
          repairRoundsUsed += 1;
          nextTurnOrigin = "gate";
          emit({
            type: "run.continued",
            reason: "checks_failing",
            detail: verification.summary,
            revision: workspaceRevision,
            ts: ts(),
          });
          messages.push({
            id: `${turnId}:repair:${repairRoundsUsed}`,
            role: "user",
            content: [{ type: "text", text: verification.repairPrompt }],
          });
          continue;
        }

        endReason = "checks_failing";
        break;
      }

      endReason = "done_unchecked";
      break;
    }
  } catch (err) {
    if (input.signal.aborted) {
      endReason = "cancelled";
    } else {
      terminalError = scanAndRedact(err instanceof Error ? err.message : String(err)).sanitizedText;
      endReason = "error";
      emit({ type: "run.error", code: "internal", message: terminalError, retryable: false, ts: ts() });
    }
  }

  const finalSnap = budget.snapshot();
  const durationMs = Math.max(0, clock.now() - startedAt);
  const changedFiles = [...changedFilesMap.values()];
  const finalChecks: readonly VerificationResult[] = lastVerification?.results ?? [];

  const summary =
    endReason === "done_checked"
      ? lastVerification?.summary ?? "Completed and verified."
      : endReason === "done_unchecked"
        ? "Completed."
        : endReason === "checks_failing"
          ? lastVerification?.summary ?? "Finished with failing verification checks."
          : endReason === "budget"
            ? finalSnap.reason ?? "Stopped at budget limit."
            : endReason === "step_limit"
              ? "Stopped at iteration limit."
              : endReason === "cancelled"
                ? "Cancelled."
                : terminalError ?? "Run failed.";

  tracer.emit({
    phase: "finalize",
    event: "harness.finished",
    level: endReason === "error" || endReason === "checks_failing" ? "warn" : "info",
    durationMs,
    ok: endReason === "done_checked" || endReason === "done_unchecked",
    attrs: {
      endReason,
      filesChanged: changedFiles.length,
      inputTokens: finalSnap.used.inputTokens,
      outputTokens: finalSnap.used.outputTokens,
      costMicroUsd: finalSnap.used.costMicroUsd,
      activeMs: finalSnap.used.activeMs,
      iteration,
    },
  });

  emit({
    type: "run.outcome",
    endReason,
    summary,
    checks: finalChecks,
    filesChanged: changedFiles.length,
    durationMs,
    usage: finalSnap.used,
    ts: ts(),
  });

  return {
    runId: input.runId,
    endReason,
    finalText,
    plan,
    messages,
    changedFiles,
    verification: lastVerification,
    usage: finalSnap.used,
    durationMs,
    events,
    traces: tracer.events(),
    ...(terminalError ? { error: terminalError } : {}),
  };
}
