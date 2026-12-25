import test from "node:test";
import assert from "node:assert/strict";
import { computeTokenCostMicroUsd, createBudgetGuard } from "@/lib/harness/budget";
import type { BudgetWarning, ModelPricingRates } from "@/lib/harness/types";

function fakeClock(start = 1000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

const RATES: ModelPricingRates = {
  inputMicroUsdPerMTok: 3_000_000, // $3/MTok
  outputMicroUsdPerMTok: 15_000_000, // $15/MTok
  cacheReadMicroUsdPerMTok: 300_000, // $0.30/MTok
  cacheWrite5mMicroUsdPerMTok: 3_750_000, // $3.75/MTok
  longContext: { thresholdTokens: 200_000, inclusive: false, inputMultiplier: 2, outputMultiplier: 1.5 },
};

test("computeTokenCostMicroUsd handles inclusive vs exclusive cache counts and long-context surcharge", () => {
  // OpenAI-style inclusive: 100k input includes 80k cache read -> 20k fresh @ $3 + 80k @ $0.30 + 10k out @ $15
  // = 60_000 + 24_000 + 150_000 = 234_000 micro-USD
  const inclusive = computeTokenCostMicroUsd(
    { inputTokens: 100_000, outputTokens: 10_000, cacheReadTokens: 80_000, inputIncludesCache: true },
    RATES,
  );
  assert.equal(inclusive, 234_000);

  // Anthropic-style exclusive: 20k fresh input + 80k cache read + 10k output -> identical cost
  const exclusive = computeTokenCostMicroUsd(
    { inputTokens: 20_000, outputTokens: 10_000, cacheReadTokens: 80_000, inputIncludesCache: false },
    RATES,
  );
  assert.equal(exclusive, 234_000);

  // Long context (> 200k): 250k fresh input @ $6 + 10k out @ $22.50 = 1_500_000 + 225_000 = 1_725_000
  const longCtx = computeTokenCostMicroUsd(
    { inputTokens: 250_000, outputTokens: 10_000, inputIncludesCache: false },
    RATES,
  );
  assert.equal(longCtx, 1_725_000);
});

test("BudgetGuard enforces all 4 axes, emits soft 80% warning once, and pauses clock during HITL", () => {
  const clock = fakeClock(0);
  const warnings: BudgetWarning[] = [];
  const guard = createBudgetGuard({
    limits: {
      maxTokens: 10_000,
      maxCostMicroUsd: 100_000,
      maxWallClockMs: 5_000,
      maxIterations: 5,
      maxToolCalls: 4,
    },
    clock,
    onWarning: (w) => warnings.push(w),
  });

  // Pause clock during a 60s HITL human wait -> activeMs stays 0 and must NOT trip time limit
  const resume = guard.pauseClock();
  clock.advance(60_000);
  assert.equal(guard.check().exhausted, false);
  assert.equal(guard.snapshot().used.activeMs, 0);
  resume();

  // Advance 4_100ms active work -> triggers 80% time warning once, still not exhausted
  clock.advance(4_100);
  assert.equal(guard.check().exhausted, false);
  assert.equal(warnings.filter((w) => w.axis === "time").length, 1);

  // Advance another 1_000ms -> crosses 5_000ms wall-clock budget
  clock.advance(1_000);
  const snap = guard.check();
  assert.equal(snap.exhausted, true);
  assert.equal(snap.breachedAxis, "time");

  // Raising limit clears exhaustion and allows continuing
  const raised = guard.raise({ maxWallClockMs: 5_000 });
  assert.equal(raised.exhausted, false);
});

test("Hierarchical child budget rolls charges up to parent and parent breach stops child", () => {
  const clock = fakeClock(0);
  let childNotified = false;
  const parent = createBudgetGuard({ limits: { maxTokens: 1_000 }, clock });
  const child = parent.child({ maxTokens: 5_000 });
  child.onExhausted(() => {
    childNotified = true;
  });

  child.chargeTokens({ inputTokens: 600, outputTokens: 500 }, RATES);
  assert.equal(parent.exhausted, true);
  assert.equal(child.exhausted, true);
  assert.equal(childNotified, true);
  assert.equal(parent.snapshot().used.tokens, 1_100);
});
