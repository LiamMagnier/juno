/**
 * Tamper-evident hash-chained immutable audit log & JSON/CSV exporter for Orbit sandboxes.
 *
 * Builds directly on `AgentComputerAudit` (adding monotonic `seq`, `prevHash`, `entryHash`)
 * while strictly enforcing:
 * - Hard allowlisted scalar detail keys (never raw commands, paths, secrets, or tokens)
 * - Defense-in-depth DLP scrubbing on every string field
 * - SHA-256 chain verification (`verifyAuditChain`) detecting tamper, deletion, or reorder
 * - RFC-4180 CSV export with spreadsheet formula-injection neutralization
 * - Explicit `userId` scoping on every Prisma query (verified by `ownership-guard-callsites.test.ts`)
 */

import { createHash } from "node:crypto";
import { COMPUTER_AUDIT_KINDS, type ComputerAuditActor } from "@/lib/computer/audit";
import { redactSandboxOutput } from "./policy";

export const SANDBOX_EXTRA_AUDIT_KINDS = [
  "sandbox_provisioned",
  "sandbox_paused",
  "sandbox_resumed",
  "sandbox_destroyed",
  "snapshot_created",
  "snapshot_restored",
  "snapshot_deleted",
  "kill_switch_triggered",
  "egress_policy_updated",
  "egress_cut_off",
  "egress_allowed",
  "egress_blocked",
  "quota_exceeded",
  "ttl_expired",
  "command_blocked",
  "escape_attempt_blocked",
  "dlp_redacted",
  "artifact_promoted",
  "audit_exported",
] as const;

export const SANDBOX_AUDIT_KINDS = [
  ...COMPUTER_AUDIT_KINDS,
  ...SANDBOX_EXTRA_AUDIT_KINDS,
] as const;

export type SandboxAuditKind = (typeof SANDBOX_AUDIT_KINDS)[number];
export type SandboxAuditActor = ComputerAuditActor;

export const GENESIS_AUDIT_HASH = "0".repeat(64);

const ALLOWED_SANDBOX_AUDIT_DETAIL_KEYS = new Set([
  "by",
  "reason",
  "via",
  "heldSeconds",
  "runId",
  "bytes",
  "state",
  "minutes",
  "days",
  "policyFrom",
  "policyTo",
  "driver",
  "isolationMode",
  "egressMode",
  "cutOff",
  "allowedDomainsCount",
  "host",
  "port",
  "quotaAxis",
  "snapshotId",
  "artifactId",
  "rule",
  "redactedCount",
  "format",
  "count",
]);

const MAX_DETAIL_STRING_CHARS = 96;

export type SandboxAuditDetail = Record<string, string | number | boolean>;

export interface ChainedAuditEntry {
  id: string;
  userId: string;
  agentId: string;
  seq: number;
  kind: SandboxAuditKind;
  actor: SandboxAuditActor;
  detail: SandboxAuditDetail;
  prevHash: string;
  entryHash: string;
  createdAt: string;
}

export interface AuditChainVerification {
  valid: boolean;
  checkedCount: number;
  brokenAtSeq: number | null;
  reason?: string;
}

export interface SandboxAuditChainStore {
  getLatest(userId: string, agentId: string): Promise<{ seq: number; entryHash: string } | null>;
  append(entry: Omit<ChainedAuditEntry, "id">): Promise<ChainedAuditEntry>;
  list(input: {
    userId: string;
    agentId: string;
    kind?: string;
    from?: Date;
    to?: Date;
    limit?: number;
  }): Promise<ChainedAuditEntry[]>;
}

export function sanitizeSandboxAuditDetail(detail: Record<string, unknown> | undefined): SandboxAuditDetail {
  const clean: SandboxAuditDetail = {};
  if (!detail || typeof detail !== "object") return clean;
  for (const key of Object.keys(detail).sort()) {
    if (!ALLOWED_SANDBOX_AUDIT_DETAIL_KEYS.has(key)) continue;
    const raw = detail[key];
    if (typeof raw === "boolean") {
      clean[key] = raw;
    } else if (typeof raw === "number" && Number.isFinite(raw)) {
      clean[key] = Math.round(raw);
    } else if (typeof raw === "string") {
      const scrubbed = redactSandboxOutput(raw).text.replace(/[\r\n\0]+/g, " ").trim();
      clean[key] = scrubbed.slice(0, MAX_DETAIL_STRING_CHARS);
    }
  }
  return clean;
}

