/**
 * Harness Planner / Router + Model Catalog Bridge.
 *
 * Bridges Juno's Auto Router 2.0 (`src/lib/router/decide.ts`) and `models-lead`'s
 * dynamic Model Registry contract (`ModelCatalogPort`) with clean offline
 * fallback to the curated `MODEL_LIST` + `getModelMetrics` + `tokenRate`.
 *
 * Pure and `server-only`-free.
 */

import type { Plan } from "@prisma/client";
import { MODEL_LIST, getModel, hasRetired, type ModelInfo } from "@/lib/models";
import { getModelMetrics } from "@/lib/model-metrics";
import { canUseModel } from "@/lib/plans";
import { tokenRate } from "@/lib/pricing";
import { isProviderConfigured } from "@/lib/providers";
import { routeAuto, type AutoPreference, type RouteInput } from "@/lib/router/decide";
import { classifyTask } from "@/lib/router/task-class";
import { classifyPromptComplexity } from "@/lib/auto-model";
import type { ReasoningEffort } from "@/types/chat";
import type {
  HarnessPlan,
  HarnessPlanStep,
  HarnessPlanner,
  HarnessRouteSummary,
  ModelCapabilityCheckResult,
  ModelCapabilityFlag,
  ModelCapabilityRequirements,
  ModelCatalogPort,
  ModelDescriptor,
  PlanRequest,
} from "./types";

const EFFORT_ORDER: readonly ReasoningEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

function toMicroUsdPerMTok(usdPerMTok: number): number {
  return Math.max(0, Math.round(usdPerMTok * 1_000_000));
}

export function modelInfoToDescriptor(model: ModelInfo, available = true): ModelDescriptor {
  const metrics = getModelMetrics(model);
  const rates = tokenRate(model, false);
  const latencyTier: ModelDescriptor["latencyTier"] =
    metrics.speed >= 8 ? "fast" : metrics.speed >= 5 ? "standard" : "slow";
  return {
    id: model.id,
    provider: model.provider,
    providerModel: model.providerModel,
    name: model.name,
    contextWindow: model.contextWindow ?? metrics.contextTokens,
    maxOutputTokens: 16_384,
    capabilities: {
      vision: model.vision,
      audio: false,
      pdf: model.provider === "anthropic" || model.provider === "google",
      tools: model.agenticTools,
      verifiedTools: model.agenticTools,
      structuredOutput: model.modality === "chat",
      reasoning: model.reasoning,
      effortLevels: model.reasoning ? ["low", "medium", "high"] : [],
      webSearch: model.webSearch,
      imageGen: model.modality === "image",
    },
    pricing: {
      inputMicroUsdPerMTok: toMicroUsdPerMTok(rates.input),
      outputMicroUsdPerMTok: toMicroUsdPerMTok(rates.output),
      cacheReadMicroUsdPerMTok: toMicroUsdPerMTok(rates.cacheRead),
      cacheWriteMicroUsdPerMTok: toMicroUsdPerMTok(rates.cacheWrite),
      cacheWrite5mMicroUsdPerMTok: toMicroUsdPerMTok(rates.cacheWrite5m),
      cacheWrite1hMicroUsdPerMTok: toMicroUsdPerMTok(rates.cacheWrite1h),
      source: "curated_pricing",
    },
    costTier: model.cost,
    latencyTier,
    status: model.status ?? "current",
    replacedBy: model.replacedBy ?? null,
    trainsOnPrompts: model.trainsOnPrompts,
    available: available && !model.comingSoon && !hasRetired(model),
    minPlan: model.minPlan,
  };
}

