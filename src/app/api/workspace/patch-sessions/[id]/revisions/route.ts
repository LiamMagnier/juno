import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { artifactVersionWindow, ownedArtifactWhere } from "@/lib/artifact-access";
import { artifactWriteLimited } from "@/lib/artifact-rate-limit";
import { MAX_ARTIFACT_CONTENT_CHARS } from "@/lib/artifact-content";
import {
  ArtifactNotFoundError,
  ArtifactVersionConflictError,
  isVersionRace,
  saveArtifactVersion,
} from "@/lib/artifact-writes";
import { sanitizeWorkspacePath } from "@/lib/workspace/patch-apply";
import {
  PATCH_SESSION_IDENTIFIER_PREFIX,
  hydratePatchSessionFromStoredArtifact,
  serializePatchRevisionPayload,
} from "@/lib/workspace/patch-session";

export const runtime = "nodejs";

const revisionSchema = z.object({
  baseVersion: z.number().int().positive().optional(),
  origin: z.enum(["manual_edit", "ai_patch", "hunk_revert"]).default("manual_edit"),
  summary: z.string().trim().max(240).optional(),
  sourceMessageId: z.string().cuid().nullable().optional(),
  files: z
    .array(
      z.object({
        path: z.string().min(1).max(512),
        language: z.string().max(64).nullable().optional(),
        content: z.string().max(MAX_ARTIFACT_CONTENT_CHARS),
      })
    )
    .min(1)
    .max(40),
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
 * POST /api/workspace/patch-sessions/[id]/revisions
 * Appends a new immutable revision to an owned patch session with optimistic
 * `baseVersion` conflict detection (409 `{ error: "stale", session }`).
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const limited = await artifactWriteLimited(user, "save");
  if (limited) return limited;

  const parsed = revisionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid revision input" }, { status: 400 });
  }

  const { id } = await params;
  const existingRow = await loadOwnedSessionRow(user.id, id);
  if (!existingRow) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const currentSession = hydratePatchSessionFromStoredArtifact(existingRow);
  if (!currentSession) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const fileMap: Record<string, { path: string; language?: string | null; content: string }> = {};
  for (const entry of parsed.data.files) {
    const safePath = sanitizeWorkspacePath(entry.path);
    if (!safePath) {
      return NextResponse.json({ error: `Invalid file path: ${entry.path}` }, { status: 400 });
    }
    fileMap[safePath] = { path: safePath, language: entry.language ?? null, content: entry.content };
  }

  const serialized = serializePatchRevisionPayload({
    schema: "alevr.patch-session.v1",
    title: currentSession.title,
    targetKind: currentSession.targetKind,
    origin: parsed.data.origin,
    summary: parsed.data.summary?.trim() || `Saved edits as v${currentSession.currentVersion + 1}`,
    sourceMessageId: parsed.data.sourceMessageId ?? null,
    files: fileMap,
  });

  if (serialized.length > MAX_ARTIFACT_CONTENT_CHARS) {
    return NextResponse.json({ error: "Patch revision exceeds maximum size." }, { status: 413 });
  }

  try {
    await saveArtifactVersion({
      artifactId: existingRow.id,
      userId: user.id,
      content: serialized,
      origin: "edit",
      baseVersion: parsed.data.baseVersion ?? null,
    });
  } catch (error) {
    if (error instanceof ArtifactNotFoundError) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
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
