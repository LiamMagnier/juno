import { z } from "zod";
import type { Plan } from "@prisma/client";
import type { ModelInfo, Modality, ModelStatus, CostTier } from "@/lib/models";
import type { Provider } from "@/lib/providers";
import type { ReasoningEffort, ReasoningTier } from "@/lib/model-metrics";
import type { ReasoningControlType } from "@/lib/model-reasoning-capabilities";
import type { ContextTier } from "@/lib/code-v2/contracts";

export const REGISTRY_SCHEMA_VERSION = 1 as const;

export const REGISTRY_PROVIDER_VALUES = [
  "anthropic",
  "openai",
  "zhipu",
  "moonshot",
  "google",
  "meta",
  "deepseek",
  "mistral",
  "xai",
  "seedance",
  "minimax",
  "mimo",
  "qwen",
  "longcat",
  "openrouter",
  "perplexity",
  "cohere",
  "custom",
] as const;

export type RegistryProviderId = (typeof REGISTRY_PROVIDER_VALUES)[number];

export const MODEL_ORIGIN_VALUES = ["curated", "discovered", "byok", "custom"] as const;
export type ModelOrigin = (typeof MODEL_ORIGIN_VALUES)[number];

export const REGISTRY_AVAILABILITY_VALUES = [
  "available",
  "coming_soon",
  "requires_plan",
  "health_check_failed",
  "unverified_discovery",
  "fallback",
] as const;
export type RegistryAvailability = (typeof REGISTRY_AVAILABILITY_VALUES)[number];

export const STRUCTURED_OUTPUT_MODE_VALUES = [
  "native_json_schema",
  "json_object",
  "tool_emulated",
  "none",
] as const;
export type StructuredOutputMode = (typeof STRUCTURED_OUTPUT_MODE_VALUES)[number];

export const LATENCY_TIER_VALUES = ["fast", "standard", "slow"] as const;
export type LatencyTier = (typeof LATENCY_TIER_VALUES)[number];

export const CAPABILITY_BADGE_KEYS = [
  "reasoning",
  "vision",
  "audio",
  "pdf",
  "image_gen",
  "video_gen",
  "tools",
  "tools_verified",
  "structured",
  "web_search",
  "fast",
  "deprecated",
  "fallback",
  "newly_synced",
] as const;
export type CapabilityBadgeKey = (typeof CAPABILITY_BADGE_KEYS)[number];

export const REGISTRY_MODE_VALUES = ["live", "cached", "curated_fallback"] as const;
export type RegistryMode = (typeof REGISTRY_MODE_VALUES)[number];

export const PROVIDER_SYNC_STATUS_VALUES = [
  "ok",
  "unconfigured",
  "error",
  "cached",
  "skipped",
] as const;
export type ProviderSyncStatus = (typeof PROVIDER_SYNC_STATUS_VALUES)[number];

const contextTierSchema = z.object({
  tokens: z.number().int().positive(),
  label: z.string().min(1),
  inputPerMTok: z.number().nonnegative(),
  outputPerMTok: z.number().nonnegative(),
  cachedInputPerMTok: z.number().nonnegative().optional(),
  note: z.string().optional(),
  unverified: z.boolean().optional(),
});

const reasoningTierSchema = z.enum(["minimal", "low", "medium", "high", "xhigh", "max"]);

