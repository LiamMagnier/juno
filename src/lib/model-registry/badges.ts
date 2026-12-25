import type { ModelInfo } from "@/lib/models";
import { normalizeCuratedModel } from "./normalizer";
import type { CapabilityBadgeKey, EnrichedModelInfo, NormalizedCapabilities } from "./schema";

export type BadgeTone = "neutral" | "info" | "warning" | "accent" | "muted";

export interface CapabilityBadgeSpec {
  key: CapabilityBadgeKey;
  label: string;
  shortLabel: string;
  description: string;
  tone: BadgeTone;
  /** High-signal row status badges (deprecated, fallback, newly synced) that may render inline on list rows. */
  rowPriority: boolean;
}

export const CAPABILITY_BADGE_SPECS: Readonly<Record<CapabilityBadgeKey, CapabilityBadgeSpec>> = {
  reasoning: {
    key: "reasoning",
    label: "Reasoning",
    shortLabel: "Reason",
    description: "Supports step-by-step thinking and reasoning effort controls",
    tone: "info",
    rowPriority: false,
  },
  vision: {
    key: "vision",
    label: "Vision",
    shortLabel: "Vision",
    description: "Reads images and visual attachments",
    tone: "neutral",
    rowPriority: false,
  },
  audio: {
    key: "audio",
    label: "Audio",
    shortLabel: "Audio",
    description: "Understands or generates audio natively",
    tone: "neutral",
    rowPriority: false,
  },
  pdf: {
    key: "pdf",
    label: "Native PDF",
    shortLabel: "PDF",
    description: "Reads raw PDF documents natively without lossy extraction",
    tone: "neutral",
    rowPriority: false,
  },
  image_gen: {
    key: "image_gen",
    label: "Image Gen",
    shortLabel: "Image",
    description: "Generates and edits images",
    tone: "info",
    rowPriority: false,
  },
  video_gen: {
    key: "video_gen",
    label: "Video Gen",
    shortLabel: "Video",
    description: "Generates video clips",
    tone: "info",
    rowPriority: false,
  },
  tools: {
    key: "tools",
    label: "Tools",
    shortLabel: "Tools",
    description: "Supports function calling and agentic tool loops",
    tone: "neutral",
    rowPriority: false,
  },
  tools_verified: {
    key: "tools_verified",
    label: "Tools Verified",
    shortLabel: "Verified",
    description: "Tool round-trip calling verified by live probe",
    tone: "accent",
    rowPriority: false,
  },
  structured: {
    key: "structured",
    label: "Structured",
    shortLabel: "JSON",
    description: "Supports schema-constrained JSON output",
    tone: "neutral",
    rowPriority: false,
  },
  web_search: {
    key: "web_search",
    label: "Web Search",
    shortLabel: "Search",
    description: "Can search the live web and cite sources",
    tone: "neutral",
    rowPriority: false,
  },
  fast: {
    key: "fast",
    label: "Fast",
    shortLabel: "Fast",
    description: "Low-latency serving or priority fast tier available",
    tone: "neutral",
    rowPriority: false,
  },
  deprecated: {
    key: "deprecated",
    label: "Deprecated",
    shortLabel: "Deprecated",
    description: "Scheduled for retirement by provider — replacement recommended",
    tone: "warning",
    rowPriority: true,
  },
  fallback: {
    key: "fallback",
    label: "Fallback",
    shortLabel: "Fallback",
    description: "Unavailable or serving from offline fallback metadata",
    tone: "warning",
    rowPriority: true,
  },
  newly_synced: {
    key: "newly_synced",
    label: "New",
    shortLabel: "New",
    description: "Newly discovered or synchronized in the model registry",
    tone: "accent",
    rowPriority: true,
  },
};

export type CapabilityFilterKey = "reasoning" | "vision" | "tools" | "structured" | "pdf";