function satisfiesFlags(model: ModelDescriptor, flags: readonly ModelCapabilityFlag[]): boolean {
  for (const flag of flags) {
    switch (flag) {
      case "vision":
        if (!model.capabilities.vision) return false;
        break;
      case "audio":
        if (!model.capabilities.audio) return false;
        break;
      case "pdf":
        if (!model.capabilities.pdf) return false;
        break;
      case "tools":
        if (!model.capabilities.tools) return false;
        break;
      case "verified_tools":
        if (!model.capabilities.verifiedTools) return false;
        break;
      case "structured_output":
        if (!model.capabilities.structuredOutput) return false;
        break;
      case "reasoning":
        if (!model.capabilities.reasoning) return false;
        break;
      case "web_search":
        if (!model.capabilities.webSearch) return false;
        break;
      case "image_gen":
        if (!model.capabilities.imageGen) return false;
        break;
    }
  }
  return true;
}

function clampEffort(
  requested: ReasoningEffort | null | undefined,
  supported: readonly ReasoningEffort[],
): ReasoningEffort | null {
  if (!requested || supported.length === 0) return null;
  if (supported.includes(requested)) return requested;
  const targetIdx = EFFORT_ORDER.indexOf(requested);
  let best: ReasoningEffort = supported[0];
  let bestDist = Infinity;
  for (const cand of supported) {
    const dist = Math.abs(EFFORT_ORDER.indexOf(cand) - targetIdx);
    if (dist < bestDist) {
      bestDist = dist;
      best = cand;
    }
  }
  return best;
}

export function evaluateModelCapabilities(
  model: ModelDescriptor | null,
  req: ModelCapabilityRequirements,
  candidates: readonly ModelDescriptor[] = [],
): ModelCapabilityCheckResult {
  if (!model) {
    return { compatible: false, missing: ["model_not_found"], clampedEffort: null, fallbackCandidate: candidates[0] ?? null };
  }
  const missing: string[] = [];
  if (!model.available) missing.push("unavailable");
  if (req.vision && !model.capabilities.vision) missing.push("vision");
  if (req.audio && !model.capabilities.audio) missing.push("audio");
  if (req.pdf && !model.capabilities.pdf) missing.push("pdf");
  if (req.tools && !model.capabilities.tools) missing.push("tools");
  if (req.verifiedTools && !model.capabilities.verifiedTools) missing.push("verified_tools");
  if (req.structuredOutput && !model.capabilities.structuredOutput) missing.push("structured_output");
  if (req.reasoning && !model.capabilities.reasoning) missing.push("reasoning");
  if (req.webSearch && !model.capabilities.webSearch) missing.push("web_search");
  if (req.minContextTokens && model.contextWindow < req.minContextTokens) missing.push("context_window");
  if (req.minMaxOutputTokens && model.maxOutputTokens < req.minMaxOutputTokens) missing.push("max_output");
  if (req.noTraining && model.trainsOnPrompts) missing.push("data_use_terms");

  const clampedEffort = clampEffort(req.requestedEffort, model.capabilities.effortLevels);
  const compatible = missing.length === 0;
  let fallbackCandidate: ModelDescriptor | null = null;
  if (!compatible && candidates.length > 0) {
    fallbackCandidate =
      candidates.find(
        (cand) =>
          cand.id !== model.id &&
          cand.available &&
          evaluateModelCapabilities(cand, req).compatible,
      ) ?? null;
  }
  return { compatible, missing, clampedEffort, fallbackCandidate };
}

/**
 * Default curated-catalogue `ModelCatalogPort` used when no dynamic snapshot
 * from `models-lead`'s `src/lib/model-registry/` is injected.
 */
