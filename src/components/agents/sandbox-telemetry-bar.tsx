"use client";

import * as React from "react";
import { Clock, Cpu, Globe, ShieldAlert, ShieldCheck, ShieldOff, WifiOff } from "@/components/ui/icons";
import type { OrbitSandboxBadgeState, SandboxTelemetry } from "@/lib/sandbox/runtime/types";
import { cn } from "@/lib/utils";

const BADGE_COPY: Record<OrbitSandboxBadgeState, { label: string; tone: string }> = {
  isolated_awake: { label: "Isolated · Active", tone: "text-success-ink bg-success-ink/10 border-success-ink/25" },
  resting: { label: "Resting", tone: "text-muted-foreground bg-secondary/70 border-border/60" },
  paused: { label: "Paused", tone: "text-attention bg-attention/10 border-attention/25" },
  starting: { label: "Starting", tone: "text-muted-foreground bg-secondary/70 border-border/60" },
  egress_locked: { label: "Network Cut Off", tone: "text-attention bg-attention/10 border-attention/25" },
  quota_warning: { label: "Quota Warning", tone: "text-destructive-ink bg-destructive/10 border-destructive/25" },
  killed: { label: "Kill-Switched", tone: "text-destructive-ink bg-destructive/10 border-destructive/25" },
  offline: { label: "Asleep", tone: "text-muted-foreground bg-secondary/50 border-border/60" },
};

function formatTtl(seconds: number | null): string {
  if (seconds === null) return "—";
  if (seconds <= 0) return "Expired";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  if (hrs > 0) return `${hrs}h ${mins}m`;
  if (mins > 0) return `${mins}m`;
  return `${seconds}s`;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function SandboxTelemetryBar({
  telemetry,
  compact = false,
  className,
}: {
  telemetry: SandboxTelemetry | null;
  compact?: boolean;
  className?: string;
}) {
  if (!telemetry) {
    return (
      <div
        className={cn(
          "flex min-h-9 items-center gap-2 rounded-control border border-border/60 bg-card/70 px-3 py-1.5 text-caption text-muted-foreground",
          className,
        )}
        role="status"
      >
        <Cpu className="size-3.5 shrink-0" aria-hidden="true" />
        <span>Sandbox telemetry connecting…</span>
      </div>
    );
  }

  const badge = BADGE_COPY[telemetry.badgeState] ?? BADGE_COPY.offline;
  const memPct = telemetry.memoryLimitMb > 0 ? Math.min(100, Math.round((telemetry.memoryMb / telemetry.memoryLimitMb) * 100)) : 0;
  const diskPct = telemetry.diskQuotaMb > 0 ? Math.min(100, Math.round((telemetry.diskMb / telemetry.diskQuotaMb) * 100)) : 0;
  const ShieldIcon =
    telemetry.badgeState === "killed"
      ? ShieldOff
      : telemetry.badgeState === "quota_warning" || telemetry.badgeState === "egress_locked"
        ? ShieldAlert
        : ShieldCheck;

  return (
    <div
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-control border border-border/60 bg-card/80 px-3 py-1.5 text-caption",
        className,
      )}
      data-sandbox-status={telemetry.status}
      data-sandbox-badge={telemetry.badgeState}
    >
      <span
        className={cn(
          "sandbox-telemetry-pill inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-label font-medium",
          badge.tone,
        )}
      >
        <ShieldIcon className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{badge.label}</span>
      </span>

      <span className="font-mono text-micro text-muted-foreground" title={`Driver: ${telemetry.driver} · Mode: ${telemetry.isolationMode}`}>
        {telemetry.driver} · {telemetry.isolationMode === "ephemeral" ? "ephemeral" : "isolated workspace"}
      </span>

      {!compact ? (
        <>
          <span className="inline-flex items-center gap-1 font-mono text-micro tabular-nums text-foreground">
            <span className="text-muted-foreground">CPU</span>
            {telemetry.cpuPct}%
          </span>
          <span className="inline-flex items-center gap-1 font-mono text-micro tabular-nums text-foreground">
            <span className="text-muted-foreground">RAM</span>
            {telemetry.memoryMb}/{telemetry.memoryLimitMb}MB
            <span className="text-muted-foreground">({memPct}%)</span>
          </span>
          <span className="inline-flex items-center gap-1 font-mono text-micro tabular-nums text-foreground">
            <span className="text-muted-foreground">PIDs</span>
            {telemetry.pids}/{telemetry.pidsLimit}
          </span>
          <span className="inline-flex items-center gap-1 font-mono text-micro tabular-nums text-foreground">
            <span className="text-muted-foreground">Disk</span>
            {telemetry.diskMb}/{telemetry.diskQuotaMb}MB
            <span className="text-muted-foreground">({diskPct}%)</span>
          </span>
        </>
      ) : (
        <span className="font-mono text-micro tabular-nums text-muted-foreground">
          {telemetry.diskMb}/{telemetry.diskQuotaMb}MB · {telemetry.pids}/{telemetry.pidsLimit} PIDs
        </span>
      )}

      <span
        className={cn(
          "inline-flex items-center gap-1 font-mono text-micro",
          telemetry.egressCutOff ? "text-destructive-ink" : "text-muted-foreground",
        )}
        title={`Egress mode: ${telemetry.egressMode} · Blocked: ${telemetry.egressBlockedCount}`}
      >
        {telemetry.egressCutOff || telemetry.egressMode === "none" ? (
          <WifiOff className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <Globe className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <span>
          {telemetry.egressCutOff
            ? "Egress cut off"
            : telemetry.egressMode === "allowlist"
              ? `Allowlist (${telemetry.allowedDomainsCount})`
              : telemetry.egressMode === "none"
                ? "No network"
                : "Filtered egress"}
        </span>
        {telemetry.egressBytesUsed > 0 ? <span>· {formatBytes(telemetry.egressBytesUsed)}</span> : null}
        {telemetry.egressBlockedCount > 0 ? (
          <span className="text-attention">· {telemetry.egressBlockedCount} blocked</span>
        ) : null}
      </span>

      {telemetry.ttlRemainingSec !== null ? (
        <span className="ml-auto inline-flex items-center gap-1 font-mono text-micro tabular-nums text-muted-foreground">
          <Clock className="size-3.5 shrink-0" aria-hidden="true" />
          TTL {formatTtl(telemetry.ttlRemainingSec)}
        </span>
      ) : null}
    </div>
  );
}