export const normalizedCapabilitiesSchema = z.object({
  contextWindow: z.number().int().nonnegative(),
  contextTiers: z.array(contextTierSchema).optional(),
  maxOutputTokens: z.number().int().positive(),
  modalities: z.object({
    input: z.object({
      text: z.boolean(),
      vision: z.boolean(),
      audio: z.boolean(),
      pdfNative: z.boolean(),
    }),
    output: z.object({
      text: z.boolean(),
      image: z.boolean(),
      video: z.boolean(),
      audio: z.boolean(),
    }),
    imageEdit: z.enum(["mask", "prompt", "none"]),
  }),
  tools: z.object({
    supported: z.boolean(),
    agentic: z.boolean(),
    parallel: z.enum(["default", "opt_in", "unknown"]),
    structuredOutput: z.enum(STRUCTURED_OUTPUT_MODE_VALUES),
    webSearch: z.boolean(),
    toolProbeVerdict: z.enum(["verified", "failed", "untested"]),
  }),
  reasoning: z.object({
    supported: z.boolean(),
    controlType: z.enum(["none", "automatic", "on_off", "enum", "numeric_budget", "adaptive"]),
    effortLevels: z.array(reasoningTierSchema),
    defaultEffort: reasoningTierSchema.nullable(),
    canDisable: z.boolean(),
    onOffOnly: z.boolean(),
    supportsProMode: z.boolean(),
  }),
  pricing: z.object({
    inputPerMTok: z.number().nonnegative(),
    outputPerMTok: z.number().nonnegative(),
    cacheReadPerMTok: z.number().nonnegative().optional(),
    cacheWrite5mPerMTok: z.number().nonnegative().optional(),
    cacheWrite1hPerMTok: z.number().nonnegative().optional(),
    currency: z.literal("USD"),
    costTier: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    fastMultiplier: z.number().positive().nullable(),
    ultraFastMultiplier: z.number().positive().nullable(),
    longContext: z
      .object({
        threshold: z.number().int().positive(),
        inclusive: z.boolean(),
        inputMultiplier: z.number().positive(),
        outputMultiplier: z.number().positive(),
      })
      .nullable()
      .optional(),
    source: z.enum(["official", "provider", "estimated", "openrouter"]),
  }),
  latency: z.object({
    tier: z.enum(LATENCY_TIER_VALUES),
    speedGrade: z.number().int().min(1).max(10),
    intelligenceGrade: z.number().int().min(1).max(10),
    ttftSeconds: z.number().nonnegative().optional(),
    outputTokensPerSec: z.number().nonnegative().optional(),
  }),
  lifecycle: z.object({
    status: z.enum(["current", "legacy", "deprecated", "discovered"]),
    deprecated: z.boolean(),
    retiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    replacedBy: z.string().min(1).nullable(),
    deprecationNote: z.string().nullable(),
    trainsOnPrompts: z.boolean(),
    comingSoon: z.boolean(),
  }),
});

export type NormalizedCapabilities = z.infer<typeof normalizedCapabilitiesSchema>;

export const modelRegistryEntrySchema = z.object({
  id: z.string().min(3),
  provider: z.enum(REGISTRY_PROVIDER_VALUES),
  providerModel: z.string().min(1),
  displayName: z.string().min(1),
  description: z.string().nullable().optional(),
  family: z.string().nullable(),
  modality: z.enum(["chat", "image", "video", "audio"]),
  minPlan: z.enum(["FREE", "LITE", "PLUS", "PRO", "MAX", "MAX20", "ULTRA", "OWNER"]).catch("PRO"),
  released: z.string().nullable().optional(),
  origin: z.enum(MODEL_ORIGIN_VALUES),
  availability: z.enum(REGISTRY_AVAILABILITY_VALUES),
  unavailableReason: z
    .enum(["provider_unhealthy", "model_health_check", "discovery_unprobed"])
    .nullable()
    .optional(),
  capabilities: normalizedCapabilitiesSchema,
  badges: z.array(z.enum(CAPABILITY_BADGE_KEYS)),
  provenance: z.object({
    source: z.string().min(1),
    firstSeenAt: z.string().min(1),
    lastSyncedAt: z.string().min(1),
    newlySynced: z.boolean(),
    verifiedProbeAt: z.string().nullable(),
  }),
});

export type ModelRegistryEntry = z.infer<typeof modelRegistryEntrySchema>;

