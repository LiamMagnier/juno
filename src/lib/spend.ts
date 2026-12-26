import "server-only";
import type { FastMode } from "@/lib/pricing";
import { spendKindFilter, type SpendScope } from "@/lib/research/spend-windows";
import { cache } from "react";
import { Prisma } from "@prisma/client";
import type { Plan } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { resolveModel } from "@/lib/models";
import { estimateTokensFromChars, tokenRate, type GenerationCostOpts } from "@/lib/pricing";
import { estimateTurnCostUsd } from "@/lib/turn-pricing";
import { sendBudgetAlert } from "@/lib/email";
import { getUserPlan } from "@/lib/usage";
import { audioRequestCostMicroUsd } from "@/lib/audio-gen-core";
import { drawCreditsForPeriod, readPeriodCredit } from "@/lib/billing/credit-ledger";
import { periodCreditCeilingMicroUsd } from "@/lib/credits";
import {
  DEFAULT_ESTIMATE_MICRO_USD,
  REFERENCE_MONTH_MS,
  unitCeilingMicroUsd,
  effectiveBudget,
  windowBaseMicroUsd,
  usageWindowGrid,
  windowVerdict,
  type BudgetCapSource,
  type EffectiveBudget,
  type SpendKind,
  type UsageWindowCell,
  type UsageWindowName,
} from "@/lib/spend-ceiling";

/**
 * The single budget module: per-plan monthly API budgets, per-request cost
 * computation, the ApiSpend ledger writer, the reservation ledger, and the
 * pre-stream budget gate.
 *
 * Money is integer micro-USD (1e-6 $) end to end. Budgets are defined in EUR
 * and treated 1:1 with the USD model prices unless API_COST_EUR_PER_USD says
 * how many EUR one USD of model spend costs (e.g. 0.92).
 *
 * The arithmetic that decides WHICH ceiling binds lives in `spend-ceiling.ts`,
 * free of Prisma so it can be tested; this module is the I/O around it.
 */

/**
 * Monthly API budget per plan, in EUR. null = the plan states no figure of its
 * own (OWNER) — which is NOT the same as unlimited. `effectiveBudget` turns a
 * null here into PERSONAL_DEFAULT_CAP_EUR, or into whatever lower number the
 * account set for itself; only `Settings.spendCapDisabled` removes the ceiling.
 *
 * Sized against the HT price (VAT is collected on top by Stripe Tax and never
 * counts as revenue): every paid budget is 55% of the HT price, which leaves
 * ~45% for card fees, infrastructure, tax and margin even for a subscriber who
 * spends every cent of it — and most do not. Lite 9 € → 5 €; Pro 20 € → 11 €;
 * Plus 50 € → 27.50 €; Max ×5 100 € → 55 €; Max ×10 200 € → 110 €; Ultra
 * 500 € → 275 €. The "×N" in each plan name is this budget over Pro's. The
 * 5-hour and weekly windows derive from these proportionally.
 *
 * FREE is the free allowance: 0.20 € of model cost a month, and only on the
 * cost-1 models modelRequiredPlan() admits Free to — roughly 50 to 150 short
 * turns. Worst case it costs 0.20 € per free account per month.
 */
const BUDGET_EUR: Record<Plan, number | null> = {
  FREE: 0.2,
  LITE: 5,
  PRO: 11,
  PLUS: 27.5,
  MAX: 55,
  MAX20: 110,
  ULTRA: 275,
  OWNER: null,
};

/** How many EUR one USD of model spend costs. Defaults to 1 (EUR ≙ USD). */
export function eurPerUsd(): number {
  const raw = Number(process.env.API_COST_EUR_PER_USD);
  return Number.isFinite(raw) && raw > 0 ? raw : 1;
}

/** Plan budget in micro-USD, or null when the plan states no figure (OWNER). */
export function budgetForPlan(plan: Plan): number | null {
  const eur = BUDGET_EUR[plan];
  if (eur == null) return null;
  return Math.round((eur / eurPerUsd()) * 1_000_000);
}

/**
 * Cost of one chat request in micro-USD, from the per-model $/1M in/out
 * pricing in model-metrics.ts (µUSD = tokens × $/MTok — the 10^6s cancel).
 * Unknown models fall back to a mid-tier $2/$10 per MTok rate.
 */
export function modelRequestCost({
  modelId,
  promptTokens,
  completionTokens,
}: {
  modelId: string;
  promptTokens: number;
  completionTokens: number;
}): number {
  const { input, output } = modelRatesMicroUsdPerToken(modelId);
  return Math.max(0, Math.round(promptTokens * input + completionTokens * output));
}

/**
 * Per-token cost in micro-USD for a model (input and output). Numerically equal
 * to the $/MTok rates — the 10^6 (dollars→micro) and 10^6 (per-MTok→per-token)
 * cancel. Used for real-time, mid-stream budget enforcement in the chat route.
 */
export function modelRatesMicroUsdPerToken(modelId: string, fastMode: FastMode = false): {
  input: number; output: number; cacheRead: number;
  cacheWrite: number; cacheWrite5m: number; cacheWrite1h: number;
} {
  const model = resolveModel(modelId);
  // The streaming guard and final settlement use the same canonical rates,
  // including the served premium tier and both cache-write lifetimes.
  const rate = model ? tokenRate(model, fastMode) : null;
  return {
    input: rate?.input ?? 2,
    output: rate?.output ?? 10,
    cacheRead: rate?.cacheRead ?? 2,
    cacheWrite: rate?.cacheWrite ?? 2,
    cacheWrite5m: rate?.cacheWrite5m ?? 2,
    cacheWrite1h: rate?.cacheWrite1h ?? 2,
  };
}

/**
 * Flat per-request cost for media generations, in micro-USD. Image/video
 * providers report no token usage, so each request is billed a documented
 * approximation of public list prices:
 *
 *   image — GPT Image $0.04 · Nano Banana Pro $0.06 · Gemini flash image /
 *           Imagen $0.03 · lite tiers $0.01 · Grok Imagine $0.05 (quality) /
 *           $0.02 (fast) / $0.04 (2.0) · GLM Image / CogView / MiniMax Image $0.02 ·
 *           Muse Image $0.01
 *   video — $0.50 per clip, $0.25 for fast/mini tiers, $0.75 for
 *           cost-tier-3 flagships (Veo 3.1, Seedance 2.0, Hailuo 2.3…),
 *           Gemini Omni Flash $1.00 (~$0.10/s, metered at its 10s ceiling)
 *           · Grok Imagine Video per second at 8s/480p: $0.40 classic,
 *           $0.64 1.5, $0.16 1.5 Lite
 *   audio — Google's per-song list price: Lyria 3.5 and Lyria 3 Pro $0.08 a
 *           song, Lyria 3 Clip $0.04 a 30-second clip (audio-gen-core.ts)
 */
