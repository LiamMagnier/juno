import test from "node:test";
import assert from "node:assert/strict";
import { estimateWorkRunCost, WORK_PREFLIGHT_CONFIRMATION_MICRO_USD } from "@/lib/work/preflight-cost";

test("the Work cost preflight is deterministic and asks before an expensive run", () => {
  const short = estimateWorkRunCost({ modelId: "deepseek:deepseek-v4-flash", goalChars: 20 });
  const long = estimateWorkRunCost({
    modelId: "anthropic:claude-opus-5",
    goalChars: 20_000,
    attachmentChars: 80_000,
  });

  assert.deepEqual(short, estimateWorkRunCost({ modelId: "deepseek:deepseek-v4-flash", goalChars: 20 }));
  assert.equal(short.requiresConfirmation, short.estimatedCostMicroUsd >= WORK_PREFLIGHT_CONFIRMATION_MICRO_USD);
  assert.ok(long.estimatedCostMicroUsd > short.estimatedCostMicroUsd);
  assert.equal(long.requiresConfirmation, true);
});

