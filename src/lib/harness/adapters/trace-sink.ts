import "server-only";

import { logSync } from "@/lib/logger";
import { observability } from "@/lib/observability";
import type { TraceEvent } from "../types";

const HARNESS_RING_SIZE = 500;
const recentTraces: TraceEvent[] = [];

/**
 * Production observability sink for `HarnessTracer`:
 * - Emits secret-free structured JSON lines via `logSync` (`harness.<event>`).
 * - Feeds `observability.recordLatency` on terminal/model/tool/verify spans.
 * - Retains a bounded in-process ring buffer for diagnostics.
 */
export function emitHarnessTraceToServer(event: TraceEvent): void {
  recentTraces.push(event);
  if (recentTraces.length > HARNESS_RING_SIZE) {
    recentTraces.splice(0, recentTraces.length - HARNESS_RING_SIZE);
  }

  logSync(event.level, `harness.${event.event}`, {
    v: event.v,
    traceId: event.traceId,
    spanId: event.spanId,
    ...(event.parentSpanId ? { parentSpanId: event.parentSpanId } : {}),
    runId: event.runId,
    sessionId: event.sessionId,
    phase: event.phase,
    ...(event.durationMs !== undefined ? { durationMs: event.durationMs } : {}),
    ...(event.ok !== undefined ? { ok: event.ok } : {}),
    ...(event.errorCode ? { errorCode: event.errorCode } : {}),
    attrs: event.attrs,
  });

  if (event.durationMs !== undefined && (event.phase === "model" || event.phase === "tool" || event.phase === "verify" || event.phase === "finalize")) {
    observability.recordLatency({
      requestId: event.requestId ?? undefined,
      operation: `harness.${event.phase}.${event.event}`,
      durationMs: event.durationMs,
      modelId: typeof event.attrs.modelId === "string" ? event.attrs.modelId : undefined,
      provider: typeof event.attrs.provider === "string" ? event.attrs.provider : undefined,
      success: event.ok !== false,
      errorCode: event.errorCode,
      toolName: typeof event.attrs.toolName === "string" ? event.attrs.toolName : undefined,
      tokensIn: typeof event.attrs.inputTokens === "number" ? event.attrs.inputTokens : undefined,
      tokensOut: typeof event.attrs.outputTokens === "number" ? event.attrs.outputTokens : undefined,
    });
  }
}

export function recentHarnessTraces(limit = HARNESS_RING_SIZE): TraceEvent[] {
  return recentTraces.slice(-limit).reverse();
}
