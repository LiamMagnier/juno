/**
 * Unified Idempotency & Deduplication Store for Agent Tool Calls.
 *
 * Guarantees:
 * - Deterministic SHA-256 key derivation (`deriveIdempotencyKey`) and canonical
 *   argument hashing (`hashCanonicalArgs`).
 * - Conflict refusal: presenting the same idempotency key with DIFFERENT arguments
 *   returns `{ kind: "conflict" }` and never silently replays or overwrites.
 * - In-flight coalescing: a concurrent duplicate waits on the original execution.
 * - Honest `outcome_unknown` handling: a write interrupted mid-flight is marked
 *   `outcome_unknown` and NEVER blindly re-executed under the same key.
 * - Scoped prefix invalidation: state-mutating writes invalidate cached read entries
 *   within the same scope while preserving durable call-id replay records.
 */

import { createHash } from "node:crypto";
import { canonicalize } from "@/lib/work/canonical";
import { systemHarnessClock, type HarnessClock, type ToolExecutionOutcome } from "./types";

export const DEFAULT_IDEMPOTENCY_TTL_MS = 15 * 60_000;

export type IdempotencyRecord =
  | { status: "in_flight"; argsDigest: string; startedAt: number; expiresAt: number }
  | { status: "settled"; argsDigest: string; outcome: ToolExecutionOutcome; settledAt: number; expiresAt: number }
  | { status: "outcome_unknown"; argsDigest: string; updatedAt: number; expiresAt: number };

export type IdempotencyAcquireResult =
  | { kind: "acquired" }
  | { kind: "replay"; outcome: ToolExecutionOutcome }
  | { kind: "in_flight"; wait: Promise<IdempotencyRecord> }
  | { kind: "conflict"; reason: string }
  | { kind: "outcome_unknown" };

export interface IdempotencyStore {
  acquire(key: string, argsDigest: string, ttlMs?: number): Promise<IdempotencyAcquireResult>;
  settle(key: string, argsDigest: string, outcome: ToolExecutionOutcome, ttlMs?: number): Promise<void>;
  markUnknown(key: string, argsDigest: string, ttlMs?: number): Promise<void>;
  release(key: string): Promise<void>;
  invalidatePrefix(prefix: string): Promise<void>;
}

/** Deterministic SHA-256 of canonicalized arguments. */
export function hashCanonicalArgs(args: Record<string, unknown>): string {
  return createHash("sha256")
    .update("juno.harness.args.v1\n", "utf8")
    .update(canonicalize(args), "utf8")
    .digest("hex");
}

/** Stable call-level idempotency key across reconnects and retries. */
export function deriveCallIdempotencyKey(sessionId: string, toolName: string, callId: string): string {
  const digest = createHash("sha256")
    .update("juno.harness.call-idempotency.v1\n", "utf8")
    .update(`${sessionId}\n${toolName}\n${callId}`, "utf8")
    .digest("hex");
  return `call:${sessionId}:${digest}`;
}

/** Stable read-dedupe key (invalidated whenever a write mutates state in the session). */
export function deriveReadDedupeKey(sessionId: string, toolName: string, argsDigest: string): string {
  return `read:${sessionId}:${toolName}:${argsDigest}`;
}

interface InternalEntry {
  record: IdempotencyRecord;
  waitPromise?: Promise<IdempotencyRecord>;
  resolveWait?: (record: IdempotencyRecord) => void;
}

export class MemoryIdempotencyStore implements IdempotencyStore {
  private readonly entries = new Map<string, InternalEntry>();
  private readonly clock: HarnessClock;
  private readonly maxEntries: number;

  constructor(options: { clock?: HarnessClock; maxEntries?: number } = {}) {
    this.clock = options.clock ?? systemHarnessClock;
    this.maxEntries = Math.max(32, options.maxEntries ?? 4_096);
  }

  private pruneExpired(now: number): void {
    for (const [key, entry] of this.entries) {
      if (entry.record.expiresAt <= now) {
        if (entry.record.status === "in_flight") {
          const expiredRecord: IdempotencyRecord = {
            status: "outcome_unknown",
            argsDigest: entry.record.argsDigest,
            updatedAt: now,
            expiresAt: now,
          };
          entry.resolveWait?.(expiredRecord);
        }
        this.entries.delete(key);
      }
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (!oldest) break;
      this.entries.delete(oldest);
    }
  }

  async acquire(
    key: string,
    argsDigest: string,
    ttlMs = DEFAULT_IDEMPOTENCY_TTL_MS,
  ): Promise<IdempotencyAcquireResult> {
    const now = this.clock.now();
    this.pruneExpired(now);
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.record.argsDigest !== argsDigest) {
        return {
          kind: "conflict",
          reason: "Idempotency key was reused with different arguments; refusing to replay or overwrite.",
        };
      }
      if (existing.record.status === "settled") {
        return { kind: "replay", outcome: { ...existing.record.outcome, replayed: true } };
      }
      if (existing.record.status === "outcome_unknown") {
        return { kind: "outcome_unknown" };
      }
      return {
        kind: "in_flight",
        wait: existing.waitPromise ?? Promise.resolve(existing.record),
      };
    }

    let resolveWait!: (record: IdempotencyRecord) => void;
    const waitPromise = new Promise<IdempotencyRecord>((resolve) => {
      resolveWait = resolve;
    });
    this.entries.set(key, {
      record: {
        status: "in_flight",
        argsDigest,
        startedAt: now,
        expiresAt: now + Math.max(1_000, ttlMs),
      },
      waitPromise,
      resolveWait,
    });
    return { kind: "acquired" };
  }

  async settle(
    key: string,
    argsDigest: string,
    outcome: ToolExecutionOutcome,
    ttlMs = DEFAULT_IDEMPOTENCY_TTL_MS,
  ): Promise<void> {
    const now = this.clock.now();
    const existing = this.entries.get(key);
    const settled: IdempotencyRecord = {
      status: "settled",
      argsDigest,
      outcome: { ...outcome },
      settledAt: now,
      expiresAt: now + Math.max(1_000, ttlMs),
    };
    this.entries.set(key, { record: settled });
    existing?.resolveWait?.(settled);
  }

  async markUnknown(
    key: string,
    argsDigest: string,
    ttlMs = DEFAULT_IDEMPOTENCY_TTL_MS,
  ): Promise<void> {
    const now = this.clock.now();
    const existing = this.entries.get(key);
    const unknown: IdempotencyRecord = {
      status: "outcome_unknown",
      argsDigest,
      updatedAt: now,
      expiresAt: now + Math.max(1_000, ttlMs),
    };
    this.entries.set(key, { record: unknown });
    existing?.resolveWait?.(unknown);
  }

  async release(key: string): Promise<void> {
    const existing = this.entries.get(key);
    if (!existing) return;
    if (existing.record.status === "in_flight") {
      existing.resolveWait?.({
        status: "outcome_unknown",
        argsDigest: existing.record.argsDigest,
        updatedAt: this.clock.now(),
        expiresAt: this.clock.now(),
      });
    }
    this.entries.delete(key);
  }

  async invalidatePrefix(prefix: string): Promise<void> {
    for (const key of [...this.entries.keys()]) {
      if (key.startsWith(prefix)) {
        this.entries.delete(key);
      }
    }
  }
}

export function createMemoryIdempotencyStore(options?: {
  clock?: HarnessClock;
  maxEntries?: number;
}): IdempotencyStore {
  return new MemoryIdempotencyStore(options);
}
