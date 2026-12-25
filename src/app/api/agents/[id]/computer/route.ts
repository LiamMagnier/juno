import { after, NextResponse } from "next/server";
import { z } from "zod";
import { requireUser } from "@/lib/code-remote";
import { rateLimit } from "@/lib/rate-limit";
import { findAgent, recordAgentEvent } from "@/lib/agents/store";
import { getCurrentDeviceSessionId } from "@/lib/session";
import { computerAccessFor, computerAccessError, publicComputerAccess } from "@/lib/computer/access";
import { computerProvider } from "@/lib/computer/provider";
import { COMPUTER_ACCESS_COPY } from "@/lib/computer/access-copy";
import { ComputerAccessError, computerErrorBody } from "@/lib/computer/errors";
import { raisesComputerPolicy, readComputerPolicy, setComputerPolicy } from "@/lib/computer/policy";
import {
  assertComputerMayWake,
  disableComputer,
  enableComputer,
  ensureAwake,
  loadAgentComputerStatusPayload,
  resetComputer,
  sleepComputer,
} from "@/lib/computer/store";
import { prisma } from "@/lib/db";
import {
  appendChainedAudit,
  buildSandboxHandleForAgent,
  clearSandboxKillState,
  getSandboxAuditChainStore,
  normalizeEgressPolicy,
  resolveSandboxDriverKind,
  resolveSandboxRuntime,
  triggerSandboxKillSwitch,
  type SandboxDriverKind,
  type SandboxIsolationMode,
} from "@/lib/sandbox/runtime";

export const runtime = "nodejs";

type Params = { params: Promise<{ id: string }> };

const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

const computerActionSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.enum(["enable", "disable", "wake", "sleep", "reset", "pause", "resume", "destroy"]),
    removeWorkspace: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("kill_switch"),
    reason: z.string().trim().max(96).optional(),
    destroyEphemeral: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("egress_policy"),
    mode: z.enum(["none", "allowlist", "public_filtered"]).optional(),
    allowedDomains: z.array(z.string().trim().min(1).max(253)).max(128).optional(),
    allowedPorts: z.array(z.number().int().min(1).max(65535)).max(16).optional(),
    cutOff: z.boolean().optional(),
  }),
  z.object({ action: z.literal("policy"), policy: z.enum(["off", "ask", "allowed"]) }),
]);

/**
 * GET: `{ computer, access, policy }`. `computer` keeps its shape and stays
 * null when the server has no computers, so the apps are unaffected; `access`
 * is the account's verdict in one line (docs/design/agents-v2/COMPUTERS_2026-10.md
 * §4.3); `policy` is this agent's off | ask | allowed.
 */
export async function GET(_req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id } = await params;

  const agent = await findAgent(user.id, id);
  if (!agent) {
    return NextResponse.json(
      { error: "not_found", message: "That agent no longer exists." },
      { status: 404, headers: NO_STORE_HEADERS }
    );
  }

  const [computer, access, policy] = await Promise.all([
    loadAgentComputerStatusPayload(user.id, id),
    computerAccessFor(user.id),
    readComputerPolicy(user.id, id),
  ]);
  return NextResponse.json({ computer, access: publicComputerAccess(access), policy }, { headers: NO_STORE_HEADERS });
}

/**
 * POST `{ action }`: enable (gives it a computer; its runs may use it, so the
 * policy becomes `allowed`), disable (deletes the computer, its files and
 * sign-ins; the policy becomes `off`), wake, sleep, reset, and
 * `{ action: "policy", policy }`. Enable, wake and reset are gated on access,
 * the plan's caps and the weekly allowance; sleep, disable and lowering the
 * policy never are, because they reduce use. Every failure answers with a
 * sentence (`computerErrorBody`), never a raw error message.
 */
