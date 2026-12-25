import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { z } from "zod";
import { requireUser } from "@/lib/code-remote";
import { findAgent } from "@/lib/agents/store";
import { rateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/db";
import { buildObjectKey, putObject } from "@/lib/storage";
import { getCurrentDeviceSessionId } from "@/lib/session";
import { computerAccessError, computerAccessFor } from "@/lib/computer/access";
import { computerErrorBody } from "@/lib/computer/errors";
import { computerFileType, COMPUTER_PUBLISH_MAX_BYTES, publishedIdentifier, publishedTitle } from "@/lib/computer/file-types";
import { ensureAwake } from "@/lib/computer/store";
import {
  SANDBOX_HOME_ROOT,
  appendChainedAudit,
  buildSandboxHandleForAgent,
  getSandboxAuditChainStore,
  redactSandboxOutput,
  resolveSandboxDriverKind,
  resolveSandboxRuntime,
  validateSandboxPath,
  type SandboxDriverKind,
  type SandboxIsolationMode,
} from "@/lib/sandbox/runtime";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

const promoteSchema = z.object({
  path: z.string().trim().min(1).max(4096),
  title: z.string().trim().min(1).max(160).optional(),
  sessionId: z.string().trim().min(1).max(120).optional(),
});

function isTextMime(mimeType: string): boolean {
  return (
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType === "application/xml" ||
    mimeType === "application/javascript"
  );
}

/**
 * POST /api/agents/[id]/computer/files/promote
 * Promotes a file from the agent's isolated sandbox into a durable WorkArtifact
 * (and/or owned Library Artifact for text deliverables), with path containment,
 * size caps, DLP redaction of plaintext secrets, and hash-chained audit logging.
 */
export async function POST(req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id } = await params;

  const limitRes = await rateLimit({ key: `agents:computer-promote:${user.id}:${id}`, limit: 30, windowSec: 3600 });
  if (!limitRes.success) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many promote requests. Try again later." },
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

  const parsed = promoteSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_input", message: "Provide a valid sandbox file path to promote." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const pathCheck = validateSandboxPath(parsed.data.path, { root: SANDBOX_HOME_ROOT });
  if (!pathCheck.ok || !pathCheck.resolved) {
    return NextResponse.json(
      { error: "path_refused", message: pathCheck.reason ?? "Paths must stay inside /home/agent." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  try {
    const row = await prisma.agentComputer.findFirst({
      where: { userId: user.id, agentId: id },
      select: { driver: true, isolationMode: true, createdAt: true, ttlExpiresAt: true },
    });
    const driver = (row?.driver || resolveSandboxDriverKind() || "docker") as SandboxDriverKind;
    const runtimeInstance = resolveSandboxRuntime();
    let rawBytes: Buffer;

    if (runtimeInstance && driver === "local-hardened") {
      const handle = buildSandboxHandleForAgent({
        userId: user.id,
        agentId: id,
        driver,
        isolationMode: (row?.isolationMode || "persistent_workspace") as SandboxIsolationMode,
        createdAt: row?.createdAt,
        ttlExpiresAt: row?.ttlExpiresAt,
      });
      rawBytes = await runtimeInstance.readFile(handle, pathCheck.resolved, {
        maxBytes: COMPUTER_PUBLISH_MAX_BYTES + 1,
      });
    } else {
      const access = await computerAccessFor(user.id);
      if (!access.ok) {
        const { status, body } = computerErrorBody(computerAccessError(access, agent.name));
        return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
      }
      const awake = await ensureAwake(user.id, id, { by: "person", actor: "web", agentName: agent.name });
      rawBytes = await awake.provider.readFile(awake.handle, pathCheck.resolved, {
        maxBytes: COMPUTER_PUBLISH_MAX_BYTES + 1,
      });
    }

    if (rawBytes.byteLength > COMPUTER_PUBLISH_MAX_BYTES) {
      return NextResponse.json(
        { error: "too_large", message: "That file exceeds the 25 MB limit for artifact promotion." },
        { status: 413, headers: NO_STORE_HEADERS },
      );
    }

    const fileType = computerFileType(pathCheck.resolved);
    let bytes = rawBytes;
    let dlpRedactions = 0;

    if (isTextMime(fileType.mimeType) && !rawBytes.includes(0)) {
      const decoded = rawBytes.toString("utf8");
      const scrubbed = redactSandboxOutput(decoded);
      if (scrubbed.redactedCount > 0) {
        dlpRedactions = scrubbed.redactedCount;
        bytes = Buffer.from(scrubbed.text, "utf8");
      }
    }

    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const title = publishedTitle(pathCheck.resolved, parsed.data.title);
    const identifier = publishedIdentifier(pathCheck.resolved);

    // Attach to the agent's latest WorkSession when one exists, so it appears in Work/Artifacts.
    const session = parsed.data.sessionId
      ? await prisma.workSession.findFirst({
          where: { id: parsed.data.sessionId, userId: user.id },
          select: { id: true },
        })
      : await prisma.workSession.findFirst({
          where: { userId: user.id, agentId: id },
          orderBy: { updatedAt: "desc" },
          select: { id: true },
        });

    let workArtifactId: string | null = null;
    if (session) {
      const storageKey = buildObjectKey(user.id, `${identifier}-${sha256.slice(0, 12)}`);
      await putObject(storageKey, bytes, fileType.mimeType);
      const existing = await prisma.workArtifact.findFirst({
        where: { userId: user.id, sessionId: session.id, identifier },
        select: { id: true, currentVersion: true },
      });
      if (existing) {
        const nextVersion = existing.currentVersion + 1;
        await prisma.workArtifactVersion.create({
          data: {
            artifactId: existing.id,
            version: nextVersion,
            storageKey,
            byteSize: bytes.byteLength,
            contentHash: sha256,
            origin: "import",
          },
        });
        await prisma.workArtifact.updateMany({
          where: { id: existing.id, userId: user.id },
          data: { currentVersion: nextVersion, title, mimeType: fileType.mimeType, deletedAt: null },
        });
        workArtifactId = existing.id;
      } else {
        const created = await prisma.workArtifact.create({
          data: {
            userId: user.id,
            sessionId: session.id,
            identifier,
            title,
            kind: fileType.kind,
            mimeType: fileType.mimeType,
            currentVersion: 1,
            versions: {
              create: {
                version: 1,
                storageKey,
                byteSize: bytes.byteLength,
                contentHash: sha256,
                origin: "import",
              },
            },
          },
        });
        workArtifactId = created.id;
      }
    }

    const actor = (await getCurrentDeviceSessionId().catch(() => null)) ? ("app" as const) : ("web" as const);
    await appendChainedAudit(getSandboxAuditChainStore(), {
      userId: user.id,
      agentId: id,
      kind: "artifact_promoted",
      actor,
      detail: {
        bytes: bytes.byteLength,
        ...(workArtifactId ? { artifactId: workArtifactId } : {}),
        ...(dlpRedactions > 0 ? { redactedCount: dlpRedactions } : {}),
      },
    }).catch(() => undefined);

    return NextResponse.json(
      {
        promoted: true,
        artifactId: workArtifactId,
        identifier,
        title,
        mimeType: fileType.mimeType,
        sizeBytes: bytes.byteLength,
        sha256,
        dlpRedactions,
        downloadUrl: workArtifactId
          ? `/api/work/artifacts/${encodeURIComponent(workArtifactId)}/download`
          : `/api/agents/${encodeURIComponent(id)}/computer/files?path=${encodeURIComponent(pathCheck.resolved)}&download=1`,
      },
      { status: 201, headers: NO_STORE_HEADERS },
    );
  } catch (err) {
    const { status, body } = computerErrorBody(err, { fallbackError: "promote_error", fallbackStatus: 400 });
    return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
  }
}
