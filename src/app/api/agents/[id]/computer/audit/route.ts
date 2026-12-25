import { NextResponse } from "next/server";
import { requireUser } from "@/lib/code-remote";
import { findAgent } from "@/lib/agents/store";
import { rateLimit } from "@/lib/rate-limit";
import { getCurrentDeviceSessionId } from "@/lib/session";
import {
  appendChainedAudit,
  exportAuditAsCsv,
  exportAuditAsJson,
  getSandboxAuditChainStore,
  verifyAuditChain,
} from "@/lib/sandbox/runtime";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

/**
 * GET /api/agents/[id]/computer/audit
 * Query params:
 *  - format: "json" (default) | "csv"
 *  - kind: optional event kind filter
 *  - from / to: optional ISO timestamps
 *  - limit: 1..2000 (default 500)
 *  - download: "1" -> attachment header + records `audit_exported`
 */
export async function GET(req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id } = await params;

  const limitRes = await rateLimit({ key: `agents:computer-audit:${user.id}:${id}`, limit: 60, windowSec: 60 });
  if (!limitRes.success) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many audit requests. Try again shortly." },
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
  const format = url.searchParams.get("format") === "csv" ? "csv" : "json";
  const download = url.searchParams.get("download") === "1";
  const kind = url.searchParams.get("kind")?.trim() || undefined;
  const rawLimit = Number.parseInt(url.searchParams.get("limit") ?? "500", 10);
  const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(2000, rawLimit)) : 500;
  const rawFrom = url.searchParams.get("from");
  const rawTo = url.searchParams.get("to");
  const from = rawFrom && Number.isFinite(Date.parse(rawFrom)) ? new Date(rawFrom) : undefined;
  const to = rawTo && Number.isFinite(Date.parse(rawTo)) ? new Date(rawTo) : undefined;

  const store = getSandboxAuditChainStore();
  const entries = await store.list({ userId: user.id, agentId: id, kind, from, to, limit });
  const verification = verifyAuditChain(entries);

  if (download) {
    const actor = (await getCurrentDeviceSessionId().catch(() => null)) ? ("app" as const) : ("web" as const);
    await appendChainedAudit(store, {
      userId: user.id,
      agentId: id,
      kind: "audit_exported",
      actor,
      detail: { format, count: entries.length },
    }).catch(() => undefined);
  }

  const safeSlug = id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
  const dateStamp = new Date().toISOString().slice(0, 10);

  if (format === "csv") {
    const csv = exportAuditAsCsv(entries);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="orbit-audit-${safeSlug}-${dateStamp}.csv"`,
        "X-Audit-Chain-Verified": verification.valid ? "true" : "false",
        "Cache-Control": "no-store",
      },
    });
  }

  if (download) {
    const jsonText = exportAuditAsJson(entries, { agentId: id });
    return new NextResponse(jsonText, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="orbit-audit-${safeSlug}-${dateStamp}.json"`,
        "X-Audit-Chain-Verified": verification.valid ? "true" : "false",
        "Cache-Control": "no-store",
      },
    });
  }

  return NextResponse.json(
    {
      agentId: id,
      chainVerification: verification,
      count: entries.length,
      entries,
    },
    {
      headers: {
        ...NO_STORE_HEADERS,
        "X-Audit-Chain-Verified": verification.valid ? "true" : "false",
      },
    },
  );
}
