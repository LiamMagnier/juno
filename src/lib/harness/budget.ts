/**
 * 4-Axis Hierarchical Budget Guard (tokens, integer micro-USD, active
 * wall-clock time, iterations & tool calls).
 *
 * Key production properties:
 * - Integer micro-USD accounting (no floating-point drift across hundreds of steps).
 * - Prompt-cache aware (handles OpenAI/Gemini inclusive vs Anthropic exclusive input counts,
 *   plus 5m/1h cache writes and long-context surcharge thresholds).
 * - Clock pausing around HITL approval waits (`pauseClock()`) so waiting for a human
 *   never trips the wall-clock runtime budget.
 * - Hierarchical child ledgers (`child()`): charges roll up to the parent and parent
 *   exhaustion stops every child immediately.
 * - Soft warning callbacks at `warningFraction` (default 80%) once per axis.
 */

import {
  systemHarnessClock,
  type BudgetAxis,
  type BudgetLimits,
  type BudgetSnapshot,
  type BudgetUsageCounts,
  type BudgetWarning,
  type HarnessClock,
  type ModelPricingRates,
  type TokenUsageReport,
} from "./types";

export const DEFAULT_BUDGET_WARNING_FRACTION = 0.8;

export interface BudgetGuard {
  chargeTokens(usage: TokenUsageReport, rates: ModelPricingRates): BudgetSnapshot;
  chargeToolFee(microUsd: number): BudgetSnapshot;
  beginIteration(): BudgetSnapshot;
  recordToolCall(): BudgetSnapshot;
  /** Pause the active wall-clock timer (e.g. while waiting for HITL approval). Returns resume fn. */
  pauseClock(): () => void;
  /** Re-evaluate all limits including elapsed active wall-clock time. */
  check(): BudgetSnapshot;
  /** Register a one-shot exhaustion listener. Returns unsubscribe fn. */
  onExhausted(listener: (snapshot: BudgetSnapshot) => void): () => void;
  /** Create a child guard whose charges roll up to this guard. */
  child(limits?: BudgetLimits): BudgetGuard;
  /** Raise existing caps (top-up); never turns an uncapped axis into a capped one. */
  raise(add: BudgetLimits): BudgetSnapshot;
  snapshot(): BudgetSnapshot;
  readonly exhausted: boolean;
  readonly reason: string | undefined;
}

export interface BudgetGuardOptions {
  limits?: BudgetLimits;
  clock?: HarnessClock;
  warningFraction?: number;
  onWarning?: (warning: BudgetWarning) => void;
}

/**
 * Computes exact integer micro-USD cost for a single provider request.
 * Pricing rates are in integer micro-USD per 1,000,000 tokens:
 *   costMicroUsd = Math.round(tokens * rateMicroUsdPerMTok / 1_000_000)
 */
export function computeTokenCostMicroUsd(usage: TokenUsageReport, rates: ModelPricingRates): number {
  const rawInput = Math.max(0, Math.round(usage.inputTokens));
  const output = Math.max(0, Math.round(usage.outputTokens));
  const cacheRead = Math.max(0, Math.round(usage.cacheReadTokens ?? 0));
  const cacheWrite5m = Math.max(0, Math.round(usage.cacheWrite5mTokens ?? 0));
  const cacheWrite1h = Math.max(0, Math.round(usage.cacheWrite1hTokens ?? 0));
  const splitWrites = cacheWrite5m + cacheWrite1h;
  const cacheWrite = splitWrites > 0 ? splitWrites : Math.max(0, Math.round(usage.cacheWriteTokens ?? 0));

  const inclusive = usage.inputIncludesCache !== false;
  const freshInput = inclusive ? Math.max(0, rawInput - cacheRead - cacheWrite) : rawInput;
  const totalInput = inclusive ? Math.max(rawInput, freshInput + cacheRead + cacheWrite) : rawInput + cacheRead + cacheWrite;

  let inputMul = 1;
  let outputMul = 1;
  if (rates.longContext) {
    const over = rates.longContext.inclusive
      ? totalInput >= rates.longContext.thresholdTokens
      : totalInput > rates.longContext.thresholdTokens;
    if (over) {
      inputMul = rates.longContext.inputMultiplier;
      outputMul = rates.longContext.outputMultiplier;
    }
  }

  const inputRate = rates.inputMicroUsdPerMTok * inputMul;
  const outputRate = rates.outputMicroUsdPerMTok * outputMul;
  const cacheReadRate = (rates.cacheReadMicroUsdPerMTok ?? rates.inputMicroUsdPerMTok) * inputMul;
  const defaultWriteRate = (rates.cacheWriteMicroUsdPerMTok ?? rates.inputMicroUsdPerMTok) * inputMul;

  const writeMicroUsd =
    splitWrites > 0
      ? (cacheWrite5m * ((rates.cacheWrite5mMicroUsdPerMTok ?? defaultWriteRate) * inputMul) +
          cacheWrite1h * ((rates.cacheWrite1hMicroUsdPerMTok ?? defaultWriteRate) * inputMul)) /
        1_000_000
      : (cacheWrite * defaultWriteRate) / 1_000_000;

  const total =
    (freshInput * inputRate) / 1_000_000 +
    (cacheRead * cacheReadRate) / 1_000_000 +
    writeMicroUsd +
    (output * outputRate) / 1_000_000;

  return Math.max(0, Math.round(total));
}

