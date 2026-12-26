import assert from "node:assert/strict";
import test from "node:test";

import { buildAnthropicThinkingBits } from "@/lib/anthropic-thinking";
import { audioRequestCostMicroUsd, LYRIA_4_MICRO_USD } from "@/lib/audio-gen-core";
import { geminiThinkingConfig, isGemini3OrLater } from "@/lib/gemini-core";
import { capabilitiesFor } from "@/lib/media-params";
import { reasoningCaps } from "@/lib/model-metrics";
import { reasoningCapabilityForModel } from "@/lib/model-reasoning-capabilities";
import { resolveMaxOutputTokens, supportsAudioInput } from "@/lib/model-registry/normalizer";
import { toolCapabilitiesFor } from "@/lib/model-tools";
import {
  DEFAULT_AUDIO_MODEL,
  GEN_MODELS,
  MODEL_LIST,
  MODELS,
  RETIRED_MODELS,
  migrateModelId,
  resolveModel,
} from "@/lib/models";
import { fastModeMultiplier, longContextPricing, tokenRate, ultraFastMultiplier } from "@/lib/pricing";
import { providerAdapterFor } from "@/lib/provider-routing";

/*
 * Late-2026 GA model catalog refresh (2026-12-25):
 *   - 8 new chat models: Claude Opus 5.6, Claude Sonnet 5.6, GPT-6.3 Astra,
 *     Gemini Helium, GLM-5.4, MiniMax M4, Kimi K3.2 Flash, Muse Ember 1.1
 *   - 1 new audio model: Lyria 4 (replaces Lyria 3.5 as DEFAULT_AUDIO_MODEL)
 *   - 11 retired models moved to RETIRED_MODELS with clean migrations
 */

const CHAT_RELEASES = [
  {
    id: "anthropic:claude-opus-5-6",
    adapter: "anthropic-native",
    minPlan: "PRO",
    context: 1_000_000,
    maxOutput: 128_000,
    price: [4, 20, 0.2],
    tiers: ["low", "medium", "high", "xhigh", "max"],
    defaultLevel: "medium",
    canDisable: false,
    supersedes: "anthropic:claude-opus-5-5",
  },
  {
    id: "anthropic:claude-sonnet-5-6",
    adapter: "anthropic-native",
    minPlan: "FREE",
    context: 1_000_000,
    maxOutput: 128_000,
    price: [2, 10, 0.1],
    tiers: ["low", "medium", "high", "xhigh", "max"],
    defaultLevel: "medium",
    canDisable: false,
    supersedes: "anthropic:claude-sonnet-5-5",
  },
  {
    id: "openai:gpt-6.3-astra",
    adapter: "openai-responses",
    minPlan: "PRO",
    context: 1_050_000,
    maxOutput: 128_000,
    price: [8, 40, 0.4],
    tiers: ["low", "medium", "high", "xhigh", "max"],
    defaultLevel: "medium",
    canDisable: false,
    supersedes: "openai:gpt-6.2-astra",
  },
  {
    id: "google:gemini-helium",
    adapter: "gemini-native",
    minPlan: "FREE",
    context: 1_048_576,
    maxOutput: 65_536,
    price: [1.5, 7.5, 0.075],
    tiers: ["minimal", "low", "medium", "high", "xhigh"],
    defaultLevel: "high",
    canDisable: false,
    supersedes: "google:gemini-4-hydrogen",
  },
  {
    id: "zhipu:glm-5.4",
    adapter: "openai-compatible",
    minPlan: "PRO",
    context: 1_000_000,
    maxOutput: 131_072,
    price: [1.4, 4.4, 0.26],
    tiers: ["low", "high", "max"],
    defaultLevel: "max",
    canDisable: false,
    supersedes: "zhipu:glm-5.3",
  },
  {
    id: "minimax:MiniMax-M4",
    adapter: "openai-compatible",
    minPlan: "PRO",
    context: 1_000_000,
    maxOutput: 131_072,
    price: [0.8, 3.1, 0.05],
    tiers: ["low", "medium", "high", "xhigh", "max"],
    defaultLevel: "max",
    canDisable: false,
    supersedes: "minimax:MiniMax-M3",
  },
  {
    id: "moonshot:kimi-k3.2-flash",
    adapter: "openai-compatible",
    minPlan: "FREE",
    context: 1_048_576,
    maxOutput: 131_072,
    price: [0.3, 1.2, 0.006],
    tiers: ["low", "medium", "high", "xhigh", "max"],
    defaultLevel: "max",
    canDisable: false,
    supersedes: null,
  },
  {
    id: "meta:muse-ember-1.1",
    adapter: "openai-compatible",
    minPlan: "PRO",
    context: 1_048_576,
    maxOutput: 32_768,
    price: [0.07, 0.35, 0.002],
    tiers: ["minimal", "low", "medium", "high", "xhigh", "max"],
    defaultLevel: "max",
    canDisable: false,
    supersedes: "meta:muse-ember-1.0",
  },
] as const;