export function createDefaultModelCatalogPort(options: {
  catalogue?: readonly ModelInfo[];
  isConfigured?: (provider: string) => boolean;
  canUse?: (plan: Plan, modelId: string) => boolean;
} = {}): ModelCatalogPort {
  const catalogue = options.catalogue ?? MODEL_LIST;
  const isConfigured = options.isConfigured ?? ((provider: string) => isProviderConfigured(provider as never));
  const canUse = options.canUse ?? canUseModel;
  const byId = new Map<string, ModelInfo>(catalogue.map((m) => [m.id, m]));

  const resolveModel = (modelId: string): ModelDescriptor | null => {
    const raw = byId.get(modelId) ?? getModel(modelId);
    if (!raw) return null;
    return modelInfoToDescriptor(raw, isConfigured(raw.provider));
  };

  const listCandidates: ModelCatalogPort["listCandidates"] = (filter = {}) => {
    const out: ModelDescriptor[] = [];
    for (const raw of catalogue) {
      if (raw.modality !== "chat") continue;
      if (!filter.includeUnavailable && (raw.comingSoon || raw.status === "deprecated" || hasRetired(raw))) continue;
      if (!filter.includeUnavailable && !isConfigured(raw.provider)) continue;
      if (filter.plan && !canUse(filter.plan as Plan, raw.id)) continue;
      const desc = modelInfoToDescriptor(raw, isConfigured(raw.provider));
      if (!filter.allowTraining && desc.trainsOnPrompts) continue;
      if (filter.capabilities?.length && !satisfiesFlags(desc, filter.capabilities)) continue;
      out.push(desc);
    }
    return out;
  };

  const priceFor: ModelCatalogPort["priceFor"] = (modelId, tier = "standard") => {
    const raw = byId.get(modelId) ?? getModel(modelId);
    if (!raw) return null;
    const r = tokenRate(raw, tier === "fast");
    return {
      inputMicroUsdPerMTok: toMicroUsdPerMTok(r.input),
      outputMicroUsdPerMTok: toMicroUsdPerMTok(r.output),
      cacheReadMicroUsdPerMTok: toMicroUsdPerMTok(r.cacheRead),
      cacheWriteMicroUsdPerMTok: toMicroUsdPerMTok(r.cacheWrite),
      cacheWrite5mMicroUsdPerMTok: toMicroUsdPerMTok(r.cacheWrite5m),
      cacheWrite1hMicroUsdPerMTok: toMicroUsdPerMTok(r.cacheWrite1h),
      source: "curated_pricing",
    };
  };

  return {
    resolveModel,
    listCandidates,
    priceFor,
    checkCapabilities(modelId, requirements) {
      return evaluateModelCapabilities(resolveModel(modelId), requirements, listCandidates());
    },
    selectFallback(failedModelId, _errorClass, requirements = {}) {
      const failed = resolveModel(failedModelId);
      const candidates = listCandidates({ allowTraining: false });
      const crossProvider = candidates.find(
        (c) =>
          c.id !== failedModelId &&
          (!failed || c.provider !== failed.provider) &&
          evaluateModelCapabilities(c, { ...requirements, noTraining: true }).compatible,
      );
      if (crossProvider) return crossProvider;
      return (
        candidates.find(
          (c) => c.id !== failedModelId && evaluateModelCapabilities(c, { ...requirements, noTraining: true }).compatible,
        ) ?? null
      );
    },
  };
}

/**
 * Structural shape matching `models-lead`'s `src/lib/model-registry/harness-contract.ts`
 * so the harness binds cleanly to Phase 4's dynamic model registry.
 */
export interface ExternalModelRegistryEntry {
  id: string;
  provider: string;
  providerModel: string;
  name?: string;
  displayName?: string;
  availability?: string;
  available?: boolean;
  trainsOnPrompts?: boolean;
  capabilities: {
    contextWindow: number;
    maxOutputTokens: number;
    modalities: {
      input: { vision: boolean; audio: boolean; pdfNative: boolean };
      output: { image: boolean };
    };
    tools: {
      supported: boolean;
      agentic: boolean;
      structuredOutput: string;
      webSearch: boolean;
      toolProbeVerdict: string;
    };
    reasoning: { supported: boolean; effortLevels: readonly string[] };
    pricing: {
      inputPerMTok: number;
      outputPerMTok: number;
      cacheReadPerMTok?: number;
      cacheWritePerMTok?: number;
      cacheWrite5mPerMTok?: number;
      cacheWrite1hPerMTok?: number;
      costTier: 1 | 2 | 3;
      longContext?: { threshold: number; inclusive?: boolean; inputMultiplier: number; outputMultiplier: number } | null;
      source?: string;
    };
    latency: { tier: "fast" | "standard" | "slow" };
    lifecycle: { status: "current" | "legacy" | "deprecated" | "discovered"; replacedBy?: string | null; trainsOnPrompts?: boolean };
  };
}

