import { NextResponse } from "next/server";
import { requireUser } from "@/lib/code-remote";
import { findAgent } from "@/lib/agents/store";
import { rateLimit } from "@/lib/rate-limit";
import { prisma } from "@/lib/db";
import { readShellOutput } from "@/lib/computer/shell-output";
import {
  buildSandboxHandleForAgent,
  resolveSandboxDriverKind,
  resolveSandboxRuntime,
  type SandboxDriverKind,
  type SandboxFileDelta,
  type SandboxIsolationMode,
  type SandboxPaneStreamEvent,
} from "@/lib/sandbox/runtime";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

/**
 * Unified live observability feed for Orbit Sandbox:
 * merges recent WorkEvent steps, ComputerShellOutput chunks, and modified workspace files.
 * Supports both JSON cursor reads (`GET ?runId=&afterSeq=`) and SSE (`Accept: text/event-stream`).
 */
export async function GET(req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id } = await params;

  const limit = await rateLimit({ key: `agents:computer-stream:${user.id}:${id}`, limit: 180, windowSec: 60 });
  if (!limit.success) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many stream requests." },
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

  const url = new URL(req.url);
  const runIdParam = url.searchParams.get("runId");
  const afterSeq = Math.max(0, Number.parseInt(url.searchParams.get("afterSeq") ?? "0", 10) || 0);

  // Locate the latest WorkRun for this agent if runId wasn't explicitly supplied.
  const latestRun = runIdParam
    ? await prisma.workRun.findFirst({
        where: { id: runIdParam, userId: user.id, session: { agentId: id } },
        select: { id: true, status: true },
      })
    : await prisma.workRun.findFirst({
        where: { userId: user.id, session: { agentId: id } },
        orderBy: { createdAt: "desc" },
        select: { id: true, status: true },
      });

  const events: SandboxPaneStreamEvent[] = [];
  let seq = afterSeq;

  if (latestRun) {
    const [workEvents, shellPage] = await Promise.all([
      prisma.workEvent.findMany({
        where: { userId: user.id, runId: latestRun.id, seq: { gt: afterSeq } },
        orderBy: { seq: "asc" },
        take: 100,
        select: { id: true, seq: true, kind: true, payload: true, createdAt: true },
      }),
      readShellOutput({ userId: user.id, agentId: id, runId: latestRun.id, afterSeq, limit: 100 }).catch(() => ({
        rows: [],
        next: afterSeq,
        running: false,
        more: false,
      })),
    ]);

    for (const ev of workEvents) {
      seq = Math.max(seq, ev.seq);
      const payload = (ev.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload)
        ? ev.payload
        : {}) as Record<string, unknown>;
      const summary =
        typeof payload.summary === "string"
          ? payload.summary
          : typeof payload.title === "string"
            ? payload.title
            : typeof payload.tool === "string"
              ? `Ran ${payload.tool}`
              : ev.kind.replace(/_/g, " ");
      events.push({
        type: "step",
        seq: ev.seq,
        ts: ev.createdAt.toISOString(),
        runId: latestRun.id,
        stepId: ev.id,
        kind: ev.kind,
        summary: summary.slice(0, 200),
        status:
          ev.kind.includes("fail") || ev.kind.includes("error")
            ? "failed"
            : ev.kind.includes("approval")
              ? "waiting_approval"
              : ev.kind.includes("start")
                ? "running"
                : "succeeded",
      });
    }

    for (const row of shellPage.rows) {
      seq = Math.max(seq, row.seq);
      events.push({
        type: "shell_chunk",
        seq: row.seq,
        ts: row.createdAt,
        runId: latestRun.id,
        callId: row.callId,
        stream: row.stream,
        text: row.text,
      });
    }
  }

  // Pull modified file deltas from active SandboxRuntime if available.
  const computerRow = await prisma.agentComputer.findFirst({
    where: { userId: user.id, agentId: id },
    select: { status: true, driver: true, isolationMode: true, createdAt: true, ttlExpiresAt: true },
  });
  let files: SandboxFileDelta[] = [];
  const runtimeInstance = resolveSandboxRuntime();
  if (runtimeInstance && computerRow && computerRow.status === "awake") {
    const handle = buildSandboxHandleForAgent({
      userId: user.id,
      agentId: id,
      driver: (computerRow.driver || resolveSandboxDriverKind() || "docker") as SandboxDriverKind,
      isolationMode: (computerRow.isolationMode || "persistent_workspace") as SandboxIsolationMode,
      createdAt: computerRow.createdAt,
      ttlExpiresAt: computerRow.ttlExpiresAt,
    });
    files = await runtimeInstance.diffFiles(handle).catch(() => []);
    for (const delta of files) {
      seq += 1;
      events.push({
        type: "file_delta",
        seq,
        ts: delta.updatedAt,
        delta,
      });
    }
  }

  const wantsSse = (req.headers.get("accept") ?? "").includes("text/event-stream");
  if (wantsSse) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const item of events) {
          controller.enqueue(encoder.encode(`id: ${item.seq}\nevent: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`));
        }
        controller.enqueue(encoder.encode(`event: sync\ndata: ${JSON.stringify({ nextSeq: seq, runId: latestRun?.id ?? null })}\n\n`));
        controller.close();
      },
    });
    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-store",
        Connection: "keep-alive",
      },
    });
  }

  return NextResponse.json(
    {
      runId: latestRun?.id ?? null,
      runStatus: latestRun?.status ?? null,
      nextSeq: seq,
      events,
      modifiedFiles: files,
    },
    { headers: NO_STORE_HEADERS },
  );
}