function formatAxisReason(axis: BudgetAxis, limit: number): string {
  switch (axis) {
    case "tokens":
      return `Token budget reached (${limit.toLocaleString("en-US")} tokens).`;
    case "cost":
      return `Cost budget reached ($${(limit / 1_000_000).toFixed(4)}).`;
    case "time":
      return `Active wall-clock time budget reached (${Math.round(limit / 1000)}s).`;
    case "iterations":
      return `Iteration limit reached (${limit} iterations).`;
    case "tool_calls":
      return `Tool-call limit reached (${limit} calls).`;
  }
}

export class HierarchicalBudgetGuard implements BudgetGuard {
  private limits: BudgetLimits;
  private readonly clock: HarnessClock;
  private readonly warningFraction: number;
  private readonly onWarningCb?: (warning: BudgetWarning) => void;
  private readonly parent?: HierarchicalBudgetGuard;

  private readonly used: BudgetUsageCounts = {
    tokens: 0,
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    reasoningTokens: 0,
    costMicroUsd: 0,
    activeMs: 0,
    iterations: 0,
    toolCalls: 0,
  };

  private activeStartedAt: number;
  private pauseDepth = 0;
  private breachedAxis?: BudgetAxis;
  private breachedReason?: string;
  private notifiedExhausted = false;
  private readonly warnedAxes = new Set<BudgetAxis>();
  private readonly exhaustedListeners = new Set<(snapshot: BudgetSnapshot) => void>();

  constructor(options: BudgetGuardOptions = {}, parent?: HierarchicalBudgetGuard) {
    this.limits = { ...options.limits };
    this.clock = options.clock ?? parent?.clock ?? systemHarnessClock;
    this.warningFraction = options.warningFraction ?? DEFAULT_BUDGET_WARNING_FRACTION;
    this.onWarningCb = options.onWarning;
    this.parent = parent;
    this.activeStartedAt = this.clock.now();

    parent?.onExhausted(() => {
      this.emitExhausted(this.snapshot());
    });
  }

  private currentActiveMs(): number {
    if (this.pauseDepth > 0) return this.used.activeMs;
    const delta = Math.max(0, this.clock.now() - this.activeStartedAt);
    return this.used.activeMs + delta;
  }

  pauseClock(): () => void {
    const parentResume = this.parent?.pauseClock();
    if (this.pauseDepth === 0) {
      this.used.activeMs = this.currentActiveMs();
    }
    this.pauseDepth += 1;
    let resumed = false;
    return () => {
      if (resumed) return;
      resumed = true;
      this.pauseDepth = Math.max(0, this.pauseDepth - 1);
      if (this.pauseDepth === 0) {
        this.activeStartedAt = this.clock.now();
      }
      parentResume?.();
    };
  }

  get exhausted(): boolean {
    return this.breachedAxis !== undefined || (this.parent?.exhausted ?? false);
  }

  get reason(): string | undefined {
    return this.breachedReason ?? this.parent?.reason;
  }

  onExhausted(listener: (snapshot: BudgetSnapshot) => void): () => void {
    this.exhaustedListeners.add(listener);
    return () => this.exhaustedListeners.delete(listener);
  }

  child(limits: BudgetLimits = {}): BudgetGuard {
    return new HierarchicalBudgetGuard(
      {
        limits,
        clock: this.clock,
        warningFraction: this.warningFraction,
        onWarning: this.onWarningCb,
      },
      this,
    );
  }

  private emitExhausted(snap: BudgetSnapshot): void {
    if (this.notifiedExhausted) return;
    this.notifiedExhausted = true;
    for (const listener of this.exhaustedListeners) {
      try {
        listener(snap);
      } catch {
        /* listeners must not break budget enforcement */
      }
    }
  }