export interface ExternalModelRegistryContract {
  resolveModelEntry?: (modelId: string) => ExternalModelRegistryEntry | null;
  selectFallbackModel?: (failedModelId: string, errorClass: string) => ExternalModelRegistryEntry | null;
  createModelCatalogPort?: () => {
    resolveModel(modelId: string): {
      id: string;
      provider: string;
      providerModel: string;
      displayName?: string;
      name?: string;
      contextWindow: number;
      maxOutputTokens: number;
      capabilities: {
        tools: boolean;
        toolsVerified?: boolean;
        verifiedTools?: boolean;
        structuredOutput: string | boolean;
        vision: boolean;
        audio: boolean;
        pdfNative?: boolean;
        pdf?: boolean;
        reasoning: boolean;
        effortLevels: readonly string[];
        webSearch: boolean;
        imageGen?: boolean;
      };
      pricing: {
        inputMicroUsdPerMTok: number;
        outputMicroUsdPerMTok: number;
        cacheReadMicroUsdPerMTok?: number;
        cacheWriteMicroUsdPerMTok?: number;
        cacheWrite5mMicroUsdPerMTok?: number;
        cacheWrite1hMicroUsdPerMTok?: number;
        longContext?: { threshold?: number; thresholdTokens?: number; inclusive?: boolean; inputMultiplier: number; outputMultiplier: number } | null;
        source?: string;
      };
      costTier?: 1 | 2 | 3;
      latencyTier?: "fast" | "standard" | "slow";
      status: "current" | "legacy" | "deprecated" | "discovered";
      replacedBy?: string | null;
      trainsOnPrompts?: boolean;
      availability?: string;
      available?: boolean;
    } | null;
    listCandidates(filter: { plan?: string; capabilities?: readonly string[]; allowTraining?: boolean }): readonly unknown[];
    priceFor(modelId: string, tier?: "standard" | "fast"): {
      inputMicroUsdPerMTok: number;
      outputMicroUsdPerMTok: number;
      cacheReadMicroUsdPerMTok?: number;
      cacheWriteMicroUsdPerMTok?: number;
      cacheWrite5mMicroUsdPerMTok?: number;
      cacheWrite1hMicroUsdPerMTok?: number;
      longContext?: { threshold?: number; thresholdTokens?: number; inclusive?: boolean; inputMultiplier: number; outputMultiplier: number } | null;
      source?: string;
    } | null;
  };
}

function normalizeEffortLevels(raw: readonly string[]): ReasoningEffort[] {
  return raw.filter((e): e is ReasoningEffort => (EFFORT_ORDER as readonly string[]).includes(e));
}

