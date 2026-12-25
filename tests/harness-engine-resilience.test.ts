import test from "node:test";
import assert from "node:assert/strict";
import { runHarnessResilienceSuite } from "@/lib/eval/harness-resilience";
import * as modelRegistryContract from "@/lib/model-registry/harness-contract";
import {
  adaptModelRegistryContract,
  createDefaultModelCatalogPort,
  createVerifierCritic,
  HarnessProviderError,
  runAgentHarness,
  type HarnessModelPort,
  type SandboxExecutionPort,
} from "@/lib/harness";

test("Reproducible harness resilience eval suite passes all 5 scenarios deterministically", async () => {
  const report = await runHarnessResilienceSuite();
  assert.equal(report.total, 5);
  for (const s of report.scenarios) {
    assert.equal(
      s.passed,
      true,
      `Scenario ${s.id} failed: ${s.assertions.filter((a) => !a.passed).map((a) => `${a.name}: ${a.detail}`).join("; ")}`,
    );
  }
  assert.equal(report.allPassed, true);
});

test("AgentHarness ends with checks_failing (never false done_checked) when repair rounds are exhausted", async () => {
  const sandbox: SandboxExecutionPort = {
    async exec() {
      return { status: "failed", exitCode: 1, stdout: "", stderr: "TypeError: still broken", durationMs: 20 };
    },
  };
  let calls = 0;
  const model: HarnessModelPort = {
    async *stream() {
      calls += 1;
      yield { type: "text_delta", text: `Attempt ${calls} finished.` };
      yield { type: "usage", usage: { inputTokens: 100, outputTokens: 20 } };
      yield { type: "done", stopReason: "end_turn" };
    },
  };

  const result = await runAgentHarness({
    runId: "r-repair-cap",
    sessionId: "s-repair-cap",
    mode: "code",
    goal: "Fix the build.",
    systemPrompt: "Coder.",
    requestedModelId: "openai:gpt-5.4",
    maxRepairRounds: 1,
    signal: new AbortController().signal,
    model,
    catalog: createDefaultModelCatalogPort({ isConfigured: () => true }),
    verifier: createVerifierCritic({ sandbox }),
    verificationChecks: [{ id: "build", kind: "build", command: "npm run build", timeoutMs: 5_000, required: true }],
  });

  assert.equal(result.endReason, "checks_failing");
  assert.equal(calls, 2, "1 initial attempt + 1 bounded repair round");
});

test("AgentHarness never retries after first streamed token (no duplicate text or double billing)", async () => {
  let calls = 0;
  const model: HarnessModelPort = {
    async *stream() {
      calls += 1;
      yield { type: "text_delta", text: "Partial answer..." };
      throw new HarnessProviderError("Socket reset mid-stream", {
        code: "network",
        retryable: true,
        preFirstByte: false,
      });
    },
  };

  const result = await runAgentHarness({
    runId: "r-mid-stream",
    sessionId: "s-mid-stream",
    mode: "chat",
    goal: "Explain TLS.",
    systemPrompt: "Assistant.",
    requestedModelId: "openai:gpt-5.4",
    signal: new AbortController().signal,
    model,
    catalog: createDefaultModelCatalogPort({ isConfigured: () => true }),
  });

  assert.equal(calls, 1, "must not retry once tokens already streamed");
  assert.equal(result.endReason, "error");
});

test("adaptModelRegistryContract bridges dynamic Phase 4 registry entries onto ModelCatalogPort", () => {
  const port = adaptModelRegistryContract({
    resolveModelEntry: (id) =>
      id === "custom:fast-coder"
        ? {
            id,
            provider: "custom",
            providerModel: "fast-coder",
            name: "Fast Coder",
            capabilities: {
              contextWindow: 128_000,
              maxOutputTokens: 8_192,
              modalities: { input: { vision: false, audio: false, pdfNative: false }, output: { image: false } },
              tools: { supported: true, agentic: true, structuredOutput: "native_json_schema", webSearch: false, toolProbeVerdict: "verified" },
              reasoning: { supported: true, effortLevels: ["low", "high"] },
              pricing: { inputPerMTok: 1.5, outputPerMTok: 6, cacheReadPerMTok: 0.15, costTier: 1, source: "registry" },
              latency: { tier: "fast" },
              lifecycle: { status: "discovered", replacedBy: null },
            },
            available: true,
          }
        : null,
  });

  const resolved = port.resolveModel("custom:fast-coder");
  assert.ok(resolved);
  assert.equal(resolved.capabilities.verifiedTools, true);
  assert.equal(resolved.pricing.inputMicroUsdPerMTok, 1_500_000);
  assert.equal(port.priceFor("custom:fast-coder")?.outputMicroUsdPerMTok, 6_000_000);
});

test("adaptModelRegistryContract integrates directly with Phase 4 live model-registry/harness-contract", () => {
  const livePort = adaptModelRegistryContract(modelRegistryContract);
  const model = livePort.resolveModel("anthropic:claude-sonnet-4-6");
  assert.ok(model, "resolved live registry model");
  assert.equal(model.provider, "anthropic");
  assert.ok(model.contextWindow >= 200_000);
  assert.ok(model.maxOutputTokens > 0);
  const rates = livePort.priceFor("anthropic:claude-sonnet-4-6");
  assert.ok(rates && rates.inputMicroUsdPerMTok > 0 && rates.outputMicroUsdPerMTok > 0);
});