function canonicalDetailJson(detail: SandboxAuditDetail): string {
  const sorted: SandboxAuditDetail = {};
  for (const key of Object.keys(detail).sort()) {
    sorted[key] = detail[key]!;
  }
  return JSON.stringify(sorted);
}

export function computeAuditEntryHash(input: {
  prevHash: string;
  seq: number;
  userId: string;
  agentId: string;
  kind: string;
  actor: string;
  detail: SandboxAuditDetail;
  createdAt: string;
}): string {
  const payload = [
    input.prevHash,
    String(input.seq),
    input.userId,
    input.agentId,
    input.kind,
    input.actor,
    canonicalDetailJson(input.detail),
    input.createdAt,
  ].join("|");
  return createHash("sha256").update(payload).digest("hex");
}

/**
 * Verifies hash-chain continuity, monotonic sequence numbers, and recomputed digests.
 */
export function verifyAuditChain(entries: readonly ChainedAuditEntry[]): AuditChainVerification {
  if (entries.length === 0) {
    return { valid: true, checkedCount: 0, brokenAtSeq: null };
  }
  const ordered = [...entries].sort((a, b) => a.seq - b.seq);
  let expectedPrev = ordered[0]!.seq === 1 ? GENESIS_AUDIT_HASH : ordered[0]!.prevHash;
  let expectedSeq = ordered[0]!.seq;

  for (const entry of ordered) {
    if (entry.seq !== expectedSeq) {
      return {
        valid: false,
        checkedCount: ordered.indexOf(entry),
        brokenAtSeq: entry.seq,
        reason: `Sequence gap or reorder: expected seq ${expectedSeq}, found ${entry.seq}.`,
      };
    }
    if (entry.prevHash !== expectedPrev) {
      return {
        valid: false,
        checkedCount: ordered.indexOf(entry),
        brokenAtSeq: entry.seq,
        reason: `Broken prevHash link at seq ${entry.seq}.`,
      };
    }
    const recomputed = computeAuditEntryHash({
      prevHash: entry.prevHash,
      seq: entry.seq,
      userId: entry.userId,
      agentId: entry.agentId,
      kind: entry.kind,
      actor: entry.actor,
      detail: entry.detail,
      createdAt: entry.createdAt,
    });
    if (recomputed !== entry.entryHash) {
      return {
        valid: false,
        checkedCount: ordered.indexOf(entry),
        brokenAtSeq: entry.seq,
        reason: `Tampered entryHash at seq ${entry.seq}.`,
      };
    }
    expectedPrev = entry.entryHash;
    expectedSeq += 1;
  }

  return { valid: true, checkedCount: ordered.length, brokenAtSeq: null };
}

/**
 * Appends one tamper-evident row into an agent's hash chain.
 * Never leaks secrets; serializes concurrent writes per agent in-process.
 */
const chainLocks = new Map<string, Promise<unknown>>();

export async function appendChainedAudit(
  store: SandboxAuditChainStore,
  input: {
    userId: string;
    agentId: string;
    kind: SandboxAuditKind;
    actor: SandboxAuditActor;
    detail?: Record<string, unknown>;
    now?: Date;
  },
): Promise<ChainedAuditEntry> {
  const lockKey = `${input.userId}:${input.agentId}`;
  const prev = chainLocks.get(lockKey) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(async () => {
    const latest = await store.getLatest(input.userId, input.agentId);
    const seq = (latest?.seq ?? 0) + 1;
    const prevHash = latest?.entryHash ?? GENESIS_AUDIT_HASH;
    const detail = sanitizeSandboxAuditDetail(input.detail);
    const createdAt = (input.now ?? new Date()).toISOString();
    const entryHash = computeAuditEntryHash({
      prevHash,
      seq,
      userId: input.userId,
      agentId: input.agentId,
      kind: input.kind,
      actor: input.actor,
      detail,
      createdAt,
    });
    return store.append({
      userId: input.userId,
      agentId: input.agentId,
      seq,
      kind: input.kind,
      actor: input.actor,
      detail,
      prevHash,
      entryHash,
      createdAt,
    });
  });
  chainLocks.set(lockKey, next);
  void next.finally(() => {
    if (chainLocks.get(lockKey) === next) chainLocks.delete(lockKey);
  });
  return next;
}

