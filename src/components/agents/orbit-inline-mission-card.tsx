"use client";

import * as React from "react";
import Link from "next/link";
import { ArrowUpRight, Pause, Play, Square } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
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

const STATUS_META: Record<OrbitInlineMissionStatus, { label: string; dot: string; ink?: string }> = {
  queued: { label: "Starting", dot: "bg-foreground/50" },
  running: { label: "Running", dot: "bg-foreground" },
  waiting_approval: { label: "Needs approval", dot: "bg-status-needs-you-ink", ink: "text-status-needs-you-ink" },
  paused: { label: "Paused", dot: "bg-muted-foreground/45" },
  completed: { label: "Completed", dot: "bg-success" },
  failed: { label: "Failed", dot: "bg-destructive-ink", ink: "text-destructive-ink" },
  cancelled: { label: "Stopped", dot: "bg-muted-foreground/45" },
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
 * Calm monochrome inline mission card embedded in Chat turns when work is
 * delegated to Orbit.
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
  const meta = STATUS_META[status];

  return (
    <section
      data-orbit-inline-mission={sessionId}
      data-status={status}
      aria-label={`Orbit mission: ${title}`}
      className={cn(
        "orbit-inline-card relative overflow-hidden rounded-2xl border border-hairline bg-surface-1 px-4 py-3 shadow-elev-1 transition-colors duration-fast ease-out-soft",
        status === "waiting_approval" && "border-[hsl(var(--status-needs-you-ink)/0.35)]",
        className,
      )}
    >
      <div className="flex items-start gap-3">
        <span
          aria-hidden="true"
          className={cn("mt-2 size-2 shrink-0 rounded-full", meta.dot)}
        />

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h4 className="min-w-0 truncate text-ui font-medium text-foreground">{title}</h4>
            <span className={cn("shrink-0 text-caption", meta.ink ?? "text-muted-foreground")}>
              {meta.label}
            </span>
          </div>

          <p className="mt-0.5 line-clamp-2 text-caption text-muted-foreground" aria-live="polite">
            {narrative}
          </p>

          {(agentName || posture) ? (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-micro text-muted-foreground">
              {agentName ? <span className="font-medium text-foreground">{agentName}</span> : null}
              {agentName && posture ? <span aria-hidden="true">·</span> : null}
              {posture ? <span className="truncate font-mono">{posture}</span> : null}
            </div>
          ) : null}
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
          <Button asChild size="sm" variant="ghost" className="h-7 gap-1 rounded-full px-2.5 text-caption text-foreground hover:bg-accent">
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
