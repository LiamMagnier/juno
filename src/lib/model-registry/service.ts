import { openRouterPickerModels, type OpenRouterModelRow } from "@/lib/code-v2/openrouter";
import type { ProviderModel } from "@/lib/code-v2/contracts";
import type { ModelInfo } from "@/lib/models";
import { configuredProviders, type Provider } from "@/lib/providers";
import {
  buildDefaultDiscoveryAdapters,
  createOpenRouterAdapter,
  type AdapterDiscoveryResult,
  type ProviderDiscoveryAdapter,
} from "./adapters";
import { getDefaultRegistryCache, ModelRegistryCache } from "./cache";
import {
  DEFAULT_MAX_STALE_MS,
  DEFAULT_REGISTRY_TTL_MS,
  reconcileRegistry,
  type ProbeEvidenceInput,
} from "./reconciler";
import { sanitizeErrorCode } from "./redact";
import type {
  EnrichedModelInfo,
  ModelRegistryEntry,
  RegistryProviderId,
  RegistrySnapshot,
  RegistrySummaryMeta,
} from "./schema";

export interface GetRegistrySnapshotOptions {
  cache?: ModelRegistryCache;
  now?: Date;
  ttlMs?: number;
  maxStaleMs?: number;
  probes?: ReadonlyMap<string, ProbeEvidenceInput>;
  isProviderHealthy?: (provider: Provider) => boolean;
  configuredProviders?: ReadonlySet<string>;
  includeDiscovered?: boolean;
}

export interface SyncModelRegistryOptions extends GetRegistrySnapshotOptions {
  adapters?: readonly ProviderDiscoveryAdapter[];
  providers?: readonly RegistryProviderId[];
  env?: Readonly<Record<string, string | undefined>>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
  dryRun?: boolean;
}

export interface SyncModelRegistryOutcome {
  snapshot: RegistrySnapshot;
  previousVersion: string | null;
  changed: boolean;
  persisted: boolean;
  diff: {
    added: string[];
    removed: string[];
    newlyDiscovered: string[];
  };
}

/**
 * Read the current reconciled `RegistrySnapshot` with ZERO network I/O.
 *
 * Resolution order:
 *   1. L1 memory cache / L2 atomic disk cache (re-evaluated against live probe/health inputs when provided)
 *   2. Safe deterministic `curated_fallback` snapshot synthesized from `CURATED_CHAT_MODELS` + `CURATED_GEN_MODELS`
 *      whenever the cache is missing, corrupt, or expired beyond `maxStaleMs`.
 */
export async function getRegistrySnapshot(
  opts: GetRegistrySnapshotOptions = {},
): Promise<RegistrySnapshot> {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const ttlMs = opts.ttlMs ?? DEFAULT_REGISTRY_TTL_MS;
  const maxStaleMs = opts.maxStaleMs ?? DEFAULT_MAX_STALE_MS;
  const cache = opts.cache ?? getDefaultRegistryCache();
  const configured = opts.configuredProviders ?? new Set<string>(configuredProviders());

  const cached = await cache.read();
  if (cached.snapshot) {
    const syncedMs = cached.snapshot.syncedAt ? Date.parse(cached.snapshot.syncedAt) : NaN;
    const stale = !Number.isFinite(syncedMs) || nowMs - syncedMs > ttlMs;

    // If caller supplied live probes or provider health overlays, reconcile cleanly over cached snapshot.
    if (opts.probes || opts.isProviderHealthy) {
      const reconciled = reconcileRegistry({
        now,
        ttlMs,
        maxStaleMs,
        previousSnapshot: cached.snapshot,
        probes: opts.probes,
        isProviderHealthy: opts.isProviderHealthy,
        configuredProviders: configured,
        includeDiscovered: opts.includeDiscovered,
      });
      return { ...reconciled, stale };
    }

    return {
      ...cached.snapshot,
      stale,
      mode: cached.snapshot.mode === "live" && stale ? "cached" : cached.snapshot.mode,
    };
  }

  return reconcileRegistry({
    now,
    ttlMs,
    maxStaleMs,
    probes: opts.probes,
    isProviderHealthy: opts.isProviderHealthy,
    configuredProviders: configured,
    includeDiscovered: opts.includeDiscovered,
    fallbackReason: cached.errorReason ?? "cache_cold_curated_fallback",
  });
}