// ── Exporters (JSON & Formula-Safe RFC-4180 CSV) ────────────────────────────

const CSV_FORMULA_PREFIX = /^[\t\r ]*[=+\-@]/;

export function escapeCsvCell(raw: unknown): string {
  let text = raw === null || raw === undefined ? "" : String(raw);
  // Neutralize Excel/Sheets formula injection (`=CMD|...`, `+1+1`, `-2`, `@SUM`).
  if (CSV_FORMULA_PREFIX.test(text)) {
    text = `'${text}`;
  }
  text = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (/[,"\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export function exportAuditAsJson(
  entries: readonly ChainedAuditEntry[],
  opts: { agentId: string; exportedAt?: Date } = { agentId: "" },
): string {
  const verification = verifyAuditChain(entries);
  const payload = {
    schemaVersion: "orbit-sandbox-audit.v1",
    agentId: opts.agentId,
    exportedAt: (opts.exportedAt ?? new Date()).toISOString(),
    chainVerification: verification,
    count: entries.length,
    entries: entries.map((e) => ({
      id: e.id,
      seq: e.seq,
      createdAt: e.createdAt,
      kind: e.kind,
      actor: e.actor,
      detail: e.detail,
      prevHash: e.prevHash,
      entryHash: e.entryHash,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

export function exportAuditAsCsv(entries: readonly ChainedAuditEntry[]): string {
  const headers = ["seq", "createdAt", "kind", "actor", "detail", "prevHash", "entryHash"];
  const lines = [headers.join(",")];
  const ordered = [...entries].sort((a, b) => a.seq - b.seq);
  for (const e of ordered) {
    lines.push(
      [
        escapeCsvCell(e.seq),
        escapeCsvCell(e.createdAt),
        escapeCsvCell(e.kind),
        escapeCsvCell(e.actor),
        escapeCsvCell(canonicalDetailJson(e.detail)),
        escapeCsvCell(e.prevHash),
        escapeCsvCell(e.entryHash),
      ].join(","),
    );
  }
  return `${lines.join("\n")}\n`;
}

// ── Stores (In-Memory & Prisma) ─────────────────────────────────────────────

export function createInMemoryAuditChainStore(): SandboxAuditChainStore & { rows: ChainedAuditEntry[] } {
  const rows: ChainedAuditEntry[] = [];
  let counter = 0;

  return {
    rows,
    async getLatest(userId, agentId) {
      const matching = rows.filter((r) => r.userId === userId && r.agentId === agentId);
      if (matching.length === 0) return null;
      const last = matching.reduce((a, b) => (b.seq > a.seq ? b : a));
      return { seq: last.seq, entryHash: last.entryHash };
    },
    async append(entry) {
      const stored: ChainedAuditEntry = { ...entry, id: `aud_${++counter}` };
      rows.push(stored);
      return stored;
    },
    async list({ userId, agentId, kind, from, to, limit = 500 }) {
      const fromMs = from?.getTime() ?? -Infinity;
      const toMs = to?.getTime() ?? Infinity;
      return rows
        .filter((r) => {
          if (r.userId !== userId || r.agentId !== agentId) return false;
          if (kind && r.kind !== kind) return false;
          const ts = Date.parse(r.createdAt);
          return ts >= fromMs && ts <= toMs;
        })
        .sort((a, b) => a.seq - b.seq)
        .slice(-Math.max(1, Math.min(5000, limit)));
    },
  };
}

export function createPrismaAuditChainStore(): SandboxAuditChainStore {
  return {
    async getLatest(userId, agentId) {
      const { prisma } = await import("@/lib/db");
      const row = await prisma.agentComputerAudit.findFirst({
        where: { userId, agentId, seq: { not: null }, entryHash: { not: null } },
        orderBy: { seq: "desc" },
        select: { seq: true, entryHash: true },
      });
      if (!row || row.seq === null || !row.entryHash) return null;
      return { seq: row.seq, entryHash: row.entryHash };
    },
    async append(entry) {
      const { prisma } = await import("@/lib/db");
      const created = await prisma.agentComputerAudit.create({
        data: {
          userId: entry.userId,
          agentId: entry.agentId,
          kind: entry.kind,
          actor: entry.actor,
          detail: entry.detail as object,
          seq: entry.seq,
          prevHash: entry.prevHash,
          entryHash: entry.entryHash,
          createdAt: new Date(entry.createdAt),
        },
      });
      return {
        id: created.id,
        userId: created.userId,
        agentId: created.agentId,
        seq: created.seq ?? entry.seq,
        kind: created.kind as SandboxAuditKind,
        actor: created.actor as SandboxAuditActor,
        detail: sanitizeSandboxAuditDetail((created.detail ?? {}) as Record<string, unknown>),
        prevHash: created.prevHash ?? entry.prevHash,
        entryHash: created.entryHash ?? entry.entryHash,
        createdAt: created.createdAt.toISOString(),
      };
    },
    async list({ userId, agentId, kind, from, to, limit = 500 }) {
      const { prisma } = await import("@/lib/db");
      const take = Math.max(1, Math.min(5000, limit));
      const rows = await prisma.agentComputerAudit.findMany({
        where: {
          userId,
          agentId,
          ...(kind ? { kind } : {}),
          ...(from || to
            ? {
                createdAt: {
                  ...(from ? { gte: from } : {}),
                  ...(to ? { lte: to } : {}),
                },
              }
            : {}),
        },
        orderBy: [{ seq: "asc" }, { createdAt: "asc" }],
        take,
      });

      // Legacy rows written before hash chaining have seq=null; project them cleanly
      // while preserving real seq/prevHash/entryHash on all chained rows.
      const chained: ChainedAuditEntry[] = [];
      let synthSeq = 0;
      let prev = GENESIS_AUDIT_HASH;
      for (const row of rows) {
        const detail = sanitizeSandboxAuditDetail((row.detail ?? {}) as Record<string, unknown>);
        const createdAt = row.createdAt.toISOString();
        if (row.seq !== null && row.prevHash && row.entryHash) {
          chained.push({
            id: row.id,
            userId: row.userId,
            agentId: row.agentId,
            seq: row.seq,
            kind: row.kind as SandboxAuditKind,
            actor: row.actor as SandboxAuditActor,
            detail,
            prevHash: row.prevHash,
            entryHash: row.entryHash,
            createdAt,
          });
          synthSeq = row.seq;
          prev = row.entryHash;
        } else {
          synthSeq += 1;
          const entryHash = computeAuditEntryHash({
            prevHash: prev,
            seq: synthSeq,
            userId: row.userId,
            agentId: row.agentId,
            kind: row.kind,
            actor: row.actor,
            detail,
            createdAt,
          });
          chained.push({
            id: row.id,
            userId: row.userId,
            agentId: row.agentId,
            seq: synthSeq,
            kind: row.kind as SandboxAuditKind,
            actor: row.actor as SandboxAuditActor,
            detail,
            prevHash: prev,
            entryHash,
            createdAt,
          });
          prev = entryHash;
        }
      }
      return chained;
    },
  };
}

let activeAuditStore: SandboxAuditChainStore | null = null;

export function getSandboxAuditChainStore(): SandboxAuditChainStore {
  return activeAuditStore ?? createPrismaAuditChainStore();
}

export function setSandboxAuditChainStoreForTest(store: SandboxAuditChainStore | null): void {
  activeAuditStore = store;
}
