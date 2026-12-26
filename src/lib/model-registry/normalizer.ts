import type { Plan } from "@prisma/client";
import { BENCHMARKS } from "@/lib/benchmarks.generated";
import { tiersFor } from "@/lib/code-v2/context-tiers";
import {
  getModelMetrics,
  reasoningCaps,
  supportsProMode,
} from "@/lib/model-metrics";
import { reasoningCapabilityForModel } from "@/lib/model-reasoning-capabilities";
import { toolCapabilitiesFor } from "@/lib/model-tools";
import {
  guessAgenticTools,
  guessCost,
  guessPlan,
  guessReasoning,
  guessVision,
  hasRetired,
  imageEditSupport,
  isSupersededModel,
  modelSearchesNatively,
  prettifyModelName,
  type ModelInfo,
} from "@/lib/models";
import {
  fastModeMultiplier,
  longContextPricing,
  tokenRate,
  ultraFastMultiplier,
} from "@/lib/pricing";
import { PROVIDER_MAX_OUTPUT } from "@/lib/provider-limits";
import { PROVIDER_LIST, type Provider } from "@/lib/providers";
import type {
  CapabilityBadgeKey,
  DiscoveredModelRaw,
  LatencyTier,
  ModelOrigin,
  ModelRegistryEntry,
  NormalizedCapabilities,
  RegistryAvailability,
  RegistryProviderId,
  StructuredOutputMode,
} from "./schema";

/**
 * Per-model verified output token caps where a specific model's documented
 * ceiling differs from the conservative lab-wide minimum in `PROVIDER_MAX_OUTPUT`.
 * Always bounded by the model's context window.
 */
const VERIFIED_MAX_OUTPUT_RULES: ReadonlyArray<{
  provider: Provider;
  match: RegExp;
  maxOutput: number;
}> = [
  { provider: "anthropic", match: /(?:fable|mythos|opus-(?:4-[78]|5)|sonnet-5|haiku-5)/i, maxOutput: 128_000 },
  { provider: "anthropic", match: /(?:haiku-4-5|sonnet-4-[56]|opus-4-[56])/i, maxOutput: 64_000 },
  { provider: "anthropic", match: /(?:claude-3|opus-4-1)/i, maxOutput: 32_000 },
  { provider: "openai", match: /(?:gpt-6|gpt-5\.[456]|gpt-5\.3-codex)/i, maxOutput: 128_000 },
  { provider: "openai", match: /(?:gpt-5|o[134])/i, maxOutput: 100_000 },
  { provider: "openai", match: /(?:gpt-4\.1)/i, maxOutput: 32_768 },
  { provider: "openai", match: /(?:4o)/i, maxOutput: 16_384 },
  { provider: "google", match: /gemini-(?:3|4|helium)/i, maxOutput: 65_536 },
  { provider: "google", match: /gemini-2\.5/i, maxOutput: 65_536 },
  { provider: "zhipu", match: /glm-5\.[234]/i, maxOutput: 131_072 },
  { provider: "minimax", match: /minimax-m(?:3|4)/i, maxOutput: 131_072 },
  { provider: "qwen", match: /(?:qwen4-max|qwen3\.[78]-max|qwen3\.8-2\.4t)/i, maxOutput: 131_072 },
  { provider: "qwen", match: /(?:qwen4-35b-a3b|qwen3\.[78]-(?:plus|flash|omni)|qwen3\.8-27b)/i, maxOutput: 65_536 },
  { provider: "qwen", match: /qwen3\.[56]-flash/i, maxOutput: 32_768 },
  { provider: "deepseek", match: /v4-pro/i, maxOutput: 65_536 },
  { provider: "moonshot", match: /kimi-k3/i, maxOutput: 131_072 },
  { provider: "mistral", match: /mistral-(?:large-4|5-flash|5-nano)/i, maxOutput: 131_072 },
  { provider: "xai", match: /grok-4\.[567]/i, maxOutput: 131_072 },
];

const FIRST_PARTY_SET = new Set<string>(PROVIDER_LIST);

export function isFirstPartyProvider(p: string): p is Provider {
  return FIRST_PARTY_SET.has(p);
}

