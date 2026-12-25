import assert from "node:assert/strict";
import test from "node:test";

import { reasoningCaps } from "@/lib/model-metrics";
import { MODEL_LIST, RETIRED_MODELS, migrateModelId, resolveModel } from "@/lib/models";
import { tokenRate } from "@/lib/pricing";
import { VOICE_PROVIDERS, VOICE_PROVIDER_MODELS, voiceModelLabel } from "@/lib/voice-relay-protocol";

/*
 * The models the owner asked for on 2026-10-14, each checked against the page
 * it was read from:
 *  - Gemini 4 Argon: deprecated and auto-routed to Gemini 4 Carbon on 2026-12-15
 *  - Muse Wonder 1.0: dev.meta.ai/docs/models and /docs/pricing-rate-limits
 *  - Grok Voice 3.0 (voice relay): docs.x.ai voice-agent page and /models
 */

test("Gemini 4 Argon retired on 2026-12-15 and routes stored ids to Gemini 4 Carbon", () => {
  assert.equal(MODEL_LIST.find((m) => m.id === "google:gemini-4-argon"), undefined);
  assert.equal(RETIRED_MODELS["google:gemini-4-argon"], "google:gemini-4-carbon");
  assert.equal(migrateModelId("google:gemini-4-argon"), "google:gemini-4-carbon");
  assert.equal(resolveModel("google:gemini-4-argon")?.id, "google:gemini-4-carbon");
});

test("Muse Wonder 1.0: $4/$20 (cached $0.20), 1M, minimal..max, and Spark keeps its own price", () => {
  const wonder = MODEL_LIST.find((m) => m.id === "meta:muse-wonder-1.0");
  assert.ok(wonder);
  assert.equal(wonder.status, "current");
  assert.equal(wonder.contextWindow, 1_048_576);
  assert.notEqual(wonder.trainsOnPrompts, true, "Wonder has no contributor tier");
  const rate = tokenRate(wonder);
  assert.deepEqual([rate.input, rate.output], [4, 20]);
  assert.ok(Math.abs(rate.cacheRead - 0.2) < 1e-9);
  assert.deepEqual(reasoningCaps(wonder).tiers, ["minimal", "low", "medium", "high", "xhigh", "max"]);
  const spark = MODEL_LIST.find((m) => m.id === "meta:muse-spark-1.3")!;
  assert.deepEqual([tokenRate(spark).input, tokenRate(spark).output], [1.25, 4.25]);
});

test("Grok Voice 3.0 is offered in the voice switcher under its published name", () => {
  assert.ok(VOICE_PROVIDERS.includes("xai"));
  assert.equal(VOICE_PROVIDER_MODELS.xai, "grok-voice-3.0");
  assert.equal(voiceModelLabel(VOICE_PROVIDER_MODELS.xai), "Grok Voice 3.0");
});
