import type { Plan } from "@prisma/client";
import { MODEL_LIST, resolveModel, type ModelInfo } from "@/lib/models";
import { clampReasoningEffort, type ReasoningEffort } from "@/lib/model-metrics";
import { canUseModel, modelRequiredPlan, planRank } from "@/lib/plans";
import { toolFeesUsd, type FastMode } from "@/lib/pricing";
import { SUGGEST_ALTERNATIVE_FOR } from "@/lib/model-selection";
import { autoDataUseVerdict, type AutoDataBoundary } from "@/lib/router/data-policy";
import { normalizeCuratedModel, isFirstPartyProvider } from "./normalizer";
import type {
  ModelRegistryEntry,
  RegistrySnapshot,
  StructuredOutputMode,
} from "./schema";

/**
 * Integration contract consumed by `harness-lead` (Phase 3) and routers.
 *
 * Pure, framework-agnostic, and free of `server-only` or Prisma imports so the
 * headless agent harness, eval suites, and server routes all call one source of
 * truth for model capability checks, cost estimation, and safe fallback selection.
 */

export type ModelCapabilityFlag =
  | "vision"
  | "audio"
  | "pdf"
  | "tools"
  | "tools_verified"
  | "structured_output"
  | "reasoning"
  | "web_search";

export interface ModelCapabilityRequirements {
  vision?: boolean;
  audio?: boolean;
  pdf?: boolean;
  tools?: boolean;
  requireVerifiedTools?: boolean;
  structuredOutput?: boolean;
  minContextTokens?: number;
  minMaxOutputTokens?: number;
  reasoningEffort?: ReasoningEffort;
  webSearch?: boolean;
  allowTraining?: boolean;
  allowDiscovered?: boolean;
  allowDeprecated?: boolean;
  plan?: Plan;
  boundary?: AutoDataBoundary;
  paidTier?: ReadonlySet<string>;
}

export interface ModelCapabilityCheckResult {
  compatible: boolean;
  entry: ModelRegistryEntry | null;
  missing: string[];
  clampedEffort: ReasoningEffort;
  fallbackCandidate: ModelRegistryEntry | null;
}

export interface TurnCostEstimateInput {
  inputTokens: number;
  outputTokens: number;
  cachedInputTokens?: number;
  cacheWriteTokens?: number;
  cacheWrite5mTokens?: number;
  cacheWrite1hTokens?: number;
  fastMode?: FastMode;
  webSearchRequests?: number;
  xSearchRequests?: number;
}

export interface TurnCostEstimateResult {
  microUsd: number;
  tokenMicroUsd: number;
  toolFeeMicroUsd: number;
  rateSource: string;
  contextTierTokens: number;
  longContextApplied: boolean;
}

/** Harness-compatible pricing rates in both integer micro-USD and USD per MTok. */
export interface HarnessModelPricingRates {
  inputPerMTokUsd: number;
  outputPerMTokUsd: number;
  cacheReadPerMTokUsd: number;
  cacheWrite5mPerMTokUsd: number;
  cacheWrite1hPerMTokUsd: number;
  /** Integer micro-USD per 1M tokens (exact integer arithmetic for BudgetGuard). */
  inputMicroUsdPerMTok: number;
  outputMicroUsdPerMTok: number;
  cacheReadMicroUsdPerMTok: number;
  cacheWrite5mMicroUsdPerMTok: number;
  cacheWrite1hMicroUsdPerMTok: number;
  longContext: {
    threshold: number;
    inclusive: boolean;
    inputMultiplier: number;
    outputMultiplier: number;
  } | null;
  source: string;
}

/** Harness-compatible descriptor matching Phase 3 `ModelCatalogPort`. */
export interface HarnessModelDescriptor {
  id: string;
  provider: string;
  providerModel: string;
  displayName: string;
  contextWindow: number;
  maxOutputTokens: number;
  capabilities: {
    tools: boolean;
    toolsVerified: boolean;
    structuredOutput: StructuredOutputMode;
    vision: boolean;
    audio: boolean;
    pdfNative: boolean;
    reasoning: boolean;
    effortLevels: readonly string[];
    webSearch: boolean;
  };
  pricing: HarnessModelPricingRates;
  status: "current" | "legacy" | "deprecated" | "discovered";
  replacedBy: string | null;
  trainsOnPrompts: boolean;
  availability: ModelRegistryEntry["availability"];
}

