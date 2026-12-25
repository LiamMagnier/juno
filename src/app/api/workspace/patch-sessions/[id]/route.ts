import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { artifactVersionWindow, ownedArtifactWhere } from "@/lib/artifact-access";
import { artifactWriteLimited } from "@/lib/artifact-rate-limit";
import { trashArtifact } from "@/lib/artifact-trash";
import {
  PATCH_SESSION_IDENTIFIER_PREFIX,
  hydratePatchSessionFromStoredArtifact,
} from "@/lib/workspace/patch-session";

export const runtime = "nodejs";

async function loadOwnedPatchSession(userId: string, id: string) {
  const row = await prisma.artifact.findFirst({
    where: ownedArtifactWhere(userId, {
      id,
      identifier: { startsWith: PATCH_SESSION_IDENTIFIER_PREFIX },
    }),
    include: { versions: artifactVersionWindow },
  });
  return row ? hydratePatchSessionFromStoredArtifact(row) : null;
}

/** GET /api/workspace/patch-sessions/[id] — fetch one owned patch session with revision history. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { id } = await params;
  const session = await loadOwnedPatchSession(user.id, id);
  if (!session) return NextResponse.json({ error: "Not found" }, { status: 404 });

  return NextResponse.json({ session }, { headers: { "Cache-Control": "no-store" } });
}

/** DELETE /api/workspace/patch-sessions/[id] — trash an owned patch session. */
export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const limited = await artifactWriteLimited(user, "delete");
  if (limited) return limited;

  const { id } = await params;
  const existing = await prisma.artifact.findFirst({
    where: ownedArtifactWhere(user.id, {
      id,
      identifier: { startsWith: PATCH_SESSION_IDENTIFIER_PREFIX },
    }),
    select: { id: true },
  });
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const trashed = await trashArtifact(user.id, id);
  if (!trashed) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json({ ok: true, trashed: true });
}
