import { NextResponse } from "next/server";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { requireUser } from "@/lib/code-remote";
import { findAgent } from "@/lib/agents/store";
import { rateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/db";
import { getCurrentDeviceSessionId } from "@/lib/session";
import { computerErrorBody } from "@/lib/computer/errors";
import {
  appendChainedAudit,
  buildSandboxHandleForAgent,
  getSandboxAuditChainStore,
  getSandboxSnapshotStore,
  resolveSandboxDriverKind,
  resolveSandboxRuntime,
  type SandboxDriverKind,
  type SandboxIsolationMode,
  type SandboxSnapshotRecord,
} from "@/lib/sandbox/runtime";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

const createSnapshotSchema = z.object({
  label: z.string().trim().min(1).max(80).optional(),
  ttlSec: z.number().int().min(300).max(30 * 86_400).optional(),
});

export async function GET(_req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id } = await params;

  const agent = await findAgent(user.id, id);
  if (!agent) {
    return NextResponse.json(
      { error: "not_found", message: "That agent no longer exists." },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  const snapshots = await getSandboxSnapshotStore().list(user.id, id);
  return NextResponse.json({ snapshots }, { headers: NO_STORE_HEADERS });
}

export async function POST(req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id } = await params;

  const limit = await rateLimit({ key: `agents:computer-snapshots:${user.id}:${id}`, limit: 20, windowSec: 3600 });
  if (!limit.success) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many snapshot requests. Try again later." },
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

  const parsed = createSnapshotSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_input", message: "Invalid snapshot options." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const row = await prisma.agentComputer.findFirst({
      where: { userId: user.id, agentId: id },
      select: { driver: true, isolationMode: true, createdAt: true, ttlExpiresAt: true },
    });
    const driver = (row?.driver || resolveSandboxDriverKind() || "docker") as SandboxDriverKind;
    const handle = buildSandboxHandleForAgent({
      userId: user.id,
      agentId: id,
      driver,
      isolationMode: (row?.isolationMode || "persistent_workspace") as SandboxIsolationMode,
      createdAt: row?.createdAt,
      ttlExpiresAt: row?.ttlExpiresAt,
    });
    const runtimeInstance = resolveSandboxRuntime();
    const now = new Date();
    let record: SandboxSnapshotRecord;

    if (runtimeInstance) {
      record = await runtimeInstance.snapshot(handle, {
        label: parsed.data.label,
        ttlSec: parsed.data.ttlSec,
      });
    } else {
      const snapId = `snap_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      record = {
        id: snapId,
        sandboxId: handle.sandboxId,
        agentId: id,
        userId: user.id,
        driver,
        label: parsed.data.label || `Checkpoint ${now.toISOString().slice(11, 19)}`,
        snapshotRef: `meta:${handle.ref}:${snapId}`,
        sizeBytes: 0,
        fileCount: 0,
        sha256: createHash("sha256").update(`${user.id}:${id}:${snapId}`).digest("hex"),
        createdAt: now.toISOString(),
        expiresAt: parsed.data.ttlSec ? new Date(now.getTime() + parsed.data.ttlSec * 1000).toISOString() : null,
      };
    }

    const stored = await getSandboxSnapshotStore().create(record);
    const actor = (await getCurrentDeviceSessionId().catch(() => null)) ? ("app" as const) : ("web" as const);
    await appendChainedAudit(getSandboxAuditChainStore(), {
      userId: user.id,
      agentId: id,
      kind: "snapshot_created",
      actor,
      detail: { snapshotId: stored.id, driver: stored.driver, bytes: stored.sizeBytes },
      now,
    }).catch(() => undefined);

    return NextResponse.json({ snapshot: stored }, { status: 201, headers: NO_STORE_HEADERS });
  } catch (err) {
    const { status, body } = computerErrorBody(err, { fallbackError: "snapshot_error", fallbackStatus: 409 });
    return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
  }
}
