"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, JunoOrbit, Pause, Play, ShieldCheck, Square } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { AgentStatusBadge, type AgentRunStatus } from "@/components/ui/agent-status-badge";
import { cn } from "@/lib/utils";

export type OrbitInlineMissionStatus =
  | "queued"
  | "running"
  | "waiting_approval"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled";

export interface OrbitInlineMissionCardProps {
  sessionId: string;
  title: string;
  status: OrbitInlineMissionStatus;
  where?: string | null;
  orbitUrl: string;
  agentName?: string | null;
  activeStep?: string | null;
  sandboxPosture?: string | null;
  onPause?: () => void;
  onResume?: () => void;
  onStop?: () => void;
  className?: string;
}

const BADGE_STATUS: Record<OrbitInlineMissionStatus, AgentRunStatus> = {
  queued: "starting",
  running: "running",
  waiting_approval: "waiting_approval",
  paused: "paused",
  completed: "completed",
  failed: "failed",
  cancelled: "cancelled",
};

const STATUS_FALLBACK_STEP: Record<OrbitInlineMissionStatus, string> = {
  queued: "Queued for Orbit execution…",
  running: "Working autonomously…",
  waiting_approval: "Waiting for your approval to continue",
  paused: "Paused — resume anytime",
  completed: "Mission completed",
  failed: "Stopped with an error",
  cancelled: "Mission stopped",
};

/**
 * Shared Chat ↔ Orbit compact live mission card.
 *
 * Rendered directly inside Chat turns whenever the unified harness delegates
 * autonomous work to Orbit, and reusable on Orbit surfaces. Minimalist
 * `--surface-2` card with `border-hairline`, semantic `AgentStatusBadge`,
 * live step narrative, Pause/Resume/Stop controls, and one-click jump to Orbit.
 */
export function OrbitInlineMissionCard({
  sessionId,
  title,
  status,
  where,
  orbitUrl,
  agentName,
  activeStep,
  sandboxPosture,
  onPause,
  onResume,
  onStop,
  className,
}: OrbitInlineMissionCardProps) {
  const isRunning = status === "queued" || status === "running";
  const isPaused = status === "paused";
  const isLive = isRunning || isPaused || status === "waiting_approval";
  const narrative = activeStep?.trim() || STATUS_FALLBACK_STEP[status];
  const posture = sandboxPosture?.trim() || where?.trim() || null;

  return (
    <section
      data-orbit-inline-mission={sessionId}
      data-status={status}
      aria-label={`Orbit mission: ${title}`}
      className={cn(
        "orbit-inline-card relative overflow-hidden rounded-card border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] px-3.5 py-3 transition-colors duration-fast ease-out-soft",
        status === "waiting_approval" && "border-[hsl(var(--status-needs-you-ink)/0.35)]",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <span
          aria-hidden="true"
          className={cn(
            "mt-0.5 grid size-7 shrink-0 place-items-center rounded-control border border-[hsl(var(--border-hairline))] bg-background text-foreground",
            status === "waiting_approval" && "text-status-needs-you-ink",
            isRunning && "text-presence-ink",
          )}
        >
          <JunoOrbit className="size-4" />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <h4 className="min-w-0 truncate text-ui font-medium text-foreground">{title}</h4>
            <AgentStatusBadge status={BADGE_STATUS[status]} size="sm" />
          </div>

          <p className="mt-0.5 line-clamp-2 text-caption text-muted-foreground" aria-live="polite">
            {narrative}
          </p>

          {(agentName || posture) && (
            <div className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-micro text-muted-foreground">
              {agentName ? (
                <span className="font-medium text-foreground">{agentName}</span>
              ) : null}
              {posture ? (
                <span className="inline-flex items-center gap-1 font-mono text-micro text-muted-foreground">
                  <ShieldCheck className="size-3 shrink-0" aria-hidden="true" />
                  <span className="truncate">{posture}</span>
                </span>
              ) : null}
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {isRunning && onPause ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={`Pause ${title}`}
              onClick={onPause}
              className="text-muted-foreground hover:text-foreground"
            >
              <Pause className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
          {isPaused && onResume ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={`Resume ${title}`}
              onClick={onResume}
              className="text-muted-foreground hover:text-foreground"
            >
              <Play className="size-3.5" aria-hidden="true" />
            </Button>
          ) : null}
          {isLive && onStop ? (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              aria-label={`Stop ${title}`}
              onClick={onStop}
              className="text-muted-foreground hover:text-destructive-ink"
            >
              <Square className="size-3" aria-hidden="true" />
            </Button>
          ) : null}
          <Button asChild size="sm" variant="outline" className="h-7 gap-1 rounded-full px-2.5 text-caption">
            <Link href={orbitUrl}>
              <span>{status === "waiting_approval" ? "Review" : "Open in Orbit"}</span>
              <ArrowUpRight className="size-3.5" aria-hidden="true" />
            </Link>
          </Button>
        </div>
      </div>

      {isRunning ? <span aria-hidden="true" className="orbit-card__work" /> : null}
    </section>
  );
}
