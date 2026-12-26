"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import {
  ArrowUpRight,
  Check,
  Pause,
  Play,
  Square,
  X,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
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
import { cn } from "@/lib/utils";
import { AgentFace } from "./agent-face";
import { localStateSentence } from "./agent-bits";
import { AGENTS_CHANGED_EVENT, announceAgentsChanged } from "./agents-transport";

interface HydratedSessionMeta {
  run: ClientWorkRun | null;
  approvals: ClientWorkApproval[];
}

function missionStatusWord(status: string): { label: string; dotClass: string; inkClass?: string } {
  switch (status) {
    case "waiting_approval":
      return { label: "Needs approval", dotClass: "bg-status-needs-you-ink", inkClass: "text-status-needs-you-ink" };
    case "waiting_input":
      return { label: "Needs you", dotClass: "bg-status-needs-you-ink", inkClass: "text-status-needs-you-ink" };
    case "paused":
      return { label: "Paused", dotClass: "bg-muted-foreground/40" };
    case "queued":
    case "preparing":
      return { label: "Starting", dotClass: "bg-foreground/60" };
    case "running":
      return { label: "Running", dotClass: "bg-foreground" };
    case "failed":
    case "timed_out":
    case "budget_exceeded":
    case "host_offline":
      return { label: "Blocked", dotClass: "bg-destructive-ink", inkClass: "text-destructive-ink" };
    default:
      return { label: "Active", dotClass: "bg-muted-foreground/50" };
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
 * Calm hairline Active Runs list on Orbit Home.
 * Only renders when something is actually running or needs approval — zero empty boxes.
 */
export function OrbitActiveMissions({
  agents,
  onChanged,
  onOpenDesktop: _onOpenDesktop,
  onStatsChange,
}: {
  agents: readonly ClientAgent[];
  onChanged: () => void;
  onOpenDesktop?: (agent: ClientAgent) => void;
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
      toast.error("Run isn’t ready yet. Try again in a moment.");
      return;
    }
    const res = await controlWorkRun(runId, action);
    setBusyKey(null);
    if (res.kind === "ok") {
      toast.success(action === "pause" ? "Paused." : action === "resume" ? "Resumed." : "Stopped.");
      window.dispatchEvent(new CustomEvent(WORK_SYNC_EVENT));
      announceAgentsChanged();
      onChanged();
      void load();
    } else {
      toast.error(res.kind === "blocked" ? res.explanation : res.message ?? "Couldn’t update this run.");
    }
  };

  const handleApproval = async (approval: ClientWorkApproval, decision: "allowed" | "denied") => {
    const key = `approval:${approval.id}:${decision}`;
    setBusyKey(key);
    const res = await decideWorkApproval(approval.id, approval.actionDigest, decision);
    setBusyKey(null);
    if (res.kind === "ok") {
      toast.success(decision === "allowed" ? "Approved." : "Denied.");
      window.dispatchEvent(new CustomEvent(WORK_SYNC_EVENT));
      announceAgentsChanged();
      onChanged();
      void load();
    } else {
      toast.error(res.kind === "blocked" ? res.explanation : res.message ?? "Couldn’t save your decision.");
    }
  };

  return (
    <section aria-labelledby="orbit-active-missions" className="orbit-active-missions">
      <div className="orbit-section-heading">
        <h2 id="orbit-active-missions" className="flex items-center gap-2">
          <span>Active runs</span>
          <span className="font-mono text-caption font-normal tabular-nums text-muted-foreground">
            {totalCount}
          </span>
        </h2>
      </div>

      <ul className="overflow-hidden rounded-2xl border border-hairline bg-surface-1">
        {sortedSessions.slice(0, 6).map((session) => {
          const agent = session.agentId ? agentById.get(session.agentId) ?? null : null;
          const meta = hydrated[session.id];
          const pendingApproval = meta?.approvals.find((a) => a.decision === "pending") ?? null;
          const isRunning = session.status === "running" || session.status === "preparing" || session.status === "queued";
          const isPaused = session.status === "paused";
          const href = stageHrefFor(session, agent);

          return (
            <li key={session.id} className="border-b border-hairline last:border-b-0">
              <LiveMissionRow
                session={session}
                agent={agent}
                pendingApproval={pendingApproval}
                href={href}
                isRunning={isRunning}
                isPaused={isPaused}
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

        {rosterAttentionFallback.map((agent) => {
          const href = agent.task?.conversationId
            ? `/chat/${encodeURIComponent(agent.task.conversationId)}?agent=machine`
            : agent.conversationId
              ? `/chat/${encodeURIComponent(agent.conversationId)}?agent=machine`
              : `/agents/${encodeURIComponent(agent.id)}`;
          return (
            <li key={`fallback-${agent.id}`} className="border-b border-hairline last:border-b-0">
              <div className="orbit-row flex items-center gap-3 px-4 py-3">
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    agent.state === "blocked" ? "bg-destructive-ink" : "bg-status-needs-you-ink",
                  )}
                />
                <AgentFace avatar={agent.avatar} state={agent.state} size={22} still />
                <div className="min-w-0 flex-1">
                  <Link href={href} className="block truncate text-ui font-medium text-foreground hover:underline underline-offset-4">
                    {agent.task?.title?.trim() || agent.name}
                  </Link>
                  <p className="truncate text-caption text-muted-foreground">
                    {localStateSentence(agent, agent.state)}
                  </p>
                </div>
                <Button asChild size="sm" variant="ghost" className="h-7 gap-1 rounded-full px-2.5 text-caption text-foreground">
                  <Link href={href}>
                    <span>Open</span>
                    <ArrowUpRight className="orbit-row__go size-3.5" aria-hidden="true" />
                  </Link>
                </Button>
              </div>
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
  busyKey: string | null;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onApprove: (approval: ClientWorkApproval) => void;
  onDeny: (approval: ClientWorkApproval) => void;
}) {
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

  const statusMeta = missionStatusWord(session.status);
  const stepLine =
    pendingApproval?.summary ||
    session.currentStep ||
    statusSentence(session.status, agent?.name ?? null);

  return (
    <div className="orbit-row relative flex flex-wrap items-center gap-3 px-4 py-3">
      <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", statusMeta.dotClass)} />

      {agent ? (
        <span className="shrink-0">
          <AgentFace avatar={agent.avatar} state={agent.status === "paused" ? "sleeping" : agent.state} size={22} still />
        </span>
      ) : null}

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <Link
            href={href}
            className="min-w-0 truncate text-ui font-medium text-foreground hover:underline underline-offset-4"
          >
            {session.title.trim() || session.goal}
          </Link>
          <span className={cn("shrink-0 text-caption", statusMeta.inkClass ?? "text-muted-foreground")}>
            {statusMeta.label}
          </span>
        </div>
        <p className="mt-0.5 truncate text-caption text-muted-foreground">{stepLine}</p>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {canInlineApprove && pendingApproval ? (
          <>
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
              variant="ghost"
              className="h-7 gap-1 rounded-full px-2.5 text-caption text-muted-foreground hover:text-foreground"
              disabled={busyKey !== null}
              loading={busyKey === `approval:${pendingApproval.id}:denied`}
              onClick={() => onDeny(pendingApproval)}
            >
              <X className="size-3.5" aria-hidden="true" />
              Deny
            </Button>
          </>
        ) : (
          <>
            {isRunning ? (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Pause run"
                className="text-muted-foreground hover:text-foreground"
                disabled={busyKey !== null}
                loading={busyKey === `${session.id}:pause`}
                onClick={onPause}
              >
                <Pause className="size-3.5" aria-hidden="true" />
              </Button>
            ) : isPaused ? (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Resume run"
                className="text-muted-foreground hover:text-foreground"
                disabled={busyKey !== null}
                loading={busyKey === `${session.id}:resume`}
                onClick={onResume}
              >
                <Play className="size-3.5" aria-hidden="true" />
              </Button>
            ) : null}
            {!isTerminalStatus(session.status) ? (
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Stop run"
                className="text-muted-foreground hover:text-destructive-ink"
                disabled={busyKey !== null}
                loading={busyKey === `${session.id}:cancel`}
                onClick={onStop}
              >
                <Square className="size-3" aria-hidden="true" />
              </Button>
            ) : null}
          </>
        )}

        <Button asChild size="sm" variant="ghost" className="h-7 gap-1 rounded-full px-2.5 text-caption text-foreground">
          <Link href={href}>
            <span>Open</span>
            <ArrowUpRight className="orbit-row__go size-3.5" aria-hidden="true" />
          </Link>
        </Button>
      </div>

      {isRunning ? <span aria-hidden="true" className="orbit-card__work" /> : null}
    </div>
  );
}