/** Resolve per-model max output tokens cleanly: discovered API cap > verified table > conservative lab minimum. */
export function resolveMaxOutputTokens(
  provider: RegistryProviderId,
  providerModel: string,
  contextWindow: number,
  discoveredMaxOutput?: number,
): number {
  if (typeof discoveredMaxOutput === "number" && Number.isFinite(discoveredMaxOutput) && discoveredMaxOutput > 0) {
    const cap = contextWindow > 0 ? Math.min(Math.round(discoveredMaxOutput), contextWindow) : Math.round(discoveredMaxOutput);
    return Math.max(1_024, cap);
  }
  if (isFirstPartyProvider(provider)) {
    for (const rule of VERIFIED_MAX_OUTPUT_RULES) {
      if (rule.provider === provider && rule.match.test(providerModel)) {
        return contextWindow > 0 ? Math.min(rule.maxOutput, contextWindow) : rule.maxOutput;
      }
    }
    const labCap = PROVIDER_MAX_OUTPUT[provider] ?? 16_384;
    return contextWindow > 0 ? Math.min(labCap, Math.max(1_024, Math.floor(contextWindow * 0.5))) : labCap;
  }
  return contextWindow > 0 ? Math.min(32_768, Math.max(1_024, Math.floor(contextWindow * 0.5))) : 16_384;
}

/** Whether the provider transport supports raw PDF bytes natively (vs text extraction / rendered pages). */
export function supportsNativePdfInput(provider: RegistryProviderId, providerModel: string, modality: string): boolean {
  if (modality !== "chat") return false;
  if (provider === "anthropic" || provider === "google") return true;
  if (provider === "openai") return !/^(?:gpt-3\.5|o1-mini)/i.test(providerModel);
  if (provider === "mistral") return /mistral-5|large-4|medium|small/i.test(providerModel);
  return false;
}

/** Whether the model natively understands audio input on chat turns. */
export function supportsAudioInput(provider: RegistryProviderId, providerModel: string, modality: string): boolean {
  if (modality !== "chat") return false;
  if (provider === "google") return /^gemini-(?:2\.5|3|4|helium)/i.test(providerModel);
  if (provider === "qwen") return /omni/i.test(providerModel);
  if (provider === "mimo") return /v2\.[56]/i.test(providerModel);
  if (provider === "openai") return /audio|realtime|omni|gpt-6\.3-astra/i.test(providerModel);
  return false;
}

/** How the adapter implements structured JSON outputs (`src/lib/llm/types.ts` `responseSchema`). */
export function resolveStructuredOutputMode(
  provider: RegistryProviderId,
  providerModel: string,
  modality: string,
  toolsSupported: boolean,
): StructuredOutputMode {
  if (modality !== "chat") return "none";
  if (provider === "openai" || provider === "google" || provider === "xai") {
    return "native_json_schema";
  }
  if (provider === "anthropic") {
    return toolsSupported ? "tool_emulated" : "none";
  }
  if (provider === "mistral" || provider === "qwen" || provider === "deepseek" || provider === "zhipu" || provider === "moonshot" || provider === "minimax" || provider === "mimo" || provider === "meta") {
    return "json_object";
  }
  if (provider === "openrouter" || provider === "perplexity" || provider === "cohere" || provider === "custom") {
    return toolsSupported ? "json_object" : "none";
  }
  return "none";
}

/** Map 1–10 speed grade (and optional TTFT) into canonical latency tier matching `router/receipt.ts`. */
export function latencyTierFromSpeed(speedGrade: number, ttftSeconds?: number): LatencyTier {
  if (ttftSeconds !== undefined && ttftSeconds >= 20) return "slow";
  if (speedGrade >= 8) return "fast";
  if (speedGrade <= 3) return "slow";
  return "standard";
}

