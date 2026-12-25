import test from "node:test";
import assert from "node:assert/strict";
import {
  checkModelCapabilities,
  createModelCatalogPort,
  estimateTurnCostMicroUsd,
  resolveModelEntry,
  selectFallbackModel,
} from "../src/lib/model-registry/harness-contract";
import { reconcileRegistry } from "../src/lib/model-registry/reconciler";

const NOW = new Date("2026-11-11T12:00:00.000Z");

test("checkModelCapabilities enforces multimodality, verified tools, context/output, effort clamping, and fail-closed discovery", () => {
  const snapshot = reconcileRegistry({
    now: NOW,
    today: "2026-11-11",
    discoveryResults: [
      {
        provider: "openai",
        status: "ok",
        errorCode: null,
        models: [{ provider: "openai", providerModel: "gpt-7-unprobed", source: "api:https://api.openai.com/v1/models" }],
      },
    ],
    probes: new Map([
      [
        "anthropic:claude-sonnet-5-5",
        {
          status: "passed",
          checkedAt: NOW,
          expiresAt: new Date(NOW.getTime() + 86_400_000),
          probeVersion: 2,
          evidence: {
            tools: {
              probeVersion: 2,
              verdict: "verified",
              checkedAt: NOW.toISOString(),
              expiresAt: new Date(NOW.getTime() + 86_400_000).toISOString(),
              adapter: "anthropic-native",
              checks: { roundTrip: "passed", parallel: "passed", toolImage: "passed" },
            },
          },
        },
      ],
    ]),
  });

  // Verified Claude Sonnet 5.5 satisfies vision + pdf + verified tools + structured output
  const ok = checkModelCapabilities(
    "anthropic:claude-sonnet-5-5",
    {
      vision: true,
      pdf: true,
      tools: true,
      requireVerifiedTools: true,
      structuredOutput: true,
      minContextTokens: 200_000,
      minMaxOutputTokens: 64_000,
      reasoningEffort: "high",
      plan: "PRO",
    },
    snapshot,
  );
  assert.equal(ok.compatible, true);
  assert.deepEqual(ok.missing, []);
  assert.equal(ok.clampedEffort, "high");

  // Unprobed discovery fails closed and returns a safe curated fallback candidate
  const unprobed = checkModelCapabilities("openai:gpt-7-unprobed", { tools: true, plan: "PRO" }, snapshot);
  assert.equal(unprobed.compatible, false);
  assert.ok(unprobed.missing.includes("discovery_unprobed"));
  assert.ok(unprobed.fallbackCandidate);
  assert.equal(unprobed.fallbackCandidate?.origin, "curated");

  // Effort clamping respects model ceiling (Gemini 3.8 Flash rejects "max" -> resets to default "medium")
  const geminiCheck = checkModelCapabilities("google:gemini-3.8-flash", { reasoningEffort: "max", plan: "PRO" }, snapshot);
  assert.equal(geminiCheck.clampedEffort, "medium");
});

test("estimateTurnCostMicroUsd accurately prices standard, long-context, fast tier, and web search tool fees", () => {
  const snapshot = reconcileRegistry({ now: NOW, today: "2026-11-11" });
  const entry = resolveModelEntry("openai:gpt-6.2-sol", snapshot);
  assert.ok(entry);

  // 10K fresh input ($2/MTok = 20,000 µUSD) + 2K output ($10/MTok = 20,000 µUSD) + 1 web search ($0.01 = 10,000 µUSD)
  const base = estimateTurnCostMicroUsd(
    "openai:gpt-6.2-sol",
    { inputTokens: 10_000, outputTokens: 2_000, webSearchRequests: 1 },
    snapshot,
  );
  assert.ok(base);
  assert.equal(base.tokenMicroUsd, 40_000);
  assert.equal(base.toolFeeMicroUsd, 10_000);
  assert.equal(base.microUsd, 50_000);
  assert.equal(base.longContextApplied, false);

  // Fast mode doubles token cost (2x on GPT-6.2 Sol)
  const fast = estimateTurnCostMicroUsd(
    "openai:gpt-6.2-sol",
    { inputTokens: 10_000, outputTokens: 2_000, fastMode: true },
    snapshot,
  );
  assert.ok(fast);
  assert.equal(fast.tokenMicroUsd, 80_000);

  // Long context (>272K on GPT-6.2 Sol -> 2x input, 1.5x output)
  const longCtx = estimateTurnCostMicroUsd(
    "openai:gpt-6.2-sol",
    { inputTokens: 300_000, outputTokens: 1_000 },
    snapshot,
  );
  assert.ok(longCtx);
  assert.equal(longCtx.longContextApplied, true);
  assert.equal(longCtx.tokenMicroUsd, 300_000 * 4 + 1_000 * 15);
});

test("selectFallbackModel picks a healthy cross-provider non-training alternate and skips content_filter", () => {
  const snapshot = reconcileRegistry({ now: NOW, today: "2026-11-11" });

  // Never suggest fallback on safety refusal
  const safetyRefusal = selectFallbackModel("anthropic:claude-sonnet-5-5", "content_filter", { plan: "PRO" }, snapshot);
  assert.equal(safetyRefusal, null);

  // Provider outage picks a different provider that does not train on prompts
  const fallback = selectFallbackModel(
    "anthropic:claude-sonnet-5-5",
    "capacity",
    { plan: "PRO", vision: true, tools: true },
    snapshot,
  );
  assert.ok(fallback);
  assert.notEqual(fallback.provider, "anthropic");
  assert.equal(fallback.capabilities.lifecycle.trainsOnPrompts, false);
  assert.equal(fallback.capabilities.modalities.input.vision, true);
  assert.equal(fallback.capabilities.tools.agentic, true);
});

test("createModelCatalogPort satisfies harness ModelCatalogPort contract with exact integer micro-USD rates", () => {
  const snapshot = reconcileRegistry({ now: NOW, today: "2026-11-11" });
  const port = createModelCatalogPort(snapshot);

  const resolved = port.resolveModel("anthropic:claude-opus-5-5");
  assert.ok(resolved);
  assert.equal(resolved.id, "anthropic:claude-opus-5-5");
  assert.ok(resolved.maxOutputTokens >= 64_000);
  assert.equal(resolved.pricing.inputMicroUsdPerMTok, Math.round(resolved.pricing.inputPerMTokUsd * 1_000_000));
  assert.equal(resolved.capabilities.vision, true);

  const fastRates = port.priceFor("anthropic:claude-opus-5-5", "fast");
  const stdRates = port.priceFor("anthropic:claude-opus-5-5", "standard");
  assert.ok(fastRates && stdRates);
  assert.equal(fastRates.inputMicroUsdPerMTok, stdRates.inputMicroUsdPerMTok * 2);

  const candidates = port.listCandidates({ plan: "PRO", capabilities: ["vision", "tools", "structured_output"] });
  assert.ok(candidates.length > 0);
  for (const c of candidates) {
    assert.equal(c.capabilities.vision, true);
    assert.equal(c.capabilities.tools, true);
    assert.notEqual(c.capabilities.structuredOutput, "none");
    assert.equal(c.trainsOnPrompts, false);
  }
});
