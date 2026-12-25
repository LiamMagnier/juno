import crypto from "node:crypto";
import { NextResponse } from "next/server";
import type { ArtifactType } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { ARTIFACT_SEALED_INCLUDE, serializeArtifact } from "@/lib/serializers";
import { artifactWriteLimited } from "@/lib/artifact-rate-limit";
import { MAX_ARTIFACT_CONTENT_CHARS } from "@/lib/artifact-content";
import { inferPathForCodeBlock, sanitizeWorkspacePath } from "@/lib/workspace/patch-apply";

export const runtime = "nodejs";

const promoteSchema = z.object({
  conversationId: z.string().cuid().nullable().optional(),
  messageId: z.string().cuid().nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  filename: z.string().trim().max(512).nullable().optional(),
  language: z.string().trim().max(64).nullable().optional(),
  content: z.string().max(MAX_ARTIFACT_CONTENT_CHARS),
  artifactType: z.enum(["CODE", "HTML", "REACT", "SVG", "MARKDOWN", "MERMAID"]).optional(),
});

function inferArtifactType(language: string | null | undefined, explicit?: ArtifactType): ArtifactType {
  if (explicit) return explicit;
  const lang = (language ?? "").trim().toLowerCase();
  if (lang === "html" || lang === "htm") return "HTML";
  if (lang === "tsx" || lang === "jsx") return "REACT";
  if (lang === "svg") return "SVG";
  if (lang === "md" || lang === "markdown") return "MARKDOWN";
  if (lang === "mermaid" || lang === "mmd") return "MERMAID";
  return "CODE";
}

function makeIdentifier(basePath: string): string {
  const slug = basePath
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "snippet";
  const suffix = crypto.randomBytes(4).toString("hex");
  return `promoted-${slug}-${suffix}`;
}

/**
 * POST /api/artifacts/promote — promote a chat code block or reply into a real,
 * owned, versioned Artifact (v1) so the reader can edit, diff, preview, and
 * roll back without leaving the conversation.
 */
export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const limited = await artifactWriteLimited(user, "save");
  if (limited) return limited;

  const parsed = promoteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid input" }, { status: 400 });
  }

  const { conversationId, messageId, content, language, filename, title, artifactType } = parsed.data;
  if (filename != null && filename.trim() !== "" && !sanitizeWorkspacePath(filename)) {
    return NextResponse.json({ error: "Invalid filename path." }, { status: 400 });
  }

  let projectId: string | null = null;
  let verifiedConversationId: string | null = null;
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
  if (messageId && verifiedConversationId) {
    const msg = await prisma.message.findFirst({
      where: { id: messageId, conversationId: verifiedConversationId, conversation: { userId: user.id } },
      select: { id: true },
    });
    if (msg) verifiedMessageId = msg.id;
  }

  const inferredPath = inferPathForCodeBlock(language, filename, 0);
  const resolvedType = inferArtifactType(language, artifactType);
  const resolvedTitle = title?.trim() || inferredPath;
  const identifier = makeIdentifier(inferredPath);

  const created = await prisma.artifact.create({
    data: {
      userId: user.id,
      conversationId: verifiedConversationId,
      messageId: verifiedMessageId,
      projectId,
      identifier,
      title: resolvedTitle,
      type: resolvedType,
      language: language?.trim() || null,
      currentVersion: 1,
      versions: {
        create: {
          version: 1,
          content,
          origin: "generated",
        },
      },
    },
    include: ARTIFACT_SEALED_INCLUDE,
  });

  return NextResponse.json({ artifact: serializeArtifact(created) }, { status: 201 });
}
