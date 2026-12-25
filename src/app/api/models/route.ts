import { chatSearchAvailable } from "@/lib/web/search";
import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { loadSelectableModels, nativeModelCatalog, withAvailability } from "@/lib/model-catalog-api";
import { sortModelsForDisplay } from "@/lib/model-metrics";
import { loadModelCapabilityMap, nativeModelCapabilityVerdicts } from "@/lib/model-capability";
import { providerHealthy } from "@/lib/provider-health";
import {
  enrichModelsWithRegistry,
  getRegistrySnapshot,
  summarizeRegistrySnapshot,
} from "@/lib/model-registry/service";

export const runtime = "nodejs";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  // Order [lab asc, intelligence desc, released desc, name asc] so the Mac app —
  // which trusts /api/models order verbatim — matches the web UI.
  const models = sortModelsForDisplay(await loadSelectableModels());
  const capabilityProbes = await loadModelCapabilityMap(models.map((model) => model.id));
  const verdicts = nativeModelCapabilityVerdicts(models, capabilityProbes);
  const availableModels = withAvailability(models, verdicts, providerHealthy);

  // Read-only registry enrichment (zero network I/O; falls back safely to curated baseline).
  const snapshot = await getRegistrySnapshot({
    probes: capabilityProbes,
    isProviderHealthy: providerHealthy,
  });
  const enrichedModels = enrichModelsWithRegistry(availableModels, snapshot);

  // Additive metadata lets older web clients keep consuming the existing model
  // shape while native clients use the explicit v1 representation.
  return NextResponse.json({
    // The same availability the native manifest publishes, so the web picker
    // disables exactly the models the Mac and iOS pickers disable.
    models: enrichedModels,
    manifestVersion: nativeModelCatalog(models, undefined, verdicts, { alevrSearch: chatSearchAvailable(), providerHealthy }).manifestVersion,
    registry: summarizeRegistrySnapshot(snapshot),
  });
}
