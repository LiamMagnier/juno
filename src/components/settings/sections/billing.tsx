"use client";

import * as React from "react";
import Link from "next/link";
import { toast } from "sonner";
import { StatusIcons } from "@/lib/app-icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Progress } from "@/components/ui/progress";
import { useApp } from "@/components/app/app-provider";
import { useSaveStates, type SaveState } from "@/components/settings/save-status";
import { SettingRow, SettingsGroup } from "@/components/settings/setting-row";
import { UsageHistory } from "@/components/settings/usage-history";
import { TopUpCard } from "@/components/settings/top-up-card";
import { ReferralCard } from "@/components/settings/referral-card";
import { CancelSubscription } from "@/components/settings/cancel-subscription";
import {
  formatCountdown,
  formatDate,
  formatEur,
  formatResetMoment,
  useFormatLocale,
} from "@/components/settings/format";
import { PLANS } from "@/lib/plans";
import { planPriceParts } from "@/lib/price-display";
import { usePriceLocale } from "@/components/billing/use-price-locale";
import { describeCapSource } from "@/lib/spend-ceiling";
import { PRODUCT_NAME } from "@/lib/brand/names";

function meterTone(share: number) {
  return share >= 1 ? "destructive" : share >= 0.9 ? "warning" : "primary";
}

/** A usage window as a row: what it is and when it frees up, then how full it is. */
function WindowRow({ label, description, share }: { label: string; description: React.ReactNode; share: number }) {
  const shown = Math.min(100, Math.round(share * 100));
  return (
    <SettingRow
      label={label}
      description={description}
      wide
      control={
        <div className="flex w-full items-center gap-3 @[34rem]/pane:w-56">
          <Progress value={shown} tone={meterTone(share)} aria-label={label} className="h-1.5" />
          <span className="w-10 shrink-0 text-right text-ui tabular-nums text-muted-foreground">
            {shown}
            <span>%</span>
          </span>
        </div>
      }
    />
  );
}

/**
 * The plan, what it has left this period, the ceiling on it, and a month of
 * history. "Plan & billing" before, with the account's usage dashboard on a
 * different section under a second group also called "Usage".
 */
