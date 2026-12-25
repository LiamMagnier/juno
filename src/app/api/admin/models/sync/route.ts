import { NextResponse } from "next/server";
import { getOwnerUser } from "@/lib/admin";
import { rateLimit } from "@/lib/rate-limit";
import { MODEL_LIST } from "@/lib/models";
import { loadModelCapabilityMap } from "@/lib/model-capability";
import { providerHealthy } from "@/lib/provider-health";
import { syncModelRegistry, summarizeRegistrySnapshot } from "@/lib/model-registry/service";
import { REGISTRY_PROVIDER_VALUES, type RegistryProviderId } from "@/lib/model-registry/schema";

export const runtime = "nodejs";

const VALID_PROVIDERS = new Set<string>(REGISTRY_PROVIDER_VALUES);

/**
 * Owner-only dynamic model registry synchronization endpoint.
 *
 * Explicitly runs provider discovery adapters, reconciles against curated +
 * probe evidence, and atomically persists the L1/L2 cache snapshot. Never
 * echoes API keys, request headers, or raw provider error bodies.
 */
export async function POST(request: Request) {
  const owner = await getOwnerUser();
  if (!owner) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const limit = await rateLimit({ key: `admin:models:sync:${owner.id}`, limit: 15, windowSec: 600 }).catch(() => ({
    success: true,
    remaining: 15,
    resetAt: new Date(Date.now() + 600_000),
  }));
  if (!limit.success) {
    return NextResponse.json({ error: "Too many sync requests. Try again shortly." }, { status: 429 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    providers?: unknown;
    dryRun?: unknown;
    includeDiscovered?: unknown;
  };

  let providers: RegistryProviderId[] | undefined;
  if (Array.isArray(body.providers)) {
    const filtered = body.providers
      .filter((p): p is string => typeof p === "string")
      .map((p) => p.trim().toLowerCase())
      .filter((p): p is RegistryProviderId => VALID_PROVIDERS.has(p));
    if (filtered.length > 0) providers = filtered;
  }

  const dryRun = body.dryRun === true;
  const includeDiscovered = body.includeDiscovered !== false;

  const existingProbes = await loadModelCapabilityMap(MODEL_LIST.map((m) => m.id)).catch(() => new Map());
  const outcome = await syncModelRegistry({
    providers,
    dryRun,
    includeDiscovered,
    probes: existingProbes,
    isProviderHealthy: providerHealthy,
  });

  return NextResponse.json(
    {
      registry: summarizeRegistrySnapshot(outcome.snapshot),
      previousVersion: outcome.previousVersion,
      changed: outcome.changed,
      persisted: outcome.persisted,
      diff: outcome.diff,
      providers: outcome.snapshot.providers,
      entryCount: outcome.snapshot.entries.length,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