for (const release of CHAT_RELEASES) {
  test(`${release.id} is registered as current with verified pricing, routing and reasoning caps`, () => {
    const model = MODELS[release.id];
    assert.ok(model, `${release.id} must be in MODELS`);
    assert.equal(model.status, "current");
    assert.equal(model.minPlan, release.minPlan);
    assert.equal(model.vision, true);
    assert.equal(model.reasoning, true);
    assert.equal(model.contextWindow, release.context);
    assert.equal(providerAdapterFor(model), release.adapter);
    assert.equal(resolveMaxOutputTokens(model.provider, model.providerModel, model.contextWindow ?? 0), release.maxOutput);

    const rate = tokenRate(model);
    assert.ok(Math.abs(rate.input - release.price[0]) < 1e-9, `${release.id} input`);
    assert.ok(Math.abs(rate.output - release.price[1]) < 1e-9, `${release.id} output`);
    assert.ok(Math.abs(rate.cacheRead - release.price[2]) < 1e-9, `${release.id} cacheRead`);

    const caps = reasoningCaps(model);
    assert.deepEqual(caps.tiers, [...release.tiers]);
    assert.equal(caps.defaultLevel, release.defaultLevel);
    assert.equal(caps.canDisable, release.canDisable);

    const doc = reasoningCapabilityForModel(model);
    assert.equal(doc.method, "official_docs");
    assert.deepEqual(doc.tiers, [...release.tiers]);
    assert.equal(doc.defaultLevel, release.defaultLevel);
    assert.equal(doc.canDisable, release.canDisable);

    if (release.supersedes) {
      const prev = MODELS[release.supersedes];
      assert.ok(prev, `${release.supersedes} stays routable as legacy`);
      assert.equal(prev.status, "legacy");
    }
  });
}

test("Claude 5.6 wire contract, fast mode and search versions", () => {
  const opus = MODELS["anthropic:claude-opus-5-6"]!;
  const sonnet = MODELS["anthropic:claude-sonnet-5-6"]!;

  assert.equal(fastModeMultiplier(opus), 2);
  assert.equal(fastModeMultiplier(sonnet), null);
  assert.deepEqual(
    { input: tokenRate(opus, true).input, output: tokenRate(opus, true).output },
    { input: 8, output: 40 },
  );
  assert.equal(toolCapabilitiesFor(opus).anthropicSearchVersion, "20260318");
  assert.equal(toolCapabilitiesFor(sonnet).anthropicSearchVersion, "20260318");

  for (const id of ["claude-opus-5-6", "claude-sonnet-5-6"]) {
    const untiered = buildAnthropicThinkingBits(id, 8192, undefined);
    assert.equal(untiered.thinking?.type, "adaptive", id);
    assert.equal(untiered.outputConfig?.effort, "medium", id);
  }
});

test("GPT-6.3 Astra pricing tiers, Responses-only routing and audio input", () => {
  const astra = MODELS["openai:gpt-6.3-astra"]!;
  assert.equal(astra.api, "responses");
  assert.equal(toolCapabilitiesFor(astra).chatCompletions, false);
  assert.equal(fastModeMultiplier(astra), 2);
  assert.equal(ultraFastMultiplier(astra), null);
  assert.deepEqual(longContextPricing(astra), {
    threshold: 272_000,
    inclusive: false,
    inputMultiplier: 2,
    outputMultiplier: 1.5,
  });
  const rate = tokenRate(astra);
  assert.ok(Math.abs((rate.cacheWrite ?? 0) - 10) < 1e-9, "1.25x cache write");
  assert.equal(supportsAudioInput("openai", "gpt-6.3-astra", "chat"), true);
});

test("Gemini Helium uses Gemini 3+ native thinking levels and supports audio input", () => {
  const helium = MODELS["google:gemini-helium"]!;
  assert.equal(isGemini3OrLater(helium), true);
  assert.equal(supportsAudioInput("google", "gemini-helium", "chat"), true);
  assert.deepEqual(geminiThinkingConfig(helium, "minimal"), { includeThoughts: true, thinkingLevel: "MINIMAL" });
  assert.deepEqual(geminiThinkingConfig(helium, "xhigh"), { includeThoughts: true, thinkingLevel: "XHIGH" });
});

test("Lyria 4 is the default audio model at $0.10/song with WAV output capability", () => {
  assert.equal(DEFAULT_AUDIO_MODEL, "google:lyria-4");
  const lyria4 = GEN_MODELS.find((m) => m.id === "google:lyria-4");
  assert.ok(lyria4);
  assert.equal(lyria4.status, "current");
  assert.equal(lyria4.modality, "audio");
  assert.equal(LYRIA_4_MICRO_USD, 100_000);
  assert.equal(audioRequestCostMicroUsd("google:lyria-4"), 100_000);
  assert.ok(capabilitiesFor("google:lyria-4")?.options.outputFormat, "Lyria 4 exposes WAV format option");
  assert.equal(GEN_MODELS.find((m) => m.id === "google:lyria-3.5")?.status, "legacy");
});

