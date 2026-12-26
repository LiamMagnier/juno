import { NextResponse } from "next/server";
import { requireUser } from "@/lib/code-remote";
import { findAgent } from "@/lib/agents/store";
import { rateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import { computerErrorBody } from "@/lib/computer/errors";
import { computerProvider } from "@/lib/computer/provider";
import {
  DEFAULT_SANDBOX_QUOTAS,
  buildSandboxHandleForAgent,
  isSandboxKilledSync,
  normalizeEgressPolicy,
  resolveSandboxDriverKind,
  resolveSandboxRuntime,
  toOrbitSandboxBadgeState,
  type SandboxDriverKind,
  type SandboxIsolationMode,
  type SandboxStatus,
  type SandboxTelemetry,
} from "@/lib/sandbox/runtime";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

export async function GET(_req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id } = await params;

  const limit = await rateLimit({ key: `agents:computer-telemetry:${user.id}:${id}`, limit: 120, windowSec: 60 });
  if (!limit.success) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many telemetry requests." },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  const agent = await findAgent(user.id, id);
  if (!agent) {
    return NextResponse.json(
      { error: "not_found", message: "That agent no longer exists." },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const row = await prisma.agentComputer.findFirst({
      where: { userId: user.id, agentId: id },
      select: {
        provider: true,
        status: true,
        driver: true,
        isolationMode: true,
        egressPolicy: true,
        egressCutOff: true,
        quotaConfig: true,
        ttlExpiresAt: true,
        killedAt: true,
        diskMb: true,
        activeSeconds: true,
        lastResumedAt: true,
        lastTelemetry: true,
        createdAt: true,
      },
    });

    const isBuiltin = row?.provider === "builtin" || (!row?.provider && computerProvider()?.name === "builtin");
    const driver = (isBuiltin ? "builtin" : row?.driver || resolveSandboxDriverKind() || "docker") as SandboxDriverKind;
    const isolationMode = (row?.isolationMode || "persistent_workspace") as SandboxIsolationMode;
    const quotas = {
      ...DEFAULT_SANDBOX_QUOTAS,
      memoryMb: env.agentComputer.memoryMb,
      cpuCores: env.agentComputer.cpus,
      diskQuotaMb: env.agentComputer.diskQuotaMb,
      ...((row?.quotaConfig && typeof row.quotaConfig === "object" && !Array.isArray(row.quotaConfig)
        ? row.quotaConfig
        : {}) as Record<string, number>),
    };
    const rawEgress =
      row?.egressPolicy && typeof row.egressPolicy === "object" && !Array.isArray(row.egressPolicy)
        ? (row.egressPolicy as Record<string, unknown>)
        : {};
    const egress = normalizeEgressPolicy({
      mode: rawEgress.mode as "none" | "allowlist" | "public_filtered" | undefined,
      allowedDomains: rawEgress.allowedDomains as string[] | undefined,
      allowedPorts: rawEgress.allowedPorts as number[] | undefined,
      cutOff: row?.egressCutOff === true || rawEgress.cutOff === true,
    });

    const runtimeInstance = resolveSandboxRuntime();
    const handle = buildSandboxHandleForAgent({
      userId: user.id,
      agentId: id,
      driver,
      isolationMode,
      createdAt: row?.createdAt,
      ttlExpiresAt: row?.ttlExpiresAt,
    });

    let live: Partial<SandboxTelemetry> | null = null;
    if (!isBuiltin && runtimeInstance && row && (row.status === "awake" || row.status === "resting")) {
      live = await runtimeInstance.telemetry(handle).catch(() => null);
    }

    const storedLast =
      row?.lastTelemetry && typeof row.lastTelemetry === "object" && !Array.isArray(row.lastTelemetry)
        ? (row.lastTelemetry as Partial<SandboxTelemetry>)
        : {};

    const killed = Boolean(row?.killedAt) || isSandboxKilledSync(user.id, id);
    const status: SandboxStatus = killed
      ? "killed"
      : ((live?.status ?? row?.status ?? "asleep") as SandboxStatus);

    const now = new Date();
    const cpuPct = live?.cpuPct ?? storedLast.cpuPct ?? 0;
    const processMemMb = isBuiltin ? Math.round(process.memoryUsage().heapUsed / (1024 * 1024)) : 0;
    const memoryMb = live?.memoryMb ?? (isBuiltin ? processMemMb : (storedLast.memoryMb ?? 0));
    const pids = live?.pids ?? (isBuiltin && status === "awake" ? 1 : (storedLast.pids ?? 0));
    const diskMb = live?.diskMb ?? row?.diskMb ?? 0;
    const egressBytesUsed = live?.egressBytesUsed ?? storedLast.egressBytesUsed ?? 0;
    const egressBlockedCount = live?.egressBlockedCount ?? storedLast.egressBlockedCount ?? 0;
    const ttlRemainingSec = row?.ttlExpiresAt
      ? Math.max(0, Math.floor((row.ttlExpiresAt.getTime() - now.getTime()) / 1000))
      : (live?.ttlRemainingSec ?? null);
    const uptimeSec =
      live?.uptimeSec ??
      (row?.lastResumedAt && status === "awake"
        ? Math.max(0, Math.floor((now.getTime() - row.lastResumedAt.getTime()) / 1000))
        : (row?.activeSeconds ?? 0));

    const telemetry: SandboxTelemetry = {
      sandboxId: handle.sandboxId,
      agentId: id,
      driver,
      isolationMode,
      status,
      badgeState: toOrbitSandboxBadgeState({
        status,
        egressCutOff: egress.cutOff,
        cpuPct,
        memoryMb,
        memoryLimitMb: quotas.memoryMb,
        diskMb,
        diskQuotaMb: quotas.diskQuotaMb,
        pids,
        pidsLimit: quotas.pidsLimit,
      }),
      cpuPct,
      memoryMb,
      memoryLimitMb: quotas.memoryMb,
      pids,
      pidsLimit: quotas.pidsLimit,
      diskMb,
      diskQuotaMb: quotas.diskQuotaMb,
      egressBytesUsed,
      egressBytesLimit: quotas.egressBytesPerHour,
      egressBlockedCount,
      egressMode: egress.mode,
      egressCutOff: egress.cutOff,
      allowedDomainsCount: egress.allowedDomains.length,
      ttlRemainingSec,
      uptimeSec,
      imageDigest: live?.imageDigest ?? null,
      browserSandbox: live?.browserSandbox ?? "unknown",
      killedAt: row?.killedAt ? row.killedAt.toISOString() : null,
      capturedAt: now.toISOString(),
    };

    return NextResponse.json({ telemetry, egressPolicy: egress, quotas }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    const { status, body } = computerErrorBody(err, { fallbackError: "telemetry_error", fallbackStatus: 502 });
    return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
  }
}
