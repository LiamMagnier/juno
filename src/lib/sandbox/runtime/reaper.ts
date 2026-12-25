/**
 * Sandbox TTL & Quota Reaper — extends `src/lib/computer/sweep.ts` with:
 * 1. Hard `ttlExpiresAt` expiration (stops persistent / destroys ephemeral sandboxes)
 * 2. Expired `AgentSandboxSnapshot` pruning
 * 3. Driver-level orphan/idle cleanup via `SandboxRuntime.reapExpired()`
 * 4. Tamper-evident `ttl_expired` audit entries
 */

import { appendChainedAudit, getSandboxAuditChainStore, type SandboxAuditChainStore } from "./audit-chain";
import { buildSandboxHandleForAgent, resolveSandboxRuntime } from "./registry";
import { getSandboxSnapshotStore, type SandboxSnapshotStore } from "./snapshot-store";
import type { SandboxDriverKind, SandboxIsolationMode, SandboxReapReport, SandboxRuntime } from "./types";

export interface ExpiringSandboxRow {
  userId: string;
  agentId: string;
  driver: string;
  isolationMode: string;
  status: string;
  ttlExpiresAt: Date | null;
}

export interface ReapExpiredSandboxesOptions {
  now?: Date;
  runtime?: SandboxRuntime | null;
  snapshotStore?: SandboxSnapshotStore;
  auditStore?: SandboxAuditChainStore;
  /** Override DB lookup for pure offline tests. */
  listExpiredRows?: (now: Date) => Promise<ExpiringSandboxRow[]>;
  markExpiredRow?: (row: ExpiringSandboxRow, now: Date) => Promise<void>;
}

async function listExpiredRowsFromDb(now: Date): Promise<ExpiringSandboxRow[]> {
  // Cross-account TTL sweep uses prismaUnguarded explicitly, then writes scoped by row.userId.
  const { prismaUnguarded } = await import("@/lib/db");
  const rows = await prismaUnguarded.agentComputer.findMany({
    where: {
      ttlExpiresAt: { lte: now },
      status: { in: ["awake", "starting", "resting", "paused"] },
    },
    select: {
      userId: true,
      agentId: true,
      driver: true,
      isolationMode: true,
      status: true,
      ttlExpiresAt: true,
    },
    take: 100,
  });
  return rows;
}

async function markExpiredRowInDb(row: ExpiringSandboxRow, _now: Date): Promise<void> {
  const { prisma } = await import("@/lib/db");
  await prisma.agentComputer.updateMany({
    where: { userId: row.userId, agentId: row.agentId },
    data: {
      status: "asleep",
      streamOn: false,
      leaseRunId: null,
      leaseExpiresAt: null,
      ttlExpiresAt: null,
      lastError: "Sandbox TTL expired and was automatically reclaimed.",
    },
  });
}

export async function reapExpiredSandboxes(
  opts: ReapExpiredSandboxesOptions = {},
): Promise<SandboxReapReport> {
  const now = opts.now ?? new Date();
  const runtime = opts.runtime !== undefined ? opts.runtime : resolveSandboxRuntime();
  const snapshotStore = opts.snapshotStore ?? getSandboxSnapshotStore();
  const auditStore = opts.auditStore ?? getSandboxAuditChainStore();

  const report: SandboxReapReport = {
    expiredTtl: [],
    idlePaused: [],
    quotaStopped: [],
    reapedOrphans: [],
    prunedSnapshots: 0,
    errors: [],
  };

  // 1. Reap DB rows past hard `ttlExpiresAt`.
  const rows = await (opts.listExpiredRows ? opts.listExpiredRows(now) : listExpiredRowsFromDb(now).catch(() => []));
  for (const row of rows) {
    const handle = buildSandboxHandleForAgent({
      userId: row.userId,
      agentId: row.agentId,
      driver: (row.driver || "docker") as SandboxDriverKind,
      isolationMode: (row.isolationMode || "persistent_workspace") as SandboxIsolationMode,
      ttlExpiresAt: row.ttlExpiresAt,
    });
    try {
      if (runtime) {
        if (handle.isolationMode === "ephemeral") {
          await runtime.destroy(handle, { removeWorkspace: true });
        } else {
          await runtime.stop(handle);
        }
      }
      await (opts.markExpiredRow ? opts.markExpiredRow(row, now) : markExpiredRowInDb(row, now));
      report.expiredTtl.push(handle.sandboxId);
      await appendChainedAudit(auditStore, {
        userId: row.userId,
        agentId: row.agentId,
        kind: "ttl_expired",
        actor: "sweep",
        detail: { driver: handle.driver, isolationMode: handle.isolationMode },
        now,
      }).catch(() => undefined);
    } catch (error) {
      report.errors.push({
        sandboxId: handle.sandboxId,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 2. Delegate driver-internal TTL/idle/orphan cleanup.
  if (runtime) {
    try {
      const driverReport = await runtime.reapExpired(now);
      for (const id of driverReport.expiredTtl) {
        if (!report.expiredTtl.includes(id)) report.expiredTtl.push(id);
      }
      report.idlePaused.push(...driverReport.idlePaused);
      report.quotaStopped.push(...driverReport.quotaStopped);
      report.reapedOrphans.push(...driverReport.reapedOrphans);
      report.prunedSnapshots += driverReport.prunedSnapshots;
      report.errors.push(...driverReport.errors);
    } catch (error) {
      report.errors.push({
        sandboxId: "runtime",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  // 3. Prune expired snapshot rows.
  report.prunedSnapshots += await snapshotStore.pruneExpiredUnguarded(now).catch(() => 0);

  return report;
}