test("overdue and deprecated late-2026 models are retired and migrate cleanly", () => {
  const expectedRetirements: Record<string, string> = {
    "anthropic:claude-sonnet-4-5": "anthropic:claude-sonnet-5-6",
    "google:gemini-4-argon": "google:gemini-4-carbon",
    "minimax:MiniMax-M2.5": "minimax:MiniMax-M4",
    "minimax:MiniMax-M2.7": "minimax:MiniMax-M4",
    "minimax:MiniMax-M2.7-highspeed": "minimax:MiniMax-M4",
    "minimax:MiniMax-M3.1-Flash-Preview": "minimax:MiniMax-M3.1-Flash",
    "openai:gpt-5": "openai:gpt-6.2-sol",
    "openai:gpt-5-mini": "openai:gpt-6.1-terra",
    "openai:o3": "openai:gpt-6.2-sol",
    "openai:gpt-image-1-mini": "openai:gpt-image-2.6-flare",
    "openai:gpt-image-1.5": "openai:gpt-image-2.6-sunburst",
  };
  const allListed = new Set([...MODEL_LIST, ...GEN_MODELS].map((m) => m.id));
  for (const [retiredId, targetId] of Object.entries(expectedRetirements)) {
    assert.equal(allListed.has(retiredId), false, `${retiredId} must no longer be listed`);
    assert.equal(RETIRED_MODELS[retiredId], targetId, `${retiredId} migration target`);
    assert.equal(migrateModelId(retiredId), targetId, `migrateModelId(${retiredId})`);
    assert.equal(resolveModel(retiredId)?.id, targetId, `resolveModel(${retiredId})`);
  }
});

test("December 2026 Mistral, Qwen, DeepSeek, Nano Banana 3, Seedance 2.6, and Grok Imagine Video 2.0 are wired", () => {
  // Text models
  const mistralFlash = MODELS["mistral:mistral-5-flash"];
  assert.ok(mistralFlash);
  assert.equal(mistralFlash.status, "current");
  assert.equal(mistralFlash.minPlan, "PRO");
  assert.equal(mistralFlash.contextWindow, 1_000_000);
  assert.equal(tokenRate(mistralFlash).input, 0.5);
  assert.equal(tokenRate(mistralFlash).output, 1.5);

  const mistralNano = MODELS["mistral:mistral-5-nano"];
  assert.ok(mistralNano);
  assert.equal(mistralNano.status, "current");
  assert.equal(mistralNano.minPlan, "FREE");
  assert.equal(mistralNano.contextWindow, 1_000_000);
  assert.equal(tokenRate(mistralNano).input, 0.1);
  assert.equal(tokenRate(mistralNano).output, 0.3);

  const qwenOpen = MODELS["qwen:qwen4-35b-a3b"];
  assert.ok(qwenOpen);
  assert.equal(qwenOpen.status, "current");
  assert.equal(qwenOpen.minPlan, "FREE");
  assert.equal(qwenOpen.contextWindow, 1_000_000);
  assert.deepEqual(reasoningCaps(qwenOpen).tiers, ["low", "high", "xhigh"]);
  assert.equal(reasoningCaps(qwenOpen).canDisable, true);
  assert.equal(tokenRate(qwenOpen).input, 0.15);
  assert.equal(tokenRate(qwenOpen).output, 0.6);

  const deepseekFlash = MODELS["deepseek:deepseek-flash"];
  assert.ok(deepseekFlash);
  assert.equal(deepseekFlash.released, "2026-12");
  assert.match(deepseekFlash.description ?? "", /1214/);

  // Image model: Nano Banana 3
  const nb3 = GEN_MODELS.find((m) => m.id === "google:gemini-nano-banana-3");
  assert.ok(nb3);
  assert.equal(nb3.status, "current");
  assert.equal(nb3.modality, "image");
  assert.ok(capabilitiesFor("google:gemini-nano-banana-3")?.options.resolution);

  // Video models: Seedance 2.6, Seedance 2.6 Flash, Grok Imagine Video 2.0
  for (const id of [
    "seedance:dreamina-seedance-2-6-261215",
    "seedance:dreamina-seedance-2-6-flash-261215",
    "xai:grok-imagine-video-2.0",
  ]) {
    const vid = GEN_MODELS.find((m) => m.id === id);
    assert.ok(vid, `${id} must be in GEN_MODELS`);
    assert.equal(vid.status, "current");
    assert.equal(vid.modality, "video");
    assert.ok(capabilitiesFor(id), `${id} must have media-params capabilities`);
  }
  assert.equal(MODELS["seedance:dreamina-seedance-2-5-260628"]?.status, "legacy");
  assert.equal(MODELS["seedance:dreamina-seedance-2-0-fast-260128"]?.status, "legacy");

  // Zero deprecated models anywhere in user-facing pickers
  assert.equal(MODEL_LIST.some((m) => m.status === "deprecated"), false);
  assert.equal(GEN_MODELS.some((m) => m.status === "deprecated"), false);
});