export interface ModelCatalogPort {
  resolveModel(modelId: string): HarnessModelDescriptor | null;
  listCandidates(filter: {
    plan: string;
    capabilities?: readonly ModelCapabilityFlag[];
    allowTraining?: boolean;
    allowDiscovered?: boolean;
  }): readonly HarnessModelDescriptor[];
  priceFor(modelId: string, tier?: "standard" | "fast" | "ultrafast"): HarnessModelPricingRates | null;
}

function buildFallbackEntries(nowIso = new Date().toISOString()): ModelRegistryEntry[] {
  return MODEL_LIST.map((m) => normalizeCuratedModel(m, { nowIso, source: "curated:fallback" }));
}

function entriesFrom(snapshot?: Pick<RegistrySnapshot, "entries"> | null): readonly ModelRegistryEntry[] {
  if (snapshot && Array.isArray(snapshot.entries) && snapshot.entries.length > 0) {
    return snapshot.entries;
  }
  return buildFallbackEntries();
}

/**
 * Resolve any canonical or legacy model id against the provided registry snapshot,
 * falling back cleanly to the curated baseline (`resolveModel`) when absent.
 */
export function resolveModelEntry(
  modelId: string,
  snapshot?: Pick<RegistrySnapshot, "entries"> | null,
): ModelRegistryEntry | null {
  if (!modelId) return null;
  if (snapshot?.entries) {
    const direct = snapshot.entries.find((e) => e.id === modelId || e.providerModel === modelId);
    if (direct) return direct;
  }
  const resolved = resolveModel(modelId);
  if (!resolved || resolved.id === "juno:auto") return null;
  if (snapshot?.entries) {
    const migrated = snapshot.entries.find((e) => e.id === resolved.id);
    if (migrated) return migrated;
  }
  return normalizeCuratedModel(resolved, { nowIso: new Date().toISOString(), source: "curated:resolve" });
}

function planAllowsEntry(plan: Plan | string, entry: ModelRegistryEntry): boolean {
  const normalizedPlan = plan.toUpperCase() as Plan;
  if (isFirstPartyProvider(entry.provider)) {
    const curated = resolveModel(entry.id);
    if (curated) return canUseModel(normalizedPlan, curated.id);
  }
  const required = modelRequiredPlan({
    minPlan: entry.minPlan as Plan,
    cost: entry.capabilities.pricing.costTier,
  } as Pick<ModelInfo, "minPlan" | "cost">);
  return planRank(normalizedPlan) >= planRank(required);
}

function clearsDataPolicy(
  entry: ModelRegistryEntry,
  opts: { allowTraining?: boolean; boundary?: AutoDataBoundary; paidTier?: ReadonlySet<string> },
): boolean {
  if (opts.allowTraining) return true;
  if (entry.capabilities.lifecycle.trainsOnPrompts) return false;
  if (!isFirstPartyProvider(entry.provider)) return true;
  return autoDataUseVerdict(
    { provider: entry.provider, trainsOnPrompts: entry.capabilities.lifecycle.trainsOnPrompts },
    { boundary: opts.boundary, paidTier: opts.paidTier ?? new Set<string>() },
  ).eligible;
}