function mapExternalEntry(entry: ExternalModelRegistryEntry): ModelDescriptor {
  const c = entry.capabilities;
  return {
    id: entry.id,
    provider: entry.provider,
    providerModel: entry.providerModel,
    name: entry.displayName ?? entry.name ?? entry.id,
    contextWindow: c.contextWindow,
    maxOutputTokens: c.maxOutputTokens,
    capabilities: {
      vision: c.modalities.input.vision,
      audio: c.modalities.input.audio,
      pdf: c.modalities.input.pdfNative,
      tools: c.tools.supported && c.tools.agentic,
      verifiedTools: c.tools.toolProbeVerdict === "verified",
      structuredOutput: c.tools.structuredOutput !== "none",
      reasoning: c.reasoning.supported,
      effortLevels: normalizeEffortLevels(c.reasoning.effortLevels),
      webSearch: c.tools.webSearch,
      imageGen: c.modalities.output.image,
    },
    pricing: {
      inputMicroUsdPerMTok: toMicroUsdPerMTok(c.pricing.inputPerMTok),
      outputMicroUsdPerMTok: toMicroUsdPerMTok(c.pricing.outputPerMTok),
      ...(c.pricing.cacheReadPerMTok !== undefined
        ? { cacheReadMicroUsdPerMTok: toMicroUsdPerMTok(c.pricing.cacheReadPerMTok) }
        : {}),
      ...(c.pricing.cacheWritePerMTok !== undefined
        ? { cacheWriteMicroUsdPerMTok: toMicroUsdPerMTok(c.pricing.cacheWritePerMTok) }
        : {}),
      ...(c.pricing.cacheWrite5mPerMTok !== undefined
        ? { cacheWrite5mMicroUsdPerMTok: toMicroUsdPerMTok(c.pricing.cacheWrite5mPerMTok) }
        : {}),
      ...(c.pricing.cacheWrite1hPerMTok !== undefined
        ? { cacheWrite1hMicroUsdPerMTok: toMicroUsdPerMTok(c.pricing.cacheWrite1hPerMTok) }
        : {}),
      ...(c.pricing.longContext
        ? {
            longContext: {
              thresholdTokens: c.pricing.longContext.threshold,
              inclusive: c.pricing.longContext.inclusive,
              inputMultiplier: c.pricing.longContext.inputMultiplier,
              outputMultiplier: c.pricing.longContext.outputMultiplier,
            },
          }
        : {}),
      source: c.pricing.source ?? "model_registry",
    },
    costTier: c.pricing.costTier,
    latencyTier: c.latency.tier,
    status: c.lifecycle.status,
    replacedBy: c.lifecycle.replacedBy ?? null,
    trainsOnPrompts: entry.trainsOnPrompts ?? c.lifecycle.trainsOnPrompts,
    available: entry.available !== undefined ? entry.available : entry.availability !== "coming_soon" && entry.availability !== "health_check_failed",
  };
}

/**
 * Wraps `models-lead`'s dynamic model registry module into `ModelCatalogPort`,
 * gracefully falling back to the curated catalogue for missing entries.
 */
