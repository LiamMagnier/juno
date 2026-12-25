/**
 * Bounded Exponential Backoff + Full Jitter Retry Policy.
 *
 * Safety invariants:
 * - Non-idempotent mutating tools (`write` / `external` / `destructive` without
 *   `idempotent: true`) are NEVER retried automatically (forced to 1 attempt).
 * - Waits are strictly AbortSignal-aware and clean up timers & listeners.
 * - Deterministic in tests via injected `random` and `sleep`.
 */

import type { ToolErrorCode, ToolRisk } from "@/lib/tools/types";
import type { ToolRetryPolicy } from "./types";

export const DEFAULT_READ_RETRY_POLICY: ToolRetryPolicy = {
  maxAttempts: 3,
  baseDelayMs: 250,
  maxDelayMs: 8_000,
  retryableCodes: ["rate_limited", "unavailable", "timeout", "provider_error"],
};

export const NO_RETRY_POLICY: ToolRetryPolicy = {
  maxAttempts: 1,
  baseDelayMs: 0,
  maxDelayMs: 0,
  retryableCodes: [],
};

/**
 * Resolves the effective retry policy for a tool.
 * Non-idempotent side-effecting tools are unconditionally clamped to 1 attempt.
 */
export function resolveToolRetryPolicy(input: {
  risk: ToolRisk;
  idempotent: boolean;
  override?: Partial<ToolRetryPolicy>;
}): ToolRetryPolicy {
  if (!input.idempotent && input.risk !== "read") {
    return NO_RETRY_POLICY;
  }
  const base = input.idempotent ? DEFAULT_READ_RETRY_POLICY : NO_RETRY_POLICY;
  const maxAttempts = Math.max(1, Math.min(5, Math.floor(input.override?.maxAttempts ?? base.maxAttempts)));
  const baseDelayMs = Math.max(0, Math.floor(input.override?.baseDelayMs ?? base.baseDelayMs));
  const maxDelayMs = Math.max(baseDelayMs, Math.floor(input.override?.maxDelayMs ?? base.maxDelayMs));
  const retryableCodes = input.override?.retryableCodes ?? base.retryableCodes;
  return { maxAttempts, baseDelayMs, maxDelayMs, retryableCodes };
}

/** Exponential backoff with full jitter (`[0.5x, 1.0x]` of capped delay), respecting `retryAfterMs`. */
export function computeBackoffDelayMs(input: {
  attempt: number; // 1-based failed attempt number
  baseDelayMs: number;
  maxDelayMs: number;
  retryAfterMs?: number | null;
  random?: () => number;
}): number {
  const rand = input.random ?? Math.random;
  if (input.retryAfterMs !== undefined && input.retryAfterMs !== null && Number.isFinite(input.retryAfterMs)) {
    const jitter = Math.round(rand() * 200);
    return Math.min(input.maxDelayMs, Math.max(0, Math.round(input.retryAfterMs) + jitter));
  }
  const exp = Math.min(input.maxDelayMs, input.baseDelayMs * 2 ** Math.max(0, input.attempt - 1));
  return Math.round(exp * (0.5 + rand() * 0.5));
}

/** True when an error code is eligible for another attempt under the resolved policy. */
export function isRetryableToolOutcome(input: {
  errorCode?: ToolErrorCode;
  attempt: number;
  policy: ToolRetryPolicy;
  signal: AbortSignal;
}): boolean {
  if (input.signal.aborted) return false;
  if (input.attempt >= input.policy.maxAttempts) return false;
  if (!input.errorCode) return false;
  return input.policy.retryableCodes.includes(input.errorCode);
}

/** Abortable delay. Returns true if the full delay elapsed, false if aborted. */
export function sleepAbortable(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const done = (completed: boolean) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(completed);
    };
    const onAbort = () => done(false);
    const timer = setTimeout(() => done(true), ms);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