/** Evaluate whether a model satisfies every capability, lifecycle, and safety requirement. */
export function checkModelCapabilities(
  modelId: string,
  requirements: ModelCapabilityRequirements = {},
  snapshot?: Pick<RegistrySnapshot, "entries"> | null,
): ModelCapabilityCheckResult {
  const entry = resolveModelEntry(modelId, snapshot);
  if (!entry) {
    const fallbackCandidate = findCompatibleFallback(null, requirements, snapshot);
    return { compatible: false, entry: null, missing: ["model_not_found"], clampedEffort: null, fallbackCandidate };
  }

  const missing: string[] = [];
  const caps = entry.capabilities;

  if (entry.modality !== "chat") missing.push("not_chat");
  if (entry.availability === "coming_soon") missing.push("coming_soon");
  if (entry.availability === "health_check_failed") missing.push("health_check_failed");
  if (entry.availability === "unverified_discovery" && !requirements.allowDiscovered) {
    missing.push("discovery_unprobed");
  }
  if (caps.lifecycle.deprecated && requirements.allowDeprecated === false) missing.push("deprecated");
  if (requirements.plan && !planAllowsEntry(requirements.plan, entry)) missing.push("plan_locked");
  if (!clearsDataPolicy(entry, requirements)) missing.push("data_use_terms");
  if (requirements.vision && !caps.modalities.input.vision) missing.push("vision");
  if (requirements.audio && !caps.modalities.input.audio) missing.push("audio");
  if (requirements.pdf && !caps.modalities.input.pdfNative) missing.push("pdf");
  if (requirements.tools && (!caps.tools.supported || !caps.tools.agentic)) missing.push("tools");
  if (requirements.requireVerifiedTools && caps.tools.toolProbeVerdict !== "verified") {
    missing.push("tools_unverified");
  }
  if (requirements.structuredOutput && caps.tools.structuredOutput === "none") missing.push("structured_output");
  if (requirements.webSearch && !caps.tools.webSearch) missing.push("web_search");
  if (requirements.minContextTokens && caps.contextWindow < requirements.minContextTokens) {
    missing.push("context_window");
  }
  if (requirements.minMaxOutputTokens && caps.maxOutputTokens < requirements.minMaxOutputTokens) {
    missing.push("max_output_tokens");
  }

  let clampedEffort: ReasoningEffort = null;
  if (requirements.reasoningEffort) {
    const curated = resolveModel(entry.id);
    if (curated) {
      clampedEffort = clampReasoningEffort(curated, requirements.reasoningEffort);
    } else if (caps.reasoning.supported && caps.reasoning.effortLevels.includes(requirements.reasoningEffort)) {
      clampedEffort = requirements.reasoningEffort;
    } else {
      clampedEffort = caps.reasoning.defaultEffort;
    }
  }

  const compatible = missing.length === 0;
  const fallbackCandidate = compatible
    ? null
    : findCompatibleFallback(entry, requirements, snapshot);

  return { compatible, entry, missing, clampedEffort, fallbackCandidate };
}

function findCompatibleFallback(
  failed: ModelRegistryEntry | null,
  requirements: ModelCapabilityRequirements,
  snapshot?: Pick<RegistrySnapshot, "entries"> | null,
  requireDifferentProvider = false,
): ModelRegistryEntry | null {
  const pool = entriesFrom(snapshot).filter((candidate) => {
    if (failed && candidate.id === failed.id) return false;
    if (requireDifferentProvider && failed && candidate.provider === failed.provider) return false;
    if (candidate.modality !== "chat") return false;
    if (candidate.availability !== "available") return false;
    if (candidate.capabilities.lifecycle.deprecated) return false;
    if (candidate.capabilities.lifecycle.trainsOnPrompts) return false;
    if (!clearsDataPolicy(candidate, { ...requirements, allowTraining: false })) return false;
    if (requirements.plan && !planAllowsEntry(requirements.plan, candidate)) return false;
    if (requirements.vision && !candidate.capabilities.modalities.input.vision) return false;
    if (requirements.audio && !candidate.capabilities.modalities.input.audio) return false;
    if (requirements.pdf && !candidate.capabilities.modalities.input.pdfNative) return false;
    if (requirements.tools && (!candidate.capabilities.tools.supported || !candidate.capabilities.tools.agentic)) return false;
    if (requirements.requireVerifiedTools && candidate.capabilities.tools.toolProbeVerdict !== "verified") return false;
    if (requirements.structuredOutput && candidate.capabilities.tools.structuredOutput === "none") return false;
    if (requirements.webSearch && !candidate.capabilities.tools.webSearch) return false;
    if (requirements.minContextTokens && candidate.capabilities.contextWindow < requirements.minContextTokens) return false;
    if (requirements.minMaxOutputTokens && candidate.capabilities.maxOutputTokens < requirements.minMaxOutputTokens) return false;
    return true;
  });

  if (pool.length === 0) return null;
  return [...pool].sort(
    (a, b) =>
      a.capabilities.pricing.costTier - b.capabilities.pricing.costTier ||
      a.capabilities.pricing.inputPerMTok - b.capabilities.pricing.inputPerMTok ||
      b.capabilities.latency.intelligenceGrade - a.capabilities.latency.intelligenceGrade ||
      a.id.localeCompare(b.id),
  )[0];
}

/**
 * Select a capability-compatible, no-training, healthy cross-provider fallback
 * after a recoverable provider error (`auth`, `billing`, `capacity`, `rate_limit`, `not_found`).
 */
export function selectFallbackModel(
  failedModelId: string,
  errorClass: string,
  requirements: ModelCapabilityRequirements = {},
  snapshot?: Pick<RegistrySnapshot, "entries"> | null,
): ModelRegistryEntry | null {
  if (!(SUGGEST_ALTERNATIVE_FOR as readonly string[]).includes(errorClass)) return null;
  const failed = resolveModelEntry(failedModelId, snapshot);
  return findCompatibleFallback(failed, requirements, snapshot, true);
}