export const CAPABILITY_FILTER_OPTIONS: ReadonlyArray<{ key: CapabilityFilterKey; label: string }> = [
  { key: "reasoning", label: "Reasoning" },
  { key: "vision", label: "Vision" },
  { key: "tools", label: "Tools" },
  { key: "structured", label: "Structured" },
  { key: "pdf", label: "PDF" },
];

const normalizedCache = new WeakMap<ModelInfo, { capabilities: NormalizedCapabilities; badges: CapabilityBadgeKey[] }>();

/**
 * Resolve normalized capabilities + badges for any `ModelInfo` or `EnrichedModelInfo`
 * on the client. Uses server-attached `registryCapabilities`/`registryBadges` when
 * present, otherwise computes deterministically from the bundled catalog (cached per object).
 */
export function resolveClientModelMetadata(model: EnrichedModelInfo): {
  capabilities: NormalizedCapabilities;
  badges: CapabilityBadgeKey[];
} {
  if (model.registryCapabilities && model.registryBadges) {
    return { capabilities: model.registryCapabilities, badges: model.registryBadges };
  }
  const hit = normalizedCache.get(model);
  if (hit) return hit;
  const entry = normalizeCuratedModel(model, {
    nowIso: "2026-11-11T00:00:00.000Z",
    newlySynced: model.newlySynced,
    availability: model.fallback ? "fallback" : undefined,
  });
  const computed = { capabilities: entry.capabilities, badges: entry.badges };
  normalizedCache.set(model, computed);
  return computed;
}

/** High-signal inline status badges for compact model rows (at most 1–2 badges). */
export function rowStatusBadges(model: EnrichedModelInfo): CapabilityBadgeSpec[] {
  const { badges } = resolveClientModelMetadata(model);
  return badges
    .map((key) => CAPABILITY_BADGE_SPECS[key])
    .filter((spec) => spec.rowPriority)
    .slice(0, 2);
}

/** Full compatibility badge specs for detail panels and cards. */
export function detailCapabilityBadges(model: EnrichedModelInfo): CapabilityBadgeSpec[] {
  const { badges } = resolveClientModelMetadata(model);
  return badges.map((key) => CAPABILITY_BADGE_SPECS[key]);
}

/** Pure predicate used by model catalogue capability filter pills. */
export function matchesCapabilityFilters(
  model: EnrichedModelInfo,
  activeFilters: ReadonlySet<CapabilityFilterKey>,
): boolean {
  if (activeFilters.size === 0) return true;
  const { capabilities } = resolveClientModelMetadata(model);
  for (const key of activeFilters) {
    switch (key) {
      case "reasoning":
        if (!capabilities.reasoning.supported) return false;
        break;
      case "vision":
        if (!capabilities.modalities.input.vision) return false;
        break;
      case "tools":
        if (!capabilities.tools.agentic || !capabilities.tools.supported) return false;
        break;
      case "structured":
        if (capabilities.tools.structuredOutput === "none") return false;
        break;
      case "pdf":
        if (!capabilities.modalities.input.pdfNative) return false;
        break;
    }
  }
  return true;
}

/** Format a compact reasoning effort range ("Low–Max", "On/Off", "Auto", or null). */
export function formatEffortRange(capabilities: NormalizedCapabilities): string | null {
  const { reasoning } = capabilities;
  if (!reasoning.supported) return null;
  if (reasoning.onOffOnly) return "On / Off";
  if (reasoning.effortLevels.length === 0) return "Automatic";
  const label = (t: string) => (t === "xhigh" ? "Extra high" : t.charAt(0).toUpperCase() + t.slice(1));
  const first = label(reasoning.effortLevels[0]);
  const last = label(reasoning.effortLevels[reasoning.effortLevels.length - 1]);
  return first === last ? first : `${first}–${last}`;
}

/** Format max output token counts concisely ("128K", "64K", "1M"). */
export function formatMaxOutput(tokens: number): string {
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number.isInteger(m) ? m : +m.toFixed(1)}M`;
  }
  return `${Math.round(tokens / 1_000)}K`;
}
