import * as React from "react";
import { SETTINGS_CARD_CLASS, SettingRowSkeleton, SettingsPaneHeaderSkeleton } from "@/components/settings/setting-row";
import { Skeleton } from "@/components/ui/skeleton";
import { SETTINGS_GROUPS } from "@/components/settings/settings-sections";
// The pane header's skeleton takes its line box from the serif `ed-h2`.
import "@/components/app/editorial.css";
import "@/components/settings/settings-window.css";

/**
 * The standalone `/settings` page loading state: matches the exact in-flow
 * rail and pane geometry so nothing shifts when the route resolves.
 */
export default function SettingsLoading() {
  return (
    <div role="status" aria-label="Loading settings" className="settings-page flex h-full min-h-0 w-full flex-col overflow-hidden md:flex-row">
      <div className="settings-rail-col flex shrink-0 flex-col px-3 pb-3 pt-3 md:h-full md:w-[15.5rem] md:pt-4">
        <div className="mb-3 flex h-9 items-center pl-2.5 md:mb-4">
          <Skeleton className="h-5 w-20 rounded-xs" />
        </div>
        <Skeleton className="h-11 w-full rounded-full md:mb-4 md:h-9" />
        <div className="hidden flex-col gap-0.5 md:flex">
          {SETTINGS_GROUPS.map((group) => (
            <React.Fragment key={group.label}>
              <p aria-hidden="true" className="px-2.5 pb-1.5 pt-5 text-caption text-muted-foreground first:pt-0">
                {group.label}
              </p>
              {group.ids.map((id) => (
                <Skeleton key={id} className="h-[38px] w-full rounded-control" />
              ))}
            </React.Fragment>
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[42rem] px-5 pb-16 pt-6 sm:px-10 md:pt-10">
          <SettingsPaneHeaderSkeleton />
          <div className={SETTINGS_CARD_CLASS}>
            {[...Array(4)].map((_, i) => (
              <SettingRowSkeleton key={i} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
