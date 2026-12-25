"use client";

import * as React from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft } from "@/components/ui/icons";
import { SettingsRail } from "@/components/settings/settings-rail";
import { SettingsPane } from "@/components/settings/settings-pane";
import { resolveSettingsSection, settingsHref } from "@/components/settings/settings-sections";
import { readReturnPath } from "@/components/settings/settings-modal-lazy";
import SettingsLoading from "./loading";
import "@/components/settings/settings-window.css";

/**
 * Standalone `/settings` route: rendered cleanly in flow inside `<main>` for
 * direct URL visits, bookmarks, Stripe billing returns, and email links.
 * In-app triggers open `SettingsModal` directly over the live workspace
 * without navigating here or unmounting the active chat.
 */
function SettingsPageContent() {
  const searchParams = useSearchParams();
  const section = resolveSettingsSection(searchParams.get("section"));
  const mainRef = React.useRef<HTMLDivElement>(null);
  const [returnPath, setReturnPath] = React.useState("/chat");

  React.useEffect(() => {
    setReturnPath(readReturnPath());
  }, []);

  // A new section opens at its top before paint.
  const firstSection = React.useRef(true);
  React.useLayoutEffect(() => {
    if (firstSection.current) {
      firstSection.current = false;
      return;
    }
    const main = mainRef.current;
    if (main && main.scrollTop > 0) main.scrollTop = 0;
  }, [section]);

  return (
    <div className="settings-page flex h-full min-h-0 w-full flex-col overflow-hidden md:flex-row">
      <aside className="@container/rail settings-rail-col relative flex shrink-0 flex-col px-3 pb-3 pt-3 md:h-full md:w-[15.5rem] md:pb-4 md:pt-4">
        <div className="mb-3 flex h-9 items-center justify-between pl-2.5 md:mb-4">
          <h1 className="text-[1.0625rem] font-semibold tracking-[-0.015em] text-foreground">Settings</h1>
          <Link
            href={returnPath}
            className="inline-flex h-8 items-center gap-1.5 rounded-control px-2 text-ui text-muted-foreground transition-colors duration-fast ease-out-soft hover:bg-sidebar-hover hover:text-foreground"
          >
            <ArrowLeft className="size-3.5 rtl:rotate-180" aria-hidden="true" />
            <span>Back</span>
          </Link>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto no-scrollbar">
          <SettingsRail active={section} hrefFor={settingsHref} />
        </div>
      </aside>
      <div ref={mainRef} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="@container/pane mx-auto w-full max-w-[42rem] px-5 pb-16 pt-6 sm:px-10 md:pt-10">
          <SettingsPane section={section} />
        </div>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  return (
    <React.Suspense fallback={<SettingsLoading />}>
      <SettingsPageContent />
    </React.Suspense>
  );
}
