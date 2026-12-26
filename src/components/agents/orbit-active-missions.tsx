"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  ArrowUpRight,
  Check,
  JunoOrbit,
  Pause,
  Play,
  Square,
  X,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { AgentStatusBadge, type AgentRunStatus } from "@/components/ui/agent-status-badge";
import { isTerminalStatus } from "@/lib/work/domain";
import type { ClientWorkApproval, ClientWorkRun } from "@/lib/work/serializers";
import type { ClientAgent } from "@/lib/agents/types";
import {
  WORK_LIVE_POLL_MS,
  WORK_SYNC_EVENT,
  controlWorkRun,
  decideWorkApproval,
  fetchWorkSessions,
  type WorkInboxSession,
} from "@/components/work/work-transport";
import { actionVerb } from "@/components/work/approvals/action-verbs";
import { statusSentence } from "@/components/work/work-vocabulary";
import { TIMING } from "@/lib/interaction";
import { staggerDelay } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { AgentFace } from "./agent-face";
import { formatAgo, localStateSentence } from "./agent-bits";
import { AGENTS_CHANGED_EVENT, announceAgentsChanged } from "./agents-transport";

interface HydratedSessionMeta {
  run: ClientWorkRun | null;
  approvals: ClientWorkApproval[];
}

function statusToBadge(status: string): AgentRunStatus {
  switch (status) {
    case "waiting_approval":
      return "waiting_approval";
    case "waiting_input":
      return "waiting_for_input";
    case "paused":
      return "paused";
    case "queued":
    case "preparing":
      return "starting";
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
    case "timed_out":
    case "budget_exceeded":
    case "host_offline":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "idle";
  }
}

function stageHrefFor(session: Pick<WorkInboxSession, "id" | "conversationId">, agent?: ClientAgent | null): string {
  if (session.conversationId) {
    return `/chat/${encodeURIComponent(session.conversationId)}?agent=machine`;
  }
  if (agent?.conversationId) {
    return `/chat/${encodeURIComponent(agent.conversationId)}?agent=machine`;
  }
  return `/work/${encodeURIComponent(session.id)}`;
}

async function fetchSessionDetailWithApprovals(sessionId: string): Promise<HydratedSessionMeta | null> {
  try {
    const res = await fetch(`/api/work/sessions/${encodeURIComponent(sessionId)}`);
    if (!res.ok) return null;
    const data = (await res.json()) as {
      run?: ClientWorkRun | null;
      approvals?: ClientWorkApproval[];
    };
    return {
      run: data.run ?? null,
      approvals: Array.isArray(data.approvals) ? data.approvals : [],
    };
  } catch {
    return null;
  }
}

/**
 * Active Missions / Live Runs Strip on Orbit Home.
 *
 * Shows live autonomous runs & `Needs you` items right below the Universal
 * Mission Composer with live step narrative, one-click inline `Approve / Deny`
 * (for non-irreversible HITL approvals, armed on `TIMING.approvalArm`),
 * Pause / Resume / Stop controls, and direct jump into the Split-Canvas stage.
 */