/**
 * Run active provider model auto-discovery + deterministic reconciliation + atomic cache write.
 *
 * Always explicit (owner admin sync route, CLI `scripts/sync-model-registry.ts`, or tests) —
 * never runs inline on ordinary user request paths so `/api/models` and `loadAvailableModels()`
 * never stall or violate the curated-catalog zero-GET contract.
 */
export async function syncModelRegistry(
  opts: SyncModelRegistryOptions = {},
): Promise<SyncModelRegistryOutcome> {
  const now = opts.now ?? new Date();
  const cache = opts.cache ?? getDefaultRegistryCache();
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const filterSet = opts.providers && opts.providers.length > 0 ? new Set<string>(opts.providers) : null;

  const prevRead = await cache.read();
  const previousSnapshot = prevRead.snapshot;
  const adapters = (opts.adapters ?? buildDefaultDiscoveryAdapters()).filter(
    (adapter) => !filterSet || filterSet.has(adapter.provider),
  );

  // Bounded concurrency across configured adapters.
  const results: AdapterDiscoveryResult[] = await Promise.all(
    adapters.map(async (adapter) => {
      if (!adapter.isConfigured(env)) {
        return {
          provider: adapter.provider,
          status: "unconfigured" as const,
          models: [],
          errorCode: null,
        };
      }
      try {
        return await adapter.discover({ env, fetchImpl, timeoutMs, signal: opts.signal });
      } catch (err) {
        return {
          provider: adapter.provider,
          status: "error" as const,
          models: [],
          errorCode: sanitizeErrorCode(err, null),
        };
      }
    }),
  );

  const configured = opts.configuredProviders ?? new Set<string>(configuredProviders());
  const snapshot = reconcileRegistry({
    now,
    ttlMs: opts.ttlMs,
    maxStaleMs: opts.maxStaleMs,
    discoveryResults: results,
    previousSnapshot,
    probes: opts.probes,
    isProviderHealthy: opts.isProviderHealthy,
    configuredProviders: configured,
    includeDiscovered: opts.includeDiscovered,
    fallbackReason: prevRead.errorReason,
  });

  const prevIds = new Set((previousSnapshot?.entries ?? []).map((e) => e.id));
  const nextIds = new Set(snapshot.entries.map((e) => e.id));
  const added = [...nextIds].filter((id) => !prevIds.has(id)).sort();
  const removed = [...prevIds].filter((id) => !nextIds.has(id)).sort();
  const newlyDiscovered = snapshot.entries
    .filter((e) => e.origin === "discovered" && !prevIds.has(e.id))
    .map((e) => e.id)
    .sort();

  let persisted = false;
  if (!opts.dryRun) {
    await cache.write(snapshot);
    persisted = true;
  }

  return {
    snapshot,
    previousVersion: previousSnapshot?.snapshotVersion ?? null,
    changed: previousSnapshot?.snapshotVersion !== snapshot.snapshotVersion,
    persisted,
    diff: { added, removed, newlyDiscovered },
  };
}

/** Build compact registry summary metadata suitable for `/api/models`. */
export function summarizeRegistrySnapshot(snapshot: RegistrySnapshot): RegistrySummaryMeta {
  return {
    snapshotVersion: snapshot.snapshotVersion,
    syncedAt: snapshot.syncedAt,
    mode: snapshot.mode,
    fallbackUsed: snapshot.fallbackUsed,
    fallbackReason: snapshot.fallbackReason,
    stale: snapshot.stale,
    discoveredCount: snapshot.entries.filter((e) => e.origin === "discovered").length,
    newlySyncedCount: snapshot.entries.filter((e) => e.provenance.newlySynced).length,
  };
}

/**
 * Enrich web `/api/models` `ModelInfo[]` rows with additive normalized registry
 * capabilities, badges, and provenance without mutating or breaking `ModelInfo`.
 */
