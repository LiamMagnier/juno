/**
 * Production Agent Tool Executor.
 *
 * Guarantees:
 * 1. Strict JSON parsing & schema validation (`portableArgumentsProblem` +
 *    `coercePortableArguments` for Alevr/sandbox tools; `shallowArgumentsProblem`
 *    for external connectors). Invalid JSON or unknown keys never run.
 * 2. Bounded batch concurrency (max 4 parallel-safe reads; writes/external/destructive
 *    calls execute strictly sequentially in call order; max 32 calls per round).
 * 3. Unified `IdempotencyStore`:
 *    - Call-level replay (`deriveCallIdempotencyKey`) prevents double execution on
 *      reconnect/retry and fails closed on argument digest conflicts (`conflict`).
 *    - In-flight duplicate coalescing and `outcome_unknown` protection for interrupted writes.
 *    - Read-level dedupe cache invalidated automatically after any state-mutating call.
 * 4. Action-bound HITL approval gate (`HitlGate`): pauses the budget clock while
 *    awaiting human approval and starts the per-tool timeout timer ONLY AFTER
 *    authorization succeeds.
 * 5. Bounded exponential backoff + jitter retries strictly for idempotent/read
 *    transient errors (`rate_limited`, `unavailable`, `timeout`, `provider_error`);
 *    non-idempotent mutating calls are NEVER retried automatically.
 * 6. Read-before-edit guard (`readBeforeEdit`) and repeat-call loop guard.
 * 7. Clean `AbortSignal` handling: every pending or interrupted call receives a
 *    typed `cancelled` outcome before returning so transcripts never contain
 *    unanswered tool calls.
 * 8. Zero secret leakage: all error text, tool progress chunks, and trace metadata
 *    are scrubbed via `scanAndRedact` / `redactRecord`.
 */

import {
  coercePortableArguments,
  parseToolArguments,
  portableArgumentsProblem,
  shallowArgumentsProblem,
} from "@/lib/tools/validate";
import { PRODUCT_NAME } from "@/lib/brand/names";
import { scanAndRedact } from "@/lib/security/dlp";
import type { ToolErrorCode, ToolOutcomeStatus } from "@/lib/tools/types";
import type { BudgetGuard } from "./budget";
import { buildHitlApprovalRequest, createPolicyHitlGate } from "./hitl";
import {
  createMemoryIdempotencyStore,
  deriveCallIdempotencyKey,
  deriveReadDedupeKey,
  hashCanonicalArgs,
  type IdempotencyStore,
} from "./idempotency";
import {
  computeBackoffDelayMs,
  isRetryableToolOutcome,
  resolveToolRetryPolicy,
  sleepAbortable,
} from "./retry";
import type { HarnessTracer } from "./trace";
import {
  systemHarnessClock,
  type HarnessClock,
  type HarnessEvent,
  type HarnessToolHandler,
  type HitlGate,
  type ToolCallRequest,
  type ToolExecutionOutcome,
} from "./types";

export const HARNESS_MAX_PARALLEL_READS = 4;
export const HARNESS_MAX_CALLS_PER_ROUND = 32;
export const HARNESS_MAX_TOOL_RESULT_CHARS = 100_000;
const REPEAT_CALL_WARNING_THRESHOLD = 3;

class ToolTimeoutError extends Error {
  constructor(readonly timeoutMs: number) {
    super(`Tool timed out after ${timeoutMs}ms`);
    this.name = "ToolTimeoutError";
  }
}

export interface ToolExecutorOptions {
  tools: readonly HarnessToolHandler[];
  idempotency?: IdempotencyStore;
  hitl?: HitlGate;
  clock?: HarnessClock;
  random?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<boolean>;
  maxParallelReads?: number;
  maxCallsPerRound?: number;
  /** Enforce read-before-edit on existing files (edit_file/write_file). Default true. */
  enforceReadBeforeEdit?: boolean;
  /** Optional checker to tell whether a target path already exists before editing. */
  fileExists?: (filePath: string) => boolean;
  policy?: "always_ask" | "ask_for_any_change" | "ask_for_important_actions" | "allow_selected_low_risk" | "block";
  unattended?: boolean;
}

