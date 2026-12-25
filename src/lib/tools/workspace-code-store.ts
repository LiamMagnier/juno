import "server-only";
import crypto from "node:crypto";
import { prisma } from "@/lib/prisma";
import { artifactVersionWindow, ownedArtifactWhere } from "@/lib/artifact-access";
import { MAX_ARTIFACT_CONTENT_CHARS } from "@/lib/artifact-content";
import { saveArtifactVersion } from "@/lib/artifact-writes";
import {
  PATCH_SESSION_IDENTIFIER_PREFIX,
  hydratePatchSessionFromStoredArtifact,
  serializePatchRevisionPayload,
  type PatchFileSnapshot,
  type PatchSession,
} from "@/lib/workspace/patch-session";
import type { WorkspaceCodeStore } from "./workspace-code-tools";

/**
 * Production Postgres/Artifact-backed `WorkspaceCodeStore`.
 *
 * Persists multi-file Code project workspaces inside owned `Artifact` +
 * immutable `ArtifactVersion` rows (`identifier: "patch-session:<hex>"`):
 *   - ZERO Prisma schema migrations
 *   - Strict ownership scoping (`ownedArtifactWhere(userId, ...)` & `{ id, userId }`)
 *   - Optimistic append-only versioning via `saveArtifactVersion`
 */
export function createDbWorkspaceCodeStore(input: {
  userId: string;
  conversationId: string;
  projectId: string | null;
  sourceMessageId?: string | null;
}): WorkspaceCodeStore {
  const { userId, conversationId, projectId, sourceMessageId } = input;

  const serializeFiles = (
    title: string,
    summary: string,
    files: Readonly<Record<string, PatchFileSnapshot>>,
  ): string => {
    const fileMap: Record<string, { path: string; language?: string | null; content: string }> = {};
    for (const [k, snap] of Object.entries(files)) {
      fileMap[k] = { path: snap.path, language: snap.language ?? null, content: snap.content };
    }
    return serializePatchRevisionPayload({
      schema: "alevr.patch-session.v1",
      title,
      targetKind: "virtual_workspace",
      origin: "ai_patch",
      summary,
      sourceMessageId: sourceMessageId ?? null,
      files: fileMap,
    });
  };

  const loadLatest = async (): Promise<PatchSession | null> => {
    const row = await prisma.artifact.findFirst({
      where: ownedArtifactWhere(userId, {
        conversationId,
        identifier: { startsWith: PATCH_SESSION_IDENTIFIER_PREFIX },
      }),
      orderBy: { updatedAt: "desc" },
      include: { versions: artifactVersionWindow },
    });
    if (!row) return null;
    return hydratePatchSessionFromStoredArtifact(row);
  };

  return {
    load: loadLatest,

    async save({ current, title, summary, files }) {
      const serialized = serializeFiles(title, summary, files);
      if (serialized.length > MAX_ARTIFACT_CONTENT_CHARS) {
        throw new Error(
          `Workspace project exceeds maximum persisted size (${MAX_ARTIFACT_CONTENT_CHARS} chars). Trim large assets or split files.`,
        );
      }

      const existing = current ?? (await loadLatest());
      if (!existing?.artifactId) {
        const conv = await prisma.conversation.findFirst({
          where: { id: conversationId, userId },
          select: { id: true, projectId: true },
        });
        if (!conv) {
          throw new Error("Conversation not found for workspace persistence.");
        }
        const identifier = `${PATCH_SESSION_IDENTIFIER_PREFIX}${crypto.randomBytes(8).toString("hex")}`;
        const created = await prisma.artifact.create({
          data: {
            userId,
            conversationId: conv.id,
            messageId: null,
            projectId: conv.projectId ?? projectId,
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
        const hydrated = hydratePatchSessionFromStoredArtifact(created);
        if (!hydrated) throw new Error("Failed to hydrate newly created workspace session.");
        return hydrated;
      }

      await saveArtifactVersion({
        artifactId: existing.artifactId,
        userId,
        content: serialized,
        origin: "edit",
        baseVersion: null,
      });

      if (title && title !== existing.title) {
        await prisma.artifact.updateMany({
          where: ownedArtifactWhere(userId, { id: existing.artifactId }),
          data: { title },
        });
      }

      const updated = await prisma.artifact.findFirst({
        where: ownedArtifactWhere(userId, {
          id: existing.artifactId,
          identifier: { startsWith: PATCH_SESSION_IDENTIFIER_PREFIX },
        }),
        include: { versions: artifactVersionWindow },
      });
      const hydrated = updated ? hydratePatchSessionFromStoredArtifact(updated) : null;
      if (!hydrated) throw new Error("Failed to hydrate updated workspace session.");
      return hydrated;
    },
  };
}