/** Derive compact, deterministic compatibility badges for UI selectors and filters. */
export function deriveCapabilityBadges(input: {
  modality: "chat" | "image" | "video" | "audio";
  capabilities: NormalizedCapabilities;
  availability: RegistryAvailability;
  newlySynced?: boolean;
  fallback?: boolean;
}): CapabilityBadgeKey[] {
  const { modality, capabilities, availability, newlySynced, fallback } = input;
  const out: CapabilityBadgeKey[] = [];

  if (capabilities.lifecycle.deprecated) out.push("deprecated");
  if (fallback || availability === "fallback" || availability === "health_check_failed") {
    out.push("fallback");
  }
  if (newlySynced) out.push("newly_synced");

  if (modality === "image") {
    out.push("image_gen");
    return out;
  }
  if (modality === "video") {
    out.push("video_gen");
    return out;
  }
  if (modality === "audio") {
    out.push("audio");
    return out;
  }

  if (capabilities.reasoning.supported) out.push("reasoning");
  if (capabilities.modalities.input.vision) out.push("vision");
  if (capabilities.modalities.input.audio) out.push("audio");
  if (capabilities.modalities.input.pdfNative) out.push("pdf");
  if (capabilities.tools.toolProbeVerdict === "verified") {
    out.push("tools_verified");
  } else if (capabilities.tools.agentic && capabilities.tools.supported) {
    out.push("tools");
  }
  if (capabilities.tools.structuredOutput !== "none") out.push("structured");
  if (capabilities.tools.webSearch) out.push("web_search");
  if (capabilities.pricing.fastMultiplier !== null || capabilities.latency.tier === "fast") {
    out.push("fast");
  }
  return out;
}

export interface NormalizeCuratedOptions {
  nowIso: string;
  firstSeenAt?: string;
  lastSyncedAt?: string;
  newlySynced?: boolean;
  discoveredMaxOutput?: number;
  discoveredContextWindow?: number;
  toolProbeVerdict?: "verified" | "failed" | "untested";
  verifiedProbeAt?: string | null;
  availability?: RegistryAvailability;
  unavailableReason?: "provider_unhealthy" | "model_health_check" | "discovery_unprobed" | null;
  source?: string;
}

/** Normalize a curated `ModelInfo` entry into the canonical `ModelRegistryEntry` schema. */
export function normalizeCuratedModel(
  model: ModelInfo,
  opts: NormalizeCuratedOptions,
): ModelRegistryEntry {
  const at = Date.parse(opts.nowIso) || Date.now();
  const metrics = getModelMetrics(model, at);
  const rate = tokenRate(model, false, at);
  const lc = longContextPricing(model);
  const rCaps = reasoningCaps(model);
  const rEvidence = reasoningCapabilityForModel(model);
  const tCaps = toolCapabilitiesFor(model);
  const bench = BENCHMARKS[model.id];

  const contextWindow =
    model.modality === "chat"
      ? (model.contextWindow ?? opts.discoveredContextWindow ?? metrics.contextTokens)
      : 0;
  const maxOutputTokens = resolveMaxOutputTokens(
    model.provider,
    model.providerModel,
    contextWindow,
    opts.discoveredMaxOutput,
  );
  const structuredOutput = resolveStructuredOutputMode(
    model.provider,
    model.providerModel,
    model.modality,
    tCaps.supported,
  );

  const deprecated = model.status === "deprecated";
  const status = deprecated
    ? "deprecated"
    : isSupersededModel(model)
      ? "legacy"
      : "current";

  const availability: RegistryAvailability =
    opts.availability ??
    (model.comingSoon
      ? "coming_soon"
      : model.unavailableReason
        ? "health_check_failed"
        : "available");

  const capabilities: NormalizedCapabilities = {
    contextWindow,
    contextTiers: model.modality === "chat" ? tiersFor(model, at) : undefined,
    maxOutputTokens,
    modalities: {
      input: {
        text: true,
        vision: model.vision,
        audio: supportsAudioInput(model.provider, model.providerModel, model.modality),
        pdfNative: supportsNativePdfInput(model.provider, model.providerModel, model.modality),
      },
      output: {
        text: model.modality === "chat",
        image: model.modality === "image",
        video: model.modality === "video",
        audio: model.modality === "audio",
      },
      imageEdit: model.modality === "image" ? imageEditSupport(model.provider) : "none",
    },
    tools: {
      supported: model.modality === "chat" && tCaps.supported,
      agentic: model.modality === "chat" && model.agenticTools && tCaps.supported,
      parallel: tCaps.parallel,
      structuredOutput,
      webSearch: model.webSearch,
      toolProbeVerdict: opts.toolProbeVerdict ?? "untested",
    },
    reasoning: {
      supported: model.reasoning,
      controlType: rEvidence.controlType,
      effortLevels: [...rCaps.tiers],
      defaultEffort: rCaps.defaultLevel,
      canDisable: rCaps.canDisable,
      onOffOnly: rCaps.onOff,
      supportsProMode: supportsProMode(model),
    },
    pricing: {
      inputPerMTok: rate.input,
      outputPerMTok: rate.output,
      cacheReadPerMTok: rate.cacheRead,
      cacheWrite5mPerMTok: rate.cacheWrite5m,
      cacheWrite1hPerMTok: rate.cacheWrite1h,
      currency: "USD",
      costTier: model.cost,
      fastMultiplier: fastModeMultiplier(model),
      ultraFastMultiplier: ultraFastMultiplier(model, at),
      longContext: lc ?? null,
      source: metrics.source,
    },
    latency: {
      tier: latencyTierFromSpeed(metrics.speed, bench?.ttftSeconds),
      speedGrade: metrics.speed,
      intelligenceGrade: metrics.intelligence,
      ...(bench?.ttftSeconds !== undefined ? { ttftSeconds: bench.ttftSeconds } : {}),
      ...(bench?.outputTokensPerSec !== undefined ? { outputTokensPerSec: bench.outputTokensPerSec } : {}),
    },
    lifecycle: {
      status,
      deprecated,
      retiresOn: model.retiresOn ?? null,
      replacedBy: model.replacedBy ?? null,
      deprecationNote: model.deprecationNote ?? null,
      trainsOnPrompts: model.trainsOnPrompts === true,
      comingSoon: model.comingSoon === true,
    },
  };

  const newlySynced = opts.newlySynced === true;
  const badges = deriveCapabilityBadges({
    modality: model.modality,
    capabilities,
    availability,
    newlySynced,
    fallback: availability === "fallback",
  });

  return {
    id: model.id,
    provider: model.provider,
    providerModel: model.providerModel,
    displayName: model.name,
    description: model.description ?? null,
    family: model.family ?? null,
    modality: model.modality,
    minPlan: model.minPlan,
    released: model.released ?? null,
    origin: "curated",
    availability,
    unavailableReason: opts.unavailableReason ?? model.unavailableReason ?? null,
    capabilities,
    badges,
    provenance: {
      source: opts.source ?? "curated:models.ts",
      firstSeenAt: opts.firstSeenAt ?? opts.nowIso,
      lastSyncedAt: opts.lastSyncedAt ?? opts.nowIso,
      newlySynced,
      verifiedProbeAt: opts.verifiedProbeAt ?? null,
    },
  };
}

