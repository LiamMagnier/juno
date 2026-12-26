import test from "node:test";
import assert from "node:assert/strict";
import { GEN_MODELS, MODEL_LIST, MODELS } from "../src/lib/models";
import { PROVIDER_LIST } from "../src/lib/providers";
import {
  normalizeCuratedModel,
  normalizeDiscoveredModel,
  resolveMaxOutputTokens,
  resolveStructuredOutputMode,
  supportsAudioInput,
  supportsNativePdfInput,
} from "../src/lib/model-registry/normalizer";
import { modelRegistryEntrySchema, registrySnapshotSchema } from "../src/lib/model-registry/schema";
import { reconcileRegistry } from "../src/lib/model-registry/reconciler";

const NOW = "2026-11-11T12:00:00.000Z";

test("every curated model normalizes into a Zod-valid ModelRegistryEntry", () => {
  const all = [...MODEL_LIST, ...GEN_MODELS];
  assert.ok(all.length > 100, "expected full curated catalog");
  for (const model of all) {
    const entry = normalizeCuratedModel(model, { nowIso: NOW });
    const parsed = modelRegistryEntrySchema.safeParse(entry);
    assert.equal(parsed.success, true, `${model.id} failed schema validation: ${parsed.success ? "" : parsed.error.message}`);
    assert.equal(entry.id, model.id);
    assert.equal(entry.provider, model.provider);
    assert.equal(entry.origin, "curated");
    assert.ok(entry.capabilities.maxOutputTokens >= 1_024, `${model.id} must have positive maxOutputTokens`);
    if (model.modality === "chat") {
      assert.ok(entry.capabilities.contextWindow > 0, `${model.id} must have contextWindow`);
      assert.ok(entry.capabilities.maxOutputTokens <= entry.capabilities.contextWindow, `${model.id} maxOutput <= contextWindow`);
    }
  }
});

test("every first-party provider has normalized capabilities and valid defaults", () => {
  const snapshot = reconcileRegistry({ now: new Date(NOW), today: "2026-11-11" });
  const parsed = registrySnapshotSchema.safeParse(snapshot);
  assert.equal(parsed.success, true, parsed.success ? "" : parsed.error.message);

  for (const provider of PROVIDER_LIST) {
    assert.ok(snapshot.providers[provider], `missing provider record for ${provider}`);
  }
});

test("per-model maxOutput, multimodality (vision/audio/pdf/image-gen), and structured output normalize accurately", () => {
  const claude = MODELS["anthropic:claude-sonnet-5-5"];
  assert.ok(claude);
  const claudeEntry = normalizeCuratedModel(claude, { nowIso: NOW });
  assert.equal(claudeEntry.capabilities.maxOutputTokens, 128_000);
  assert.equal(claudeEntry.capabilities.modalities.input.vision, true);
  assert.equal(claudeEntry.capabilities.modalities.input.pdfNative, true);
  assert.equal(claudeEntry.capabilities.tools.structuredOutput, "tool_emulated");
  assert.equal(claudeEntry.capabilities.reasoning.supported, true);
  assert.ok(claudeEntry.capabilities.reasoning.effortLevels.length >= 3);

  const gemini = MODELS["google:gemini-3.8-flash"];
  assert.ok(gemini);
  const geminiEntry = normalizeCuratedModel(gemini, { nowIso: NOW });
  assert.equal(geminiEntry.capabilities.modalities.input.audio, true);
  assert.equal(geminiEntry.capabilities.modalities.input.pdfNative, true);
  assert.equal(geminiEntry.capabilities.tools.structuredOutput, "native_json_schema");
  assert.equal(geminiEntry.capabilities.latency.tier, "fast");

  const imageModel = GEN_MODELS.find((m) => m.modality === "image");
  assert.ok(imageModel);
  const imageEntry = normalizeCuratedModel(imageModel, { nowIso: NOW });
  assert.equal(imageEntry.capabilities.modalities.output.image, true);
  assert.equal(imageEntry.capabilities.modalities.output.text, false);
  assert.equal(imageEntry.capabilities.tools.structuredOutput, "none");
  assert.ok(imageEntry.badges.includes("image_gen"));

  assert.equal(supportsNativePdfInput("openai", "gpt-6.2-sol", "chat"), true);
  assert.equal(supportsAudioInput("qwen", "qwen3.8-omni-flash", "chat"), true);
  assert.equal(resolveStructuredOutputMode("openai", "gpt-6.2-sol", "chat", true), "native_json_schema");
  assert.equal(resolveStructuredOutputMode("mistral", "mistral-large-4", "chat", true), "json_object");
  assert.equal(resolveMaxOutputTokens("anthropic", "claude-sonnet-5-5", 1_000_000, 64_000), 64_000);
});

test("no deprecated models appear in MODEL_LIST or GEN_MODELS, and normalizer preserves deprecated lifecycle on synthetic fixtures", () => {
  assert.equal(MODEL_LIST.some((m) => m.status === "deprecated"), false, "MODEL_LIST must contain zero deprecated models");
  assert.equal(GEN_MODELS.some((m) => m.status === "deprecated"), false, "GEN_MODELS must contain zero deprecated models");

  const deprecated = {
    id: "openai:gpt-deprecated-fixture",
    provider: "openai" as const,
    providerModel: "gpt-deprecated-fixture",
    name: "GPT Deprecated Fixture",
    minPlan: "FREE" as const,
    vision: true,
    reasoning: false,
    agenticTools: true,
    cost: 1 as const,
    modality: "chat" as const,
    webSearch: false,
    status: "deprecated" as const,
    legacy: true,
    retiresOn: "2027-04-01",
    replacedBy: "openai:gpt-6-luna",
    deprecationNote: "Retires Apr 1, 2027. Use GPT-6 Luna",
  };
  const entry = normalizeCuratedModel(deprecated, { nowIso: NOW });
  assert.equal(entry.capabilities.lifecycle.deprecated, true);
  assert.equal(entry.capabilities.lifecycle.status, "deprecated");
  assert.ok(entry.badges.includes("deprecated"));
  assert.equal(entry.capabilities.lifecycle.retiresOn, "2027-04-01");
  assert.equal(entry.capabilities.lifecycle.replacedBy, "openai:gpt-6-luna");
});

test("uncurated discovered first-party model normalizes fail-closed until probed", () => {
  const entry = normalizeDiscoveredModel(
    {
      provider: "openai",
      providerModel: "gpt-7-preview",
      contextWindow: 2_000_000,
      maxOutputTokens: 128_000,
      source: "api:https://api.openai.com/v1/models",
    },
    { nowIso: NOW },
  );
  assert.equal(modelRegistryEntrySchema.safeParse(entry).success, true);
  assert.equal(entry.origin, "discovered");
  assert.equal(entry.availability, "unverified_discovery");
  assert.equal(entry.unavailableReason, "discovery_unprobed");
  assert.equal(entry.capabilities.reasoning.effortLevels.length, 0, "never invent effort enums for uncurated models");
  assert.equal(entry.provenance.newlySynced, true);
  assert.ok(entry.badges.includes("newly_synced"));
});
