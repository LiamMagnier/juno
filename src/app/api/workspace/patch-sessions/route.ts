import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { ownedArtifactWhere, artifactVersionWindow } from "@/lib/artifact-access";
import { artifactWriteLimited } from "@/lib/artifact-rate-limit";
import { MAX_ARTIFACT_CONTENT_CHARS } from "@/lib/artifact-content";
import { sanitizeWorkspacePath } from "@/lib/workspace/patch-apply";
import {
  PATCH_SESSION_IDENTIFIER_PREFIX,
  hydratePatchSessionFromStoredArtifact,
  serializePatchRevisionPayload,
  type PatchSession,
} from "@/lib/workspace/patch-session";

export const runtime = "nodejs";

const fileEntrySchema = z.object({
  path: z.string().min(1).max(512),
  language: z.string().max(64).nullable().optional(),
  content: z.string().max(MAX_ARTIFACT_CONTENT_CHARS),
});

const createSessionSchema = z.object({
  conversationId: z.string().cuid().nullable().optional(),
  sourceMessageId: z.string().cuid().nullable().optional(),
  sourceBlockIndex: z.number().int().min(0).max(500).nullable().optional(),
  title: z.string().trim().min(1).max(200),
  targetKind: z.enum(["artifact", "virtual_workspace", "code_repo"]).default("virtual_workspace"),
  summary: z.string().trim().max(240).optional(),
  files: z.array(fileEntrySchema).min(1).max(40),
});

/**
 * GET /api/workspace/patch-sessions?conversationId=...
 * Lists persisted reversible patch sessions owned by the current user.
 */
export async function GET(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const conversationId = new URL(req.url).searchParams.get("conversationId")?.trim() || null;
  const rows = await prisma.artifact.findMany({
    where: ownedArtifactWhere(user.id, {
      identifier: { startsWith: PATCH_SESSION_IDENTIFIER_PREFIX },
      ...(conversationId ? { conversationId } : {}),
    }),
    orderBy: { updatedAt: "desc" },
    take: 50,
    include: { versions: artifactVersionWindow },
  });

  const sessions: PatchSession[] = [];
  for (const row of rows) {
    const hydrated = hydratePatchSessionFromStoredArtifact(row);
    if (hydrated) sessions.push(hydrated);
  }
  return NextResponse.json({ sessions }, { headers: { "Cache-Control": "no-store" } });
}

/**
 * POST /api/workspace/patch-sessions
 * Creates a new owned, versioned multi-file patch session backed by immutable
 * ArtifactVersion rows (zero Prisma schema changes).
 */
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const limited = await artifactWriteLimited(user, "save");
  if (limited) return limited;

  const parsed = createSessionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid patch session payload" }, { status: 400 });
  }

  const { conversationId, sourceMessageId, sourceBlockIndex, title, targetKind, summary, files } = parsed.data;

  const fileMap: Record<string, { path: string; language?: string | null; content: string }> = {};
  for (const entry of files) {
    const safePath = sanitizeWorkspacePath(entry.path);
    if (!safePath) {
      return NextResponse.json({ error: `Invalid file path: ${entry.path}` }, { status: 400 });
    }
    fileMap[safePath] = { path: safePath, language: entry.language ?? null, content: entry.content };
  }

  const serialized = serializePatchRevisionPayload({
    schema: "alevr.patch-session.v1",
    title,
    targetKind,
    origin: "promoted",
    summary: summary?.trim() || `Promoted ${Object.keys(fileMap).length} file(s) from chat`,
    sourceMessageId: sourceMessageId ?? null,
    sourceBlockIndex: sourceBlockIndex ?? null,
    files: fileMap,
  });

  if (serialized.length > MAX_ARTIFACT_CONTENT_CHARS) {
    return NextResponse.json({ error: "Patch session exceeds maximum size." }, { status: 413 });
  }

  let verifiedConversationId: string | null = null;
  let projectId: string | null = null;
  if (conversationId) {
    const conv = await prisma.conversation.findFirst({
      where: { id: conversationId, userId: user.id },
      select: { id: true, projectId: true },
    });
    if (!conv) return NextResponse.json({ error: "Conversation not found" }, { status: 404 });
    verifiedConversationId = conv.id;
    projectId = conv.projectId;
  }

  let verifiedMessageId: string | null = null;
  if (sourceMessageId && verifiedConversationId) {
    const msg = await prisma.message.findFirst({
      where: { id: sourceMessageId, conversationId: verifiedConversationId, conversation: { userId: user.id } },
      select: { id: true },
    });
    if (msg) verifiedMessageId = msg.id;
  }

  const identifier = `${PATCH_SESSION_IDENTIFIER_PREFIX}${crypto.randomBytes(8).toString("hex")}`;
  const created = await prisma.artifact.create({
    data: {
      userId: user.id,
      conversationId: verifiedConversationId,
      messageId: verifiedMessageId,
      projectId,
      identifier,
      title,
      type: "CODE",
      language: "json",
      currentVersion: 1,
      versions: {
        create: {
          version: 1,
          content: serialized,
          origin: "generated",
        },
      },
    },
    include: { versions: artifactVersionWindow },
  });

  const session = hydratePatchSessionFromStoredArtifact(created);
  if (!session) {
    return NextResponse.json({ error: "Failed to hydrate patch session" }, { status: 500 });
  }
  return NextResponse.json({ session }, { status: 201 });
}
