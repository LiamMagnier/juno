import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelRegistryCache } from "../src/lib/model-registry/cache";
import { reconcileRegistry } from "../src/lib/model-registry/reconciler";
import { getRegistrySnapshot, syncModelRegistry } from "../src/lib/model-registry/service";
import type { ProviderDiscoveryAdapter } from "../src/lib/model-registry/adapters";

async function withTempCache(fn: (cache: ModelRegistryCache, filePath: string) => Promise<void>) {
  const dir = await mkdtemp(join(tmpdir(), "alevr-registry-cache-"));
  const filePath = join(dir, "snapshot.v1.json");
  const cache = new ModelRegistryCache(filePath);
  try {
    await fn(cache, filePath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("cache persists atomically to disk and reloads after clearing L1 memory", async () => {
  await withTempCache(async (cache) => {
    const now = new Date("2026-11-11T12:00:00.000Z");
    const snap = reconcileRegistry({
      now,
      today: "2026-11-11",
      discoveryResults: [
        {
          provider: "openai",
          status: "ok",
          errorCode: null,
          models: [{ provider: "openai", providerModel: "gpt-7-test", source: "api:https://api.openai.com/v1/models" }],
        },
      ],
    });

    await cache.write(snap);
    const mem = await cache.read();
    assert.equal(mem.source, "memory");
    assert.equal(mem.snapshot?.snapshotVersion, snap.snapshotVersion);

    cache.clearMemory();
    const disk = await cache.read();
    assert.equal(disk.source, "disk");
    assert.equal(disk.snapshot?.snapshotVersion, snap.snapshotVersion);
    assert.equal(disk.snapshot?.entries.some((e) => e.id === "openai:gpt-7-test"), true);
  });
});

test("corrupt or schema-mismatched local cache falls back cleanly to curated baseline", async () => {
  await withTempCache(async (cache, filePath) => {
    await writeFile(filePath, "{not valid json", "utf8");
    const badJson = await cache.read();
    assert.equal(badJson.snapshot, null);
    assert.equal(badJson.errorReason, "cache_corrupt_json");

    const fallback1 = await getRegistrySnapshot({ cache, now: new Date("2026-11-11T12:00:00.000Z") });
    assert.equal(fallback1.mode, "curated_fallback");
    assert.equal(fallback1.fallbackUsed, true);
    assert.equal(fallback1.fallbackReason, "cache_corrupt_json");
    assert.ok(fallback1.entries.length > 50);

    await writeFile(filePath, JSON.stringify({ schemaVersion: 999, entries: [] }), "utf8");
    cache.clearMemory();
    const badSchema = await cache.read();
    assert.equal(badSchema.snapshot, null);
    assert.equal(badSchema.errorReason, "cache_schema_mismatch");
  });
});

test("cache refuses to persist any payload containing a leaked API key", async () => {
  await withTempCache(async (cache) => {
    const snap = reconcileRegistry({ now: new Date("2026-11-11T12:00:00.000Z"), today: "2026-11-11" });
    const poisoned = {
      ...snap,
      fallbackReason: `upstream failed with ${["sk", "ant", "api03", "LEAKEDSECRETKEY1234567890"].join("-")}`,
    };
    await assert.rejects(() => cache.write(poisoned), /secret pattern detected/i);
  });
});

test("syncModelRegistry runs offline/unconfigured safely and computes diff + staleness cleanly", async () => {
  await withTempCache(async (cache) => {
    const t0 = new Date("2026-11-11T12:00:00.000Z");
    const fakeAdapter: ProviderDiscoveryAdapter = {
      provider: "openai",
      label: "OpenAI",
      isConfigured: (env) => Boolean(env.OPENAI_API_KEY),
      async discover() {
        return {
          provider: "openai",
          status: "ok",
          errorCode: null,
          models: [{ provider: "openai", providerModel: "gpt-7-synced", source: "api:https://api.openai.com/v1/models" }],
        };
      },
    };

    // Unconfigured -> curated fallback
    const cold = await syncModelRegistry({
      cache,
      now: t0,
      adapters: [fakeAdapter],
      env: {},
      dryRun: true,
    });
    assert.equal(cold.persisted, false);
    assert.equal(cold.snapshot.mode, "curated_fallback");
    assert.equal(cold.snapshot.providers.openai.status, "unconfigured");

    // Configured -> live sync persisted
    const synced = await syncModelRegistry({
      cache,
      now: t0,
      adapters: [fakeAdapter],
      env: { OPENAI_API_KEY: ["sk", "proj", "fakekey1234567890"].join("-") },
    });
    assert.equal(synced.persisted, true);
    assert.equal(synced.snapshot.mode, "live");
    assert.ok(synced.diff.newlyDiscovered.includes("openai:gpt-7-synced"));

    // Reading after TTL marks snapshot stale without making any network call
    const later = new Date(t0.getTime() + 2 * 60 * 60 * 1000);
    const readStale = await getRegistrySnapshot({ cache, now: later, ttlMs: 15 * 60 * 1000 });
    assert.equal(readStale.stale, true);
    assert.equal(readStale.mode, "cached");
    assert.equal(readStale.entries.some((e) => e.id === "openai:gpt-7-synced"), true);
  });
});