export interface ToolBatchRunContext {
  runId: string;
  sessionId: string;
  userId?: string;
  conversationId?: string | null;
  projectId?: string | null;
  signal: AbortSignal;
  budget: BudgetGuard;
  tracer?: HarnessTracer;
  onEvent?: (event: HarnessEvent) => void;
}

export interface HarnessToolExecutor {
  readonly tools: readonly HarnessToolHandler[];
  executeBatch(
    calls: readonly ToolCallRequest[],
    ctx: ToolBatchRunContext,
  ): Promise<ToolExecutionOutcome[]>;
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function sanitizeText(raw: string): string {
  const clean = scanAndRedact(raw).sanitizedText;
  if (clean.length <= HARNESS_MAX_TOOL_RESULT_CHARS) return clean;
  return `${clean.slice(0, HARNESS_MAX_TOOL_RESULT_CHARS)}\n…[output truncated at ${HARNESS_MAX_TOOL_RESULT_CHARS} chars]`;
}

function failedToolOutcome(
  call: ToolCallRequest,
  errorCode: ToolErrorCode,
  message: string,
  status: ToolOutcomeStatus = "failed",
  attempts = 0,
  durationMs?: number,
): ToolExecutionOutcome {
  const safe = sanitizeText(message);
  return {
    callId: call.callId,
    ...(call.providerCallId !== undefined ? { providerCallId: call.providerCallId } : {}),
    name: call.name,
    status,
    text: safe,
    body: safe,
    isError: true,
    errorCode,
    attempts,
    ...(durationMs !== undefined ? { durationMs } : {}),
  };
}

type PreparedCall =
  | {
      ok: true;
      call: ToolCallRequest;
      handler: HarnessToolHandler;
      args: Record<string, unknown>;
      argsDigest: string;
      callKey: string;
      readDedupeKey: string | null;
    }
  | {
      ok: false;
      call: ToolCallRequest;
      errorCode: ToolErrorCode;
      message: string;
    };

function groupPreparedCalls(prepared: readonly PreparedCall[]): PreparedCall[][] {
  const groups: PreparedCall[][] = [];
  let parallelGroup: PreparedCall[] = [];
  for (const item of prepared) {
    if (item.ok && item.handler.parallelSafe && item.handler.risk === "read") {
      parallelGroup.push(item);
      continue;
    }
    if (parallelGroup.length > 0) {
      groups.push(parallelGroup);
      parallelGroup = [];
    }
    groups.push([item]);
  }
  if (parallelGroup.length > 0) groups.push(parallelGroup);
  return groups;
}

export function createToolExecutor(options: ToolExecutorOptions): HarnessToolExecutor {
  const toolMap = new Map<string, HarnessToolHandler>(options.tools.map((t) => [t.name, t]));
  const clock = options.clock ?? systemHarnessClock;
  const idempotency = options.idempotency ?? createMemoryIdempotencyStore({ clock });
  const hitl = options.hitl ?? createPolicyHitlGate({ policy: options.policy, unattended: options.unattended });
  const sleep = options.sleep ?? sleepAbortable;
  const maxParallel = Math.max(1, options.maxParallelReads ?? HARNESS_MAX_PARALLEL_READS);
  const maxCallsPerRound = Math.max(1, options.maxCallsPerRound ?? HARNESS_MAX_CALLS_PER_ROUND);
  const enforceReadBeforeEdit = options.enforceReadBeforeEdit !== false;

  // Per-executor state across rounds (read-before-edit + consecutive repeat detector)
  const readFiles = new Set<string>();
  let lastRepeatSignature: string | null = null;
  let consecutiveRepeats = 0;

  const prepareCall = (call: ToolCallRequest, index: number, sessionId: string): PreparedCall => {
    if (index >= maxCallsPerRound) {
      return {
        ok: false,
        call,
        errorCode: "budget",
        message: `Refused: round exceeded maximum of ${maxCallsPerRound} tool calls.`,
      };
    }
    const handler = toolMap.get(call.name);
    if (!handler) {
      return {
        ok: false,
        call,
        errorCode: "unknown_tool",
        message: `Unknown tool "${call.name}". Choose a registered tool.`,
      };
    }
    try {
      const parsed = parseToolArguments(call.argsText);
      if (!parsed.ok) {
        return { ok: false, call, errorCode: "invalid_args", message: parsed.text };
      }
      const schemaProblem = handler.input
        ? portableArgumentsProblem(parsed.args, handler.input)
        : shallowArgumentsProblem(parsed.args, handler.inputSchema);
      if (schemaProblem) {
        return { ok: false, call, errorCode: "invalid_args", message: schemaProblem };
      }
      const args = handler.input ? coercePortableArguments(parsed.args, handler.input) : parsed.args;
      const argsDigest = hashCanonicalArgs(args);
      const callKey = call.idempotencyKey ?? deriveCallIdempotencyKey(sessionId, handler.name, call.callId);
      const readDedupeKey =
        handler.dedupe !== false && handler.risk === "read" && handler.idempotent
          ? deriveReadDedupeKey(sessionId, handler.name, argsDigest)
          : null;
      return { ok: true, call, handler, args, argsDigest, callKey, readDedupeKey };
    } catch (error) {
      const detail = error instanceof RangeError ? "arguments nested too deeply" : "arguments could not be parsed";
      return { ok: false, call, errorCode: "invalid_args", message: `Invalid arguments: ${detail}.` };
    }
  };

  const runPrepared = async (item: PreparedCall, ctx: ToolBatchRunContext): Promise<ToolExecutionOutcome> => {
    const ts = () => new Date(clock.now()).toISOString();
    const emit = (ev: HarnessEvent) => ctx.onEvent?.(ev);

    if (!item.ok) {
      const outcome = failedToolOutcome(item.call, item.errorCode, item.message);
      ctx.tracer?.emit({
        phase: "tool",
        event: "tool.validation_failed",
        level: "warn",
        ok: false,
        errorCode: item.errorCode,
        attrs: { callId: item.call.callId, toolName: item.call.name, round: item.call.round },
      });
      emit({ type: "tool.finished", outcome, ts: ts() });
      return outcome;
    }

    const { call, handler, args, argsDigest, callKey, readDedupeKey } = item;

    // 1. Cancellation check before any work begins
    if (ctx.signal.aborted) {
      const cancelled = failedToolOutcome(call, "cancelled", "Cancelled before execution.", "cancelled");
      emit({ type: "tool.finished", outcome: cancelled, ts: ts() });
      return cancelled;
    }

    // 2. Budget check before dispatch
    const preBudget = ctx.budget.check();
    if (preBudget.exhausted) {
      const budgeted = failedToolOutcome(
        call,
        "budget",
        preBudget.reason ?? "Budget limit reached before tool execution.",
      );
      emit({ type: "tool.finished", outcome: budgeted, ts: ts() });
      return budgeted;
    }

    // 3. Read-before-edit guard for file-mutating tools
    if (enforceReadBeforeEdit && (handler.name === "edit_file" || handler.name === "write_file")) {
      const targetPath = typeof args.path === "string" ? args.path : null;
      const mustHaveRead =
        targetPath !== null &&
        (handler.name === "edit_file" || (options.fileExists ? options.fileExists(targetPath) : false));
      if (targetPath && mustHaveRead && !readFiles.has(targetPath)) {
        const refused = failedToolOutcome(
          call,
          "blocked",
          `Refused: read "${targetPath}" before modifying it so edits apply against current contents.`,
        );
        emit({ type: "tool.finished", outcome: refused, ts: ts() });
        return refused;
      }
    }

    // 4. Call-level idempotency check (protects retries/reconnects across attempts)
    const callAcquire = await idempotency.acquire(callKey, argsDigest);
    if (callAcquire.kind === "conflict") {
      const conflict = failedToolOutcome(call, "blocked", callAcquire.reason);
      ctx.tracer?.emit({
        phase: "tool",
        event: "tool.idempotency_conflict",
        level: "warn",
        ok: false,
        errorCode: "blocked",
        attrs: { callId: call.callId, toolName: handler.name },
      });
      emit({ type: "tool.finished", outcome: conflict, ts: ts() });
      return conflict;
    }
    if (callAcquire.kind === "replay") {
      const replayed: ToolExecutionOutcome = {
        ...callAcquire.outcome,
        callId: call.callId,
        ...(call.providerCallId !== undefined ? { providerCallId: call.providerCallId } : {}),
        replayed: true,
      };
      ctx.tracer?.emit({
        phase: "tool",
        event: "tool.idempotency_replay",
        ok: !replayed.isError,
        attrs: { callId: call.callId, toolName: handler.name, replayed: true },
      });
      emit({ type: "tool.finished", outcome: replayed, ts: ts() });
      return replayed;
    }
    if (callAcquire.kind === "outcome_unknown") {
      const unknown = failedToolOutcome(
        call,
        "outcome_unknown",
        "Previous attempt with this idempotency key had an unknown outcome; refusing automatic re-execution.",
        "outcome_unknown",
      );
      emit({ type: "tool.finished", outcome: unknown, ts: ts() });
      return unknown;
    }
    if (callAcquire.kind === "in_flight") {
      const waited = await raceWithSignal(callAcquire.wait, ctx.signal).catch(() => null);
      if (!waited || ctx.signal.aborted) {
        const cancelled = failedToolOutcome(call, "cancelled", "Cancelled while waiting on duplicate call.", "cancelled");
        emit({ type: "tool.finished", outcome: cancelled, ts: ts() });
        return cancelled;
      }
      if (waited.status === "settled") {
        const replayed = { ...waited.outcome, callId: call.callId, replayed: true };
        emit({ type: "tool.finished", outcome: replayed, ts: ts() });
        return replayed;
      }
      const unknown = failedToolOutcome(
        call,
        "outcome_unknown",
        "In-flight duplicate ended with unknown outcome.",
        "outcome_unknown",
      );
      emit({ type: "tool.finished", outcome: unknown, ts: ts() });
      return unknown;
    }

    // 5. Read-level dedupe check (identical read arguments in same session before any write)
    if (readDedupeKey) {
      const readAcquire = await idempotency.acquire(readDedupeKey, argsDigest);
      if (readAcquire.kind === "replay") {
        const cached: ToolExecutionOutcome = {
          ...readAcquire.outcome,
          callId: call.callId,
          ...(call.providerCallId !== undefined ? { providerCallId: call.providerCallId } : {}),
          cached: true,
          replayed: false,
        };
        await idempotency.settle(callKey, argsDigest, cached);
        ctx.tracer?.emit({
          phase: "tool",
          event: "tool.cache_hit",
          ok: true,
          attrs: { callId: call.callId, toolName: handler.name, cached: true },
        });
        emit({ type: "tool.finished", outcome: cached, ts: ts() });
        return cached;
      }
      if (readAcquire.kind === "in_flight") {
        const waited = await raceWithSignal(readAcquire.wait, ctx.signal).catch(() => null);
        if (waited && waited.status === "settled") {
          const cached = { ...waited.outcome, callId: call.callId, cached: true };
          await idempotency.settle(callKey, argsDigest, cached);
          emit({ type: "tool.finished", outcome: cached, ts: ts() });
          return cached;
        }
      }
    }

    let settled = false;
    let receiptId: string | null = null;
    const span = ctx.tracer?.startSpan("tool", "tool.dispatch", {
      callId: call.callId,
      toolName: handler.name,
      toolRisk: handler.risk,
      round: call.round,
    });

    try {
      // 6. HITL Authorization Gate (pauses wall-clock budget during human wait!)
      const approvalReq = buildHitlApprovalRequest({
        runId: ctx.runId,
        sessionId: ctx.sessionId,
        callId: call.callId,
        userId: ctx.userId,
        conversationId: ctx.conversationId,
        projectId: ctx.projectId,
        connectorId: handler.origin === "connector" ? handler.title : "juno_runtime",
        connectorLabel: handler.origin === "connector" ? handler.title : `${PRODUCT_NAME} Harness`,
        toolName: handler.name,
        risk: handler.risk,
        args,
        policy: options.policy ?? "ask_for_any_change",
        unattended: options.unattended,
        now: clock.now(),
      });

      const needsApprovalNotice =
        approvalReq.riskTier === "destructive_sensitive" ||
        approvalReq.riskTier === "external_action" ||
        (approvalReq.riskTier === "reversible_write" && (options.policy ?? "ask_for_any_change") !== "ask_for_important_actions");
      if (needsApprovalNotice) {
        emit({ type: "tool.awaiting_approval", request: approvalReq, ts: ts() });
      }

      const resumeClock = ctx.budget.pauseClock();
      let decision;
      try {
        decision = await hitl.authorize(approvalReq, ctx.signal);
      } finally {
        resumeClock();
      }

      if (decision.kind === "replay") {
        settled = true;
        await idempotency.settle(callKey, argsDigest, decision.outcome);
        span?.end({ ok: !decision.outcome.isError, attrs: { replayed: true } });
        emit({ type: "tool.finished", outcome: decision.outcome, ts: ts() });
        return decision.outcome;
      }

      if (decision.kind === "deny") {
        emit({
          type: "tool.approval_resolved",
          callId: call.callId,
          approvalId: decision.receiptId ?? call.callId,
          decision: "deny",
          by: decision.by,
          feedback: decision.reason,
          ts: ts(),
        });
        const status: ToolOutcomeStatus =
          decision.status === "denied"
            ? "denied"
            : decision.status === "expired"
              ? "expired"
              : decision.status === "superseded"
                ? "cancelled"
                : "failed";
        const errorCode: ToolErrorCode =
          decision.status === "denied"
            ? "denied"
            : decision.status === "expired"
              ? "expired"
              : decision.status === "superseded"
                ? "cancelled"
                : "blocked";
        const denied = failedToolOutcome(call, errorCode, decision.reason, status);
        settled = true;
        if (status === "cancelled") {
          await idempotency.release(callKey);
        } else {
          await idempotency.settle(callKey, argsDigest, denied);
        }
        if (readDedupeKey) await idempotency.release(readDedupeKey);
        span?.end({ ok: false, errorCode, attrs: { decision: "deny", by: decision.by, riskTier: approvalReq.riskTier } });
        emit({ type: "tool.finished", outcome: denied, ts: ts() });
        return denied;
      }

      receiptId = decision.receiptId;
      if (needsApprovalNotice) {
        emit({
          type: "tool.approval_resolved",
          callId: call.callId,
          approvalId: receiptId ?? call.callId,
          decision: decision.scope === "one_time" ? "allow_once" : "allow_always",
          by: decision.by,
          ts: ts(),
        });
      }

      // 7. Count tool call against budget AFTER authorization
      const postToolBudget = ctx.budget.recordToolCall();
      if (postToolBudget.exhausted) {
        const budgeted = failedToolOutcome(call, "budget", postToolBudget.reason ?? "Tool call budget reached.");
        settled = true;
        await idempotency.settle(callKey, argsDigest, budgeted);
        await hitl.complete(receiptId, false, budgeted.body).catch(() => undefined);
        span?.end({ ok: false, errorCode: "budget" });
        emit({ type: "tool.finished", outcome: budgeted, ts: ts() });
        return budgeted;
      }

      // 8. Bounded execution with per-attempt post-authorization timer & exponential backoff retry
      const retryPolicy = resolveToolRetryPolicy({
        risk: handler.risk,
        idempotent: handler.idempotent,
        override: handler.retryPolicy,
      });

      let finalOutcome: ToolExecutionOutcome | null = null;
      const startedOverall = clock.now();

      for (let attempt = 1; attempt <= retryPolicy.maxAttempts; attempt++) {
        if (ctx.signal.aborted) {
          finalOutcome = failedToolOutcome(call, "cancelled", "Cancelled during execution.", "cancelled", attempt - 1);
          break;
        }

        emit({
          type: "tool.started",
          callId: call.callId,
          toolName: handler.name,
          attempt,
          timeoutMs: handler.timeoutMs,
          ts: ts(),
        });

        const attemptController = new AbortController();
        const onTurnAbort = () => attemptController.abort(ctx.signal.reason ?? new DOMException("Aborted", "AbortError"));
        ctx.signal.addEventListener("abort", onTurnAbort, { once: true });
        const timer = setTimeout(() => attemptController.abort(new ToolTimeoutError(handler.timeoutMs)), handler.timeoutMs);
        timer.unref?.();

        let attemptOutcome: ToolExecutionOutcome;
        const attemptStart = clock.now();
        try {
          const rawResult = await raceWithSignal(
            handler.run(args, {
              runId: ctx.runId,
              sessionId: ctx.sessionId,
              callId: call.callId,
              round: call.round,
              signal: attemptController.signal,
              reportProgress: (chunk) => {
                if (attemptController.signal.aborted) return;
                emit({
                  type: "tool.progress",
                  callId: call.callId,
                  toolName: handler.name,
                  stream: chunk.stream,
                  text: scanAndRedact(chunk.text).sanitizedText.slice(0, 500),
                  ts: ts(),
                });
              },
            }),
            attemptController.signal,
          );
          const durationMs = rawResult.durationMs ?? Math.max(0, clock.now() - attemptStart);
          attemptOutcome = {
            ...rawResult,
            callId: call.callId,
            ...(call.providerCallId !== undefined ? { providerCallId: call.providerCallId } : {}),
            name: handler.name,
            text: sanitizeText(rawResult.text),
            body: sanitizeText(rawResult.body),
            attempts: attempt,
            durationMs,
          };
        } catch (err) {
          const elapsed = Math.max(0, clock.now() - attemptStart);
          if (ctx.signal.aborted) {
            const mutating = handler.risk !== "read" && !handler.idempotent;
            attemptOutcome = failedToolOutcome(
              call,
              mutating ? "outcome_unknown" : "cancelled",
              mutating
                ? "Cancelled while mutating call was in flight; outcome is unknown — verify before retrying."
                : "Cancelled while running.",
              mutating ? "outcome_unknown" : "cancelled",
              attempt,
              elapsed,
            );
          } else if (attemptController.signal.reason instanceof ToolTimeoutError || err instanceof ToolTimeoutError) {
            const mutating = handler.risk !== "read" && !handler.idempotent;
            attemptOutcome = failedToolOutcome(
              call,
              mutating ? "outcome_unknown" : "timeout",
              mutating
                ? `Timed out after ${handler.timeoutMs}ms while mutating action was in flight; outcome is unknown.`
                : `Tool "${handler.name}" timed out after ${handler.timeoutMs}ms.`,
              mutating ? "outcome_unknown" : "failed",
              attempt,
              elapsed,
            );
          } else {
            const msg = err instanceof Error ? err.message : String(err);
            attemptOutcome = failedToolOutcome(call, "tool_error", `Tool error: ${msg}`, "failed", attempt, elapsed);
          }
        } finally {
          clearTimeout(timer);
          ctx.signal.removeEventListener("abort", onTurnAbort);
        }

        finalOutcome = attemptOutcome;
        if (!attemptOutcome.isError) break;

        // Retry only when explicitly eligible under policy (reads/idempotent transient errors)
        if (
          isRetryableToolOutcome({
            errorCode: attemptOutcome.errorCode,
            attempt,
            policy: retryPolicy,
            signal: ctx.signal,
          })
        ) {
          const delayMs = computeBackoffDelayMs({
            attempt,
            baseDelayMs: retryPolicy.baseDelayMs,
            maxDelayMs: retryPolicy.maxDelayMs,
            random: options.random,
          });
          ctx.tracer?.emit({
            phase: "tool",
            event: "tool.retry",
            level: "warn",
            ok: false,
            errorCode: attemptOutcome.errorCode,
            attrs: {
              callId: call.callId,
              toolName: handler.name,
              attempt,
              maxAttempts: retryPolicy.maxAttempts,
              delayMs,
            },
          });
          emit({
            type: "tool.retrying",
            callId: call.callId,
            toolName: handler.name,
            attempt,
            maxAttempts: retryPolicy.maxAttempts,
            delayMs,
            errorCode: attemptOutcome.errorCode ?? "tool_error",
            ts: ts(),
          });
          const waited = await sleep(delayMs, ctx.signal);
          if (!waited) {
            finalOutcome = failedToolOutcome(call, "cancelled", "Cancelled during retry backoff.", "cancelled", attempt);
            break;
          }
          continue;
        }
        break;
      }

      let outcome =
        finalOutcome ?? failedToolOutcome(call, "tool_error", "Tool produced no outcome.", "failed", 1, clock.now() - startedOverall);

      // 9. Charge optional tool fee
      if (outcome.feeMicroUsd && outcome.feeMicroUsd > 0) {
        ctx.budget.chargeToolFee(outcome.feeMicroUsd);
      }

      // 10. Track read-before-edit files & emit file change events
      if (!outcome.isError) {
        if (handler.name === "read_file" && typeof args.path === "string") {
          readFiles.add(args.path);
        } else if ((handler.name === "write_file" || handler.name === "edit_file") && typeof args.path === "string") {
          readFiles.add(args.path);
        }
      }
      if (outcome.modifiedFiles?.length) {
        for (const file of outcome.modifiedFiles) {
          if (file.change !== "deleted") readFiles.add(file.path);
          emit({ type: "file.changed", callId: call.callId, file, ts: ts() });
        }
      }

      // 11. Consecutive repeat-call advisory reminder
      const repeatSig = `${handler.name}:${argsDigest}`;
      if (repeatSig === lastRepeatSignature) {
        consecutiveRepeats += 1;
      } else {
        lastRepeatSignature = repeatSig;
        consecutiveRepeats = 1;
      }
      if (consecutiveRepeats >= REPEAT_CALL_WARNING_THRESHOLD) {
        outcome = {
          ...outcome,
          text: `${outcome.text}\n\n[Harness notice: you repeated "${handler.name}" with identical arguments ${consecutiveRepeats} times. Try a different approach or conclude.]`,
        };
      }

      // 12. Settle idempotency store & invalidate read cache on any state-mutating call
      if (handler.risk !== "read" || !handler.parallelSafe) {
        await idempotency.invalidatePrefix(`read:${ctx.sessionId}:`);
      }

      settled = true;
      if (outcome.status === "outcome_unknown") {
        await idempotency.markUnknown(callKey, argsDigest);
        if (readDedupeKey) await idempotency.release(readDedupeKey);
      } else if (outcome.status === "cancelled") {
        // Cancelled before/during idempotent read can safely be retried on a fresh turn.
        await idempotency.release(callKey);
        if (readDedupeKey) await idempotency.release(readDedupeKey);
      } else {
        await idempotency.settle(callKey, argsDigest, outcome);
        if (readDedupeKey) {
          if (!outcome.isError) await idempotency.settle(readDedupeKey, argsDigest, outcome);
          else await idempotency.release(readDedupeKey);
        }
      }

      await hitl.complete(receiptId, !outcome.isError, outcome.body.slice(0, 4_000)).catch(() => undefined);
      span?.end({
        ok: !outcome.isError,
        errorCode: outcome.errorCode,
        attrs: {
          status: outcome.status,
          attempt: outcome.attempts,
          filesChanged: outcome.modifiedFiles?.length ?? 0,
        },
      });
      emit({ type: "tool.finished", outcome, ts: ts() });
      return outcome;
    } finally {
      if (!settled) {
        await idempotency.markUnknown(callKey, argsDigest).catch(() => undefined);
        if (readDedupeKey) await idempotency.release(readDedupeKey).catch(() => undefined);
        await hitl.complete(receiptId, false, "Interrupted before tool call settled.").catch(() => undefined);
      }
    }
  };

  return {
    tools: options.tools,
    async executeBatch(calls: readonly ToolCallRequest[], ctx: ToolBatchRunContext): Promise<ToolExecutionOutcome[]> {
      if (calls.length === 0) return [];
      const ts = () => new Date(clock.now()).toISOString();
      const prepared = calls.map((call, index) => prepareCall(call, index, ctx.sessionId));
      const results = new Array<ToolExecutionOutcome>(prepared.length);
      const indexByItem = new Map(prepared.map((item, i) => [item, i]));

      for (const item of prepared) {
        if (!item.ok) continue;
        ctx.onEvent?.({
          type: "tool.queued",
          callId: item.call.callId,
          toolName: item.handler.name,
          title: item.handler.title,
          risk: item.handler.risk,
          ts: ts(),
        });
      }

      for (const group of groupPreparedCalls(prepared)) {
        if (group.length === 1) {
          const item = group[0];
          results[indexByItem.get(item)!] = await runPrepared(item, ctx);
          continue;
        }
        let cursor = 0;
        const workerCount = Math.min(maxParallel, group.length);
        await Promise.all(
          Array.from({ length: workerCount }, async () => {
            while (cursor < group.length) {
              const item = group[cursor++];
              results[indexByItem.get(item)!] = await runPrepared(item, ctx);
            }
          }),
        );
      }

      return results;
    },
  };
}
