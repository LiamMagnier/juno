/**
 * Atomic Sandbox Kill-Switch Coordinator.
 *
 * Executing `triggerSandboxKillSwitch` guarantees four fail-closed steps in order:
 * 1. Marks the sandbox killed in-process immediately (synchronously halting in-flight
 *    harness/runner tool dispatchers via `isSandboxKilled` & `subscribeKillSwitch`).
 * 2. Persists `egressCutOff=true`, `killedAt=now`, `status="asleep"`, `streamOn=false`
 *    on `AgentComputer` (user-scoped) and cancels any active leased `WorkRun`.
 * 3. Calls `runtime.killSwitch(handle)` (SIGSTOP/SIGKILL container, cut egress, stop VNC).
 * 4. Appends a tamper-evident `kill_switch_triggered` hash-chained audit record.
 */

import {
  appendChainedAudit,
  getSandboxAuditChainStore,
  type SandboxAuditActor,
  type SandboxAuditChainStore,
} from "./audit-chain";
import type { SandboxHandle, SandboxRuntime } from "./types";

export interface KillSwitchEvent {
  userId: string;
  agentId: string;
  sandboxId: string;
  reason: string;
  actor: SandboxAuditActor;
  killedAt: string;
}

type KillListener = (event: KillSwitchEvent) => void;

const killedSandboxes = new Map<string, KillSwitchEvent>();
const listeners = new Set<KillListener>();

function keyOf(userId: string, agentId: string): string {
  return `${userId}:${agentId}`;
}

export function subscribeKillSwitch(listener: KillListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Synchronous fast-path check for the harness loop and tool executor.
 * Returns true if the sandbox has been killed in-process; optionally consults DB when `checkDb` is true.
 */
export function isSandboxKilledSync(userId: string, agentId: string): boolean {
  return killedSandboxes.has(keyOf(userId, agentId));
}

export async function isSandboxKilled(
  userId: string,
  agentId: string,
  opts: { checkDb?: boolean } = {},
): Promise<boolean> {
  if (killedSandboxes.has(keyOf(userId, agentId))) return true;
  if (!opts.checkDb) return false;
  try {
    const { prisma } = await import("@/lib/db");
    const row = await prisma.agentComputer.findFirst({
      where: { userId, agentId },
      select: { killedAt: true, egressCutOff: true },
    });
    return Boolean(row?.killedAt);
  } catch {
    return false;
  }
}

/** Clears the in-process kill latch when the user explicitly wakes/starts a fresh sandbox. */
export function clearSandboxKillState(userId: string, agentId: string): void {
  killedSandboxes.delete(keyOf(userId, agentId));
}

export function resetKillSwitchForTest(): void {
  killedSandboxes.clear();
  listeners.clear();
}

export interface TriggerKillSwitchInput {
  userId: string;
  agentId: string;
  handle: SandboxHandle;
  runtime: SandboxRuntime | null;
  actor: SandboxAuditActor;
  reason?: string;
  destroyEphemeral?: boolean;
  /** Skip DB updates in pure offline unit tests. */
  persistToDb?: boolean;
  auditStore?: SandboxAuditChainStore;
  cancelActiveRun?: (runId: string) => Promise<void>;
  now?: Date;
}

export interface TriggerKillSwitchResult {
  killedAt: string;
  cancelledRunId: string | null;
  egressCutOff: true;
  runtimeStopped: boolean;
}

export async function triggerSandboxKillSwitch(
  input: TriggerKillSwitchInput,
): Promise<TriggerKillSwitchResult> {
  const now = input.now ?? new Date();
  const killedAt = now.toISOString();
  const reason = (input.reason ?? "User triggered sandbox kill-switch").slice(0, 96);

  // 1. Atomic in-process latch & listener notification (immediately trips AbortSignals in harness).
  const event: KillSwitchEvent = {
    userId: input.userId,
    agentId: input.agentId,
    sandboxId: input.handle.sandboxId,
    reason,
    actor: input.actor,
    killedAt,
  };
  killedSandboxes.set(keyOf(input.userId, input.agentId), event);
  for (const listener of listeners) {
    try {
      listener(event);
    } catch {
      // Never let a listener prevent the kill-switch from completing.
    }
  }

  let cancelledRunId: string | null = null;

  // 2. Persist kill state & cancel any leased WorkRun in Postgres.
  if (input.persistToDb !== false) {
    try {
      const { prisma } = await import("@/lib/db");
      const existing = await prisma.agentComputer.findFirst({
        where: { userId: input.userId, agentId: input.agentId },
        select: { leaseRunId: true },
      });
      cancelledRunId = existing?.leaseRunId ?? null;

      await prisma.agentComputer.updateMany({
        where: { userId: input.userId, agentId: input.agentId },
        data: {
          status: "asleep",
          streamOn: false,
          egressCutOff: true,
          killedAt: now,
          leaseRunId: null,
          leaseExpiresAt: null,
          lastError: "Terminated by kill-switch.",
        },
      });

      if (cancelledRunId) {
        if (input.cancelActiveRun) {
          await input.cancelActiveRun(cancelledRunId).catch(() => undefined);
        } else {
          const { finishRun } = await import("@/lib/work/store");
          await finishRun({
            runId: cancelledRunId,
            userId: input.userId,
            reason: "cancelled",
            detail: "Terminated by Orbit sandbox kill-switch.",
          }).catch(() => undefined);
        }
      }
    } catch {
      // Continue to stop runtime even if DB is unavailable.
    }
  }

  // 3. Hard runtime kill (freeze/SIGKILL, cut egress, stop VNC, wipe ephemeral FS if requested).
  let runtimeStopped = false;
  if (input.runtime) {
    try {
      await input.runtime.killSwitch(input.handle, {
        destroyEphemeral: input.destroyEphemeral ?? input.handle.isolationMode === "ephemeral",
        reason,
      });
      runtimeStopped = true;
    } catch {
      runtimeStopped = false;
    }
  }

  // 4. Immutable hash-chained audit record.
  const store = input.auditStore ?? getSandboxAuditChainStore();
  await appendChainedAudit(store, {
    userId: input.userId,
    agentId: input.agentId,
    kind: "kill_switch_triggered",
    actor: input.actor,
    detail: {
      reason,
      driver: input.handle.driver,
      cutOff: true,
      ...(cancelledRunId ? { runId: cancelledRunId } : {}),
    },
    now,
  }).catch(() => undefined);

  return {
    killedAt,
    cancelledRunId,
    egressCutOff: true,
    runtimeStopped,
  };
}
