import { createHash } from "node:crypto";
import { decideModelCapability, type ModelCapabilityEvidence } from "@/lib/model-capability-policy";
import { sortModelsForDisplay } from "@/lib/model-metrics";
import { CURATED_CHAT_MODELS, CURATED_GEN_MODELS, hasRetired, RETIRED_MODELS, type ModelInfo } from "@/lib/models";
import { toolCallingVerdict } from "@/lib/model-tool-probe";
import { PROVIDER_LIST, type Provider } from "@/lib/providers";
import type { AdapterDiscoveryResult } from "./adapters";
import { isFirstPartyProvider, normalizeCuratedModel, normalizeDiscoveredModel } from "./normalizer";
import {
  REGISTRY_SCHEMA_VERSION,
  type DiscoveredModelRaw,
  type ModelRegistryEntry,
  type ProviderSyncRecord,
  type RegistryMode,
  type RegistrySnapshot,
} from "./schema";

export const DEFAULT_REGISTRY_TTL_MS = 15 * 60 * 1000;
export const DEFAULT_MAX_STALE_MS = 24 * 60 * 60 * 1000;
export const NEWLY_SYNCED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export interface ProbeEvidenceInput {
  status: string;
  checkedAt: Date | null;
  expiresAt: Date | null;
  probeVersion: number;
  evidence?: unknown;
}

export interface ReconcileInput {
  now?: Date;
  today?: string;
  ttlMs?: number;
  maxStaleMs?: number;
  curatedModels?: readonly ModelInfo[];
  discoveryResults?: readonly AdapterDiscoveryResult[];
  previousSnapshot?: RegistrySnapshot | null;
  probes?: ReadonlyMap<string, ProbeEvidenceInput>;
  isProviderHealthy?: (provider: Provider) => boolean;
  configuredProviders?: ReadonlySet<string>;
  /** Include uncurated newly discovered models in the reconciled snapshot (default true). */
  includeDiscovered?: boolean;
  /** Explicit fallback reason when caller could not run live discovery. */
  fallbackReason?: string | null;
}

function isWithinNewlySyncedWindow(firstSeenIso: string, nowMs: number): boolean {
  const seen = Date.parse(firstSeenIso);
  if (!Number.isFinite(seen)) return false;
  return nowMs - seen <= NEWLY_SYNCED_WINDOW_MS;
}

/** Compute a deterministic, order-independent SHA-256 snapshot version tag (`reg-v1-<16 hex>`). */
export function computeSnapshotVersion(entries: readonly ModelRegistryEntry[]): string {
  const canonical = [...entries]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((e) => ({
      id: e.id,
      provider: e.provider,
      providerModel: e.providerModel,
      origin: e.origin,
      availability: e.availability,
      badges: e.badges,
      capabilities: e.capabilities,
    }));
  const digest = createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
  return `reg-v1-${digest.slice(0, 16)}`;
}

function providerOrderIndex(provider: string): number {
  const idx = (PROVIDER_LIST as readonly string[]).indexOf(provider);
  return idx === -1 ? PROVIDER_LIST.length + 1 : idx;
}

/** Deterministic canonical sort: curated display order first, then discovered/custom by provider + id. */
function sortRegistryEntries(
  entries: ModelRegistryEntry[],
  curatedOrder: ReadonlyMap<string, number>,
): ModelRegistryEntry[] {
  return [...entries].sort((a, b) => {
    const pDelta = providerOrderIndex(a.provider) - providerOrderIndex(b.provider);
    if (pDelta !== 0) return pDelta;
    const oA = a.origin === "curated" ? 0 : 1;
    const oB = b.origin === "curated" ? 0 : 1;
    if (oA !== oB) return oA - oB;
    const rA = curatedOrder.get(a.id);
    const rB = curatedOrder.get(b.id);
    if (rA !== undefined && rB !== undefined && rA !== rB) return rA - rB;
    return a.id.localeCompare(b.id);
  });
}

function toProbeEvidence(row: ProbeEvidenceInput | undefined): ModelCapabilityEvidence | null {
  if (!row) return null;
  return {
    status: row.status === "passed" ? "passed" : "failed",
    checkedAt: row.checkedAt,
    expiresAt: row.expiresAt,
    probeVersion: row.probeVersion,
  };
}

/**
 * Deterministically reconcile:
 *   1. Hand-curated baseline (`CURATED_CHAT_MODELS` + `CURATED_GEN_MODELS`, excluding retired rows),
 *   2. Freshly discovered provider records (`discoveryResults`),
 *   3. Last-known-good cached discovered records for transiently failing providers (within `maxStaleMs`),
 *   4. Persisted probe verdicts (`ModelCapabilityProbe`) and provider health,
 * into a versioned `RegistrySnapshot`.
 *
 * Guarantees:
 *   - Curated models never lose verified pricing/reasoning/lifecycle facts to heuristics.
 *   - Newly discovered first-party models are fail-closed (`unverified_discovery`) until probed.
 *   - Retired ids (`RETIRED_MODELS` or past `retiresOn`) never re-enter as active entries.
 *   - Offline/unconfigured/all-error runs safely produce `mode: "curated_fallback"` with `fallbackUsed: true`.
 */
