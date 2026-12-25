/**
 * Structured Observability Traces & Secret-Free Audit Log Emitter.
 *
 * Every emitted `TraceEvent` is structurally sanitized:
 * - Only allowlisted scalar attribute keys (no raw prompt text, file contents, or tool stdout).
 * - Every string attribute passes through `scanAndRedact` + `isSecretArgKey` key filtering.
 * - Observability sink errors are isolated so telemetry can never crash an agent turn.
 */

import { isSecretArgKey } from "@/lib/action-approval";
import { scanAndRedact } from "@/lib/security/dlp";
import {
  systemHarnessClock,
  type HarnessClock,
  type TraceEvent,
  type TracePhase,
  type TraceScalar,
} from "./types";

const MAX_ATTR_STRING_CHARS = 240;

/** Strict allowlist of scalar attribute keys permitted in `TraceEvent.attrs`. */
export const ALLOWED_TRACE_ATTR_KEYS: ReadonlySet<string> = new Set([
  "modelId",
  "provider",
  "effort",
  "mode",
  "iteration",
  "round",
  "callId",
  "toolName",
  "toolRisk",
  "attempt",
  "maxAttempts",
  "delayMs",
  "status",
  "cached",
  "replayed",
  "checkId",
  "checkKind",
  "exitCode",
  "revision",
  "verdict",
  "findingsCount",
  "strategy",
  "source",
  "tokensBefore",
  "tokensAfter",
  "beforeMessages",
  "afterMessages",
  "droppedConstraints",
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "costMicroUsd",
  "activeMs",
  "axis",
  "fraction",
  "decision",
  "by",
  "riskTier",
  "endReason",
  "filesChanged",
  "reason",
  "fromModelId",
  "toModelId",
  "planId",
  "stepCount",
]);

export function sanitizeTraceAttrs(raw: Record<string, unknown> | undefined): Record<string, TraceScalar> {
  if (!raw) return {};
  const out: Record<string, TraceScalar> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!ALLOWED_TRACE_ATTR_KEYS.has(key)) continue;
    if (isSecretArgKey(key)) continue;
    if (value === null) {
      out[key] = null;
    } else if (typeof value === "boolean") {
      out[key] = value;
    } else if (typeof value === "number" && Number.isFinite(value)) {
      out[key] = value;
    } else if (typeof value === "string") {
      const clean = scanAndRedact(value).sanitizedText.replace(/[\r\n]+/g, " ").trim();
      out[key] = clean.slice(0, MAX_ATTR_STRING_CHARS);
    }
  }
  return out;
}

export interface HarnessTracer {
  readonly traceId: string;
  emit(input: {
    phase: TracePhase;
    event: string;
    level?: TraceEvent["level"];
    parentSpanId?: string;
    durationMs?: number;
    ok?: boolean;
    errorCode?: string;
    attrs?: Record<string, unknown>;
  }): TraceEvent;
  startSpan(phase: TracePhase, event: string, attrs?: Record<string, unknown>): {
    spanId: string;
    end(result?: { ok?: boolean; errorCode?: string; level?: TraceEvent["level"]; attrs?: Record<string, unknown> }): TraceEvent;
  };
  events(): readonly TraceEvent[];
}

export interface HarnessTracerOptions {
  runId: string;
  sessionId: string;
  traceId?: string;
  requestId?: string | null;
  clock?: HarnessClock;
  maxEvents?: number;
  sink?: (event: TraceEvent) => void;
}

export function createHarnessTracer(options: HarnessTracerOptions): HarnessTracer {
  const clock = options.clock ?? systemHarnessClock;
  const traceId = options.traceId ?? `tr_${options.runId}`;
  const maxEvents = Math.max(50, options.maxEvents ?? 2_000);
  const buffer: TraceEvent[] = [];
  let seq = 0;

  const nextSpanId = () => `sp_${++seq}`;

  const push = (ev: TraceEvent): TraceEvent => {
    buffer.push(ev);
    if (buffer.length > maxEvents) {
      buffer.splice(0, buffer.length - maxEvents);
    }
    try {
      options.sink?.(ev);
    } catch {
      // Observability sink failure must never abort the agent run.
    }
    return ev;
  };

  return {
    traceId,
    emit(input) {
      const event: TraceEvent = {
        v: 1,
        traceId,
        spanId: nextSpanId(),
        ...(input.parentSpanId ? { parentSpanId: input.parentSpanId } : {}),
        runId: options.runId,
        sessionId: options.sessionId,
        ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
        ts: new Date(clock.now()).toISOString(),
        phase: input.phase,
        event: input.event.replace(/[^a-z0-9_.-]/gi, "_").slice(0, 64),
        level: input.level ?? "info",
        ...(input.durationMs !== undefined ? { durationMs: Math.max(0, Math.round(input.durationMs)) } : {}),
        ...(input.ok !== undefined ? { ok: input.ok } : {}),
        ...(input.errorCode ? { errorCode: input.errorCode.slice(0, 64) } : {}),
        attrs: sanitizeTraceAttrs(input.attrs),
      };
      return push(event);
    },
    startSpan(phase, eventName, startAttrs) {
      const spanId = nextSpanId();
      const startedAt = clock.now();
      return {
        spanId,
        end(result = {}) {
          const durationMs = Math.max(0, clock.now() - startedAt);
          const ev: TraceEvent = {
            v: 1,
            traceId,
            spanId,
            runId: options.runId,
            sessionId: options.sessionId,
            ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
            ts: new Date(clock.now()).toISOString(),
            phase,
            event: eventName.replace(/[^a-z0-9_.-]/gi, "_").slice(0, 64),
            level: result.level ?? (result.ok === false ? "warn" : "info"),
            durationMs,
            ...(result.ok !== undefined ? { ok: result.ok } : {}),
            ...(result.errorCode ? { errorCode: result.errorCode.slice(0, 64) } : {}),
            attrs: sanitizeTraceAttrs({ ...startAttrs, ...result.attrs }),
          };
          return push(ev);
        },
      };
    },
    events() {
      return buffer;
    },
  };
}
