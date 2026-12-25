import test from "node:test";
import assert from "node:assert/strict";
import { CURATED_CHAT_MODELS, RETIRED_MODELS } from "../src/lib/models";
import { computeSnapshotVersion, reconcileRegistry } from "../src/lib/model-registry/reconciler";
import type { AdapterDiscoveryResult } from "../src/lib/model-registry/adapters";
import { registrySnapshotSchema } from "../src/lib/model-registry/schema";

const NOW = new Date("2026-11-11T12:00:00.000Z");

test("reconciler is deterministic and snapshotVersion is invariant to discovery ordering", () => {
  const modelA = { provider: "openai" as const, providerModel: "gpt-7-alpha", source: "api:https://api.openai.com/v1/models" };
  const modelB = { provider: "openai" as const, providerModel: "gpt-7-beta", source: "api:https://api.openai.com/v1/models" };

  const snap1 = reconcileRegistry({
    now: NOW,
    today: "2026-11-11",
    discoveryResults: [{ provider: "openai", status: "ok", models: [modelA, modelB], errorCode: null }],
  });
  const snap2 = reconcileRegistry({
    now: NOW,
    today: "2026-11-11",
    discoveryResults: [{ provider: "openai", status: "ok", models: [modelB, modelA], errorCode: null }],
  });

  assert.equal(snap1.snapshotVersion, snap2.snapshotVersion);
  assert.equal(snap1.snapshotVersion, computeSnapshotVersion(snap1.entries));
  assert.equal(registrySnapshotSchema.safeParse(snap1).success, true);
});

test("reconciler keeps curated authoritative, excludes retired ids, and gates new discoveries fail-closed until probed", () => {
  const retiredEntry = Object.keys(RETIRED_MODELS)[0];
  const [retiredProvider, retiredModel] = [
    retiredEntry.slice(0, retiredEntry.indexOf(":")),
    retiredEntry.slice(retiredEntry.indexOf(":") + 1),
  ];

  const discovery: AdapterDiscoveryResult[] = [
    {
      provider: "anthropic",
      status: "ok",
      errorCode: null,
      models: [
        // Existing curated model with an API output limit
        {
          provider: "anthropic",
          providerModel: "claude-sonnet-5-5",
          maxOutputTokens: 128_000,
          source: "api:https://api.anthropic.com/v1/models",
        },
        // Newly discovered uncurated model
        {
          provider: "anthropic",
          providerModel: "claude-nova-6",
          contextWindow: 1_500_000,
          maxOutputTokens: 128_000,
          source: "api:https://api.anthropic.com/v1/models",
        },
      ],
    },
    {
      provider: retiredProvider as "openai",
      status: "ok",
      errorCode: null,
      models: [{ provider: retiredProvider as "openai", providerModel: retiredModel, source: "api:test" }],
    },
  ];

  const unprobed = reconcileRegistry({
    now: NOW,
    today: "2026-11-11",
    discoveryResults: discovery,
  });

  // Retired model never resurfaces
  assert.equal(unprobed.entries.some((e) => e.id === retiredEntry), false);

  // Curated entry remains curated and available
  const curated = unprobed.entries.find((e) => e.id === "anthropic:claude-sonnet-5-5");
  assert.ok(curated);
  assert.equal(curated.origin, "curated");
  assert.equal(curated.availability, "available");

  // Newly discovered model is fail-closed until probed
  const novel = unprobed.entries.find((e) => e.id === "anthropic:claude-nova-6");
  assert.ok(novel);
  assert.equal(novel.origin, "discovered");
  assert.equal(novel.availability, "unverified_discovery");
  assert.equal(novel.unavailableReason, "discovery_unprobed");
  assert.equal(novel.provenance.newlySynced, true);
  assert.ok(novel.badges.includes("newly_synced"));

  // Once a passing probe is recorded, the discovered model becomes available
  const probed = reconcileRegistry({
    now: NOW,
    today: "2026-11-11",
    discoveryResults: discovery,
    probes: new Map([
      [
        "anthropic:claude-nova-6",
        {
          status: "passed",
          checkedAt: new Date("2026-11-11T11:30:00.000Z"),
          expiresAt: new Date("2026-11-12T11:30:00.000Z"),
          probeVersion: 2,
        },
      ],
    ]),
  });

  const verifiedNovel = probed.entries.find((e) => e.id === "anthropic:claude-nova-6");
  assert.equal(verifiedNovel?.availability, "available");
  assert.equal(verifiedNovel?.unavailableReason, null);
});

test("reconciler falls back safely when offline or when a provider endpoint fails", () => {
  // 1. Offline / zero live providers -> curated_fallback
  const offline = reconcileRegistry({
    now: NOW,
    today: "2026-11-11",
    discoveryResults: [],
  });
  assert.equal(offline.mode, "curated_fallback");
  assert.equal(offline.fallbackUsed, true);
  assert.ok(offline.entries.length >= CURATED_CHAT_MODELS.filter((m) => !m.retiresOn || m.retiresOn >= "2026-11-11").length);

  // 2. Successful initial sync discovers a new OpenRouter model
  const initial = reconcileRegistry({
    now: NOW,
    today: "2026-11-11",
    discoveryResults: [
      {
        provider: "openrouter",
        status: "ok",
        errorCode: null,
        models: [
          {
            provider: "openrouter",
            providerModel: "vendor/fresh-model",
            contextWindow: 200_000,
            pricing: { inputPerMTok: 1, outputPerMTok: 4, source: "openrouter" },
            source: "api:https://openrouter.ai/api/v1/models",
          },
        ],
      },
    ],
  });
  assert.equal(initial.mode, "live");
  assert.equal(initial.entries.some((e) => e.id === "openrouter:vendor/fresh-model"), true);

  // 3. One hour later, OpenRouter errors -> retains last-known-good entry marked fallback
  const later = new Date(NOW.getTime() + 60 * 60 * 1000);
  const degraded = reconcileRegistry({
    now: later,
    today: "2026-11-11",
    previousSnapshot: initial,
    discoveryResults: [
      { provider: "openrouter", status: "error", models: [], errorCode: "http_503_upstream" },
    ],
  });

  assert.equal(degraded.mode, "cached");
  assert.equal(degraded.fallbackUsed, true);
  assert.equal(degraded.providers.openrouter.status, "cached");
  assert.equal(degraded.providers.openrouter.errorCode, "http_503_upstream");
  const retained = degraded.entries.find((e) => e.id === "openrouter:vendor/fresh-model");
  assert.ok(retained, "last-known-good discovered model retained inside stale grace window");
  assert.equal(retained.availability, "fallback");
  assert.ok(retained.badges.includes("fallback"));
});