export const providerSyncRecordSchema = z.object({
  status: z.enum(PROVIDER_SYNC_STATUS_VALUES),
  modelCount: z.number().int().nonnegative(),
  newlyDiscovered: z.number().int().nonnegative(),
  lastSyncedAt: z.string().nullable(),
  errorCode: z.string().nullable(),
});

export type ProviderSyncRecord = z.infer<typeof providerSyncRecordSchema>;

export const registrySnapshotSchema = z.object({
  schemaVersion: z.literal(REGISTRY_SCHEMA_VERSION),
  snapshotVersion: z.string().regex(/^reg-v1-[0-9a-f]{16}$/),
  generatedAt: z.string().min(1),
  syncedAt: z.string().nullable(),
  ttlMs: z.number().int().positive(),
  stale: z.boolean(),
  mode: z.enum(REGISTRY_MODE_VALUES),
  fallbackUsed: z.boolean(),
  fallbackReason: z.string().nullable(),
  providers: z.record(z.string(), providerSyncRecordSchema),
  entries: z.array(modelRegistryEntrySchema),
});

export type RegistrySnapshot = z.infer<typeof registrySnapshotSchema>;

/** Summary metadata returned alongside `/api/models` without breaking older clients. */
export interface RegistrySummaryMeta {
  snapshotVersion: string;
  syncedAt: string | null;
  mode: RegistryMode;
  fallbackUsed: boolean;
  fallbackReason: string | null;
  stale: boolean;
  discoveredCount: number;
  newlySyncedCount: number;
}

/**
 * Additive client-safe extension of `ModelInfo` returned by `/api/models` and
 * consumed by `model-catalogue.tsx`, `settings/model-picker.tsx`, and `app-provider.tsx`.
 * Existing fields on `ModelInfo` are untouched.
 */
export interface EnrichedModelInfo extends ModelInfo {
  registryOrigin?: ModelOrigin;
  registryAvailability?: RegistryAvailability;
  registryCapabilities?: NormalizedCapabilities;
  registryBadges?: CapabilityBadgeKey[];
  newlySynced?: boolean;
  fallback?: boolean;
}

/** Raw model record returned by a provider discovery adapter before reconciliation. */
export interface DiscoveredModelRaw {
  provider: RegistryProviderId;
  providerModel: string;
  displayName?: string;
  description?: string;
  modality?: Modality;
  contextWindow?: number;
  maxOutputTokens?: number;
  vision?: boolean;
  audioInput?: boolean;
  pdfNative?: boolean;
  reasoning?: boolean;
  tools?: boolean;
  structuredOutput?: StructuredOutputMode;
  pricing?: {
    inputPerMTok: number;
    outputPerMTok: number;
    cacheReadPerMTok?: number;
    source: "official" | "provider" | "openrouter";
  };
  released?: string;
  deprecated?: boolean;
  retiresOn?: string;
  replacedBy?: string;
  source: string;
  /** Optional custom endpoint base URL tag (sanitized host only, never credentials). */
  endpointLabel?: string;
}

/** Narrow structural view of curated `ModelInfo` fields used across normalizers. */
export interface CuratedModelLike {
  id: string;
  provider: Provider;
  providerModel: string;
  name: string;
  description?: string;
  minPlan: Plan;
  vision: boolean;
  reasoning: boolean;
  agenticTools: boolean;
  cost: CostTier;
  modality: Modality;
  webSearch: boolean;
  status?: ModelStatus;
  family?: string;
  deprecationNote?: string;
  retiresOn?: string;
  replacedBy?: string;
  released?: string;
  contextWindow?: number;
  contextTiers?: readonly ContextTier[];
  legacy?: boolean;
  comingSoon?: boolean;
  unavailableReason?: "provider_unhealthy" | "model_health_check";
  trainsOnPrompts?: boolean;
  api?: "chat" | "responses";
}

export type { Modality, ReasoningControlType, ReasoningEffort, ReasoningTier };
