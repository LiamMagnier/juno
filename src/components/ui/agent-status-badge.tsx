"use client";

import * as React from "react";
import {
  AlertTriangle,
  Lock,
  PauseCircle,
  ShieldAlert,
  ShieldOff,
  Terminal,
  WifiOff,
  XCircle,
  type IconComponent,
} from "@/components/ui/icons";
import { GalaxyMark } from "@/components/brand/galaxy-mark";
import { cn } from "@/lib/utils";

export type OrbitSandboxStatus =
  | "isolated_awake"
  | "resting"
  | "paused"
  | "starting"
  | "egress_locked"
  | "quota_warning"
  | "killed"
  | "offline";

export type AgentRunStatus =
  | "idle"
  | "thinking"
  | "running"
  | "waiting_for_input"
  | "waiting_approval"
  | "streaming"
  | "completed"
  | "failed"
  | "cancelled"
  | OrbitSandboxStatus;

interface AgentStatusBadgeProps extends React.HTMLAttributes<HTMLDivElement> {
  status: AgentRunStatus;
  label?: string;
  size?: "sm" | "md" | "lg";
  subtext?: string;
  /** Kept for callers; ignored. Nothing here pulses any more. */
  pulsing?: boolean;
}

/**
 * A run or Orbit sandbox's status, AS WORDS (12px `text-label` floor, never
 * noisy capsules).
 *
 *  - ATTENTION (needs input, needs approval, failed, quota_warning, killed,
 *    offline): crisp 1.5px glyph + words in the semantic status/warning ink.
 *  - IN PROGRESS (thinking, running, streaming, isolated_awake, starting):
 *    the galaxy mark sized to the text line + words.
 *  - QUIET / POLICY (idle, completed, cancelled, resting, paused,
 *    egress_locked): quiet icon where meaningful + muted words.
 */
const ATTENTION: Partial<Record<AgentRunStatus, { Icon: IconComponent; text: string }>> = {
  waiting_for_input: { Icon: Terminal, text: "text-status-needs-you-ink" },
  waiting_approval: { Icon: ShieldAlert, text: "text-status-needs-you-ink" },
  failed: { Icon: XCircle, text: "text-destructive-ink" },
  quota_warning: { Icon: AlertTriangle, text: "text-warning-foreground" },
  killed: { Icon: ShieldOff, text: "text-destructive-ink" },
  offline: { Icon: WifiOff, text: "text-warning-foreground" },
};

const QUIET_ICON: Partial<Record<AgentRunStatus, IconComponent>> = {
  paused: PauseCircle,
  egress_locked: Lock,
};

const IN_PROGRESS: Partial<Record<AgentRunStatus, "thinking" | "working">> = {
  thinking: "thinking",
  running: "working",
  streaming: "working",
  isolated_awake: "working",
  starting: "thinking",
};

const LABEL: Record<AgentRunStatus, string> = {
  idle: "Ready",
  thinking: "Thinking",
  running: "Running",
  waiting_for_input: "Needs input",
  waiting_approval: "Needs approval",
  streaming: "Generating",
  completed: "Done",
  failed: "Failed",
  cancelled: "Stopped",
  isolated_awake: "Isolated · Active",
  resting: "Resting",
  paused: "Paused",
  starting: "Starting sandbox",
  egress_locked: "Egress locked",
  quota_warning: "Quota limit",
  killed: "Killed",
  offline: "Offline",
};

export function AgentStatusBadge({
  status,
  label,
  size = "md",
  subtext,
  pulsing: _pulsing,
  className,
  ...props
}: AgentStatusBadgeProps) {
  const displayLabel = label || LABEL[status] || LABEL.idle;
  const attention = ATTENTION[status];
  const quietIcon = QUIET_ICON[status];
  const orb = IN_PROGRESS[status];

  return (
    <div
      role="status"
      data-status={status}
      aria-label={`Status: ${displayLabel}${subtext ? `, ${subtext}` : ""}`}
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 tabular-nums",
        size === "lg" ? "text-ui" : "text-label",
        attention ? cn("font-medium", attention.text) : "text-muted-foreground",
        className
      )}
      {...props}
    >
      {attention ? (
        <attention.Icon aria-hidden="true" className="size-3.5 shrink-0" />
      ) : orb ? (
        <GalaxyMark phase={orb} size={size === "lg" ? 16 : 14} />
      ) : quietIcon ? (
        React.createElement(quietIcon, { "aria-hidden": true, className: "size-3.5 shrink-0" })
      ) : null}
      <span className="truncate">{displayLabel}</span>
      {subtext && <span className="truncate text-muted-foreground">{subtext}</span>}
    </div>
  );
}
