import { getModelMetrics, withSupersededMarked } from "@/lib/model-metrics";
import { GEN_MODELS, MODELS, type ModelInfo } from "@/lib/models";
import type { ModelCapabilityProbe } from "@prisma/client";
import { modelCanRoute } from "@/lib/model-capability";
import { isWorkCapableModel } from "@/lib/work/models";
import { configuredProviders, PROVIDERS } from "@/lib/providers";
import { ensureProviderHealthFresh, providerHealthy } from "@/lib/provider-health";
import { isVideoGenSupported } from "@/lib/video-gen";
import { isAudioGenSupported } from "@/lib/audio-gen-core";

// The native manifest builder lives in its own module so the manifest shape
// stays pure and directly testable.
export { nativeModelCatalog } from "@/lib/native-model-manifest";

export async function loadAvailableModels(): Promise<ModelInfo[]> {
  // Refresh stale provider verdicts in the background. Never awaited: this
  // function is on the critical path of /api/v1/bootstrap, and probing 14
  // providers inline would stall app load.
  ensureProviderHealthFresh();

  const configured = new Set(configuredProviders());
  // Curated chat models only. Providers' live /models lists used to be merged
  // in here with guessed metadata; that is gone — a model reaches the pickers
  // only once it has a hand-written entry in models.ts, read from its docs.
  const chat = Object.values(MODELS).filter((model) => model.modality === "chat" && configured.has(model.provider));
  const generated = GEN_MODELS.filter((model) => configured.has(model.provider) && (model.modality !== "video" || isVideoGenSupported(model)) && (model.modality !== "audio" || isAudioGenSupported(model)));
  const byId = new Map<string, ModelInfo>();
  for (const model of [...chat, ...generated]) byId.set(model.id, model);
  // Every configured lab is listed, INCLUDING one whose account is out of
  // credit or whose key is rejected.
  //
  // This used to end in `.filter((model) => providerHealthy(model.provider))`,
  // on the reasoning that a model which cannot answer should not be offered.
  // What that produced was worse than the problem: an unfunded Anthropic
  // account deleted Claude — every model, on the website, on iOS and on macOS
  // at once — with no message anywhere saying why, because the manifest has no
  // way to say "this lab is down" (availability is available|coming_soon|
  // requires_plan). A whole lab silently ceasing to exist reads as a bug in
  // Juno, not as a billing state of one provider account, and it is not
  // recoverable from the UI: the models are simply gone.
  //
  // Health did not stop being useful, it stopped being a *filter*. It still
  // reports through /api/health, still alerts an operator on the down/recovered
  // transition (and mails when the lab serves a default model), still marks
  // `unavailableReason` on the pickers' catalog (`withAvailability` below) and
  // `available` on the runner catalog, and Auto still routes around a dead
  // provider. What /api/chat does NOT do is reroute an explicit choice: a
  // model the reader picked is a routing contract (model-selection.ts,
  // `allowSubstitution`), so that turn goes to the chosen lab and fails with
  // a neutral message, and the error card offers one other model as an
  // explicit, one-click choice. A brand-new chat whose default is marked
  // unavailable starts on Auto instead (src/lib/chat/initial-model.ts).
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * The catalog the model pickers are handed: every configured lab, every model
 * still being served, with the newest of each product line current and the
 * older generations marked so the UI files them under "Past models".
 *
 * Split from `loadAvailableModels` because the two audiences differ. A picker
 * wants a catalog it can group; the cloud runner wants it flat, because a task
 * already running was pinned to whatever model it started with and the marking
 * would tell it nothing it can act on.
 *
 * This used to *prune* to one model per line, which needed a `keepIds` escape
 * hatch so an account whose saved default had been superseded did not get a
 * blank settings dropdown. Marking removes the need for both: nothing is
 * withheld, so every stored selection is still in the list — under the
 * disclosure, where it belongs.
 */
export async function loadSelectableModels(): Promise<ModelInfo[]> {
  return withSupersededMarked(await loadAvailableModels());
}

/**
 * Mark each model the deployment cannot serve right now with
 * `unavailableReason`, using the same two signals the native manifest turns
 * into `health_check_failed`: the lab's cached health verdict and the model's
 * own capability probe. Listed, not removed (see `loadAvailableModels` for why
 * a lab must never silently vanish); the web picker renders these disabled.
 */
export function withAvailability(
  models: ModelInfo[],
  verdicts: ReadonlyMap<string, { allowed: boolean }>,
  isProviderHealthy: (provider: ModelInfo["provider"]) => boolean,
): ModelInfo[] {
  return models.map((model) => {
    if (model.comingSoon) return model;
    if (!isProviderHealthy(model.provider)) return { ...model, unavailableReason: "provider_unhealthy" as const };
    if (verdicts.get(model.id)?.allowed === false) return { ...model, unavailableReason: "model_health_check" as const };
    return model;
  });
}

/**
 * The backend model catalog in the shape `@juno/agent-core`'s proxy provider
 * expects (BackendConfig.models — see runner/agent-core/src/providers/proxy.ts).
 * Built from the SAME server source the Mac app consumes (loadAvailableModels),
 * so the cloud runner and the native host bill/route identically.
 *
 * `provider` is the path segment under /api/agent; `model` is the id sent to the
 * provider API. Chat models only, and never Responses-only entries (the proxy
 * provider speaks /chat/completions or /v1/messages, not the Responses API).
 */
export interface BackendAgentModel {
  provider: string;
  providerName: string;
  kind: "anthropic" | "openai";
  model: string;
  label: string;
  available: boolean;
  vision: boolean;
  contextWindow: number;
  api?: "chat" | "responses";
}

export function backendAgentCatalog(
  models: ModelInfo[],
  capabilities?: ReadonlyMap<string, Pick<ModelCapabilityProbe, "status" | "checkedAt" | "expiresAt" | "probeVersion">>,
): BackendAgentModel[] {
  return models
    // `isWorkCapableModel`, called rather than copied.
    //
    // These two filters were already documented as drawing the same line —
    // Code and Work are both agent loops, and a model that will not call a
    // tool is useless to either — but they were two literals, so when Work
    // gained the `agenticTools` clause this one silently kept routing Code
    // sessions to models that answer in prose. Sharing the function is what
    // makes the next clause reach both without anybody remembering to.
    .filter(isWorkCapableModel)
    .map((model) => {
      const metrics = getModelMetrics(model);
      return {
        provider: model.provider,
        providerName: PROVIDERS[model.provider].label,
        kind: PROVIDERS[model.provider].kind,
        model: model.providerModel,
        label: model.name,
        // The runner is the one consumer that still wants the health verdict as
        // a value: it picks a provider to route a whole task through with no
        // user present to warn, so advertising a lab whose account is dead
        // would burn a task on a guaranteed 401. It was hardcoded `true` back
        // when loadAvailableModels had already dropped unhealthy providers;
        // now that the catalog lists them, the flag has to carry the fact.
        // A provider health verdict answers "is the lab answering?"; the
        // capability probe answers "does this exact model id answer in the
        // protocol the runner speaks?". Both must be true before a runner
        // treats the entry as selectable. The optional map preserves the pure
        // catalog contract for callers that only need its shape.
        available: providerHealthy(model.provider) && (capabilities ? modelCanRoute(model, capabilities) : true),
        vision: model.vision,
        contextWindow: model.contextWindow ?? metrics.contextTokens,
        ...(model.api ? { api: model.api } : {}),
      };
    });
}