  private evaluate(): BudgetSnapshot {
    const activeMs = this.currentActiveMs();
    const checks: Array<[BudgetAxis, number, number | undefined]> = [
      ["tokens", this.used.tokens, this.limits.maxTokens],
      ["cost", this.used.costMicroUsd, this.limits.maxCostMicroUsd],
      ["time", activeMs, this.limits.maxWallClockMs],
      ["iterations", this.used.iterations, this.limits.maxIterations],
      ["tool_calls", this.used.toolCalls, this.limits.maxToolCalls],
    ];

    for (const [axis, value, limit] of checks) {
      if (limit === undefined || !Number.isFinite(limit) || limit <= 0) continue;
      if (value >= limit) {
        if (this.breachedAxis === undefined) {
          this.breachedAxis = axis;
          this.breachedReason = formatAxisReason(axis, limit);
        }
      } else if (
        this.onWarningCb &&
        !this.warnedAxes.has(axis) &&
        value / limit >= this.warningFraction
      ) {
        this.warnedAxes.add(axis);
        const fraction = Math.min(1, value / limit);
        this.onWarningCb({
          axis,
          fraction,
          used: value,
          limit,
          detail: `${Math.round(fraction * 100)}% of ${axis} budget used.`,
        });
      }
    }

    // Also evaluate parent time/limits so parent breach surfaces immediately.
    this.parent?.check();
    const snap = this.snapshot();
    if (snap.exhausted) this.emitExhausted(snap);
    return snap;
  }

  chargeTokens(usage: TokenUsageReport, rates: ModelPricingRates): BudgetSnapshot {
    const input = Math.max(0, Math.round(usage.inputTokens));
    const output = Math.max(0, Math.round(usage.outputTokens));
    const cacheRead = Math.max(0, Math.round(usage.cacheReadTokens ?? 0));
    const cacheWrite = Math.max(
      0,
      Math.round(
        (usage.cacheWrite5mTokens ?? 0) + (usage.cacheWrite1hTokens ?? 0) || (usage.cacheWriteTokens ?? 0),
      ),
    );
    const reasoning = Math.max(0, Math.round(usage.reasoningTokens ?? 0));
    const totalInput = usage.inputIncludesCache === false ? input + cacheRead + cacheWrite : input;
    const cost = computeTokenCostMicroUsd(usage, rates);

    this.used.inputTokens += totalInput;
    this.used.outputTokens += output;
    this.used.cacheReadTokens += cacheRead;
    this.used.cacheWriteTokens += cacheWrite;
    this.used.reasoningTokens += reasoning;
    this.used.tokens += totalInput + output;
    this.used.costMicroUsd += cost;

    this.parent?.chargeTokens(usage, rates);
    return this.evaluate();
  }

  chargeToolFee(microUsd: number): BudgetSnapshot {
    const fee = Math.max(0, Math.round(microUsd));
    this.used.costMicroUsd += fee;
    this.parent?.chargeToolFee(fee);
    return this.evaluate();
  }

  beginIteration(): BudgetSnapshot {
    this.used.iterations += 1;
    this.parent?.beginIteration();
    return this.evaluate();
  }

  recordToolCall(): BudgetSnapshot {
    this.used.toolCalls += 1;
    this.parent?.recordToolCall();
    return this.evaluate();
  }

  check(): BudgetSnapshot {
    return this.evaluate();
  }

  raise(add: BudgetLimits): BudgetSnapshot {
    const next: BudgetLimits = { ...this.limits };
    const bump = (key: keyof BudgetLimits) => {
      const delta = add[key];
      const current = next[key];
      if (delta !== undefined && delta > 0 && current !== undefined) {
        next[key] = current + delta;
      }
    };
    bump("maxTokens");
    bump("maxCostMicroUsd");
    bump("maxWallClockMs");
    bump("maxIterations");
    bump("maxToolCalls");
    this.limits = next;

    if (this.breachedAxis !== undefined) {
      const activeMs = this.currentActiveMs();
      const cleared =
        (next.maxTokens === undefined || this.used.tokens < next.maxTokens) &&
        (next.maxCostMicroUsd === undefined || this.used.costMicroUsd < next.maxCostMicroUsd) &&
        (next.maxWallClockMs === undefined || activeMs < next.maxWallClockMs) &&
        (next.maxIterations === undefined || this.used.iterations < next.maxIterations) &&
        (next.maxToolCalls === undefined || this.used.toolCalls < next.maxToolCalls);
      if (cleared) {
        this.breachedAxis = undefined;
        this.breachedReason = undefined;
        this.notifiedExhausted = false;
      }
    }
    return this.snapshot();
  }

  snapshot(): BudgetSnapshot {
    const parentSnap = this.parent?.snapshot();
    const exhausted = this.breachedAxis !== undefined || (parentSnap?.exhausted ?? false);
    const breachedAxis = this.breachedAxis ?? parentSnap?.breachedAxis;
    const reason = this.breachedReason ?? parentSnap?.reason;
    return {
      used: {
        ...this.used,
        activeMs: this.currentActiveMs(),
      },
      limits: { ...this.limits },
      exhausted,
      ...(breachedAxis ? { breachedAxis } : {}),
      ...(reason ? { reason } : {}),
    };
  }
}

export function createBudgetGuard(options: BudgetGuardOptions = {}): BudgetGuard {
  return new HierarchicalBudgetGuard(options);
}
