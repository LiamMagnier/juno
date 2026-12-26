import { NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/code-remote";
import { findAgent } from "@/lib/agents/store";
import { rateLimit } from "@/lib/rate-limit";
import { computerProvider } from "@/lib/computer/provider";
import { BuiltinComputerProvider } from "@/lib/computer/builtin";
import { COMPUTER_ACCESS_COPY } from "@/lib/computer/access-copy";
import { computerAccessError, computerAccessFor } from "@/lib/computer/access";
import { ComputerAccessError, computerErrorBody } from "@/lib/computer/errors";
import { allowedHosts } from "@/lib/csrf";
import {
  AsleepComputerError,
  decodeHandle,
  getComputerStorePersistence,
  setCachedPoster,
} from "@/lib/computer/store";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;
const EXECS_PER_MINUTE = 60;

const interactiveExecSchema = z.union([
  z.object({
    command: z.string().trim().min(1).max(4000),
    cwd: z.string().trim().min(1).max(1024).optional(),
  }),
  z.object({
    action: z.literal("click"),
    x: z.number().finite().min(0).max(1280),
    y: z.number().finite().min(0).max(800),
    button: z.enum(["left", "right", "double"]).optional(),
  }),
  z.object({
    action: z.literal("open_url"),
    url: z.string().trim().min(1).max(2048),
  }),
]);

function isCrossOriginRequest(req: Request): boolean {
  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return true;
  }
  const origin = req.headers.get("origin");
  if (!origin) return false;
  let originHost = "";
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return true;
  }
  const host = req.headers.get("host") ?? new URL(req.url).host;
  const validHosts = allowedHosts(host, process.env.NEXT_PUBLIC_APP_URL, process.env.NODE_ENV !== "production");
  return !originHost || !validHosts.has(originHost);
}

/**
 * Interactive built-in sandbox desktop action endpoint (`POST /computer/exec`).
 *
 * Kept separate from `GET /computer/shell` so `/computer/shell` preserves its
 * read-only S5.1 contract (it can never reach a computer). Strictly limited to
 * the `builtin` provider: Docker/remote computers never expose an HTTP shell
 * endpoint and are controlled exclusively via the frozen-agent viewer relay.
 */
export async function POST(req: Request, { params }: Params) {
  if (isCrossOriginRequest(req)) {
    return NextResponse.json(
      { error: "forbidden", message: "Cross-origin request rejected." },
      { status: 403, headers: NO_STORE_HEADERS }
    );
  }

  const { user, error } = await requireUser();
  if (!user) return error;
  const { id } = await params;

  const provider = computerProvider();
  if (!provider) {
    const { status, body } = computerErrorBody(new ComputerAccessError("server_off", COMPUTER_ACCESS_COPY.serverOff));
    return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
  }

  if (provider.name !== "builtin" || !(provider instanceof BuiltinComputerProvider)) {
    return NextResponse.json(
      { error: "unsupported", message: "Direct sandbox actions are only available on the built-in desktop." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const limit = await rateLimit({ key: `agents:computer-exec:${user.id}:${id}`, limit: EXECS_PER_MINUTE, windowSec: 60 });
  if (!limit.success) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many shell actions. Try again in a minute." },
      { status: 429, headers: NO_STORE_HEADERS }
    );
  }

  const agent = await findAgent(user.id, id);
  if (!agent) {
    return NextResponse.json(
      { error: "not_found", message: "That agent no longer exists." },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }

  const parsed = interactiveExecSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_input", message: "Enter a command or valid desktop action." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  try {
    const access = await computerAccessFor(user.id);
    if (!access.ok) {
      const { status, body } = computerErrorBody(computerAccessError(access, agent.name));
      return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
    }

    const persistence = getComputerStorePersistence();
    const row = await persistence.findByAgent(user.id, id);
    if (!row || (row.status !== "awake" && row.status !== "resting")) {
      throw new AsleepComputerError();
    }

    const handle = decodeHandle(row.containerRef, id);
    const body = parsed.data;
    const now = new Date();

    if ("action" in body && body.action === "click") {
      await provider.click(handle, { x: body.x, y: body.y, button: body.button });
      const shot = await provider.screenshot(handle).catch(() => null);
      if (shot) setCachedPoster(id, shot);
      await persistence.updateByAgent(user.id, id, { lastActiveAt: now, lastViewedAt: now }).catch(() => undefined);
      return NextResponse.json({ ok: true, frameVersion: Date.now() }, { headers: NO_STORE_HEADERS });
    }

    if ("action" in body && body.action === "open_url") {
      const preview = await provider.openUrl(handle, body.url);
      const shot = await provider.screenshot(handle).catch(() => null);
      if (shot) setCachedPoster(id, shot);
      await persistence.updateByAgent(user.id, id, { lastActiveAt: now, lastViewedAt: now }).catch(() => undefined);
      return NextResponse.json(
        { ok: true, url: preview.url, title: preview.title, excerpt: preview.excerpt, frameVersion: Date.now() },
        { headers: NO_STORE_HEADERS }
      );
    }

    const result = await provider.exec(handle, body.command, { cwd: body.cwd, timeoutSeconds: 15 });
    const shot = await provider.screenshot(handle).catch(() => null);
    if (shot) setCachedPoster(id, shot);
    await persistence.updateByAgent(user.id, id, { lastActiveAt: now, lastViewedAt: now }).catch(() => undefined);
    return NextResponse.json({ ...result, frameVersion: Date.now() }, { headers: NO_STORE_HEADERS });
  } catch (err) {
    if (err instanceof AsleepComputerError) {
      return NextResponse.json(
        { error: "asleep", message: "The computer is asleep. Wake it first." },
        { status: 409, headers: NO_STORE_HEADERS }
      );
    }
    const { status, body } = computerErrorBody(err, { fallbackError: "shell_error", fallbackStatus: 400 });
    return NextResponse.json(body, { status, headers: NO_STORE_HEADERS });
  }
}