export function adaptModelRegistryContract(
  external: ExternalModelRegistryContract | null | undefined,
  fallback: ModelCatalogPort = createDefaultModelCatalogPort(),
): ModelCatalogPort {
  if (!external) return fallback;

  const port = typeof external.createModelCatalogPort === "function" ? external.createModelCatalogPort() : null;

  const mapDescriptor = (modelId: string): ModelDescriptor | null => {
    if (external.resolveModelEntry) {
      const entry = external.resolveModelEntry(modelId);
      if (entry) return mapExternalEntry(entry);
    }
    const raw = port?.resolveModel(modelId);
    if (!raw) return fallback.resolveModel(modelId);
    return {
      id: raw.id,
      provider: raw.provider,
      providerModel: raw.providerModel,
      name: raw.displayName ?? raw.name ?? raw.id,
      contextWindow: raw.contextWindow,
      maxOutputTokens: raw.maxOutputTokens,
      capabilities: {
        vision: raw.capabilities.vision,
        audio: raw.capabilities.audio,
        pdf: raw.capabilities.pdfNative ?? raw.capabilities.pdf ?? false,
        tools: raw.capabilities.tools,
        verifiedTools: raw.capabilities.toolsVerified ?? raw.capabilities.verifiedTools ?? false,
        structuredOutput:
          typeof raw.capabilities.structuredOutput === "boolean"
            ? raw.capabilities.structuredOutput
            : raw.capabilities.structuredOutput !== "none",
        reasoning: raw.capabilities.reasoning,
        effortLevels: normalizeEffortLevels(raw.capabilities.effortLevels),
        webSearch: raw.capabilities.webSearch,
        imageGen: raw.capabilities.imageGen ?? false,
      },
      pricing: {
        inputMicroUsdPerMTok: raw.pricing.inputMicroUsdPerMTok,
        outputMicroUsdPerMTok: raw.pricing.outputMicroUsdPerMTok,
        ...(raw.pricing.cacheReadMicroUsdPerMTok !== undefined
          ? { cacheReadMicroUsdPerMTok: raw.pricing.cacheReadMicroUsdPerMTok }
          : {}),
        ...(raw.pricing.cacheWriteMicroUsdPerMTok !== undefined
          ? { cacheWriteMicroUsdPerMTok: raw.pricing.cacheWriteMicroUsdPerMTok }
          : {}),
        ...(raw.pricing.cacheWrite5mMicroUsdPerMTok !== undefined
          ? { cacheWrite5mMicroUsdPerMTok: raw.pricing.cacheWrite5mMicroUsdPerMTok }
          : {}),
        ...(raw.pricing.cacheWrite1hMicroUsdPerMTok !== undefined
          ? { cacheWrite1hMicroUsdPerMTok: raw.pricing.cacheWrite1hMicroUsdPerMTok }
          : {}),
        ...(raw.pricing.longContext && (raw.pricing.longContext.thresholdTokens ?? raw.pricing.longContext.threshold) !== undefined
          ? {
              longContext: {
                thresholdTokens: (raw.pricing.longContext.thresholdTokens ?? raw.pricing.longContext.threshold)!,
                inclusive: raw.pricing.longContext.inclusive,
                inputMultiplier: raw.pricing.longContext.inputMultiplier,
                outputMultiplier: raw.pricing.longContext.outputMultiplier,
              },
            }
          : {}),
        source: raw.pricing.source ?? "model_registry",
      },
      costTier: raw.costTier ?? 2,
      latencyTier: raw.latencyTier ?? "standard",
      status: raw.status,
      replacedBy: raw.replacedBy ?? null,
      trainsOnPrompts: raw.trainsOnPrompts,
      available: raw.available !== undefined ? raw.available : raw.availability === "available" || raw.availability === undefined,
    };
  };

  return {
    resolveModel: mapDescriptor,
    listCandidates: (filter) => fallback.listCandidates(filter),
    priceFor(modelId, tier = "standard") {
      const p = port?.priceFor(modelId, tier);
      if (p) {
        return {
          inputMicroUsdPerMTok: p.inputMicroUsdPerMTok,
          outputMicroUsdPerMTok: p.outputMicroUsdPerMTok,
          ...(p.cacheReadMicroUsdPerMTok !== undefined ? { cacheReadMicroUsdPerMTok: p.cacheReadMicroUsdPerMTok } : {}),
          ...(p.cacheWriteMicroUsdPerMTok !== undefined ? { cacheWriteMicroUsdPerMTok: p.cacheWriteMicroUsdPerMTok } : {}),
          ...(p.cacheWrite5mMicroUsdPerMTok !== undefined ? { cacheWrite5mMicroUsdPerMTok: p.cacheWrite5mMicroUsdPerMTok } : {}),
          ...(p.cacheWrite1hMicroUsdPerMTok !== undefined ? { cacheWrite1hMicroUsdPerMTok: p.cacheWrite1hMicroUsdPerMTok } : {}),
          ...(p.longContext && (p.longContext.thresholdTokens ?? p.longContext.threshold) !== undefined
            ? {
                longContext: {
                  thresholdTokens: (p.longContext.thresholdTokens ?? p.longContext.threshold)!,
                  inclusive: p.longContext.inclusive,
                  inputMultiplier: p.longContext.inputMultiplier,
                  outputMultiplier: p.longContext.outputMultiplier,
                },
              }
            : {}),
          source: p.source ?? "model_registry",
        };
      }
      return mapDescriptor(modelId)?.pricing ?? fallback.priceFor(modelId, tier);
    },
    checkCapabilities: (modelId, req) =>
      evaluateModelCapabilities(mapDescriptor(modelId), req, fallback.listCandidates()),
    selectFallback: (failedModelId, errorClass, req) => {
      const extFallback = external.selectFallbackModel?.(failedModelId, errorClass);
      if (extFallback) return mapExternalEntry(extFallback);
      return fallback.selectFallback?.(failedModelId, errorClass, req) ?? null;
    },
  };
}