export function mediaRequestCost(modelId: string, kind: "image" | "video" | "audio"): number {
  const model = resolveModel(modelId);
  const id = (model?.id ?? modelId).toLowerCase();
  if (kind === "audio") return audioRequestCostMicroUsd(id);
  if (kind === "video") {
    // Gemini Omni Flash bills output tokens, not clips: 5,792 tokens a second
    // of 720p at $17.50/M is ~$0.10/s, and the prompt (not a field) sets the
    // 3-10s length, so a clip is metered at its longest: $1.00. Checked
    // before the "fast" tier below, which its id would otherwise match.
    // Omni 1.2 (2026-11-05): $12/M, ~$0.07/s, up to 15s, so $1.04 a clip.
    if (id.includes("gemini-omni-1.2")) return 1_043_000;
    if (id.includes("gemini-omni")) return 1_000_000;
    // Grok Imagine Video bills by the second (docs.x.ai model pages): at the
    // 8s / 480p default, classic $0.05/s = $0.40, 1.5 $0.08/s = $0.64, 1.5
    // Lite $0.02/s = $0.16. mediaCostFactor scales from there.
    if (id.includes("grok-imagine-video-2.0")) return 640_000;
    if (id.includes("grok-imagine-video-1.5-lite")) return 160_000;
    if (id.includes("grok-imagine-video-1.5")) return 640_000;
    if (id.includes("grok-imagine-video")) return 400_000;
    // MiniMax H3 / H3 Max bill by the second (pricing-paygo, 2026-10-04): at
    // the 5s / 768P default both are $0.08/s = $0.40 (2K is $0.13/s, H3 Max
    // 480P $0.05/s).
    if (id.includes("minimax-h3")) return 400_000;
    if (id.includes("seedance-2-6-flash")) return 250_000;
    if (/fast|mini|lite/.test(id)) return 250_000;
    return (model?.cost ?? 3) >= 3 ? 750_000 : 500_000;
  }
  if (id.includes("gpt-image")) return 40_000;
  if (id.includes("nano-banana-3")) return 60_000;
  if (id.includes("pro-image")) return 60_000;
  // Nano Banana 2.1: $30 per 1M image tokens, "equivalent to $0.0336 per 1K
  // image" (ai.google.dev/gemini-api/docs/pricing, 2026-10-10); mediaCostFactor
  // scales from 1K, the default.
  if (id.includes("nano-banana-2.1")) return 33_600;
  if (id.includes("lite")) return 10_000;
  if (id.includes("grok-imagine-image-2.0")) return 40_000;
  // docs.x.ai/developers/models: quality $0.05, fast $0.02 an image.
  if (id.includes("grok-imagine-image")) return id.includes("quality") ? 50_000 : 20_000;
  if (id.includes("glm-image") || id.includes("cogview") || id.includes("image-01")) return 20_000;
  // Meta bills Muse Image a flat $0.01 per returned image — the same whatever
  // reasoning_strength it ran at and whether or not it used its built-in web
  // and image search, neither of which is charged separately. Without this row
  // it fell to the $0.03 default and every generation was metered at 3x.
  if (id.includes("muse-image")) return 10_000;
  return 30_000;
}

export interface RecordSpendInput {
  /** Adapter receipts only: price tool rounds individually when fully reconciled. */
  requestUsages?: readonly GenerationCostOpts[];
  userId: string;
  agentId?: string;
  model: string;
  /**
   * "work" and "research" are ledger kinds, not chat: a Work run's model spend
   * and deep research's per-search vendor fees were previously billed to nobody
   * at all. `ApiSpend.kind` is a free-text column, so widening the union is the
   * whole change — but keep it a union, so a typo cannot invent a category the
   * usage breakdown will silently drop.
   */
  kind: SpendKind;
  /** Which surface produced the spend — "web" (site) or "app" (native app). */
  source?: "web" | "app";
  promptTokens?: number;
  completionTokens?: number;
  /** Reasoning/thinking tokens when the provider reports them separately. */
  reasoningTokens?: number;
  totalTokens?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  webSearchRequests?: number;
  xSearchRequests?: number;
  /** Fallback when the provider reported no usage: tokens ≈ chars / 4. */
  promptChars?: number;
  completionChars?: number;
  /** Streamed reasoning text length — floors thinking-heavy turns without usage. */
  reasoningChars?: number;
  fastMode?: FastMode;
  /**
   * Precomputed request cost in USD (cache-aware, per-provider, tool fees).
   * Combined with a recompute from tokens so a too-low estimate can't underbill
   * the ledger.
   */
  costUsd?: number;
  /**
   * `costUsd` was already priced request by request by a server-side meter
   * that saw what these token counts cannot say: each request's cache split
   * and its own context size. Today that is the Work runner's budget guard
   * only. The tokens are then stored as counts and `costUsd` is the charge;
   * the usual max against a recompute would price the aggregate as ONE
   * request, cache reads at the full input rate and a long-context surcharge
   * on a sum no request reached, which billed Work runs 5.6x to 22x
   * (metering-findings.md, M1). Without a positive `costUsd` it is ignored.
   */
  preReconciled?: boolean;
  /**
   * The call went through the provider's Batch API, which bills tokens at a
   * discount (`batchPriceMultiplier`). The user is billed what Juno paid: the
   * recompute from tokens applies the same discount, so the "never underbill"
   * max below cannot quietly restore the interactive price. A caller passing
   * `costUsd` with this flag passes the already-discounted figure.
   */
  batch?: boolean;
  /**
   * Set only by a writer that can legitimately retry the same charge — today,
   * the voice relay, which re-sends any delta it could not confirm. The unique
   * index on (userId, idempotencyKey) turns that retry into a no-op instead of
   * a second bill. Leave undefined for a caller that speaks once.
   */
  idempotencyKey?: string;
  /**
   * The `ref` this spend was reserved under, if it was. Settling here rather
   * than at each of the caller's exits is deliberate: a chat turn has four
   * places it can record spend and rather more places it can end, and a hold
   * that is never settled is a budget the user watches not recover.
   */
  ref?: string;
}

/**
 * Compute the request cost and append an ApiSpend ledger row. Fire-and-forget
 * safe: never throws into the caller's stream — failures are logged and the
 * generation proceeds unbilled rather than broken.
 *
 * Chat/code/task turns always recompute cost from tokens (and char floors)
 * using the shared pricing table, then take the MAX of that and any caller
 * estimate. Reconciled request receipts keep each request's own context and
 * speed tier; cumulative tool-turn tokens must not trigger one giant-request
 * surcharge. Missing usage, ignored reasoning tokens, or a stale rate
 * never under-report spend against the plan budget.
 */
