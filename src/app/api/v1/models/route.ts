import { chatSearchAvailable } from "@/lib/web/search";
import { providerAccountUsable } from "@/lib/provider-health";
import { apiV1Json } from "@/lib/api-v1";
import { loadSelectableModels, nativeModelCatalog } from "@/lib/model-catalog-api";
import { sortModelsForDisplay } from "@/lib/model-metrics";
import { getCurrentUser } from "@/lib/session";
import { getUserPlan } from "@/lib/usage";
import { loadModelCapabilityMap, nativeModelCapabilityVerdicts } from "@/lib/model-capability";
import { getRegistrySnapshot, summarizeRegistrySnapshot } from "@/lib/model-registry/service";

export const runtime = "nodejs";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return apiV1Json({ error: { code: "unauthenticated", message: "Authentication is required.", retryable: false, retryAfterMs: null } }, { status: 401 });
  // Plan-aware: a model this account cannot call comes back as `requires_plan`
  // so a client can explain it, instead of offering a selection /api/chat would
  // silently swap out. Order is the web selector's order (lab, intelligence, …)
  // and clients render it verbatim, so every surface lists models identically.
  const [models, plan] = await Promise.all([
    loadSelectableModels().then(sortModelsForDisplay),
    getUserPlan(user.id),
  ]);
  const capabilityProbes = await loadModelCapabilityMap(models.map((model) => model.id));
  // Account faults only (`providerAccountUsable`): the apps load this once per
  // start, and a short hold for server errors would strand a lab until the next.
  const catalog = nativeModelCatalog(models, plan, nativeModelCapabilityVerdicts(models, capabilityProbes), { alevrSearch: chatSearchAvailable(), providerHealthy: providerAccountUsable });

  // Strictly additive, Swift-Codable-safe enrichment: manifestVersion and
  // contractDigest stay bit-identical to /api/v1/bootstrap so native clients
  // never enter a manifest refetch loop.
  const snapshot = await getRegistrySnapshot({
    probes: capabilityProbes,
    isProviderHealthy: providerAccountUsable,
  });
  const byId = new Map(snapshot.entries.map((entry) => [entry.id, entry]));
  const enrichedModels = catalog.models.map((item) => {
    const entry = byId.get(item.id);
    if (!entry) return item;
    return {
      ...item,
      maxOutputTokens: entry.capabilities.maxOutputTokens,
      structuredOutput: entry.capabilities.tools.structuredOutput,
      latencyTier: entry.capabilities.latency.tier,
      registryOrigin: entry.origin,
      newlySynced: entry.provenance.newlySynced,
    };
  });

  return apiV1Json(
    {
      ...catalog,
      models: enrichedModels,
      registry: summarizeRegistrySnapshot(snapshot),
      generatedAt: new Date().toISOString(),
    },
    {
      // The digest now varies with the account's plan; the cache was already
      // private, which is what keeps that per-account ETag correct.
      headers: { ETag: `"${catalog.contractDigest}"`, "Cache-Control": "private, max-age=300" },
    },
  );
}
