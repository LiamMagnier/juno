import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

/**
 * Metadata and capability badge on the 12px `label` rung (tabular figures,
 * WCAG AA/AAA verified across light, dark, and high-contrast appearances).
 * Flat, low-noise material: a hairline and tonal surface, zero drop shadow.
 */
const badgeVariants = cva(
  "inline-flex h-5 items-center gap-1 rounded-full border px-2 font-mono text-label font-medium leading-none tabular-nums transition-[color,background-color,border-color] duration-fast ease-out-soft [&_svg]:size-3 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        outline: "border-border bg-transparent text-foreground",
        success: "border-transparent bg-success text-success-foreground",
        muted: "border-transparent bg-muted text-muted-foreground",
        // Tinted "soft" chip — premium, low-noise; the accent hue at low alpha.
        soft: "border-primary/25 bg-primary/12 text-primary",
        // Semantic model capability & registry status badges (Phase 1 / Phase 4 contract).
        capability: "border-hairline bg-surface-3 text-foreground",
        reasoning: "border-presence/25 bg-presence-wash text-presence-ink",
        fresh: "border-success/25 bg-success/12 text-success-ink",
        deprecated: "border-signal/30 bg-signal-wash text-status-needs-you-ink",
        fallback: "border-signal/30 bg-signal-wash text-status-needs-you-ink",
      },
    },
    defaultVariants: { variant: "default" },
  }
);

export type BadgeVariant = NonNullable<VariantProps<typeof badgeVariants>["variant"]>;

/**
 * Canonical mapping from normalized model capability/status keys to `Badge`
 * variants so the model selector, catalogue, and settings share one visual grammar.
 */
export const CAPABILITY_BADGE_VARIANT = {
  vision: "capability",
  audio: "capability",
  pdf: "capability",
  pdfNative: "capability",
  image_gen: "capability",
  tools: "capability",
  tools_verified: "capability",
  structured: "capability",
  web_search: "capability",
  reasoning: "reasoning",
  fresh: "fresh",
  newly_synced: "fresh",
  deprecated: "deprecated",
  fallback: "fallback",
} as const satisfies Record<string, BadgeVariant>;

export type CapabilityBadgeKey = keyof typeof CAPABILITY_BADGE_VARIANT;

export interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