export function reconcileRegistry(input: ReconcileInput = {}): RegistrySnapshot {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const nowMs = now.getTime();
  const today = input.today ?? nowIso.slice(0, 10);
  const ttlMs = input.ttlMs ?? DEFAULT_REGISTRY_TTL_MS;
  const maxStaleMs = input.maxStaleMs ?? DEFAULT_MAX_STALE_MS;
  const includeDiscovered = input.includeDiscovered !== false;
  const isProviderHealthy = input.isProviderHealthy ?? (() => true);

  const rawCurated = input.curatedModels ?? [...CURATED_CHAT_MODELS, ...CURATED_GEN_MODELS];
  const liveCurated = sortModelsForDisplay(rawCurated.filter((m) => !hasRetired(m, today)));
  const curatedById = new Map<string, ModelInfo>(liveCurated.map((m) => [m.id, m]));
  const curatedOrder = new Map<string, number>(liveCurated.map((m, i) => [m.id, i]));
  const retiredIds = new Set<string>([
    ...Object.keys(RETIRED_MODELS),
    ...rawCurated.filter((m) => hasRetired(m, today)).map((m) => m.id),
  ]);

  const previousById = new Map<string, ModelRegistryEntry>(
    (input.previousSnapshot?.entries ?? []).map((e) => [e.id, e]),
  );

  // Index fresh discoveries by canonical `provider:providerModel`.
  const discoveredById = new Map<string, DiscoveredModelRaw>();
  const providerRecords: Record<string, ProviderSyncRecord> = {};
  const discoveryResults = input.discoveryResults ?? [];
  let anyLiveSuccess = false;
  let anyProviderError = false;

  for (const res of discoveryResults) {
    if (res.status === "ok") {
      anyLiveSuccess = true;
      for (const m of res.models) {
        const id = `${m.provider}:${m.providerModel}`;
        if (retiredIds.has(id)) continue;
        if (!discoveredById.has(id)) discoveredById.set(id, m);
      }
      providerRecords[res.provider] = {
        status: "ok",
        modelCount: res.models.length,
        newlyDiscovered: 0,
        lastSyncedAt: nowIso,
        errorCode: null,
      };
    } else if (res.status === "error") {
      anyProviderError = true;
      const prevProv = input.previousSnapshot?.providers[res.provider];
      const prevSyncedMs = prevProv?.lastSyncedAt ? Date.parse(prevProv.lastSyncedAt) : NaN;
      const canUseCached = Number.isFinite(prevSyncedMs) && nowMs - prevSyncedMs <= maxStaleMs;
      providerRecords[res.provider] = {
        status: canUseCached ? "cached" : "error",
        modelCount: prevProv?.modelCount ?? 0,
        newlyDiscovered: 0,
        lastSyncedAt: prevProv?.lastSyncedAt ?? null,
        errorCode: res.errorCode ?? "sync_failed",
      };
    } else {
      providerRecords[res.provider] = {
        status: res.status,
        modelCount: 0,
        newlyDiscovered: 0,
        lastSyncedAt: input.previousSnapshot?.providers[res.provider]?.lastSyncedAt ?? null,
        errorCode: res.errorCode,
      };
    }
  }

  // Ensure every first-party provider appears in the provider status map.
  for (const provider of PROVIDER_LIST) {
    if (!providerRecords[provider]) {
      const configured = input.configuredProviders ? input.configuredProviders.has(provider) : false;
      providerRecords[provider] = {
        status: configured ? "skipped" : "unconfigured",
        modelCount: liveCurated.filter((m) => m.provider === provider).length,
        newlyDiscovered: 0,
        lastSyncedAt: input.previousSnapshot?.providers[provider]?.lastSyncedAt ?? null,
        errorCode: null,
      };
    }
  }

  const entries: ModelRegistryEntry[] = [];

  // 1. Reconcile curated models (curated always stays authoritative for pricing/reasoning/lifecycle).
  for (const model of liveCurated) {
    const discovered = discoveredById.get(model.id);
    const probeRow = input.probes?.get(model.id);
    const probeDecision = decideModelCapability(model, false, toProbeEvidence(probeRow), now);
    const healthy = isProviderHealthy(model.provider);
    const toolVerdict = toolCallingVerdict(probeRow?.evidence ?? null, now);
    const prev = previousById.get(model.id);

    let availability: ModelRegistryEntry["availability"] = "available";
    let unavailableReason: ModelRegistryEntry["unavailableReason"] = null;
    if (model.comingSoon) {
      availability = "coming_soon";
    } else if (!healthy) {
      availability = "health_check_failed";
      unavailableReason = "provider_unhealthy";
    } else if (!probeDecision.allowed) {
      availability = "health_check_failed";
      unavailableReason = "model_health_check";
    }

    const firstSeenAt = prev?.provenance.firstSeenAt ?? (model.released ? `${model.released}-01T00:00:00.000Z` : nowIso);
    const lastSyncedAt = discovered ? nowIso : (prev?.provenance.lastSyncedAt ?? nowIso);
    const newlySynced = prev ? prev.provenance.newlySynced && isWithinNewlySyncedWindow(firstSeenAt, nowMs) : false;

    entries.push(
      normalizeCuratedModel(model, {
        nowIso,
        firstSeenAt,
        lastSyncedAt,
        newlySynced,
        discoveredMaxOutput: discovered?.maxOutputTokens,
        discoveredContextWindow: discovered?.contextWindow,
        toolProbeVerdict: toolVerdict,
        verifiedProbeAt: probeRow?.status === "passed" && probeRow.checkedAt ? probeRow.checkedAt.toISOString() : null,
        availability,
        unavailableReason,
        source: discovered ? `${discovered.source}+curated` : "curated:models.ts",
      }),
    );
  }

  // 2. Reconcile uncurated discovered models (fail-closed until verified by probe).
  if (includeDiscovered) {
    const seenDiscovered = new Set<string>();
    for (const [id, raw] of [...discoveredById.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (curatedById.has(id) || retiredIds.has(id)) continue;
      seenDiscovered.add(id);

      const probeRow = input.probes?.get(id);
      const probeDecision = decideModelCapability({ id }, true, toProbeEvidence(probeRow), now);
      const toolVerdict = toolCallingVerdict(probeRow?.evidence ?? null, now);
      const prev = previousById.get(id);
      const firstSeenAt = prev?.provenance.firstSeenAt ?? nowIso;
      const newlySynced = isWithinNewlySyncedWindow(firstSeenAt, nowMs);

      const entry = normalizeDiscoveredModel(raw, {
        nowIso,
        firstSeenAt,
        lastSyncedAt: nowIso,
        newlySynced,
        probeAllowed: probeDecision.allowed && (!isFirstPartyProvider(raw.provider) || isProviderHealthy(raw.provider)),
        verifiedProbeAt: probeRow?.status === "passed" && probeRow.checkedAt ? probeRow.checkedAt.toISOString() : null,
        toolProbeVerdict: toolVerdict,
      });
      entries.push(entry);

      if (providerRecords[raw.provider]) {
        providerRecords[raw.provider].newlyDiscovered += 1;
      }
    }

    // 3. Retain last-known-good discovered entries for providers whose live call failed within grace window.
    if (input.previousSnapshot) {
      for (const prev of input.previousSnapshot.entries) {
        if (prev.origin === "curated") continue;
        if (curatedById.has(prev.id) || retiredIds.has(prev.id) || seenDiscovered.has(prev.id)) continue;
        const provState = providerRecords[prev.provider];
        if (!provState || provState.status !== "cached") continue;

        const retainedBadges = prev.badges.includes("fallback") ? prev.badges : [...prev.badges, "fallback" as const];
        entries.push({
          ...prev,
          availability: prev.availability === "available" ? "fallback" : prev.availability,
          badges: retainedBadges,
        });
      }
    }
  }

  // Update per-provider reconciled counts cleanly.
  const counts = new Map<string, number>();
  for (const entry of entries) {
    counts.set(entry.provider, (counts.get(entry.provider) ?? 0) + 1);
  }
  for (const [provider, rec] of Object.entries(providerRecords)) {
    rec.modelCount = counts.get(provider) ?? rec.modelCount;
  }

  const sortedEntries = sortRegistryEntries(entries, curatedOrder);
  const snapshotVersion = computeSnapshotVersion(sortedEntries);

  let mode: RegistryMode;
  let fallbackUsed = false;
  let fallbackReason: string | null = input.fallbackReason ?? null;

  if (anyLiveSuccess) {
    mode = "live";
    if (anyProviderError) {
      fallbackUsed = true;
      fallbackReason = fallbackReason ?? "partial_provider_fallback";
    }
  } else if (
    input.previousSnapshot &&
    input.previousSnapshot.syncedAt &&
    nowMs - Date.parse(input.previousSnapshot.syncedAt) <= maxStaleMs
  ) {
    mode = "cached";
    fallbackUsed = anyProviderError || Boolean(fallbackReason);
    fallbackReason = fallbackReason ?? (anyProviderError ? "provider_sync_failed_using_cache" : null);
  } else {
    mode = "curated_fallback";
    fallbackUsed = true;
    fallbackReason =
      fallbackReason ??
      (anyProviderError ? "all_providers_failed" : "no_live_providers_synced");
  }

  const syncedAt = anyLiveSuccess ? nowIso : (input.previousSnapshot?.syncedAt ?? null);
  const stale = syncedAt ? nowMs - Date.parse(syncedAt) > ttlMs : true;

  return {
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    snapshotVersion,
    generatedAt: nowIso,
    syncedAt,
    ttlMs,
    stale,
    mode,
    fallbackUsed,
    fallbackReason,
    providers: providerRecords,
    entries: sortedEntries,
  };
}