export interface NormalizeDiscoveredOptions {
  nowIso: string;
  firstSeenAt?: string;
  lastSyncedAt?: string;
  newlySynced?: boolean;
  probeAllowed?: boolean;
  verifiedProbeAt?: string | null;
  toolProbeVerdict?: "verified" | "failed" | "untested";
  origin?: Exclude<ModelOrigin, "curated">;
}

/**
 * Normalize an uncurated discovered model into `ModelRegistryEntry`.
 * Fail-closed by default: discovered first-party models stay `unverified_discovery`
 * until a passing capability probe verifies them (`decideModelCapability(..., true, ...)`).
 */
export function normalizeDiscoveredModel(
  raw: DiscoveredModelRaw,
  opts: NormalizeDiscoveredOptions,
): ModelRegistryEntry {
  const canonicalId = `${raw.provider}:${raw.providerModel}`;
  const modality = raw.modality ?? "chat";
  const vision = raw.vision ?? (modality === "chat" ? guessVision(raw.providerModel) : false);
  const reasoning = raw.reasoning ?? (modality === "chat" ? guessReasoning(raw.providerModel) : false);
  const agentic = raw.tools ?? (modality === "chat" ? guessAgenticTools(raw.providerModel) : false);
  const costTier = raw.pricing
    ? (raw.pricing.inputPerMTok >= 4 ? 3 : raw.pricing.inputPerMTok <= 0.6 ? 1 : 2)
    : guessCost(raw.providerModel);
  const minPlan: Plan = guessPlan(raw.providerModel);
  const contextWindow = modality === "chat" ? (raw.contextWindow ?? 128_000) : 0;
  const maxOutputTokens = resolveMaxOutputTokens(raw.provider, raw.providerModel, contextWindow, raw.maxOutputTokens);
  const origin: Exclude<ModelOrigin, "curated"> =
    opts.origin ?? (raw.provider === "openrouter" ? "byok" : raw.provider === "custom" ? "custom" : "discovered");

  const webSearch =
    modality === "chat" && isFirstPartyProvider(raw.provider)
      ? modelSearchesNatively({ provider: raw.provider, id: canonicalId })
      : false;

  const structuredOutput =
    raw.structuredOutput ?? resolveStructuredOutputMode(raw.provider, raw.providerModel, modality, agentic);

  const inputRate = raw.pricing?.inputPerMTok ?? (costTier === 3 ? 5 : costTier === 2 ? 1.5 : 0.25);
  const outputRate = raw.pricing?.outputPerMTok ?? (costTier === 3 ? 20 : costTier === 2 ? 6 : 1);
  const speedGrade = costTier === 1 ? 8 : costTier === 2 ? 6 : 5;
  const intelligenceGrade = costTier === 3 ? 8 : costTier === 2 ? 7 : 5;

  // Fail-closed for unprobed discoveries on first-party labs.
  const availability: RegistryAvailability =
    origin === "byok" || origin === "custom"
      ? "available"
      : opts.probeAllowed
        ? "available"
        : "unverified_discovery";
  const unavailableReason = availability === "unverified_discovery" ? "discovery_unprobed" : null;

  const deprecated = raw.deprecated === true || Boolean(raw.retiresOn && hasRetired({ retiresOn: raw.retiresOn }));
  const capabilities: NormalizedCapabilities = {
    contextWindow,
    maxOutputTokens,
    modalities: {
      input: {
        text: true,
        vision,
        audio: raw.audioInput ?? supportsAudioInput(raw.provider, raw.providerModel, modality),
        pdfNative: raw.pdfNative ?? supportsNativePdfInput(raw.provider, raw.providerModel, modality),
      },
      output: {
        text: modality === "chat",
        image: modality === "image",
        video: modality === "video",
        audio: modality === "audio",
      },
      imageEdit: "none",
    },
    tools: {
      supported: modality === "chat" && agentic,
      agentic: modality === "chat" && agentic,
      parallel: "unknown",
      structuredOutput,
      webSearch,
      toolProbeVerdict: opts.toolProbeVerdict ?? "untested",
    },
    reasoning: {
      supported: reasoning,
      controlType: reasoning ? "automatic" : "none",
      // Fail-closed reasoning tiers for uncurated models: never invent an effort enum a provider might 400 on.
      effortLevels: [],
      defaultEffort: null,
      canDisable: !reasoning,
      onOffOnly: false,
      supportsProMode: false,
    },
    pricing: {
      inputPerMTok: inputRate,
      outputPerMTok: outputRate,
      ...(raw.pricing?.cacheReadPerMTok !== undefined ? { cacheReadPerMTok: raw.pricing.cacheReadPerMTok } : {}),
      currency: "USD",
      costTier,
      fastMultiplier: null,
      ultraFastMultiplier: null,
      longContext: null,
      source: raw.pricing?.source ?? "estimated",
    },
    latency: {
      tier: latencyTierFromSpeed(speedGrade),
      speedGrade,
      intelligenceGrade,
    },
    lifecycle: {
      status: deprecated ? "deprecated" : "discovered",
      deprecated,
      retiresOn: raw.retiresOn ?? null,
      replacedBy: raw.replacedBy ?? null,
      deprecationNote: deprecated && raw.retiresOn ? `Retires ${raw.retiresOn}` : null,
      trainsOnPrompts: false,
      comingSoon: false,
    },
  };

  const newlySynced = opts.newlySynced ?? true;
  const badges = deriveCapabilityBadges({
    modality,
    capabilities,
    availability,
    newlySynced,
  });

  return {
    id: canonicalId,
    provider: raw.provider,
    providerModel: raw.providerModel,
    displayName: raw.displayName?.trim() || prettifyModelName(raw.providerModel),
    description: raw.description ?? null,
    family: null,
    modality,
    minPlan,
    released: raw.released ?? null,
    origin,
    availability,
    unavailableReason,
    capabilities,
    badges,
    provenance: {
      source: raw.source,
      firstSeenAt: opts.firstSeenAt ?? opts.nowIso,
      lastSyncedAt: opts.lastSyncedAt ?? opts.nowIso,
      newlySynced,
      verifiedProbeAt: opts.verifiedProbeAt ?? null,
    },
  };
}
