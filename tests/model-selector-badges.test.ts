import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MODELS, GEN_MODELS } from "../src/lib/models";
import {
  CAPABILITY_BADGE_SPECS,
  detailCapabilityBadges,
  formatEffortRange,
  formatMaxOutput,
  matchesCapabilityFilters,
  resolveClientModelMetadata,
  rowStatusBadges,
} from "../src/lib/model-registry/badges";
import type { EnrichedModelInfo } from "../src/lib/model-registry/schema";

test("badge specs cover reasoning, vision, audio, pdf, image-gen, tools, deprecated, fallback, and newly synced", () => {
  for (const key of [
    "reasoning",
    "vision",
    "audio",
    "pdf",
    "image_gen",
    "tools",
    "tools_verified",
    "structured",
    "deprecated",
    "fallback",
    "newly_synced",
  ] as const) {
    const spec = CAPABILITY_BADGE_SPECS[key];
    assert.ok(spec, `missing badge spec for ${key}`);
    assert.ok(spec.label.length > 0 && spec.shortLabel.length > 0);
  }
});

test("rowStatusBadges surfaces only high-signal status pills (deprecated, fallback, newly_synced)", () => {
  const base = MODELS["anthropic:claude-sonnet-5-5"];
  assert.ok(base);
  assert.deepEqual(rowStatusBadges(base), [], "healthy current curated model keeps row clean");

  const newlySynced: EnrichedModelInfo = { ...base, newlySynced: true };
  assert.deepEqual(rowStatusBadges(newlySynced).map((b) => b.key), ["newly_synced"]);

  const fallbackModel: EnrichedModelInfo = { ...base, fallback: true };
  assert.deepEqual(rowStatusBadges(fallbackModel).map((b) => b.key), ["fallback"]);

  const deprecated: EnrichedModelInfo = { ...base, status: "deprecated", legacy: true, retiresOn: "2027-01-01" };
  assert.deepEqual(rowStatusBadges(deprecated).map((b) => b.key), ["deprecated"]);
});

test("detailCapabilityBadges and matchesCapabilityFilters accurately reflect normalized capabilities", () => {
  const gemini = MODELS["google:gemini-3.8-flash"];
  assert.ok(gemini);
  const badgeKeys = detailCapabilityBadges(gemini).map((b) => b.key);
  assert.ok(badgeKeys.includes("reasoning"));
  assert.ok(badgeKeys.includes("vision"));
  assert.ok(badgeKeys.includes("audio"));
  assert.ok(badgeKeys.includes("pdf"));
  assert.ok(badgeKeys.includes("structured"));

  assert.equal(matchesCapabilityFilters(gemini, new Set(["reasoning", "vision", "pdf", "structured"])), true);

  const imageModel = GEN_MODELS.find((m) => m.modality === "image");
  assert.ok(imageModel);
  assert.equal(matchesCapabilityFilters(imageModel, new Set(["reasoning"])), false);
  assert.ok(detailCapabilityBadges(imageModel).some((b) => b.key === "image_gen"));

  const meta = resolveClientModelMetadata(gemini);
  assert.equal(formatEffortRange(meta.capabilities), "Low–High");
  assert.equal(formatMaxOutput(meta.capabilities.maxOutputTokens), "66K");
  assert.equal(formatMaxOutput(128_000), "128K");
  assert.equal(formatMaxOutput(1_000_000), "1M");
});

test("bundle-split invariant: model-selector.tsx has zero static imports of model-catalogue or model-compatibility-badges", () => {
  const src = readFileSync("src/components/chat/model-selector.tsx", "utf8");
  const staticImports = src
    .split(/\r?\n/)
    .filter((line) => /^\s*import\s+/.test(line) && !/^\s*import\s+type\s+/.test(line));
  for (const line of staticImports) {
    assert.doesNotMatch(line, /model-catalogue/, "model-selector must only load model-catalogue dynamically");
    assert.doesNotMatch(line, /model-compatibility-badges/, "model-selector must keep badge UI in the catalogue chunk");
  }
});
