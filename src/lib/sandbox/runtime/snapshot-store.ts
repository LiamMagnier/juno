/**
 * Persistence seam for `AgentSandboxSnapshot` (guarded by `userId` in `src/lib/db.ts`).
 * Every Prisma read/delete explicitly passes `userId` in its literal `where` clause
 * so `tests/ownership-guard-callsites.test.ts` verifies ownership statically.
 */

import type { SandboxDriverKind, SandboxSnapshotRecord } from "./types";

export interface SandboxSnapshotStore {
  create(record: SandboxSnapshotRecord): Promise<SandboxSnapshotRecord>;
  list(userId: string, agentId: string): Promise<SandboxSnapshotRecord[]>;
  findById(userId: string, agentId: string, snapshotId: string): Promise<SandboxSnapshotRecord | null>;
  delete(userId: string, agentId: string, snapshotId: string): Promise<boolean>;
  pruneExpiredUnguarded(now: Date): Promise<number>;
}

export function createInMemorySnapshotStore(): SandboxSnapshotStore & { rows: SandboxSnapshotRecord[] } {
  const rows: SandboxSnapshotRecord[] = [];
  return {
    rows,
    async create(record) {
      rows.push({ ...record });
      return { ...record };
    },
    async list(userId, agentId) {
      return rows
        .filter((r) => r.userId === userId && r.agentId === agentId)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    },
    async findById(userId, agentId, snapshotId) {
      return rows.find((r) => r.userId === userId && r.agentId === agentId && r.id === snapshotId) ?? null;
    },
    async delete(userId, agentId, snapshotId) {
      const idx = rows.findIndex((r) => r.userId === userId && r.agentId === agentId && r.id === snapshotId);
      if (idx === -1) return false;
      rows.splice(idx, 1);
      return true;
    },
    async pruneExpiredUnguarded(now) {
      const nowMs = now.getTime();
      let removed = 0;
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const exp = rows[i]!.expiresAt;
        if (exp && Date.parse(exp) <= nowMs) {
          rows.splice(i, 1);
          removed += 1;
        }
      }
      return removed;
    },
  };
}

export function createPrismaSnapshotStore(): SandboxSnapshotStore {
  return {
    async create(record) {
      const { prisma } = await import("@/lib/db");
      const created = await prisma.agentSandboxSnapshot.create({
        data: {
          id: record.id,
          userId: record.userId,
          agentId: record.agentId,
          label: record.label,
          driver: record.driver,
          snapshotRef: record.snapshotRef,
          sizeBytes: record.sizeBytes,
          fileCount: record.fileCount,
          sha256: record.sha256,
          createdAt: new Date(record.createdAt),
          expiresAt: record.expiresAt ? new Date(record.expiresAt) : null,
        },
      });
      return {
        id: created.id,
        sandboxId: record.sandboxId,
        agentId: created.agentId,
        userId: created.userId,
        driver: created.driver as SandboxDriverKind,
        label: created.label,
        snapshotRef: created.snapshotRef,
        sizeBytes: created.sizeBytes,
        fileCount: created.fileCount,
        sha256: created.sha256,
        createdAt: created.createdAt.toISOString(),
        expiresAt: created.expiresAt ? created.expiresAt.toISOString() : null,
      };
    },
    async list(userId, agentId) {
      const { prisma } = await import("@/lib/db");
      const rows = await prisma.agentSandboxSnapshot.findMany({
        where: { userId, agentId },
        orderBy: { createdAt: "desc" },
        take: 50,
      });
      return rows.map((r) => ({
        id: r.id,
        sandboxId: `sbx-${r.agentId}`,
        agentId: r.agentId,
        userId: r.userId,
        driver: r.driver as SandboxDriverKind,
        label: r.label,
        snapshotRef: r.snapshotRef,
        sizeBytes: r.sizeBytes,
        fileCount: r.fileCount,
        sha256: r.sha256,
        createdAt: r.createdAt.toISOString(),
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
      }));
    },
    async findById(userId, agentId, snapshotId) {
      const { prisma } = await import("@/lib/db");
      const r = await prisma.agentSandboxSnapshot.findFirst({
        where: { id: snapshotId, userId, agentId },
      });
      if (!r) return null;
      return {
        id: r.id,
        sandboxId: `sbx-${r.agentId}`,
        agentId: r.agentId,
        userId: r.userId,
        driver: r.driver as SandboxDriverKind,
        label: r.label,
        snapshotRef: r.snapshotRef,
        sizeBytes: r.sizeBytes,
        fileCount: r.fileCount,
        sha256: r.sha256,
        createdAt: r.createdAt.toISOString(),
        expiresAt: r.expiresAt ? r.expiresAt.toISOString() : null,
      };
    },
    async delete(userId, agentId, snapshotId) {
      const { prisma } = await import("@/lib/db");
      const res = await prisma.agentSandboxSnapshot.deleteMany({
        where: { id: snapshotId, userId, agentId },
      });
      return res.count > 0;
    },
    async pruneExpiredUnguarded(now) {
      // Cross-account reaper sweeps expired snapshots explicitly via prismaUnguarded.
      const { prismaUnguarded } = await import("@/lib/db");
      const res = await prismaUnguarded.agentSandboxSnapshot.deleteMany({
        where: { expiresAt: { lte: now } },
      });
      return res.count;
    },
  };
}

let activeSnapshotStore: SandboxSnapshotStore | null = null;

export function getSandboxSnapshotStore(): SandboxSnapshotStore {
  return activeSnapshotStore ?? createPrismaSnapshotStore();
}

export function setSandboxSnapshotStoreForTest(store: SandboxSnapshotStore | null): void {
  activeSnapshotStore = store;
}