export async function recordSpend(input: RecordSpendInput): Promise<boolean> {
  try {
    let promptTokens = Math.max(0, input.promptTokens ?? 0);
    let completionTokens = Math.max(0, input.completionTokens ?? 0);
    let costMicroUsd = 0;

    if (input.kind === "image" || input.kind === "video" || input.kind === "audio") {
      if (!promptTokens) promptTokens = estimateTokensFromChars(input.promptChars);
      if (!completionTokens) completionTokens = estimateTokensFromChars(input.completionChars);
      costMicroUsd =
        input.costUsd != null && input.costUsd > 0
          ? Math.round(input.costUsd * 1_000_000)
          : mediaRequestCost(input.model, input.kind);
    } else {
      const model = resolveModel(input.model);
      if (model) {
        const billed = estimateTurnCostUsd(model, {
          promptTokens: input.promptTokens,
          completionTokens: input.completionTokens,
          reasoningTokens: input.reasoningTokens,
          totalTokens: input.totalTokens,
          cacheRead: input.cacheRead,
          cacheWrite: input.cacheWrite,
          cacheWrite5m: input.cacheWrite5m,
          cacheWrite1h: input.cacheWrite1h,
          webSearchRequests: input.webSearchRequests,
          xSearchRequests: input.xSearchRequests,
          fastMode: input.fastMode,
          promptChars: input.promptChars,
          completionChars: input.completionChars,
          reasoningChars: input.reasoningChars,
          batch: input.batch,
        }, input.requestUsages);
        promptTokens = billed.promptTokens;
        completionTokens = billed.completionTokens;
        const fromTokens = Math.round(billed.costUsd * 1_000_000);
        const fromCaller =
          input.costUsd != null && input.costUsd > 0 ? Math.round(input.costUsd * 1_000_000) : 0;
        // Never underbill: prefer the higher of the two honest estimates —
        // unless the caller's is the per-request one and the recompute is not.
        costMicroUsd = input.preReconciled && fromCaller > 0 ? fromCaller : Math.max(fromTokens, fromCaller);
      } else {
        if (!promptTokens) promptTokens = estimateTokensFromChars(input.promptChars);
        if (!completionTokens) {
          completionTokens = estimateTokensFromChars(
            (input.completionChars ?? 0) + (input.reasoningChars ?? 0)
          );
        }
        const fromTokens = modelRequestCost({ modelId: input.model, promptTokens, completionTokens });
        const fromCaller =
          input.costUsd != null && input.costUsd > 0 ? Math.round(input.costUsd * 1_000_000) : 0;
        costMicroUsd = input.preReconciled && fromCaller > 0 ? fromCaller : Math.max(fromTokens, fromCaller);
      }
    }

    const data = {
      userId: input.userId,
      ...(input.agentId ? { agentId: input.agentId } : {}),
      model: input.model,
      kind: input.kind,
      source: input.source ?? "web",
      promptTokens,
      completionTokens,
      costMicroUsd: Math.max(0, costMicroUsd),
    };

    let inserted = true;
    if (input.idempotencyKey) {
      // A retry of a charge that already landed must be a no-op, not a second
      // bill. `create` inside a unique constraint is the only version of this
      // that is safe against two relay ticks racing — a read-then-create would
      // let both observe "absent" and both insert.
      await prisma.apiSpend
        .create({ data: { ...data, idempotencyKey: input.idempotencyKey } })
        .catch((error: unknown) => {
          if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
            inserted = false;
            return true;
          }
          throw error;
        });
    } else {
      await prisma.apiSpend.create({ data });
    }

    // The reservation ledger's settled total. Only on a real insert: a retry
    // the unique index collapsed into a no-op has already been counted, and
    // counting it again would eat the ceiling twice for one charge.
    if (inserted) await commitToSpendPeriod(input.userId, data.costMicroUsd);

    // The estimate held for this unit of work is now worth less than the truth.
    // Settling after the commit, never before: the moment between the two is
    // an over-count, which refuses work; the reverse is an under-count, which
    // admits it.
    if (input.ref) await settleSpend(input.userId, input.ref, data.costMicroUsd);
    return true;
  } catch (err) {
    console.error("[spend] failed to record spend", {
      userId: input.userId,
      model: input.model,
      kind: input.kind,
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Bill a Work run's model spend to the shared ledger.
 *
 * Work never called `recordSpend` at all: a run could loop for an hour on a
 * frontier model and the usage tile would show the same figure as an idle
 * account. `WorkRun.costMicroUsd` tracked it perfectly and nothing else ever
 * read that column.
 *
 * DELTAS, not the cumulative total. A parked run reports its usage at the pause
 * boundary and again at the finish after resuming, and billing the cumulative
 * figure twice would double-charge every run a user ever paused. The
 * already-billed figure is read back from the ledger rather than from
 * `WorkRun.costMicroUsd`, because checkpoints advance that column mid-run
 * without billing anything — reading it would make the delta zero.
 *
 * The idempotency key carries the cumulative total, so a terminal write that
 * the runner retries lands once. Fire-and-forget, like every other ledger
 * writer: a run that finished must not be marked failed because a billing row
 * would not insert.
 */
export async function recordWorkRunSpend(input: {
  userId: string;
  runId: string;
  model: string | null;
  cumulativeCostMicroUsd: number;
  inputTokens?: number;
  outputTokens?: number;
  /** Close the Work admission hold after the terminal bill is recorded. */
  reservationRef?: string | null;
  terminal?: boolean;
}): Promise<void> {
  try {
    const cumulative = Math.max(0, Math.round(input.cumulativeCostMicroUsd));
    if (cumulative <= 0) {
      if (input.terminal && input.reservationRef) {
        await settleSpend(input.userId, input.reservationRef, 0);
      }
      return;
    }
    const prefix = `work:${input.runId}:`;
    const billed = await prisma.apiSpend.aggregate({
      where: { userId: input.userId, idempotencyKey: { startsWith: prefix } },
      _sum: { costMicroUsd: true, promptTokens: true, completionTokens: true },
    });
    const delta = cumulative - (billed._sum.costMicroUsd ?? 0);
    if (delta <= 0) {
      if (input.terminal && input.reservationRef) {
        await settleSpend(input.userId, input.reservationRef, cumulative);
      }
      return;
    }

    // The token counts are cumulative too, and are stored as deltas so the
    // next stretch's delta reads back right. They are counts only: the charge
    // is the guard's (`preReconciled` below).
    const promptDelta = Math.max(0, (input.inputTokens ?? 0) - (billed._sum.promptTokens ?? 0));
    const completionDelta = Math.max(
      0,
      (input.outputTokens ?? 0) - (billed._sum.completionTokens ?? 0)
    );

    const recorded = await recordSpend({
      userId: input.userId,
      // A run whose model was never resolved still spent money; naming it
      // honestly beats attributing the cost to a model that did not run.
      model: input.model ?? "unknown",
      kind: "work",
      promptTokens: promptDelta,
      completionTokens: completionDelta,
      // The runner's own accounting includes tool fees and every non-chat call
      // the run made, and its guard prices each request as the provider does:
      // cache reads at the read rate, a long-context surcharge only on a
      // request whose own prompt crossed it (runner/agent-core work/budget.ts).
      // A recompute here sees only the stretch's summed tokens, and pricing
      // those as one request is what billed Work runs 5.6x to 22x.
      costUsd: delta / 1_000_000,
      preReconciled: true,
      idempotencyKey: `${prefix}${cumulative}`,
    });
    if (recorded && input.terminal && input.reservationRef) {
      await settleSpend(input.userId, input.reservationRef, cumulative);
    }
  } catch (err) {
    console.error("[spend] failed to bill a work run", {
      userId: input.userId,
      runId: input.runId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

// The rolling windows are SESSION_WINDOW_MS and WEEKLY_WINDOW_MS, and their
// grid arithmetic is `usageWindowGrid` — both in spend-ceiling.ts, so the
// numbers that decide when somebody is told to come back are covered by a test
// rather than reachable only through Prisma. Each window carries TWO figures
// and the difference is the whole point: the METER's denominator is the exact
// time-proportional share of the period, so the pace slices tile the €15 cap
// perfectly (a window at 100% = on pace to spend precisely the period budget),
// while what the window REFUSES at is a burst allowance sized so a sitting can
// actually be spent in one. Enforcing the pace slice would be a far tighter
// ceiling than the per-run table this replaced — see `SESSION_BURST_SHARE_OF_WEEK`.
//
// They are no longer display-only. `checkUsageWindows` below is the gate, and
// it is what bounds a delegated run now that the per-run ceiling is gone; the
// billing-period figure in `checkBudget` remains the outer bound, because a
// window is a slice of it and the month can still refuse.

/**
 * Sum of a user's spend since a given instant, in micro-USD.
 *
 * `scope: "window"` applies `spendKindFilter("window")`, which today leaves
 * nothing out: research counts in the five-hour and weekly windows like every
 * other kind, because the windows are now a research run's only money limit
 * (RESEARCH_V2 §6). The month (the default) counts every kind.
 */
async function spendSinceMicroUsd(userId: string, since: Date, scope: SpendScope = "month"): Promise<number> {
  const agg = await prisma.apiSpend.aggregate({
    where: { userId, createdAt: { gte: since }, ...spendKindFilter(scope) },
    _sum: { costMicroUsd: true },
  });
  return agg._sum.costMicroUsd ?? 0;
}

/**
 * Add `n` calendar months to a date, clamping the day so month lengths don't
 * overflow (Mar 31 −1mo → Feb 28/29). Time-of-day is preserved (UTC math).
 */
function addMonths(date: Date, n: number): Date {
  const d = new Date(date);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d;
}

export interface BillingPeriod {
  /** Start of the current billing period; spend is counted from here. */
  startMs: number;
  /** End of the current billing period — when the usage budget renews. */
  endMs: number;
  /** When the user first subscribed; anchors the rolling session/week grids. */
  anchorMs: number;
}

/** Whole-month difference (UTC year/month) — a starting estimate for the period. */
function monthsBetween(a: Date, b: Date): number {
  return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
}

/**
 * The current monthly period on `boundary`'s day/time schedule that contains
 * `now`: [end − 1 month, end) with `end` the first boundary strictly after now.
 * Rolls to the right cell in O(1) whether `boundary` is in the future (a live
 * Stripe period end), the past (a stale one from a delayed webhook), or years
 * ago (a subscription anniversary) — the ±month guards run at most a couple of
 * times, so a stale boundary can never count spend against an expired window.
 */
function currentPeriod(boundary: Date, now: Date): { start: Date; end: Date } {
  let k = monthsBetween(boundary, now);
  let end = addMonths(boundary, k);
  let guard = 0;
  while (end <= now && guard++ < 24) end = addMonths(boundary, ++k);
  while (addMonths(boundary, k - 1) > now && guard++ < 24) end = addMonths(boundary, --k);
  return { start: addMonths(boundary, k - 1), end };
}

/**
 * Compute the current billing period from a subscription row (pure). Budgets
 * reset on the subscriber's schedule, not the calendar 1st: boundaries follow
 * the real Stripe period end when present, else the subscription anniversary.
 * A past/stale currentPeriodEnd is rolled forward to the live cell.
 *
 * No longer returns null for a plan without a budget figure. It used to, and
 * that was the first domino: OWNER got no period, so no window, so no spend was
 * ever counted for the one account that had no ceiling either.
 *
 * An account with NO subscription row — the personal account, and every FREE
 * one — is anchored to the calendar month instead. Anchoring it to `now`, as
 * this did, produced a period starting at this instant, against which the
 * spend of the last thirty days is always exactly zero.
 */
export function billingPeriodFor(
  sub: { createdAt: Date; currentPeriodEnd: Date | null } | null,
  now = new Date()
): BillingPeriod {
  if (!sub) {
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return { startMs: start.getTime(), endMs: end.getTime(), anchorMs: start.getTime() };
  }
  const anchor = sub.createdAt;
  const boundary = sub.currentPeriodEnd ?? anchor;
  const { start, end } = currentPeriod(boundary, now);
  return { startMs: start.getTime(), endMs: end.getTime(), anchorMs: anchor.getTime() };
}

/**
 * Fetch the subscription and derive the current billing period.
 *
 * `cache()`d, for the same reason `getUserPlan` is (usage.ts): the billing
 * period is asked for by every gate and every ledger write on the spend path,
 * and the row it reads cannot change inside one request. Measured on a single
 * chat send, this was TEN identical reads of one Subscription row — free on a
 * database in the same process, and ten serial round trips to a hosted one,
 * paid before the model is even called.
 *
 * The memo is keyed on both arguments, so an explicit `now` still resolves
 * against the instant the caller asked about. Callers that pass their own
 * clock (the period sweeps, the tests) therefore share nothing with the
 * request path, which is the correct behaviour rather than a limitation.
 */
const billingPeriodOnce = cache(async function billingPeriodOnce(
  userId: string,
  nowMs: number
): Promise<BillingPeriod> {
  const sub = await prisma.subscription.findUnique({
    where: { userId },
    select: { createdAt: true, currentPeriodEnd: true },
  });
  return billingPeriodFor(sub, new Date(nowMs));
});

export async function resolveBillingPeriod(
  userId: string,
  now = new Date()
): Promise<BillingPeriod> {
  return billingPeriodOnce(userId, now.getTime());
}

/**
 * The key SpendPeriod rows are filed under: the ISO date of the period start.
 * Derived from the billing period rather than the calendar month so the
 * reservation ledger and the ApiSpend aggregate always cover the same window —
 * two different windows would let a hold outlive the spend it was held against.
 */
export function spendPeriodKey(period: BillingPeriod): string {
  return new Date(period.startMs).toISOString().slice(0, 10);
}

/**
 * The ceiling that binds for this account, from the plan and the account's own
 * settings. One read of Settings; pass the result on to `checkBudget` and
 * `reserveSpend` rather than resolving it twice per request.
 */
export const resolveEffectiveBudget = cache(async function resolveEffectiveBudget(
  userId: string,
  plan: Plan
): Promise<EffectiveBudget> {
  const [settings, creditMicroUsd] = await Promise.all([
    prisma.settings.findUnique({
      where: { userId },
      select: { monthlySpendCapEur: true, spendCapDisabled: true },
    }),
    resolveBillingPeriod(userId).then((period) => periodCreditMicroUsd(userId, plan, period)),
  ]);
  return effectiveBudget({
    planBudgetMicroUsd: budgetForPlan(plan),
    userCapEur: settings?.monthlySpendCapEur ?? null,
    capDisabled: settings?.spendCapDisabled ?? false,
    eurPerUsd: eurPerUsd(),
    creditMicroUsd,
  });
});

const periodCreditOnce = cache(async function periodCreditOnce(
  userId: string,
  periodKey: string
): Promise<number> {
  try {
    const credit = await readPeriodCredit(userId, periodKey);
    return periodCreditCeilingMicroUsd(credit);
  } catch (err) {
    // A missing table (code deployed before the migration) or a transient
    // error must never refuse a turn: the plan budget alone still applies.
    console.error("[spend] could not read usage credit", {
      userId,
      message: err instanceof Error ? err.message : String(err),
    });
    return 0;
  }
});

/**
 * What usage credits add to this period's MONTHLY ceiling (top-ups, referral
 * rewards): credit already drawn this period plus credit still available.
 * Pass it to `effectiveBudget` as `creditMicroUsd`. 0 for a plan with no
 * figure of its own (the owner), whose ceiling credits do not touch.
 */
export async function periodCreditMicroUsd(
  userId: string,
  plan: Plan,
  period: BillingPeriod
): Promise<number> {
  if (budgetForPlan(plan) == null) return 0;
  return periodCreditOnce(userId, spendPeriodKey(period));
}

export interface BudgetStatus {
  allowed: boolean;
  spentMicroUsd: number;
  budgetMicroUsd: number | null;
  remainingMicroUsd: number | null;
  /** Epoch ms when the budget renews (billing period end); null = unlimited. */
  resetsAtMs: number | null;
  /** Micro-USD held by generations that are still running. */
  reservedMicroUsd: number;
  /** Which number bound — the UI reports who set the ceiling. */
  capSource: BudgetCapSource;
  /** `Settings.spendCapDisabled` is on. Say so, loudly, wherever this is read. */
  capDisabled: boolean;
}

/**
 * Pre-stream budget gate.
 *
 * Every account now has a figure: the plan's, the account's own, or
 * PERSONAL_DEFAULT_CAP_EUR when the plan states none. The one path that returns
 * "allowed, no ceiling" is `spendCapDisabled`, and it reports itself so the
 * caller cannot show it as a normal unlimited plan.
 *
 * `remainingMicroUsd` is what the mid-stream guard is handed, so it subtracts
 * open reservations as well as settled spend — otherwise a turn admitted
 * alongside two others would each be told it had the whole remainder.
 *
 * Pass a pre-resolved `period` / `budget` to avoid repeating their lookups.
 */
export async function checkBudget(
  userId: string,
  plan: Plan,
  period?: BillingPeriod | null,
  budget?: EffectiveBudget,
  options: {
    /**
     * Sweep expired reservations before summing the holds. Default true.
     *
     * A reservation is a hold placed while work runs and released when it
     * settles; the sweep exists so a crashed run's hold does not count against
     * the account for ever. It is a `findMany` plus, for anything it finds, a
     * SERIAL loop of write transactions — and it was running on every render of
     * the `force-dynamic` app layout, i.e. on every page load and every
     * `router.refresh()`, for a READ that only wants to display a meter.
     *
     * The sweep belongs on the paths that are about to SPEND, where a stale
     * hold would wrongly refuse real work: `reserveSpend`, `checkUsageWindows`
     * and the runner's own checks all keep it. A gauge in the sidebar reading
     * a hold that is thirty seconds stale is not a problem anyone can see.
     */
    reap?: boolean;
  } = {}
): Promise<BudgetStatus> {
  const eff = budget ?? (await resolveEffectiveBudget(userId, plan));
  if (eff.budgetMicroUsd == null) {
    return {
      allowed: true,
      spentMicroUsd: 0,
      budgetMicroUsd: null,
      remainingMicroUsd: null,
      resetsAtMs: null,
      reservedMicroUsd: 0,
      capSource: eff.source,
      capDisabled: true,
    };
  }
  const budgetMicroUsd = eff.budgetMicroUsd;
  const p = period ?? (await resolveBillingPeriod(userId));
  const since = p ? new Date(p.startMs) : new Date(Date.now() - REFERENCE_MONTH_MS);
  if (p && options.reap !== false) await expireStaleSpendReservations(userId);
  const [spentMicroUsd, reservedMicroUsd] = await Promise.all([
    spendSinceMicroUsd(userId, since),
    p ? openReservedMicroUsd(userId, p) : Promise.resolve(0),
  ]);
  // Lifecycle email: past 80% of the period budget, fire-and-forget the
  // budget-alert sender (it dedupes to ONE email per billing period and
  // honors settings.emailBudgetAlerts). The threshold test reuses numbers
  // already in scope, so requests far from the limit cost nothing extra.
  if (budgetMicroUsd > 0 && spentMicroUsd >= budgetMicroUsd * 0.8) {
    void sendBudgetAlert({ userId, spentMicroUsd, budgetMicroUsd, resetsAtMs: p?.endMs ?? null });
  }
  const committedAndHeld = spentMicroUsd + reservedMicroUsd;
  return {
    allowed: committedAndHeld < budgetMicroUsd,
    spentMicroUsd,
    budgetMicroUsd,
    remainingMicroUsd: Math.max(0, budgetMicroUsd - committedAndHeld),
    resetsAtMs: p?.endMs ?? null,
    reservedMicroUsd,
    capSource: eff.source,
    capDisabled: false,
  };
}

/**
 * Micro-USD held by reservations that are still open in this billing period.
 *
 * Stale reservations are reaped before this query. Keeping the query honest is
 * important: the admission UPDATE and the display value must describe the same
 * ledger. Previously the read ignored old rows while the conditional UPDATE
 * still counted them, so the UI promised room that every new run was refused.
 *
 * `ignoreRef` exists for a caller that is measuring ITS OWN unit of work: a run
 * asking mid-flight whether its window is spent knows what it has spent so far
 * and would otherwise be charged twice for it — once as its open estimate here,
 * and again as the live figure it hands in.
 *
 * `sinceMs` is for a caller measuring a WINDOW rather than the period. A hold
 * opened six hours ago belongs to a five-hour cell that has already rolled
 * over, and charging it to the current cell refuses work against money this
 * window never saw — with a Work run's hold larger than a small window, one
 * long-running run would otherwise close the account's chat for its whole
 * duration. The monthly gate passes nothing and keeps the period scope, which
 * is the right scope for the month.
 */
async function openReservedMicroUsd(
  userId: string,
  period: BillingPeriod,
  ignoreRef: string | null = null,
  sinceMs: number | null = null
): Promise<number> {
  const agg = await prisma.spendReservation.aggregate({
    where: {
      userId,
      state: "open",
      spendPeriod: { userId, period: spendPeriodKey(period) },
      ...(ignoreRef ? { ref: { not: ignoreRef } } : {}),
      // A window's holds use the same filter as its sums (nothing left out
      // today, RESEARCH_V2 §6); the period's (no `sinceMs`) keep every kind.
      ...(sinceMs != null ? { createdAt: { gte: new Date(sinceMs) }, ...spendKindFilter("window") } : {}),
    },
    _sum: { estimateMicroUsd: true },
  });
  return Number(agg._sum.estimateMicroUsd ?? 0n);
}

// ---------------------------------------------------------------------------
// Reservations — closing the read-then-act window
// ---------------------------------------------------------------------------

/**
 * Materialise this period's SpendPeriod row, seeded from the ledger.
 *
 * The seed matters: ApiSpend has been the record of settled spend since long
 * before SpendPeriod existed, so a row created today with `committedMicroUsd`
 * at 0 would hand the account a fresh €15 it has already partly spent. The
 * aggregate runs once per period, on the first reservation.
 */
async function ensureSpendPeriod(userId: string, period: BillingPeriod): Promise<string> {
  const key = spendPeriodKey(period);
  const existing = await prisma.spendPeriod.findFirst({
    where: { userId, period: key },
    select: { id: true },
  });
  if (existing) return existing.id;

  const seeded = await spendSinceMicroUsd(userId, new Date(period.startMs));
  // One atomic INSERT … ON CONFLICT DO NOTHING: a concurrent caller that won
  // the race has already seeded the row, and re-seeding would clobber whatever
  // has settled since. This was an `upsert` with an empty update, which Prisma
  // runs as find-then-create for a compound key, so two first turns of a
  // period at once (a side-by-side comparison sends two or three) both tried to
  // create it and the loser failed on the unique key before streaming.
  await prisma.spendPeriod.createMany({
    data: [{ userId, period: key, committedMicroUsd: BigInt(Math.max(0, seeded)) }],
    skipDuplicates: true,
  });
  const row = await prisma.spendPeriod.findUniqueOrThrow({
    where: { userId_period: { userId, period: key } },
    select: { id: true },
  });
  return row.id;
}

export interface ReserveSpendInput {
  userId: string;
  kind: SpendKind;
  /**
   * What this unit of work is expected to cost. Omitted → the per-kind default
   * in spend-ceiling.ts.
   */
  estimateMicroUsd?: number;
  /**
   * Caller-supplied identity for the unit of work (generation id, run id,
   * session id). Unique per user, so a retry reuses its reservation rather than
   * opening a second one against the same turn.
   */
  ref: string;
  plan?: Plan;
  period?: BillingPeriod;
  budget?: EffectiveBudget;
}

export interface SpendReservationResult {
  allowed: boolean;
  reservationId: string | null;
  estimateMicroUsd: number;
  /** Room left after this hold; null when the cap is disabled. */
  remainingMicroUsd: number | null;
  budgetMicroUsd: number | null;
  capSource: BudgetCapSource;
  capDisabled: boolean;
  /** Set when refused, so the caller can say which ceiling stopped it. */
  refusedBy?: "period" | "unit";
}

/**
 * Hold money against the ceiling before the work starts.
 *
 * `checkBudget` on its own is read-then-act: it reads settled spend, and the
 * ledger is only written when a turn ENDS, so the window in which two turns can
 * both be admitted is the whole duration of every in-flight generation. This
 * closes it the way `consumeMessage` closes the message-count equivalent —
 * ONE conditional UPDATE, with the predicate evaluated by the database, so two
 * concurrent callers cannot both observe the same under-ceiling total.
 *
 * The reservation row is written before the hold so that `ref`'s unique index
 * is what resolves a retry; a hold taken first would leak when the duplicate
 * insert failed.
 */
export async function reserveSpend(input: ReserveSpendInput): Promise<SpendReservationResult> {
  const estimate = Math.max(
    0,
    Math.round(input.estimateMicroUsd ?? DEFAULT_ESTIMATE_MICRO_USD[input.kind])
  );
  // A crashed request must not leave its hold in the conditional admission
  // counter forever. Work reservations belonging to queued/running/paused runs
  // are preserved by the reaper; terminal or orphaned reservations are safe to
  // release and can be retried under the same ref.
  await expireStaleSpendReservations(input.userId);
  // Resolved rather than defaulted: guessing FREE here would give a budget of
  // 0 and refuse every caller that did not happen to know the plan, which is
  // most of them — a gate that fails closed on its own ignorance is a gate that
  // gets deleted.
  // Resolved once and used twice. The per-unit ceiling for a Work run is the
  // plan's own run ceiling (`runBudgetForPlan`), so this is no longer only an
  // input to the monthly figure — reading the plan separately for each would
  // let admission refuse a run against one plan while the guard measured it
  // against another. Every Work dispatcher therefore passes the plan it already
  // loaded for the model gate and the ceiling, through `createRun`; the
  // fallback read is for callers that genuinely have none.
  const plan = input.plan ?? (await getUserPlan(input.userId));
  const eff = input.budget ?? (await resolveEffectiveBudget(input.userId, plan));

  // The per-unit ceiling is a separate refusal from the monthly one: a research
  // run that fans out into searches, or a Work run that loops, can burn a whole
  // month's budget in an afternoon while every individual check passes.
  const unitCeiling = unitCeilingMicroUsd(input.kind, plan);
  if (!eff.capDisabled && unitCeiling != null && estimate > unitCeiling) {
    return {
      allowed: false,
      reservationId: null,
      estimateMicroUsd: estimate,
      remainingMicroUsd: 0,
      budgetMicroUsd: eff.budgetMicroUsd,
      capSource: eff.source,
      capDisabled: eff.capDisabled,
      refusedBy: "unit",
    };
  }

  const period = input.period ?? (await resolveBillingPeriod(input.userId));
  const periodId = await ensureSpendPeriod(input.userId, period);

  return prisma.$transaction(async (tx) => {
    // A retry of the same unit of work must not open a second hold. State is
    // ignored deliberately: once a turn has settled, re-reserving it would bill
    // the ceiling twice for one generation.
    const existing = await tx.spendReservation.findFirst({
      where: { userId: input.userId, ref: input.ref },
      select: { id: true, estimateMicroUsd: true },
    });
    if (existing) {
      const held = await tx.spendPeriod.findFirst({
        where: { id: periodId, userId: input.userId },
        select: { committedMicroUsd: true, reservedMicroUsd: true },
      });
      const spent = held ? Number(held.committedMicroUsd) + Number(held.reservedMicroUsd) : 0;
      return {
        allowed: true,
        reservationId: existing.id,
        estimateMicroUsd: Number(existing.estimateMicroUsd),
        // The room actually left, not the whole ceiling. A retry that was told
        // it had the full budget would hand that figure to the mid-stream
        // guard, and the guard would never fire.
        remainingMicroUsd:
          eff.budgetMicroUsd == null ? null : Math.max(0, eff.budgetMicroUsd - spent),
        budgetMicroUsd: eff.budgetMicroUsd,
        capSource: eff.source,
        capDisabled: eff.capDisabled,
      };
    }

    const held = await tx.$executeRaw(
      eff.budgetMicroUsd == null
        ? Prisma.sql`
            UPDATE "SpendPeriod"
               SET "reservedMicroUsd" = "reservedMicroUsd" + ${BigInt(estimate)},
                   "updatedAt" = now()
             WHERE "id" = ${periodId} AND "userId" = ${input.userId}`
        : Prisma.sql`
            UPDATE "SpendPeriod"
               SET "reservedMicroUsd" = "reservedMicroUsd" + ${BigInt(estimate)},
                   "updatedAt" = now()
             WHERE "id" = ${periodId} AND "userId" = ${input.userId}
               AND "committedMicroUsd" + "reservedMicroUsd" + ${BigInt(estimate)}
                   <= ${BigInt(eff.budgetMicroUsd)}`
    );

    const row = await tx.spendPeriod.findFirst({
      where: { id: periodId, userId: input.userId },
      select: { committedMicroUsd: true, reservedMicroUsd: true },
    });
    const total = row ? Number(row.committedMicroUsd) + Number(row.reservedMicroUsd) : 0;
    const remaining = eff.budgetMicroUsd == null ? null : Math.max(0, eff.budgetMicroUsd - total);

    if (held === 0) {
      return {
        allowed: false,
        reservationId: null,
        estimateMicroUsd: estimate,
        remainingMicroUsd: remaining,
        budgetMicroUsd: eff.budgetMicroUsd,
        capSource: eff.source,
        capDisabled: eff.capDisabled,
        refusedBy: "period" as const,
      };
    }

    const reservation = await tx.spendReservation.create({
      data: {
        userId: input.userId,
        periodId,
        kind: input.kind,
        estimateMicroUsd: BigInt(estimate),
        ref: input.ref,
      },
      select: { id: true },
    });
    return {
      allowed: true,
      reservationId: reservation.id,
      estimateMicroUsd: estimate,
      remainingMicroUsd: remaining,
      budgetMicroUsd: eff.budgetMicroUsd,
      capSource: eff.source,
      capDisabled: eff.capDisabled,
    };
  });
}

const ACTIVE_WORK_RUN_STATUSES = ["queued", "running", "paused"] as const;

/**
 * Close abandoned holds before an admission decision.
 *
 * The old TTL lived only in `openReservedMicroUsd`, which made the two views of
 * the ledger disagree: the read path forgot an old row, but the SQL hold still
 * saw its reserved amount. Releasing the row and decrementing the materialised
 * counter is the only safe fix. A paused Work run is intentionally retained—
 * pausing is a user decision and its reservation is the run's maximum-cost
 * promise until the user resumes or ends it.
 */
export async function expireStaleSpendReservations(
  userId: string,
  options: { now?: Date; retentionMs?: number; limit?: number } = {}
): Promise<number> {
  const cutoff = new Date((options.now ?? new Date()).getTime() - (options.retentionMs ?? 60 * 60 * 1000));
  const limit = Math.min(Math.max(options.limit ?? 200, 1), 1_000);

  /*
   * ONE ROUND TRIP, not five per abandoned hold.
   *
   * This sweep runs inside `reserveSpend`, which is to say before the
   * admission decision on every chat send — so its cost is paid while the
   * reader is watching "Starting your request". It used to read the stale rows
   * and then close them ONE AT A TIME, each `releaseSpend` its own transaction
   * of find + update + counter decrement: about five round trips per row, in
   * series.
   *
   * That is free against a database in the same process and it is not free
   * against a hosted one. Production carried ten abandoned `chat` holds when
   * this was measured, so every send was paying roughly fifty serial round
   * trips — about a second at 20ms — to release the same backlog again.
   *
   * The set-based form below does exactly what the loop did, in one statement:
   * close every releasable hold, total what each period gets back, and
   * decrement those counters. Postgres runs data-modifying CTEs exactly once
   * and always to completion, so `bumped` applies even though the final SELECT
   * does not read it.
   *
   * WHAT IS DELIBERATELY UNCHANGED: a `work` hold belonging to a queued,
   * running or paused run is still retained — pausing is a user's decision and
   * the hold is that run's maximum-cost promise until they resume or end it.
   * `GREATEST(…, 0)` still guards the counter, so a hold released twice cannot
   * manufacture headroom that was never taken. And the row limit still bounds
   * how much one sweep will do.
   */
  const rows = await prisma.$queryRaw<Array<{ released: number }>>(Prisma.sql`
    WITH stale AS (
      SELECT r."id", r."periodId", r."estimateMicroUsd"
        FROM "SpendReservation" r
       WHERE r."userId" = ${userId}
         AND r."state" = 'open'
         AND r."createdAt" < ${cutoff}
         AND NOT (
           r."kind" = 'work'
           AND EXISTS (
             SELECT 1 FROM "WorkRun" w
              WHERE w."userId" = r."userId"
                AND w."spendReservationRef" = r."ref"
                AND w."status" IN (${Prisma.join([...ACTIVE_WORK_RUN_STATUSES])})
           )
         )
       ORDER BY r."createdAt" ASC
       LIMIT ${limit}
    ),
    closed AS (
      UPDATE "SpendReservation" r
         SET "state" = 'released', "settledMicroUsd" = NULL, "settledAt" = now()
        FROM stale s
       WHERE r."id" = s."id" AND r."state" = 'open'
      RETURNING s."periodId" AS "periodId", s."estimateMicroUsd" AS "estimateMicroUsd"
    ),
    totals AS (
      SELECT "periodId", SUM("estimateMicroUsd") AS freed
        FROM closed GROUP BY "periodId"
    ),
    bumped AS (
      UPDATE "SpendPeriod" p
         SET "reservedMicroUsd" = GREATEST(p."reservedMicroUsd" - t.freed, 0),
             "updatedAt" = now()
        FROM totals t
       WHERE p."id" = t."periodId" AND p."userId" = ${userId}
      RETURNING p."id"
    )
    SELECT count(*)::int AS released FROM closed
  `);
  return rows[0]?.released ?? 0;
}

/**
 * Replace the estimate with the truth.
 *
 * The hold is released in full and the real figure is stamped on the
 * reservation; the money itself reached `committedMicroUsd` through
 * `recordSpend`, which is the single writer of settled spend. So the caller's
 * order is record-then-settle: settling first would briefly under-count the
 * account, and under-counting is the direction that lets a turn through.
 *
 * Conditional on `state = "open"`, so a double settle — a retried webhook, a
 * runner and a sweeper arriving together — cannot refund the hold twice.
 * Never throws: this is called from stream teardown.
 */
export async function settleSpend(
  userId: string,
  ref: string,
  actualMicroUsd: number
): Promise<boolean> {
  return closeReservation(userId, ref, "settled", Math.max(0, Math.round(actualMicroUsd)));
}

/** Abandoned work: drop the hold and commit nothing. */
export async function releaseSpend(userId: string, ref: string): Promise<boolean> {
  return closeReservation(userId, ref, "released", null);
}

async function closeReservation(
  userId: string,
  ref: string,
  state: "settled" | "released",
  actualMicroUsd: number | null
): Promise<boolean> {
  try {
    return await prisma.$transaction(async (tx) => {
      const reservation = await tx.spendReservation.findFirst({
        where: { userId, ref, state: "open" },
        select: { id: true, periodId: true, estimateMicroUsd: true },
      });
      if (!reservation) return false;

      const closed = await tx.spendReservation.updateMany({
        where: { id: reservation.id, userId, state: "open" },
        data: {
          state,
          settledMicroUsd: actualMicroUsd == null ? null : BigInt(actualMicroUsd),
          settledAt: new Date(),
        },
      });
      if (closed.count !== 1) return false;

      // GREATEST(…, 0): a hold released twice must not manufacture headroom
      // that was never taken, and the column is unsigned only by convention.
      await tx.$executeRaw(Prisma.sql`
        UPDATE "SpendPeriod"
           SET "reservedMicroUsd" = GREATEST("reservedMicroUsd" - ${reservation.estimateMicroUsd}, 0),
               "updatedAt" = now()
         WHERE "id" = ${reservation.periodId} AND "userId" = ${userId}`);
      return true;
    });
  } catch (err) {
    console.error("[spend] failed to close reservation", {
      userId,
      ref,
      state,
      message: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/**
 * Advance the period's settled total. Called from `recordSpend` only, and only
 * when an ApiSpend row was actually inserted — an idempotent retry that
 * collapsed into a no-op must not move the total.
 *
 * Its own try/catch: `recordSpend` is fire-and-forget by contract and this must
 * never be the thing that throws into a stream.
 */
async function commitToSpendPeriod(userId: string, costMicroUsd: number): Promise<void> {
  if (costMicroUsd <= 0) return;
  try {
    const period = await resolveBillingPeriod(userId);
    const periodId = await ensureSpendPeriod(userId, period);
    const rows = await prisma.$queryRaw<Array<{ committed: bigint }>>(Prisma.sql`
      UPDATE "SpendPeriod"
         SET "committedMicroUsd" = "committedMicroUsd" + ${BigInt(costMicroUsd)},
             "updatedAt" = now()
       WHERE "id" = ${periodId} AND "userId" = ${userId}
      RETURNING "committedMicroUsd" AS committed`);
    // Usage credits pay for what the plan budget does not. Only a period past
    // its plan budget touches the credit tables at all, and every plan's figure
    // is at least the Free allowance, so a period below that costs no plan
    // lookup either.
    const committed = Number(rows[0]?.committed ?? 0n);
    if (committed > (budgetForPlan("FREE") ?? 0)) {
      const planBudget = budgetForPlan(await getUserPlan(userId));
      if (planBudget != null && committed > planBudget) {
        await drawCreditsForPeriod({ userId, periodKey: spendPeriodKey(period), planBudgetMicroUsd: planBudget });
      }
    }
  } catch (err) {
    console.error("[spend] failed to advance the spend period", {
      userId,
      message: err instanceof Error ? err.message : String(err),
    });
  }
}

export interface UsageWindow {
  spentMicroUsd: number;
  /**
   * What this window refuses at — the burst allowance; null = unlimited.
   *
   * NOT the denominator of `pct`. This is the figure a run is dispatched under
   * and a chat turn is admitted against; the meter below answers a different
   * question and has a different denominator.
   */
  budgetMicroUsd: number | null;
  /** spend ÷ the window's PACE slice (0..∞; 1 = on pace for the full period budget). */
  pct: number;
  /** Epoch ms when this window's grid cell began; spend is counted from here. */
  startMs: number;
  /** Epoch ms when this window's grid cell rolls over. */
  resetsAtMs: number;
}

export interface UsageWindows {
  session: UsageWindow;
  weekly: UsageWindow;
}

/**
 * Rolling 5-hour and weekly usage windows, anchored to the subscription so they
 * reset on the subscriber's schedule. Takes the EFFECTIVE monthly ceiling
 * rather than the plan, so the windows tile the number actually enforced —
 * lowering the cap in settings has to move the meters with it, or the gauge
 * says "12% used" for an account that is out of budget.
 * A null ceiling (the cap disabled) means no metering.
 *
 * The grid arithmetic is `usageWindowGrid` in spend-ceiling.ts; this reads the
 * ledger over the cells it returns. Two callers use this for the meters, and
 * `checkUsageWindows` below uses it for the gate — one derivation, so what a
 * reader is shown and what refuses them cannot be two different numbers.
 */
export async function getUsageWindows(
  userId: string,
  monthBudget: number | null,
  period: BillingPeriod | null,
  now = new Date()
): Promise<UsageWindows> {
  const nowMs = now.getTime();
  if (monthBudget == null || period == null) {
    const w: UsageWindow = {
      spentMicroUsd: 0,
      budgetMicroUsd: null,
      pct: 0,
      startMs: nowMs,
      resetsAtMs: nowMs,
    };
    return { session: w, weekly: w };
  }
  const grid = usageWindowGrid({
    anchorMs: period.anchorMs,
    periodStartMs: period.startMs,
    periodEndMs: period.endMs,
    monthBudgetMicroUsd: monthBudget,
    nowMs,
  });
  const [sessionSpent, weekSpent] = await Promise.all([
    spendSinceMicroUsd(userId, new Date(grid.session.startMs), "window"),
    spendSinceMicroUsd(userId, new Date(grid.weekly.startMs), "window"),
  ]);
  // `pct` reads the PACE slice and `budgetMicroUsd` the burst allowance, and
  // the two are deliberately different numbers: the meter says whether this
  // window is on pace to spend the month, and the gate says what one sitting
  // may cost. One figure cannot answer both without lying about one of them.
  const mk = (spent: number, cell: UsageWindowCell): UsageWindow => ({
    spentMicroUsd: spent,
    budgetMicroUsd: cell.budgetMicroUsd,
    pct: cell.paceBudgetMicroUsd > 0 ? spent / cell.paceBudgetMicroUsd : 0,
    startMs: cell.startMs,
    resetsAtMs: cell.resetsAtMs,
  });
  return {
    session: mk(sessionSpent, grid.session),
    weekly: mk(weekSpent, grid.weekly),
  };
}

export interface UsageWindowStatus {
  /** False when either window is spent. */
  allowed: boolean;
  /** Which window binds. Null only when there is no window to enforce. */
  bound: UsageWindowName | null;
  /**
   * Room left in the binding window, after settled spend AND open holds.
   *
   * This is the number a run is dispatched with: it becomes the run's cost
   * ceiling, so the executor's own guard stops a runaway loop at exactly the
   * point the account runs out of window. Null when there is no window.
   */
  remainingMicroUsd: number | null;
  /** When the binding window frees up. Null when there is no window. */
  resetsAtMs: number | null;
  /** The meters themselves, unadjusted — holds are netted into `remaining` only. */
  session: UsageWindow;
  weekly: UsageWindow;
  /** Micro-USD held by work still running, scoped to the weekly cell. */
  reservedMicroUsd: number;
  /** `Settings.spendCapDisabled` is on, so there is no window. Say so. */
  capDisabled: boolean;
}

/**
 * The window gate — the counterpart to `getUsageWindows`, which only meters.
 *
 * This is what refuses a run now that the per-run ceiling is gone. A run goes
 * until it is finished or until the account's five-hour window is used up, and
 * this is the function that knows which. Keep `checkBudget` beside it: a window
 * is a slice of the month, so the month can still refuse, and it is the outer
 * bound rather than a duplicate of this one.
 *
 * It subtracts open reservations exactly as `checkBudget` does, and it reaps
 * stale ones first for the same reason that function does — the mid-run caller
 * is not standing beside a monthly gate that would have reaped them, and a hold
 * left over from a crashed worker would make the window read full and stop a
 * run that had room. Each window's holds are scoped to ITS OWN cell rather
 * than to the billing period: a Work run's hold outlives a five-hour cell
 * easily — the reaper leaves it alone precisely because the run genuinely is
 * still spending — and a period-scoped sum would charge that one hold to every
 * cell it lived through, closing the account's chat for the whole run.
 *
 * `pendingMicroUsd` is spend the caller has made that has not reached the
 * ledger yet — a running Work run bills at its pause and terminal boundaries,
 * so between them its own cost is invisible here and the window would say there
 * was room it had already spent. Pass `ignoreReservationRef` with it, or the
 * caller's own hold is counted twice.
 */
export async function checkUsageWindows(
  userId: string,
  plan: Plan,
  period?: BillingPeriod | null,
  budget?: EffectiveBudget,
  options: {
    now?: Date;
    pendingMicroUsd?: number;
    ignoreReservationRef?: string | null;
  } = {}
): Promise<UsageWindowStatus> {
  const now = options.now ?? new Date();
  const eff = budget ?? (await resolveEffectiveBudget(userId, plan));
  if (eff.budgetMicroUsd == null) {
    // Enforcement is switched off, so there is no period to slice and no window
    // to be out of. Answered before the period is even resolved: this is the
    // one account that reaches here on every chat turn, and reading a billing
    // period to derive two windows that cannot exist is a query bought for
    // nothing. The backstop for a run dispatched under this is
    // `unattendedRunCeiling`; the reasoning is on that constant.
    const unmetered = await getUsageWindows(userId, null, null, now);
    return {
      allowed: true,
      bound: null,
      remainingMicroUsd: null,
      resetsAtMs: null,
      session: unmetered.session,
      weekly: unmetered.weekly,
      reservedMicroUsd: 0,
      capDisabled: true,
    };
  }
  const p = period ?? (await resolveBillingPeriod(userId, now));
  // The reap has to finish before the holds are summed, but it has nothing to
  // do with the ledger read beside it — and this runs on every chat turn, so a
  // round trip spent waiting for nothing is one worth not spending.
  const [windows] = await Promise.all([
    // Sized on the ceiling WITHOUT usage credits: a top-up buys more month,
    // not a bigger five-hour or weekly burst.
    getUsageWindows(userId, windowBaseMicroUsd(eff), p, now),
    expireStaleSpendReservations(userId, { now }),
  ]);
  // One sum per cell, not one for the period. A hold is charged to the window
  // it was opened in: the run that started six hours ago spent its money into
  // the ledger, where the current cell already counts whatever fell inside it,
  // and counting the hold again would refuse work twice for one run.
  const [sessionHeld, weeklyHeld] = await Promise.all([
    openReservedMicroUsd(userId, p, options.ignoreReservationRef ?? null, windows.session.startMs),
    openReservedMicroUsd(userId, p, options.ignoreReservationRef ?? null, windows.weekly.startMs),
  ]);
  const verdict = windowVerdict({
    session: { ...windows.session, heldMicroUsd: sessionHeld },
    weekly: { ...windows.weekly, heldMicroUsd: weeklyHeld },
    heldMicroUsd: Math.max(0, Math.round(options.pendingMicroUsd ?? 0)),
  });
  return {
    ...verdict,
    session: windows.session,
    weekly: windows.weekly,
    reservedMicroUsd: weeklyHeld,
    capDisabled: false,
  };
}

/**
 * What a Work run has already been billed for, in micro-USD.
 *
 * The runner needs it to ask the window an honest question mid-flight: the
 * guard's figure is cumulative for the whole run, part of it may already be on
 * the ledger from an earlier stretch, and adding the whole of it to what the
 * ledger holds would bill that stretch to the window twice. Derived from the
 * same key prefix `recordWorkRunSpend` writes, so the two cannot drift.
 */
export async function billedWorkRunMicroUsd(userId: string, runId: string): Promise<number> {
  const billed = await prisma.apiSpend.aggregate({
    where: { userId, idempotencyKey: { startsWith: `work:${runId}:` } },
    _sum: { costMicroUsd: true },
  });
  return Math.max(0, billed._sum.costMicroUsd ?? 0);
}

/** "August 1" — the first day of next month (UTC); fallback reset label. */
export function nextResetLabel(now = new Date()): string {
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return reset.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}

/** Friendly sentence for the 402 budget_exceeded response. */
export function budgetExceededMessage(plan: Plan, resetsAtMs?: number | null): string {
  if (plan === "FREE") {
    return "You've used this month's free allowance. Upgrade to Lite or Pro to keep chatting.";
  }
  const when = resetsAtMs
    ? new Date(resetsAtMs).toLocaleDateString("en-US", { month: "long", day: "numeric" })
    : nextResetLabel();
  if (plan === "OWNER") {
    return `You've reached this account's spending cap — it renews on ${when}.`;
  }
  return `You've used up your plan's usage budget — it renews on ${when}. Add a usage top-up to keep going now, or upgrade your plan for a bigger monthly budget.`;
}