/** Estimate integer micro-USD cost for a turn, applying long-context bands, fast multipliers, and server tool fees. */
export function estimateTurnCostMicroUsd(
  modelId: string,
  usage: TurnCostEstimateInput,
  snapshot?: Pick<RegistrySnapshot, "entries"> | null,
): TurnCostEstimateResult | null {
  const entry = resolveModelEntry(modelId, snapshot);
  if (!entry) return null;

  const pricing = entry.capabilities.pricing;
  const inputTokens = Math.max(0, usage.inputTokens);
  const outputTokens = Math.max(0, usage.outputTokens);
  const cachedRead = Math.min(inputTokens, Math.max(0, usage.cachedInputTokens ?? 0));
  const write5m = Math.max(0, usage.cacheWrite5mTokens ?? 0);
  const write1h = Math.max(0, usage.cacheWrite1hTokens ?? 0);
  const writeAgg = write5m + write1h > 0 ? 0 : Math.max(0, usage.cacheWriteTokens ?? 0);
  const freshInput = Math.max(0, inputTokens - cachedRead - write5m - write1h - writeAgg);

  let speedMult = 1;
  if (usage.fastMode === "ultrafast" && pricing.ultraFastMultiplier) {
    speedMult = pricing.ultraFastMultiplier;
  } else if (usage.fastMode && pricing.fastMultiplier) {
    speedMult = pricing.fastMultiplier;
  }

  let inputLcMult = 1;
  let outputLcMult = 1;
  let longContextApplied = false;
  const lc = pricing.longContext;
  if (lc && (lc.inclusive ? inputTokens >= lc.threshold : inputTokens > lc.threshold)) {
    inputLcMult = lc.inputMultiplier;
    outputLcMult = lc.outputMultiplier;
    longContextApplied = true;
  }

  const inRate = pricing.inputPerMTok * speedMult * inputLcMult;
  const outRate = pricing.outputPerMTok * speedMult * outputLcMult;
  const readRate = (pricing.cacheReadPerMTok ?? pricing.inputPerMTok * 0.25) * speedMult * inputLcMult;
  const write5mRate = (pricing.cacheWrite5mPerMTok ?? pricing.inputPerMTok) * speedMult * inputLcMult;
  const write1hRate = (pricing.cacheWrite1hPerMTok ?? pricing.inputPerMTok) * speedMult * inputLcMult;

  // tokens * ($/MTok) = exact micro-USD (the 1e6 factors cancel).
  const tokenMicroUsd = Math.round(
    freshInput * inRate +
      cachedRead * readRate +
      write5m * write5mRate +
      (write1h + writeAgg) * write1hRate +
      outputTokens * outRate,
  );

  const feeUsd = toolFeesUsd(
    entry.provider,
    { webSearchRequests: usage.webSearchRequests, xSearchRequests: usage.xSearchRequests },
    { reasoning: entry.capabilities.reasoning.supported },
  );
  const toolFeeMicroUsd = Math.round(feeUsd * 1_000_000);

  const tiers = entry.capabilities.contextTiers;
  const chosenTier =
    tiers?.find((t) => inputTokens <= t.tokens)?.tokens ??
    entry.capabilities.contextWindow;

  return {
    microUsd: tokenMicroUsd + toolFeeMicroUsd,
    tokenMicroUsd,
    toolFeeMicroUsd,
    rateSource: pricing.source,
    contextTierTokens: chosenTier,
    longContextApplied,
  };
}

