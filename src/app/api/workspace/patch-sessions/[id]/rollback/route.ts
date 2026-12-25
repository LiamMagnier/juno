import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { artifactVersionWindow, ownedArtifactWhere } from "@/lib/artifact-access";
import { artifactWriteLimited } from "@/lib/artifact-rate-limit";
import {
  ArtifactNotFoundError,
  ArtifactVersionConflictError,
  appendLocked,
  asTx,
  isVersionRace,
  lockArtifact,
} from "@/lib/artifact-writes";
import {
  PATCH_SESSION_IDENTIFIER_PREFIX,
  hydratePatchSessionFromStoredArtifact,
  parsePatchRevisionPayload,
  serializePatchRevisionPayload,
} from "@/lib/workspace/patch-session";

export const runtime = "nodejs";

const rollbackSchema = z.object({
  targetVersion: z.number().int().positive(),
  baseVersion: z.number().int().positive().optional(),
  summary: z.string().trim().max(240).optional(),
});

async function loadOwnedSessionRow(userId: string, id: string) {
  return prisma.artifact.findFirst({
    where: ownedArtifactWhere(userId, {
      id,
      identifier: { startsWith: PATCH_SESSION_IDENTIFIER_PREFIX },
    }),
    include: { versions: artifactVersionWindow },
  });
}

/**
 * POST /api/workspace/patch-sessions/[id]/rollback
 * One-click append-only rollback to `targetVersion`: creates `v(head + 1)`
 * with `origin: "restore"` (and payload `origin: "rollback"`,
 * `restoredFromVersion: targetVersion`). Historical versions stay immutable.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const limited = await artifactWriteLimited(user, "save");
  if (limited) return limited;

  const parsed = rollbackSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid rollback request" }, { status: 400 });
  }

  const { id } = await params;
  const { targetVersion, baseVersion, summary } = parsed.data;

  const owned = await prisma.artifact.findFirst({
    where: ownedArtifactWhere(user.id, {
      id,
      identifier: { startsWith: PATCH_SESSION_IDENTIFIER_PREFIX },
    }),
    select: { id: true, title: true },
  });
  if (!owned) return NextResponse.json({ error: "Not found" }, { status: 404 });

  try {
    await prisma.$transaction(async (tx) => {
      const locked = await lockArtifact(tx, owned.id, { userId: user.id });
      if (!locked) throw new ArtifactNotFoundError();
      if (baseVersion != null && baseVersion !== locked.currentVersion) {
        throw new ArtifactVersionConflictError(locked.currentVersion);
      }

      const db = asTx(tx);
      const targetRow = await db.artifactVersion.findUnique({
        where: { artifactId_version: { artifactId: locked.id, version: targetVersion } },
        select: { content: true },
      });
      if (!targetRow) {
        throw new Error("TARGET_VERSION_NOT_FOUND");
      }

      const targetPayload = parsePatchRevisionPayload(targetRow.content);
      if (!targetPayload) {
        throw new Error("TARGET_VERSION_INVALID");
      }

      const serialized = serializePatchRevisionPayload({
        schema: "alevr.patch-session.v1",
        title: targetPayload.title || owned.title,
        targetKind: targetPayload.targetKind,
        origin: "rollback",
        summary: summary?.trim() || `Rolled back to v${targetVersion}`,
        restoredFromVersion: targetVersion,
        files: targetPayload.files,
      });

      await appendLocked(tx, locked, { content: serialized, origin: "restore" });
    });
  } catch (error) {
    if (error instanceof ArtifactNotFoundError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (error instanceof Error && error.message === "TARGET_VERSION_NOT_FOUND") {
      return NextResponse.json({ error: `Version v${targetVersion} not found` }, { status: 404 });
    }
    if (error instanceof ArtifactVersionConflictError || isVersionRace(error)) {
      const latest = await loadOwnedSessionRow(user.id, id);
      return NextResponse.json(
        { error: "stale", session: latest ? hydratePatchSessionFromStoredArtifact(latest) : null },
        { status: 409 }
      );
    }
    throw error;
  }

  const updated = await loadOwnedSessionRow(user.id, id);
  const session = updated ? hydratePatchSessionFromStoredArtifact(updated) : null;
  if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ session });
}
