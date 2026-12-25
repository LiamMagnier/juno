import { NextResponse } from "next/server";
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
} from "@/lib/sandbox/runtime";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string; snapshotId: string }> };

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

/** POST: Restore this snapshot into the agent's sandbox workspace. */
export async function POST(_req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id, snapshotId } = await params;

  const limit = await rateLimit({ key: `agents:computer-snapshot-restore:${user.id}:${id}`, limit: 15, windowSec: 3600 });
  if (!limit.success) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many restore requests." },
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

  const snapshot = await getSandboxSnapshotStore().findById(user.id, id, snapshotId);
  if (!snapshot) {
    return NextResponse.json(
      { error: "not_found", message: "That snapshot no longer exists." },
      { status: 404, headers: NO_STORE_HEADERS },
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
    if (runtimeInstance) {
      await runtimeInstance.restoreSnapshot(handle, snapshot);
    }

    const actor = (await getCurrentDeviceSessionId().catch(() => null)) ? ("app" as const) : ("web" as const);
    await appendChainedAudit(getSandboxAuditChainStore(), {
      userId: user.id,
      agentId: id,
      kind: "snapshot_restored",
      actor,
      detail: { snapshotId: snapshot.id, driver: snapshot.driver },
    }).catch(() => undefined);

    return NextResponse.json({ restored: true, snapshot }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    const { status, body } = computerErrorBody(err, { fallbackError: "restore_error", fallbackStatus: 409 });
    return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
  }
}

/** DELETE: Delete this snapshot. */
export async function DELETE(_req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id, snapshotId } = await params;

  const agent = await findAgent(user.id, id);
  if (!agent) {
    return NextResponse.json(
      { error: "not_found", message: "That agent no longer exists." },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  const store = getSandboxSnapshotStore();
  const snapshot = await store.findById(user.id, id, snapshotId);
  if (!snapshot) {
    return NextResponse.json(
      { error: "not_found", message: "That snapshot no longer exists." },
      { status: 404, headers: NO_STORE_HEADERS },
    );
  }

  const runtimeInstance = resolveSandboxRuntime();
  if (runtimeInstance) {
    const handle = buildSandboxHandleForAgent({
      userId: user.id,
      agentId: id,
      driver: snapshot.driver,
    });
    await runtimeInstance.deleteSnapshot(handle, snapshot).catch(() => undefined);
  }

  await store.delete(user.id, id, snapshotId);
  const actor = (await getCurrentDeviceSessionId().catch(() => null)) ? ("app" as const) : ("web" as const);
  await appendChainedAudit(getSandboxAuditChainStore(), {
    userId: user.id,
    agentId: id,
    kind: "snapshot_deleted",
    actor,
    detail: { snapshotId: snapshot.id, driver: snapshot.driver },
  }).catch(() => undefined);

  return NextResponse.json({ deleted: true, snapshotId }, { headers: NO_STORE_HEADERS });
}