// ── Default Deterministic Planner / Router ──────────────────────────────────

export interface HarnessPlannerOptions {
  catalog?: ModelCatalogPort;
  routeOptions?: Partial<RouteInput>;
  preference?: AutoPreference;
  /** Optional model-backed plan builder; falls back to deterministic task-class scaffolding. */
  buildSteps?: (req: PlanRequest, signal: AbortSignal) => Promise<readonly HarnessPlanStep[]>;
}

/**
 * Generic fallback checklist titles produced by `deterministicStepsFor` when no
 * model-authored plan steps exist. Used to prevent static `0/3` boilerplate
 * checklists from leaking into user-visible chat/workspace activity streams.
 */
export const DETERMINISTIC_BOILERPLATE_STEP_TITLES: ReadonlySet<string> = new Set([
  "Inspect relevant files and existing tests",
  "Apply targeted edits while preserving invariants",
  "Verify changes with lint, typecheck, and test suite",
  "Gather required context and validate constraints",
  "Execute bounded tool actions under approval policy",
  "Verify deliverables against goal criteria",
  "Analyze request and constraints",
  "Produce verified response",
]);

/**
 * Returns true when every step in `steps` is a generic deterministic template
 * string rather than real model-authored plan steps.
 */
export function isBoilerplatePlanSteps(
  steps: readonly { title?: string; text?: string }[],
): boolean {
  if (steps.length === 0) return true;
  return steps.every((step) => {
    const label = (step.text ?? step.title ?? "").trim();
    return DETERMINISTIC_BOILERPLATE_STEP_TITLES.has(label);
  });
}

function deterministicStepsFor(req: PlanRequest): HarnessPlanStep[] {
  const complexity = classifyPromptComplexity(req.goal);
  const profile = classifyTask({
    message: req.goal,
    complexity,
    hasImages: req.hasImages,
    wantsWebSearch: req.wantsWebSearch,
    toolsOffered: req.toolsOffered.length,
    contextTokens: req.contextTokens,
  });

  if (req.mode === "code" || profile.needs.coding) {
    return [
      { id: "step-1", title: "Inspect relevant files and existing tests", status: "pending" },
      { id: "step-2", title: "Apply targeted edits while preserving invariants", status: "pending" },
      {
        id: "step-3",
        title: "Verify changes with lint, typecheck, and test suite",
        status: "pending",
        verificationHint: "Run configured build/lint/test checks before declaring completion.",
      },
    ];
  }
  if (req.mode === "work" || req.mode === "orbit" || profile.taskClass === "agentic") {
    return [
      { id: "step-1", title: "Gather required context and validate constraints", status: "pending" },
      { id: "step-2", title: "Execute bounded tool actions under approval policy", status: "pending" },
      { id: "step-3", title: "Verify deliverables against goal criteria", status: "pending" },
    ];
  }
  return [
    { id: "step-1", title: "Analyze request and constraints", status: "pending" },
    { id: "step-2", title: "Produce verified response", status: "pending" },
  ];
}

