"use client";

import { CustomizeFrame } from "@/components/customize/customize-nav";
import * as React from "react";
import Link from "next/link";
import { Plus } from "@/components/ui/icons";
import { LoadError } from "@/components/ui/load-error";
import { AppIcons } from "@/lib/app-icons";
import { Button } from "@/components/ui/button";
import type { ClientWorkSchedule } from "@/lib/work/schedule";
import { AppPageHeader } from "@/components/app/app-page";
import {
  CustomizeSection,
  customizeHeaderClass,
  customizeListClass,
} from "@/components/customize/customize-section";
import { WorkScheduleRow } from "@/components/work/work-schedule-row";
import { WorkRowSkeletons } from "@/components/work/shell/work-states";
import { fetchWorkSchedules } from "@/components/work/work-transport";
import { EmptyState } from "@/components/ui/empty-state";
import { FEATURE_NAMES } from "@/lib/brand/names";

/**
 * Everything that starts without the reader typing a fresh prompt.
 *
 * The route is `/automations` and the product name is **Automations**. It was
 * `/work/schedules`, which was wrong twice over: Work is no longer a place
 * (docs/design/TWO_PRODUCTS.md §2), and a schedule is only one trigger family
 * — a routine can also start from an email, a calendar window, a topic monitor,
 * a call to its fire URL or a press of Run now. (Connector-event and folder
 * triggers are refused until they have a producer; see TRIGGER_KIND_LIMITS.)
 * The old URL still answers and still lands here; the email footer on every
 * task notification points at it.
 *
 * Each automation points at one durable task, so repeated executions add to one
 * transcript and one deliverable history instead of producing a pile of
 * disconnected jobs. Live and paused automations stay split so `nextRunAt` never
 * makes a paused row look like it is about to fire. Each row says whether the
 * routine is working (its health: a trigger that cannot read its source, a run
 * waiting on you, runs that failed), with the one fix it needs.
 *
 * Routines can also be drafted from chat (`propose_routine`): the card there
 * creates them through the same route this page's editor uses.
 */
/**
 * The last list this tab loaded, kept for the next visit: switching Customize
 * tabs shows the routines at once and refreshes them behind, instead of a
 * skeleton every time the reader comes back.
 */
let lastSchedules: ClientWorkSchedule[] | null = null;

export default function AutomationsPage() {
  const [schedules, setSchedulesState] = React.useState<ClientWorkSchedule[] | null>(lastSchedules);
  const setSchedules = React.useCallback((next: React.SetStateAction<ClientWorkSchedule[] | null>) => {
    setSchedulesState((current) => {
      const value = typeof next === "function" ? next(current) : next;
      if (value !== null) lastSchedules = value;
      return value;
    });
  }, []);
  const [failed, setFailed] = React.useState(false);

  const load = React.useCallback(async () => {
    setFailed(false);
    const result = await fetchWorkSchedules();
    if (result.kind === "ok") {
      setSchedules(result.value);
      return;
    }
    setFailed(true);
    setSchedules(null);
  }, [setSchedules]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const replace = React.useCallback((saved: ClientWorkSchedule) => {
    setSchedules((current) =>
      current === null
        ? current
        : current.map((schedule) => (schedule.id === saved.id ? saved : schedule))
    );
  }, [setSchedules]);

  const active = (schedules ?? []).filter((schedule) => schedule.enabled);
  const paused = (schedules ?? []).filter((schedule) => !schedule.enabled);

  const action = (
    // The page header's one action, at the default size like every other
    // page's (New agent, New project, Upload): it was the one 32px "New".
    <Button asChild className="gap-1.5">
      <Link href="/automations/new">
        <Plus className="size-4" aria-hidden="true" /> New routine
      </Link>
    </Button>
  );

  // A hairline list, like Skills (customizeListClass). Each row deals itself
  // in (WorkScheduleRow's own stagger), so the list does not animate as well.
  const list = (rows: ClientWorkSchedule[], offset: number) => (
    <div className={customizeListClass}>
      {rows.map((schedule, index) => (
        <WorkScheduleRow key={schedule.id} schedule={schedule} index={offset + index} onChanged={replace} />
      ))}
    </div>
  );

  return (
    <CustomizeFrame current="routines">
      <AppPageHeader
        backdrop
        heading={FEATURE_NAMES.routines.label}
        lede="Tasks that start themselves, on a schedule or when something changes."
        // One "New routine" on screen: while there are none, the empty state
        // below carries it (as Projects does), not the header as well.
        actions={schedules?.length === 0 || failed ? undefined : action}
        className={customizeHeaderClass}
      />
      {failed ? (
        <LoadError
          title="Couldn’t load your routines"
          description="They keep running. Check your connection and try again."
          onRetry={() => void load()}
        />
      ) : schedules === null ? (
        <CustomizeSection title="Active">
          <div className={customizeListClass}>
            <WorkRowSkeletons />
          </div>
        </CustomizeSection>
      ) : schedules.length === 0 ? (
        <EmptyState
          icon={AppIcons.automations}
          title="No routines yet"
          description="Run a task on a schedule, or when something happens, like an invoice arriving or a meeting about to start."
          action={action}
        />
      ) : (
        <div className="space-y-10">
          {active.length > 0 && (
            <CustomizeSection title="Active" meta={active.length}>
              {list(active, 0)}
            </CustomizeSection>
          )}
          {paused.length > 0 && (
            <CustomizeSection title="Paused" meta={paused.length}>
              {list(paused, active.length)}
              <p className="mt-4 max-w-prose text-ui text-muted-foreground">
                These keep their history and start again from their next run when you turn them back on.
              </p>
            </CustomizeSection>
          )}
        </div>
      )}
    </CustomizeFrame>
  );
}