export function BillingSection() {
  const { quota, spend, setSpend, features } = useApp();
  const saves = useSaveStates();
  const plan = PLANS[quota.plan];
  const formatAt = useFormatLocale();
  const windows = spend.windows;
  const unlimited = spend.budgetMicroUsd == null;
  const generating = !spend.capDisabled;
  const priceLocale = usePriceLocale();
  const price = planPriceParts(plan.price, "month", priceLocale);

  // The Stripe portal holds the subscription, invoices and payment method, so
  // it is one button. There used to be a second row, "Invoices and payment
  // method", with no control, pointing back up at this button.
  const [portalLoading, setPortalLoading] = React.useState(false);
  const openPortal = async () => {
    setPortalLoading(true);
    const res = await fetch("/api/stripe/portal", { method: "POST" }).catch(() => null);
    const data = res ? await res.json().catch(() => ({})) : {};
    if (res?.ok && data.url) window.location.href = data.url;
    else {
      setPortalLoading(false);
      toast.error("Couldn’t open the billing portal.", data.error ? { description: data.error } : undefined);
    }
  };

  // A live clock so the countdowns tick without a reload. Null until mount
  // so the server render and the first client render agree.
  const [nowMs, setNowMs] = React.useState<number | null>(null);
  React.useEffect(() => {
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, []);

  const eurPerUsd = spend.eurPerUsd > 0 ? spend.eurPerUsd : 1;
  const spentEur = (spend.spentMicroUsd / 1_000_000) * eurPerUsd;
  const budgetEur = spend.budgetMicroUsd == null ? null : (spend.budgetMicroUsd / 1_000_000) * eurPerUsd;
  const planCeilingEur = spend.planBudgetMicroUsd == null ? null : (spend.planBudgetMicroUsd / 1_000_000) * eurPerUsd;
  const heldEur = (spend.reservedMicroUsd / 1_000_000) * eurPerUsd;
  // What the meter fills with: spent plus what running work holds.
  const usedEur = spentEur + heldEur;
  const monthShare = budgetEur && budgetEur > 0 ? Math.min(1, (spentEur + heldEur) / budgetEur) : 0;

  const saveSpendCap = React.useCallback(
    async (monthlySpendCapEur: number | null) => {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monthlySpendCapEur }),
      }).catch(() => null);
      if (!res?.ok) {
        toast.error("Couldn’t save the spend ceiling.");
        return false;
      }
      const userMicroUsd =
        monthlySpendCapEur == null ? null : Math.round((monthlySpendCapEur / eurPerUsd) * 1_000_000);
      const nextBudget = spend.capDisabled
        ? null
        : userMicroUsd != null && spend.planBudgetMicroUsd != null
          ? Math.min(userMicroUsd, spend.planBudgetMicroUsd)
          : (userMicroUsd ?? spend.planBudgetMicroUsd);
      setSpend({
        userCapEur: monthlySpendCapEur,
        budgetMicroUsd: nextBudget,
        capSource: spend.capDisabled
          ? "disabled"
          : userMicroUsd != null && (spend.planBudgetMicroUsd == null || userMicroUsd <= spend.planBudgetMicroUsd)
            ? "user"
            : "plan",
      });
      return true;
    },
    [eurPerUsd, setSpend, spend.capDisabled, spend.planBudgetMicroUsd]
  );

  const renewsAtMs = spend.billing.renewsAtMs;

  return (
    <>
      <SettingsGroup>
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4 py-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <p className="text-heading" translate="no">
                {plan.name}
              </p>
              {/* Plain words, not a green "Active" badge (owner directive,
                  2026-09-26): being on the plan you are on is the normal case. */}
              {generating && <span className="text-ui text-muted-foreground">Your plan</span>}
            </div>
            <p className="mt-0.5 text-ui text-muted-foreground">{plan.tagline}</p>
            <p className="mt-2 text-ui text-muted-foreground">
              {/* Tax-included, the figure the reader is charged (price-display.ts). */}
              {plan.price > 0 ? (
                <>
                  <span className="tabular-nums text-foreground">{price.amount}</span>{" "}
                  <span>{price.suffix}</span>
                </>
              ) : (
                <span>A small monthly allowance on the fast models, at no cost.</span>
              )}
              {renewsAtMs != null && (
                <>
                  {/* Two facts, kept apart: the price, then the date. A dot
                      to the eye, a full stop to a screen reader. The free
                      plan's line is already a sentence. */}
                  {plan.price > 0 ? (
                    <>
                      <span aria-hidden="true"> · </span>
                      <span className="sr-only">. </span>
                    </>
                  ) : (
                    " "
                  )}
                  <span>{spend.billing.cancelAtPeriodEnd ? "Access ends" : "Renews"}</span>{" "}
                  <span>{formatDate(renewsAtMs, formatAt)}</span>.
                </>
              )}
            </p>
          </div>
          {features.billing && (
            <div className="flex shrink-0 flex-wrap gap-2">
              {quota.plan === "FREE" ? (
                <Button asChild size="sm">
                  <Link href="/upgrade">Upgrade</Link>
                </Button>
              ) : (
                <>
                  <Button asChild variant="outline" size="sm">
                    <Link href="/upgrade">Change plan</Link>
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => void openPortal()} loading={portalLoading}>
                    Manage billing
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
        {/* Résiliation en ligne (L215-1-1, D215-1): a named "Cancel subscription"
            control in the app, not only inside Stripe's portal. It draws its
            own row, and nothing at all (no hairline, no band) when there is
            no paid subscription to cancel. */}
        {features.billing && quota.plan !== "FREE" && quota.plan !== "OWNER" && <CancelSubscription />}
      </SettingsGroup>

      <SettingsGroup title="Usage">
        {unlimited ? (
          <p className="py-4 text-ui text-muted-foreground">
            {`Nothing is metering this account. A task ${PRODUCT_NAME} starts on its own still stops at a small backstop ceiling, so an unattended loop can’t run all night.`}
          </p>
        ) : (
          <>
            {budgetEur != null && (
              <WindowRow
                label={quota.plan === "FREE" ? "Free allowance" : "This month"}
                // Said the way the meter and its percentage count: used, not
                // left. It read "€28.94 left of €46.00" beside a 37% bar.
                description={
                  <>
                    <span className="tabular-nums">{formatEur(usedEur, formatAt)}</span>{" "}
                    <span>used of</span> <span className="tabular-nums">{formatEur(budgetEur, formatAt)}</span>
                  </>
                }
                share={monthShare}
              />
            )}
            <WindowRow
              label="Current session"
              description={
                nowMs == null ? (
                  "A rolling 5-hour window."
                ) : windows.session.resetsAtMs <= nowMs ? (
                  "Resetting now."
                ) : (
                  <>
                    <span>Resets in</span> <span>{formatCountdown(windows.session.resetsAtMs - nowMs)}</span>
                  </>
                )
              }
              share={windows.session.pct}
            />
            <WindowRow
              label="This week"
              description={
                nowMs == null ? (
                  "A rolling 7-day window."
                ) : windows.weekly.resetsAtMs <= nowMs ? (
                  "Resetting now."
                ) : (
                  <>
                    <span>Resets</span> <span>{formatResetMoment(windows.weekly.resetsAtMs, formatAt)}</span>
                  </>
                )
              }
              share={windows.weekly.pct}
            />
          </>
        )}
      </SettingsGroup>

      {features.billing && <TopUpCard />}
      {features.billing && <ReferralCard />}
      <SettingsGroup title="Spend ceiling">
        {spend.capDisabled ? (
          <p role="status" className="flex items-start gap-2 py-4 text-ui text-warning-foreground">
            <StatusIcons.warning className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <span>
              The spend ceiling is switched off for this account, so nothing caps what it can spend on models. Turn
              it back on before using the account normally.
            </span>
          </p>
        ) : (
          <SpendCeilingRow
            ceilingEur={budgetEur}
            defaultEur={planCeilingEur}
            storedCapEur={spend.userCapEur}
            sourceNote={describeCapSource(spend.capSource)}
            status={saves.status("cap")}
            onSave={(eur) => saves.track("cap", () => saveSpendCap(eur))}
          />
        )}
      </SettingsGroup>

      <SettingsGroup title="History" description="Replies per day across chat, code and tasks.">
        <UsageHistory eurPerUsd={eurPerUsd} showCost />
      </SettingsGroup>
    </>
  );
}

/**
 * The spend ceiling, said out loud. Lowering is the operation offered: the
 * effective ceiling is the MINIMUM of the plan's figure and this one, so a
 * bigger number here buys nothing a plan has not already paid for. Saved
 * with a button rather than on blur, because it decides when Juno stops.
 */
function SpendCeilingRow({
  ceilingEur,
  defaultEur = null,
  storedCapEur,
  sourceNote,
  status,
  onSave,
}: {
  ceilingEur: number | null;
  /** The plan's own figure: what an empty field means, shown as its placeholder. */
  defaultEur?: number | null;
  storedCapEur: number | null;
  sourceNote: string;
  status: SaveState;
  onSave: (eur: number | null) => Promise<boolean>;
}) {
  const formatAt = useFormatLocale();
  const [draft, setDraft] = React.useState(storedCapEur == null ? "" : String(storedCapEur));
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => {
    setDraft(storedCapEur == null ? "" : String(storedCapEur));
  }, [storedCapEur]);

  const parsed = draft.trim() === "" ? null : Number(draft);
  const valid = parsed == null || (Number.isInteger(parsed) && parsed >= 0 && parsed <= 100_000);
  const dirty = (parsed ?? null) !== (storedCapEur ?? null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || !dirty || saving) return;
    setSaving(true);
    await onSave(parsed);
    setSaving(false);
  };

  return (
    <SettingRow
      label="Monthly ceiling"
      htmlFor="spend-cap"
      description={
        valid ? (
          <>
            <span>{sourceNote}.</span>{" "}
            {ceilingEur != null && (
              <>
                <span>{`${PRODUCT_NAME} stops at`}</span> <span className="tabular-nums">{formatEur(ceilingEur, formatAt)}</span>{" "}
                <span>this period. Leave the field empty to use the default; the lower of the two applies.</span>
              </>
            )}
          </>
        ) : (
          <span className="text-destructive-ink">Enter a whole number of euros from 0 to 100,000.</span>
        )
      }
      wide
      status={status}
      control={
        <form onSubmit={submit} className="flex w-full items-center gap-2 @[34rem]/pane:w-auto">
          {/* The unit sits in the field, and an empty field shows the
              figure it stands for: "Default" alone did not say what number
              to type, or in what. */}
          <div className="relative min-w-0 flex-1 @[34rem]/pane:w-32 @[34rem]/pane:flex-none">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-ui text-muted-foreground"
            >
              €
            </span>
            <Input
              id="spend-cap"
              type="number"
              inputMode="numeric"
              min={0}
              max={100000}
              step={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              // "· plan" so the plan's figure reads as what an empty field
              // means, not as a value already typed in.
              placeholder={defaultEur != null ? `${Math.round(defaultEur)} · plan` : "Default"}
              aria-invalid={!valid}
              aria-describedby="spend-cap-unit"
              className="pl-7 tabular-nums"
            />
            <span id="spend-cap-unit" className="sr-only">
              In euros
            </span>
          </div>
          <Button type="submit" variant="outline" disabled={!valid || !dirty} loading={saving}>
            Save
          </Button>
        </form>
      }
    />
  );
}