export function OrbitActiveMissions({
  agents,
  onChanged,
  onStatsChange,
}: {
  agents: readonly ClientAgent[];
  onChanged: () => void;
  onStatsChange?: (stats: { running: number; needsYou: number }) => void;
}) {
  const [sessions, setSessions] = React.useState<WorkInboxSession[]>([]);
  const [hydrated, setHydrated] = React.useState<Record<string, HydratedSessionMeta>>({});
  const [busyKey, setBusyKey] = React.useState<string | null>(null);

  const agentById = React.useMemo(() => {
    const map = new Map<string, ClientAgent>();
    for (const a of agents) map.set(a.id, a);
    return map;
  }, [agents]);

  const load = React.useCallback(async () => {
    const res = await fetchWorkSessions({ limit: 16 });
    if (res.kind !== "ok") return;
    const live = res.value.filter(
      (s) => s.status !== "draft" && (!isTerminalStatus(s.status) || s.needsAttention),
    );
    setSessions(live);

    const running = live.filter((s) => s.status === "running" || s.status === "preparing" || s.status === "queued").length;
    const needsYou = live.filter((s) => s.needsAttention || s.status === "waiting_approval" || s.status === "waiting_input").length;
    onStatsChange?.({ running, needsYou });

    // Hydrate pending approvals + run ids for items that need attention or live controls.
    const toHydrate = live.slice(0, 6);
    if (toHydrate.length === 0) return;
    const entries = await Promise.all(
      toHydrate.map(async (s) => [s.id, await fetchSessionDetailWithApprovals(s.id)] as const),
    );
    setHydrated((prev) => {
      const next = { ...prev };
      for (const [id, meta] of entries) {
        if (meta) next[id] = meta;
      }
      return next;
    });
  }, [onStatsChange]);

  React.useEffect(() => {
    void load();
    let timer: ReturnType<typeof setInterval> | null = null;
    const start = () => {
      if (timer === null) {
        timer = setInterval(() => {
          if (document.visibilityState === "visible") void load();
        }, WORK_LIVE_POLL_MS);
      }
    };
    const onSync = () => void load();
    start();
    window.addEventListener(WORK_SYNC_EVENT, onSync);
    window.addEventListener(AGENTS_CHANGED_EVENT, onSync);
    document.addEventListener("visibilitychange", onSync);
    return () => {
      if (timer !== null) clearInterval(timer);
      window.removeEventListener(WORK_SYNC_EVENT, onSync);
      window.removeEventListener(AGENTS_CHANGED_EVENT, onSync);
      document.removeEventListener("visibilitychange", onSync);
    };
  }, [load]);

  // Fallback items from the agent roster (covers first SSR paint before client fetch lands).
  const rosterAttentionFallback = React.useMemo(() => {
    const knownSessionIds = new Set(sessions.map((s) => s.id));
    return agents.filter(
      (a) =>
        (a.needsYou > 0 || a.state === "waiting" || a.state === "blocked") &&
        (!a.task?.sessionId || !knownSessionIds.has(a.task.sessionId)),
    );
  }, [agents, sessions]);

  const totalCount = sessions.length + rosterAttentionFallback.length;
  if (totalCount === 0) return null;

  const sortedSessions = [...sessions].sort((a, b) => {
    const aNeeds = a.needsAttention || a.status === "waiting_approval" || a.status === "waiting_input" ? 0 : 1;
    const bNeeds = b.needsAttention || b.status === "waiting_approval" || b.status === "waiting_input" ? 0 : 1;
    if (aNeeds !== bNeeds) return aNeeds - bNeeds;
    return Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt);
  });

  const handleControl = async (session: WorkInboxSession, action: "pause" | "resume" | "cancel") => {
    const key = `${session.id}:${action}`;
    setBusyKey(key);
    let runId = hydrated[session.id]?.run?.id ?? null;
    if (!runId) {
      const fresh = await fetchSessionDetailWithApprovals(session.id);
      runId = fresh?.run?.id ?? null;
    }
    if (!runId) {
      setBusyKey(null);
      toast.error("Mission hasn’t reported its run yet. Try again in a moment.");
      return;
    }
    const res = await controlWorkRun(runId, action);
    setBusyKey(null);
    if (res.kind === "ok") {
      toast.success(action === "pause" ? "Mission paused." : action === "resume" ? "Mission resumed." : "Mission stopped.");
      window.dispatchEvent(new CustomEvent(WORK_SYNC_EVENT));
      announceAgentsChanged();
      onChanged();
      void load();
    } else {
      toast.error(res.kind === "blocked" ? res.explanation : res.message ?? "Couldn’t update this mission.");
    }
  };

  const handleApproval = async (approval: ClientWorkApproval, decision: "allowed" | "denied") => {
    const key = `approval:${approval.id}:${decision}`;
    setBusyKey(key);
    const res = await decideWorkApproval(approval.id, approval.actionDigest, decision);
    setBusyKey(null);
    if (res.kind === "ok") {
      toast.success(decision === "allowed" ? "Approved — mission continuing." : "Declined.");
      window.dispatchEvent(new CustomEvent(WORK_SYNC_EVENT));
      announceAgentsChanged();
      onChanged();
      void load();
    } else {
      toast.error(res.kind === "blocked" ? res.explanation : res.message ?? "Couldn’t record your decision.");
    }
  };

  const needsYouCount =
    sortedSessions.filter((s) => s.needsAttention || s.status === "waiting_approval" || s.status === "waiting_input").length +
    rosterAttentionFallback.length;

  return (
    <section aria-labelledby="orbit-active-missions" className="orbit-active-missions">
      <div className="orbit-section-heading">
        <h2 id="orbit-active-missions" className="flex items-center gap-2">
          <span>Active missions</span>
          <span className="font-mono text-caption font-normal tabular-nums text-muted-foreground">
            {totalCount}
          </span>
          {needsYouCount > 0 ? (
            <span className="inline-flex h-5 items-center rounded-full bg-signal-wash px-2 font-mono text-micro font-medium tabular-nums text-status-needs-you-ink">
              {needsYouCount} needs you
            </span>
          ) : null}
        </h2>
      </div>

      <ul className="grid grid-cols-1 gap-2.5 @[42rem]/orbit:grid-cols-2">
        {sortedSessions.slice(0, 6).map((session, index) => {
          const agent = session.agentId ? agentById.get(session.agentId) ?? null : null;
          const meta = hydrated[session.id];
          const pendingApproval = meta?.approvals.find((a) => a.decision === "pending") ?? null;
          const isRunning = session.status === "running" || session.status === "preparing" || session.status === "queued";
          const isPaused = session.status === "paused";
          const needsAttention = session.needsAttention || session.status === "waiting_approval" || session.status === "waiting_input";
          const href = stageHrefFor(session, agent);

          return (
            <li
              key={session.id}
              style={staggerDelay(index, "tight")}
              className="motion-safe:animate-rise-in [animation-fill-mode:backwards]"
            >
              <LiveMissionRow
                session={session}
                agent={agent}
                pendingApproval={pendingApproval}
                href={href}
                isRunning={isRunning}
                isPaused={isPaused}
                needsAttention={needsAttention}
                busyKey={busyKey}
                onPause={() => void handleControl(session, "pause")}
                onResume={() => void handleControl(session, "resume")}
                onStop={() => void handleControl(session, "cancel")}
                onApprove={(a) => void handleApproval(a, "allowed")}
                onDeny={(a) => void handleApproval(a, "denied")}
              />
            </li>
          );
        })}

        {rosterAttentionFallback.map((agent, index) => {
          const href = agent.task?.conversationId
            ? `/chat/${encodeURIComponent(agent.task.conversationId)}?agent=machine`
            : agent.conversationId
              ? `/chat/${encodeURIComponent(agent.conversationId)}?agent=machine`
              : `/agents/${encodeURIComponent(agent.id)}`;
          return (
            <li
              key={`fallback-${agent.id}`}
              style={staggerDelay(sortedSessions.length + index, "tight")}
              className="motion-safe:animate-rise-in [animation-fill-mode:backwards]"
            >
              <Link
                href={href}
                className="orbit-card flex items-center gap-3 rounded-card border border-[hsl(var(--status-needs-you-ink)/0.35)] bg-[hsl(var(--surface-2))] px-3.5 py-3"
              >
                <AgentFace avatar={agent.avatar} state={agent.state} size={28} still />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-ui font-medium text-foreground">
                      {agent.task?.title?.trim() || agent.name}
                    </span>
                    <AgentStatusBadge status={agent.state === "blocked" ? "failed" : "waiting_approval"} size="sm" />
                  </span>
                  <span className="mt-0.5 block truncate text-caption text-muted-foreground">
                    {localStateSentence(agent, agent.state)}
                  </span>
                </span>
                <ArrowUpRight className="orbit-row__go size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function LiveMissionRow({
  session,
  agent,
  pendingApproval,
  href,
  isRunning,
  isPaused,
  needsAttention,
  busyKey,
  onPause,
  onResume,
  onStop,
  onApprove,
  onDeny,
}: {
  session: WorkInboxSession;
  agent: ClientAgent | null;
  pendingApproval: ClientWorkApproval | null;
  href: string;
  isRunning: boolean;
  isPaused: boolean;
  needsAttention: boolean;
  busyKey: string | null;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onApprove: (approval: ClientWorkApproval) => void;
  onDeny: (approval: ClientWorkApproval) => void;
}) {
  // Arm inline Approve button after TIMING.approvalArm (prevents accidental instant taps).
  const [armed, setArmed] = React.useState(false);
  React.useEffect(() => {
    if (!pendingApproval) {
      setArmed(false);
      return;
    }
    setArmed(false);
    const t = window.setTimeout(() => setArmed(true), TIMING.approvalArm);
    return () => window.clearTimeout(t);
  }, [pendingApproval]);

  const verb = pendingApproval ? actionVerb(pendingApproval.action) : null;
  const canInlineApprove =
    pendingApproval !== null &&
    pendingApproval.risk !== "irreversible" &&
    Boolean(pendingApproval.actionDigest);

  const stepLine =
    pendingApproval?.summary ||
    session.currentStep ||
    statusSentence(session.status, agent?.name ?? null);

  return (
    <div
      className={cn(
        "orbit-card relative flex flex-col gap-2.5 overflow-hidden rounded-card border bg-[hsl(var(--surface-2))] px-3.5 py-3",
        needsAttention
          ? "border-[hsl(var(--status-needs-you-ink)/0.38)]"
          : "border-[hsl(var(--border-hairline))]",
      )}
    >
      <div className="flex items-start gap-2.5">
        {agent ? (
          <span className="mt-0.5 shrink-0">
            <AgentFace avatar={agent.avatar} state={agent.status === "paused" ? "sleeping" : agent.state} size={28} still />
          </span>
        ) : (
          <span className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-control border border-[hsl(var(--border-hairline))] bg-background text-foreground">
            <JunoOrbit className="size-4" aria-hidden="true" />
          </span>
        )}

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <Link
              href={href}
              className="min-w-0 truncate text-ui font-medium text-foreground hover:underline underline-offset-4"
            >
              {session.title.trim() || session.goal}
            </Link>
            <AgentStatusBadge status={statusToBadge(session.status)} size="sm" />
          </div>
          <p className="mt-0.5 line-clamp-1 text-caption text-muted-foreground">
            {agent ? <span className="font-medium text-foreground">{agent.name} · </span> : null}
            {stepLine}
            <span className="whitespace-nowrap font-mono text-micro text-muted-foreground">
              {` · ${formatAgo(session.lastActivityAt)}`}
            </span>
          </p>
        </div>
      </div>

      {/* Inline HITL Approve/Deny or Run Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        {canInlineApprove && pendingApproval ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              className="h-7 gap-1 rounded-full px-3 text-caption"
              disabled={!armed || busyKey !== null}
              loading={busyKey === `approval:${pendingApproval.id}:allowed`}
              onClick={() => onApprove(pendingApproval)}
            >
              <Check className="size-3.5" aria-hidden="true" />
              {verb?.verb ?? "Approve"}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 gap-1 rounded-full px-3 text-caption"
              disabled={busyKey !== null}
              loading={busyKey === `approval:${pendingApproval.id}:denied`}
              onClick={() => onDeny(pendingApproval)}
            >
              <X className="size-3.5" aria-hidden="true" />
              Deny
            </Button>
          </div>
        ) : (
          <div className="flex items-center gap-1">
            {isRunning ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 gap-1 px-2 text-caption text-muted-foreground hover:text-foreground"
                disabled={busyKey !== null}
                loading={busyKey === `${session.id}:pause`}
                onClick={onPause}
              >
                <Pause className="size-3.5" aria-hidden="true" />
                Pause
              </Button>
            ) : isPaused ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 gap-1 px-2 text-caption text-muted-foreground hover:text-foreground"
                disabled={busyKey !== null}
                loading={busyKey === `${session.id}:resume`}
                onClick={onResume}
              >
                <Play className="size-3.5" aria-hidden="true" />
                Resume
              </Button>
            ) : null}
            {!isTerminalStatus(session.status) ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-7 gap-1 px-2 text-caption text-muted-foreground hover:text-destructive-ink"
                disabled={busyKey !== null}
                loading={busyKey === `${session.id}:cancel`}
                onClick={onStop}
              >
                <Square className="size-3" aria-hidden="true" />
                Stop
              </Button>
            ) : null}
          </div>
        )}

        <Button asChild size="sm" variant="ghost" className="ml-auto h-7 gap-1 rounded-full px-2.5 text-caption text-foreground">
          <Link href={href}>
            <span>{pendingApproval?.risk === "irreversible" ? "Review approval" : "Open stage"}</span>
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </Link>
        </Button>
      </div>

      {isRunning ? <span aria-hidden="true" className="orbit-card__work" /> : null}
    </div>
  );
}