export function createHarnessPlanner(options: HarnessPlannerOptions = {}): HarnessPlanner {
  const catalog = options.catalog ?? createDefaultModelCatalogPort();
  let seq = 0;

  return {
    async plan(req: PlanRequest, signal: AbortSignal): Promise<HarnessPlan> {
      if (signal.aborted) {
        throw new DOMException("Planning cancelled.", "AbortError");
      }

      const planId = `plan_${++seq}`;
      const steps = options.buildSteps ? [...(await options.buildSteps(req, signal))] : deterministicStepsFor(req);

      // Explicit model selection path (honours user's direct model pick when compatible)
      if (req.requestedModelId && req.requestedModelId !== "auto") {
        const explicit = catalog.resolveModel(req.requestedModelId);
        if (explicit) {
          const check = evaluateModelCapabilities(explicit, {
            vision: req.hasImages,
            tools: req.toolsOffered.length > 0,
            verifiedTools: req.preferVerifiedTools,
            structuredOutput: req.structuredOutput,
            minContextTokens: req.contextTokens,
            requestedEffort: req.requestedEffort ?? null,
          });
          const fallback = catalog.selectFallback?.(explicit.id, "capacity", {
            vision: req.hasImages,
            tools: req.toolsOffered.length > 0,
            noTraining: true,
          });
          const route: HarnessRouteSummary = {
            modelId: explicit.id,
            provider: explicit.provider,
            effort: check.clampedEffort,
            expectedCostMicroUsd: Math.round(
              ((req.contextTokens + 1_200) * explicit.pricing.inputMicroUsdPerMTok +
                1_200 * explicit.pricing.outputMicroUsdPerMTok) /
                1_000_000,
            ),
            reasons: check.compatible
              ? ["Explicit model selected"]
              : [`Explicit model selected (missing: ${check.missing.join(", ")})`],
            alternates: fallback ? [fallback.id] : [],
            degraded: null,
          };
          return { planId, objective: req.goal, steps, route };
        }
      }

      // Auto Router 2.0 decision path
      try {
        const decision = routeAuto({
          message: req.goal,
          plan: (req.planTier as Plan | undefined) ?? "PRO",
          hasImages: req.hasImages,
          wantsWebSearch: req.wantsWebSearch,
          toolsOffered: req.toolsOffered.length,
          contextTokens: req.contextTokens,
          preference: options.preference,
          remainingBudgetMicroUsd: req.budgetRemaining.maxCostMicroUsd ?? null,
          ...options.routeOptions,
        });
        const route: HarnessRouteSummary = {
          modelId: decision.model.id,
          provider: decision.model.provider,
          effort: decision.reasoningEffort,
          expectedCostMicroUsd: decision.factors.cost.expectedMicroUsd,
          reasons: decision.reasons,
          alternates: decision.alternates.map((m) => m.id),
          degraded: decision.degraded,
        };
        return { planId, objective: req.goal, steps, route };
      } catch {
        // Fallback when Auto Router has no configured live provider keys (e.g. offline test / local custom catalog)
        const candidates = catalog.listCandidates({
          allowTraining: false,
          capabilities: [
            ...(req.hasImages ? (["vision"] as const) : []),
            ...(req.toolsOffered.length > 0 ? (["tools"] as const) : []),
          ],
        });
        const pick = candidates[0] ?? catalog.listCandidates({ includeUnavailable: true })[0];
        if (!pick) {
          throw new Error("No eligible model available in catalog.");
        }
        const route: HarnessRouteSummary = {
          modelId: pick.id,
          provider: pick.provider,
          effort: req.requestedEffort ?? (pick.capabilities.reasoning ? "medium" : null),
          expectedCostMicroUsd: Math.round(
            ((req.contextTokens + 1_200) * pick.pricing.inputMicroUsdPerMTok +
              1_200 * pick.pricing.outputMicroUsdPerMTok) /
              1_000_000,
          ),
          reasons: ["Fallback catalog selection (no live provider keys configured)"],
          alternates: candidates.slice(1, 3).map((c) => c.id),
          degraded: "all_providers_unavailable",
        };
        return { planId, objective: req.goal, steps, route };
      }
    },

    async revise(current: HarnessPlan, feedback: string): Promise<HarnessPlan> {
      const nextStepId = `step-rev-${current.steps.length + 1}`;
      return {
        ...current,
        steps: [
          ...current.steps,
          {
            id: nextStepId,
            title: `Address feedback: ${feedback.trim().slice(0, 140)}`,
            status: "pending",
          },
        ],
      };
    },
  };
}