function toHarnessRates(entry: ModelRegistryEntry, tier: "standard" | "fast" | "ultrafast" = "standard"): HarnessModelPricingRates {
  const p = entry.capabilities.pricing;
  const mult =
    tier === "ultrafast" && p.ultraFastMultiplier
      ? p.ultraFastMultiplier
      : tier === "fast" && p.fastMultiplier
        ? p.fastMultiplier
        : 1;
  const inputUsd = p.inputPerMTok * mult;
  const outputUsd = p.outputPerMTok * mult;
  const cacheReadUsd = (p.cacheReadPerMTok ?? p.inputPerMTok * 0.25) * mult;
  const cacheWrite5mUsd = (p.cacheWrite5mPerMTok ?? p.inputPerMTok) * mult;
  const cacheWrite1hUsd = (p.cacheWrite1hPerMTok ?? p.inputPerMTok) * mult;
  return {
    inputPerMTokUsd: inputUsd,
    outputPerMTokUsd: outputUsd,
    cacheReadPerMTokUsd: cacheReadUsd,
    cacheWrite5mPerMTokUsd: cacheWrite5mUsd,
    cacheWrite1hPerMTokUsd: cacheWrite1hUsd,
    inputMicroUsdPerMTok: Math.round(inputUsd * 1_000_000),
    outputMicroUsdPerMTok: Math.round(outputUsd * 1_000_000),
    cacheReadMicroUsdPerMTok: Math.round(cacheReadUsd * 1_000_000),
    cacheWrite5mMicroUsdPerMTok: Math.round(cacheWrite5mUsd * 1_000_000),
    cacheWrite1hMicroUsdPerMTok: Math.round(cacheWrite1hUsd * 1_000_000),
    longContext: p.longContext ?? null,
    source: p.source,
  };
}

function toHarnessDescriptor(entry: ModelRegistryEntry): HarnessModelDescriptor {
  return {
    id: entry.id,
    provider: entry.provider,
    providerModel: entry.providerModel,
    displayName: entry.displayName,
    contextWindow: entry.capabilities.contextWindow,
    maxOutputTokens: entry.capabilities.maxOutputTokens,
    capabilities: {
      tools: entry.capabilities.tools.supported && entry.capabilities.tools.agentic,
      toolsVerified: entry.capabilities.tools.toolProbeVerdict === "verified",
      structuredOutput: entry.capabilities.tools.structuredOutput,
      vision: entry.capabilities.modalities.input.vision,
      audio: entry.capabilities.modalities.input.audio,
      pdfNative: entry.capabilities.modalities.input.pdfNative,
      reasoning: entry.capabilities.reasoning.supported,
      effortLevels: entry.capabilities.reasoning.effortLevels,
      webSearch: entry.capabilities.tools.webSearch,
    },
    pricing: toHarnessRates(entry, "standard"),
    status: entry.capabilities.lifecycle.status,
    replacedBy: entry.capabilities.lifecycle.replacedBy,
    trainsOnPrompts: entry.capabilities.lifecycle.trainsOnPrompts,
    availability: entry.availability,
  };
}

/**
 * Create a `ModelCatalogPort` adapter bound to a `RegistrySnapshot` (or curated fallback
 * when omitted) for `harness-lead`'s `HarnessPlanner` and `BudgetGuard`.
 */
export function createModelCatalogPort(
  snapshot?: Pick<RegistrySnapshot, "entries"> | null,
): ModelCatalogPort {
  const entries = entriesFrom(snapshot);
  const byId = new Map(entries.map((e) => [e.id, e]));

  return {
    resolveModel(modelId) {
      const entry = byId.get(modelId) ?? resolveModelEntry(modelId, snapshot);
      return entry ? toHarnessDescriptor(entry) : null;
    },
    listCandidates(filter) {
      const caps = new Set(filter.capabilities ?? []);
      return entries
        .filter((entry) => {
          if (entry.modality !== "chat") return false;
          if (entry.availability === "coming_soon" || entry.availability === "health_check_failed") return false;
          if (entry.availability === "unverified_discovery" && !filter.allowDiscovered) return false;
          if (!filter.allowTraining && entry.capabilities.lifecycle.trainsOnPrompts) return false;
          if (!planAllowsEntry(filter.plan, entry)) return false;
          if (caps.has("vision") && !entry.capabilities.modalities.input.vision) return false;
          if (caps.has("audio") && !entry.capabilities.modalities.input.audio) return false;
          if (caps.has("pdf") && !entry.capabilities.modalities.input.pdfNative) return false;
          if (caps.has("tools") && (!entry.capabilities.tools.supported || !entry.capabilities.tools.agentic)) return false;
          if (caps.has("tools_verified") && entry.capabilities.tools.toolProbeVerdict !== "verified") return false;
          if (caps.has("structured_output") && entry.capabilities.tools.structuredOutput === "none") return false;
          if (caps.has("reasoning") && !entry.capabilities.reasoning.supported) return false;
          if (caps.has("web_search") && !entry.capabilities.tools.webSearch) return false;
          return true;
        })
        .map(toHarnessDescriptor);
    },
    priceFor(modelId, tier = "standard") {
      const entry = byId.get(modelId) ?? resolveModelEntry(modelId, snapshot);
      return entry ? toHarnessRates(entry, tier) : null;
    },
  };
}