export async function POST(req: Request, { params }: Params) {
  const { user, error } = await requireUser();
  if (!user) return error;
  const { id } = await params;

  const limit = await rateLimit({
    key: `agents:computer:${user.id}`,
    limit: 20,
    windowSec: 3600,
  });
  if (!limit.success) {
    return NextResponse.json(
      { error: "rate_limited", message: "Too many computer actions. Try again in a little while." },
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

  const parsed = computerActionSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: "invalid_input", message: "That computer action could not be read." },
      { status: 400, headers: NO_STORE_HEADERS }
    );
  }

  const body = parsed.data;
  const actor = (await getCurrentDeviceSessionId().catch(() => null)) ? ("app" as const) : ("web" as const);
  const caller = { actor, agentName: agent.name };
  const answer = async (status = 200) =>
    NextResponse.json(
      {
        computer: await loadAgentComputerStatusPayload(user.id, id),
        policy: await readComputerPolicy(user.id, id),
      },
      { status, headers: NO_STORE_HEADERS }
    );

  try {
    const sandboxRuntime = resolveSandboxRuntime();
    const hasRuntime = Boolean(computerProvider() || sandboxRuntime);
    // Nothing can be done with no computers/sandbox on this server, gated or not.
    if (!hasRuntime && body.action !== "policy" && body.action !== "egress_policy" && body.action !== "kill_switch") {
      throw new ComputerAccessError("server_off", COMPUTER_ACCESS_COPY.serverOff);
    }
    const loadHandle = async () => {
      const row = await prisma.agentComputer.findFirst({
        where: { userId: user.id, agentId: id },
        select: { driver: true, isolationMode: true, createdAt: true, ttlExpiresAt: true },
      });
      const driver = (row?.driver || resolveSandboxDriverKind() || "docker") as SandboxDriverKind;
      return buildSandboxHandleForAgent({
        userId: user.id,
        agentId: id,
        driver,
        isolationMode: (row?.isolationMode || "persistent_workspace") as SandboxIsolationMode,
        createdAt: row?.createdAt,
        ttlExpiresAt: row?.ttlExpiresAt,
      });
    };
    switch (body.action) {
      case "enable": {
        await enableComputer(user.id, id, caller);
        // Today's meaning of "enable": the runs use it.
        await setComputerPolicy(user.id, id, "allowed", actor);
        await recordAgentEvent({
          userId: user.id,
          agentId: id,
          kind: "computer_enabled",
          title: "Enabled computer",
        });
        return answer();
      }
      case "disable": {
        await disableComputer(user.id, id, caller);
        await setComputerPolicy(user.id, id, "off", actor);
        await recordAgentEvent({
          userId: user.id,
          agentId: id,
          kind: "computer_disabled",
          title: "Deleted computer",
        });
        return answer();
      }
      case "wake": {
        clearSandboxKillState(user.id, id);
        await prisma.agentComputer.updateMany({
          where: { userId: user.id, agentId: id },
          data: { killedAt: null, egressCutOff: false },
        }).catch(() => undefined);
        await enableComputer(user.id, id, caller);
        // Refused now, in words, rather than "waking up" and nothing.
        await assertComputerMayWake(user.id, id, caller);
        after(async () => {
          await ensureAwake(user.id, id, { autoEnable: true, by: "person", ...caller }).catch(() => {});
        });
        const computer = await loadAgentComputerStatusPayload(user.id, id);
        return NextResponse.json(
          {
            computer: computer ? { ...computer, status: "starting" } : null,
            policy: await readComputerPolicy(user.id, id),
          },
          { status: 202, headers: NO_STORE_HEADERS }
        );
      }
      case "sleep": {
        await sleepComputer(user.id, id, { reason: "person", actor });
        return answer();
      }
      case "pause": {
        const handle = await loadHandle();
        if (sandboxRuntime) await sandboxRuntime.pause(handle).catch(() => undefined);
        await prisma.agentComputer.updateMany({
          where: { userId: user.id, agentId: id },
          data: { status: "resting" },
        });
        await appendChainedAudit(getSandboxAuditChainStore(), {
          userId: user.id,
          agentId: id,
          kind: "sandbox_paused",
          actor,
          detail: { driver: handle.driver },
        }).catch(() => undefined);
        return answer();
      }
      case "resume": {
        clearSandboxKillState(user.id, id);
        const handle = await loadHandle();
        if (sandboxRuntime) await sandboxRuntime.resume(handle).catch(() => undefined);
        await prisma.agentComputer.updateMany({
          where: { userId: user.id, agentId: id },
          data: { status: "awake", killedAt: null, lastActiveAt: new Date() },
        });
        await appendChainedAudit(getSandboxAuditChainStore(), {
          userId: user.id,
          agentId: id,
          kind: "sandbox_resumed",
          actor,
          detail: { driver: handle.driver },
        }).catch(() => undefined);
        return answer();
      }
      case "destroy": {
        const handle = await loadHandle();
        if (sandboxRuntime) {
          await sandboxRuntime.destroy(handle, { removeWorkspace: body.removeWorkspace ?? true }).catch(() => undefined);
        }
        await disableComputer(user.id, id, caller).catch(() => undefined);
        await appendChainedAudit(getSandboxAuditChainStore(), {
          userId: user.id,
          agentId: id,
          kind: "sandbox_destroyed",
          actor,
          detail: { driver: handle.driver },
        }).catch(() => undefined);
        return answer();
      }
      case "kill_switch": {
        const handle = await loadHandle();
        const killed = await triggerSandboxKillSwitch({
          userId: user.id,
          agentId: id,
          handle,
          runtime: sandboxRuntime,
          actor,
          reason: body.reason,
          destroyEphemeral: body.destroyEphemeral,
        });
        await recordAgentEvent({
          userId: user.id,
          agentId: id,
          kind: "computer_disabled",
          title: "Triggered sandbox kill-switch",
        }).catch(() => undefined);
        return NextResponse.json(
          {
            computer: await loadAgentComputerStatusPayload(user.id, id),
            policy: await readComputerPolicy(user.id, id),
            killSwitch: killed,
          },
          { status: 200, headers: NO_STORE_HEADERS }
        );
      }
      case "egress_policy": {
        const existing = await prisma.agentComputer.findFirst({
          where: { userId: user.id, agentId: id },
          select: { egressPolicy: true, egressCutOff: true },
        });
        const prevPolicy =
          existing?.egressPolicy && typeof existing.egressPolicy === "object" && !Array.isArray(existing.egressPolicy)
            ? (existing.egressPolicy as Record<string, unknown>)
            : {};
        const nextPolicy = normalizeEgressPolicy({
          mode: body.mode ?? (prevPolicy.mode as "none" | "allowlist" | "public_filtered" | undefined),
          allowedDomains: body.allowedDomains ?? (prevPolicy.allowedDomains as string[] | undefined),
          allowedPorts: body.allowedPorts ?? (prevPolicy.allowedPorts as number[] | undefined),
          cutOff: body.cutOff ?? existing?.egressCutOff ?? false,
        });
        const handle = await loadHandle();
        if (sandboxRuntime) {
          await sandboxRuntime.setEgressPolicy(handle, nextPolicy).catch(() => undefined);
        }
        await prisma.agentComputer.updateMany({
          where: { userId: user.id, agentId: id },
          data: {
            egressPolicy: nextPolicy as object,
            egressCutOff: nextPolicy.cutOff,
          },
        });
        await appendChainedAudit(getSandboxAuditChainStore(), {
          userId: user.id,
          agentId: id,
          kind: nextPolicy.cutOff ? "egress_cut_off" : "egress_policy_updated",
          actor,
          detail: {
            egressMode: nextPolicy.mode,
            cutOff: nextPolicy.cutOff,
            allowedDomainsCount: nextPolicy.allowedDomains.length,
          },
        }).catch(() => undefined);
        return NextResponse.json(
          {
            computer: await loadAgentComputerStatusPayload(user.id, id),
            policy: await readComputerPolicy(user.id, id),
            egressPolicy: nextPolicy,
          },
          { status: 200, headers: NO_STORE_HEADERS }
        );
      }
      case "reset": {
        clearSandboxKillState(user.id, id);
        await resetComputer(user.id, id, new Date(), caller);
        await recordAgentEvent({
          userId: user.id,
          agentId: id,
          kind: "computer_reset",
          title: "Reset computer",
        });
        return answer();
      }
      case "policy": {
        const current = await readComputerPolicy(user.id, id);
        // Lowering is never refused. Raising asks the account's access first:
        // a policy the account cannot use would read as a promise.
        if (raisesComputerPolicy(current, body.policy)) {
          const access = await computerAccessFor(user.id, { checkAvailable: false });
          if (!access.ok) throw computerAccessError(access, agent.name);
        }
        await setComputerPolicy(user.id, id, body.policy, actor);
        return answer();
      }
    }
  } catch (err) {
    const { status, body: refusal } = computerErrorBody(err);
    return NextResponse.json(refusal, { status, headers: NO_STORE_HEADERS });
  }
}
