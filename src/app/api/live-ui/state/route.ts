import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { decryptMessageTextSafe, encryptMessageText } from "@/lib/message-crypto";
import { LIVE_UI_MAX_STATE_BYTES } from "@/lib/live-ui/state-store";

export const runtime = "nodejs";

/**
 * GET / PUT /api/live-ui/state — authenticated, userId-scoped persistence for
 * interactive Live UI widget state (classic JSON inputs/progress & MDX
 * `useState` hooks).
 *
 * Stored encrypted at rest (`encryptMessageText`) inside the user-owned,
 * cascade-deleted `MutationReceipt` table under the reserved device partition
 * `authenticatedDeviceId = "live-ui-state:v1"`, so no Prisma schema migration
 * is required and nothing collides with `/api/v1/mutations` device ids.
 */

const LIVE_UI_DEVICE_PARTITION = "live-ui-state:v1";
const MAX_ENTRIES_PER_USER = 500;
const NO_STORE = { "Cache-Control": "private, no-store" };

const SCOPE_RE = /^[A-Za-z0-9_.:-]{1,140}$/;
const HASH_RE = /^[a-f0-9]{8,64}$/i;

const putSchema = z.object({
  scope: z.string().regex(SCOPE_RE),
  hash: z.string().regex(HASH_RE),
  messageId: z.string().cuid().optional(),
  state: z.record(z.string(), z.unknown()).nullable(),
});

function compositeKey(scope: string, hash: string): string {
  return `${scope}:${hash.toLowerCase()}`;
}

async function verifyMessageOwnership(userId: string, messageId: string): Promise<boolean> {
  const row = await prisma.message.findFirst({
    where: { id: messageId, conversation: { userId } },
    select: { id: true },
  });
  return Boolean(row);
}

export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });

  const { searchParams } = new URL(req.url);
  const scope = searchParams.get("scope") ?? "";
  const hash = searchParams.get("hash") ?? "";
  const messageId = searchParams.get("messageId") ?? undefined;

  if (!SCOPE_RE.test(scope) || !HASH_RE.test(hash)) {
    return NextResponse.json({ error: "Invalid scope or hash" }, { status: 400, headers: NO_STORE });
  }
  if (messageId) {
    if (!z.string().cuid().safeParse(messageId).success) {
      return NextResponse.json({ error: "Invalid messageId" }, { status: 400, headers: NO_STORE });
    }
    const owned = await verifyMessageOwnership(user.id, messageId);
    if (!owned) return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }

  const row = await prisma.mutationReceipt.findUnique({
    where: {
      accountId_authenticatedDeviceId_clientMutationId: {
        accountId: user.id,
        authenticatedDeviceId: LIVE_UI_DEVICE_PARTITION,
        clientMutationId: compositeKey(scope, hash),
      },
    },
    select: { result: true, createdAt: true },
  });

  if (!row || !row.result || typeof row.result !== "object" || Array.isArray(row.result)) {
    return NextResponse.json({ found: false, state: null }, { headers: NO_STORE });
  }
  const envelope = row.result as { enc?: unknown; updatedAt?: unknown };
  if (typeof envelope.enc !== "string") {
    return NextResponse.json({ found: false, state: null }, { headers: NO_STORE });
  }
  const plaintext = decryptMessageTextSafe(envelope.enc);
  if (!plaintext) {
    return NextResponse.json({ found: false, state: null }, { headers: NO_STORE });
  }
  try {
    const state = JSON.parse(plaintext) as Record<string, unknown>;
    return NextResponse.json(
      {
        found: true,
        state,
        updatedAt: typeof envelope.updatedAt === "string" ? envelope.updatedAt : row.createdAt.toISOString(),
      },
      { headers: NO_STORE },
    );
  } catch {
    return NextResponse.json({ found: false, state: null }, { headers: NO_STORE });
  }
}

export async function PUT(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401, headers: NO_STORE });

  const rawText = await req.text().catch(() => "");
  if (rawText.length > LIVE_UI_MAX_STATE_BYTES + 2048) {
    return NextResponse.json({ error: "State payload too large" }, { status: 413, headers: NO_STORE });
  }

  let body: unknown = null;
  try {
    body = JSON.parse(rawText);
  } catch {
    body = null;
  }
  const parsed = putSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400, headers: NO_STORE });
  }

  const { scope, hash, messageId, state } = parsed.data;
  if (messageId) {
    const owned = await verifyMessageOwnership(user.id, messageId);
    if (!owned) return NextResponse.json({ error: "Not found" }, { status: 404, headers: NO_STORE });
  }

  const clientMutationId = compositeKey(scope, hash);
  const key = {
    accountId_authenticatedDeviceId_clientMutationId: {
      accountId: user.id,
      authenticatedDeviceId: LIVE_UI_DEVICE_PARTITION,
      clientMutationId,
    },
  };

  if (state === null) {
    await prisma.mutationReceipt.deleteMany({
      where: {
        accountId: user.id,
        authenticatedDeviceId: LIVE_UI_DEVICE_PARTITION,
        clientMutationId,
      },
    });
    return NextResponse.json({ ok: true, deleted: true }, { headers: NO_STORE });
  }

  const serialized = JSON.stringify(state);
  if (serialized.length > LIVE_UI_MAX_STATE_BYTES) {
    return NextResponse.json({ error: "State exceeds 16 KB limit" }, { status: 413, headers: NO_STORE });
  }

  const updatedAt = new Date().toISOString();
  const payload = {
    enc: encryptMessageText(serialized),
    updatedAt,
  } as unknown as Prisma.InputJsonValue;

  await prisma.mutationReceipt.upsert({
    where: key,
    create: {
      accountId: user.id,
      authenticatedDeviceId: LIVE_UI_DEVICE_PARTITION,
      clientMutationId,
      requestHash: hash.toLowerCase(),
      status: 200,
      result: payload,
    },
    update: {
      requestHash: hash.toLowerCase(),
      result: payload,
      createdAt: new Date(),
    },
  });

  // Enforce per-user LRU cap (500 entries) so old widget states prune cleanly.
  const overflow = await prisma.mutationReceipt.findMany({
    where: { accountId: user.id, authenticatedDeviceId: LIVE_UI_DEVICE_PARTITION },
    orderBy: { createdAt: "desc" },
    skip: MAX_ENTRIES_PER_USER,
    select: { id: true },
    take: 50,
  });
  if (overflow.length > 0) {
    await prisma.mutationReceipt.deleteMany({
      where: {
        accountId: user.id,
        authenticatedDeviceId: LIVE_UI_DEVICE_PARTITION,
        id: { in: overflow.map((r) => r.id) },
      },
    });
  }

  return NextResponse.json({ ok: true, updatedAt }, { headers: NO_STORE });
}
