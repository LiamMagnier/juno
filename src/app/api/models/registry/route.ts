import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { getUserPlan } from "@/lib/usage";
import { loadModelCapabilityMap } from "@/lib/model-capability";
import { providerHealthy } from "@/lib/provider-health";
import { configuredProviders } from "@/lib/providers";
import { canUseModel } from "@/lib/plans";
import { getRegistrySnapshot } from "@/lib/model-registry/service";
import { isFirstPartyProvider } from "@/lib/model-registry/normalizer";
import type { ModelRegistryEntry } from "@/lib/model-registry/schema";

export const runtime = "nodejs";

/**
 * Authenticated read endpoint for the normalized dynamic model registry.
 *
 * Strictly read-only (zero provider network I/O on user request paths). Filters
 * first-party entries to configured providers and reflects the user's plan
 * (`requires_plan` when above plan) while exposing normalized capabilities,
 * compatibility badges, lifecycle metadata, and sync/fallback provenance.
 */
export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const includeDiscovered = url.searchParams.get("includeDiscovered") !== "0";
  const includeUnconfigured = url.searchParams.get("allProviders") === "1";

  const [plan, initialSnapshot] = await Promise.all([
    getUserPlan(user.id),
    getRegistrySnapshot({ includeDiscovered }),
  ]);

  const modelIds = initialSnapshot.entries.map((e) => e.id);
  const probes = await loadModelCapabilityMap(modelIds).catch(() => new Map());

  const snapshot = await getRegistrySnapshot({
    probes,
    isProviderHealthy: providerHealthy,
    includeDiscovered,
  });

  const configured = new Set<string>(configuredProviders());
  const entries: ModelRegistryEntry[] = snapshot.entries
    .filter((entry) => {
      if (includeUnconfigured) return true;
      if (isFirstPartyProvider(entry.provider)) return configured.has(entry.provider);
      return true;
    })
    .map((entry) => {
      if (
        entry.availability === "available" &&
        isFirstPartyProvider(entry.provider) &&
        !canUseModel(plan, entry.id)
      ) {
        return { ...entry, availability: "requires_plan" as const };
      }
      return entry;
    });

  const responsePayload = {
    ...snapshot,
    entries,
  };

  return NextResponse.json(responsePayload, {
    headers: {
      ETag: `"${snapshot.snapshotVersion}-${plan.toLowerCase()}"`,
      "Cache-Control": "private, max-age=60",
    },
  });
}
