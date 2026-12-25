"use client";

import * as React from "react";
import {
  AlertTriangle,
  AudioLines,
  BadgeCheck,
  Braces,
  Brain,
  Eye,
  FileText,
  Globe,
  ImageIcon,
  Sparkles,
  Video,
  WifiOff,
  Wrench,
  Zap,
  type IconComponent,
} from "@/components/ui/icons";
import {
  CAPABILITY_BADGE_SPECS,
  detailCapabilityBadges,
  rowStatusBadges,
  type BadgeTone,
  type CapabilityBadgeSpec,
} from "@/lib/model-registry/badges";
import type { CapabilityBadgeKey, EnrichedModelInfo } from "@/lib/model-registry/schema";
import { cn } from "@/lib/utils";

const BADGE_ICON: Record<CapabilityBadgeKey, IconComponent> = {
  reasoning: Brain,
  vision: Eye,
  audio: AudioLines,
  pdf: FileText,
  image_gen: ImageIcon,
  video_gen: Video,
  tools: Wrench,
  tools_verified: BadgeCheck,
  structured: Braces,
  web_search: Globe,
  fast: Zap,
  deprecated: AlertTriangle,
  fallback: WifiOff,
  newly_synced: Sparkles,
};

/**
 * Semantic token classes aligned with Phase 1 design tokens (`--surface-3`,
 * `--border-hairline`, `text-label`, `text-warning`, `text-primary`), using
 * safe fallbacks so badges render cleanly in both light and dark themes with
 * zero layout shift (`h-5`, `shrink-0`).
 */
const TONE_CLASS: Record<BadgeTone, string> = {
  neutral:
    "border border-hairline bg-surface-3/85 text-muted-foreground",
  info:
    "border border-hairline bg-surface-3 text-foreground",
  warning:
    "border border-warning/35 bg-warning/10 text-warning",
  accent:
    "border border-primary/25 bg-primary/10 text-primary",
  muted:
    "border border-hairline bg-secondary/70 text-muted-foreground",
};

export function ModelCompatibilityBadge({
  spec,
  compact = false,
  className,
}: {
  spec: CapabilityBadgeSpec;
  compact?: boolean;
  className?: string;
}) {
  const Icon = BADGE_ICON[spec.key];
  return (
    <span
      title={spec.description}
      data-capability-badge={spec.key}
      className={cn(
        "inline-flex h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-label font-medium leading-none",
        TONE_CLASS[spec.tone],
        className,
      )}
    >
      <Icon aria-hidden="true" motion="none" className="size-3 shrink-0" />
      <span>{compact ? spec.shortLabel : spec.label}</span>
    </span>
  );
}

/** Full compatibility badge strip for model detail panels and specs sheets. */
export function ModelCompatibilityBadgeList({
  model,
  className,
}: {
  model: EnrichedModelInfo;
  className?: string;
}) {
  const badges = React.useMemo(() => detailCapabilityBadges(model), [model]);
  if (badges.length === 0) return null;
  return (
    <ul
      aria-label="Capabilities"
      className={cn("flex flex-wrap gap-1.5", className)}
    >
      {badges.map((spec) => (
        <li key={spec.key}>
          <ModelCompatibilityBadge spec={spec} />
        </li>
      ))}
    </ul>
  );
}

/**
 * High-signal inline status badges for compact model rows (`Deprecated`, `Fallback`, `New`).
 * Restraint by design: ordinary capability badges live in the detail panel so the list
 * stays one-line scannable, while lifecycle/sync status surfaces directly on the row.
 */
export function ModelRowStatusBadges({
  model,
  className,
}: {
  model: EnrichedModelInfo;
  className?: string;
}) {
  const badges = React.useMemo(() => rowStatusBadges(model), [model]);
  if (badges.length === 0) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1", className)}>
      {badges.map((spec) => (
        <ModelCompatibilityBadge key={spec.key} spec={spec} compact />
      ))}
    </span>
  );
}

export { CAPABILITY_BADGE_SPECS };