export function enrichModelsWithRegistry(
  models: readonly ModelInfo[],
  snapshot: RegistrySnapshot,
): EnrichedModelInfo[] {
  const byId = new Map<string, ModelRegistryEntry>(snapshot.entries.map((e) => [e.id, e]));
  return models.map((model) => {
    const entry = byId.get(model.id);
    if (!entry) return model;
    return {
      ...model,
      registryOrigin: entry.origin,
      registryAvailability: entry.availability,
      registryCapabilities: entry.capabilities,
      registryBadges: entry.badges,
      newlySynced: entry.provenance.newlySynced,
      fallback: entry.availability === "fallback" || Boolean(model.unavailableReason),
    };
  });
}

/**
 * OpenRouter picker listing backed by our shared adapter + versioned L1/L2 cache fallback,
 * replacing the fragile process-only cache in `/api/provider-keys/[provider]/models`.
 */
export async function loadOpenRouterPickerModelsWithFallback(opts: {
  fetchImpl?: typeof fetch;
  cache?: ModelRegistryCache;
  now?: Date;
} = {}): Promise<{ models: ProviderModel[]; fromCache: boolean; stale: boolean; snapshotVersion: string | null }> {
  const cache = opts.cache ?? getDefaultRegistryCache();
  const now = opts.now ?? new Date();
  const fetchImpl = opts.fetchImpl ?? fetch;

  const adapter = createOpenRouterAdapter();
  const res = await adapter.discover({
    env: { ...process.env, MODEL_REGISTRY_ENABLE_OPENROUTER: "1" },
    fetchImpl,
    timeoutMs: 10_000,
  });

  if (res.status === "ok" && res.models.length > 0) {
    const rows: OpenRouterModelRow[] = res.models.map((m) => ({
      id: m.providerModel,
      name: m.displayName,
      context_length: m.contextWindow,
      pricing: m.pricing
        ? {
            prompt: String(m.pricing.inputPerMTok / 1_000_000),
            completion: String(m.pricing.outputPerMTok / 1_000_000),
            ...(m.pricing.cacheReadPerMTok !== undefined
              ? { input_cache_read: String(m.pricing.cacheReadPerMTok / 1_000_000) }
              : {}),
          }
        : undefined,
      supported_parameters: [
        ...(m.tools ? ["tools"] : []),
        ...(m.structuredOutput === "native_json_schema" ? ["structured_outputs"] : []),
        ...(m.reasoning ? ["reasoning"] : []),
      ],
      architecture: { output_modalities: ["text"] },
    }));
    const models = openRouterPickerModels(rows);
    const cached = await cache.read();
    const snapshot = reconcileRegistry({
      now,
      discoveryResults: [res],
      previousSnapshot: cached.snapshot,
    });
    await cache.write(snapshot).catch(() => {});
    return { models, fromCache: false, stale: false, snapshotVersion: snapshot.snapshotVersion };
  }

  // Fallback to cached OpenRouter entries when upstream is unreachable.
  const cached = await cache.read();
  if (cached.snapshot) {
    const openRouterEntries = cached.snapshot.entries.filter((e) => e.provider === "openrouter");
    if (openRouterEntries.length > 0) {
      const rows: OpenRouterModelRow[] = openRouterEntries.map((e) => ({
        id: e.providerModel,
        name: e.displayName,
        context_length: e.capabilities.contextWindow,
        pricing: {
          prompt: String(e.capabilities.pricing.inputPerMTok / 1_000_000),
          completion: String(e.capabilities.pricing.outputPerMTok / 1_000_000),
          ...(e.capabilities.pricing.cacheReadPerMTok !== undefined
            ? { input_cache_read: String(e.capabilities.pricing.cacheReadPerMTok / 1_000_000) }
            : {}),
        },
        supported_parameters: [
          ...(e.capabilities.tools.supported ? ["tools"] : []),
          ...(e.capabilities.reasoning.supported ? ["reasoning"] : []),
        ],
        architecture: { output_modalities: ["text"] },
      }));
      return {
        models: openRouterPickerModels(rows),
        fromCache: true,
        stale: true,
        snapshotVersion: cached.snapshot.snapshotVersion,
      };
    }
  }

  return { models: [], fromCache: false, stale: true, snapshotVersion: null };
}
