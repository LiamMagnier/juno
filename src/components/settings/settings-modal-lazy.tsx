"use client";

import * as React from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { MotionConfig } from "framer-motion";
import {
  DEFAULT_SETTINGS_SECTION,
  resolveSettingsSection,
  settingsHref,
  type SettingsSectionId,
} from "@/components/settings/settings-sections";
import type { SettingsOpenedVia } from "@/components/settings/settings-modal";
import { applyFontSize, readFontSize } from "@/components/settings/font-size";
import { useUiPref } from "@/lib/ui-prefs";
import { framerReducedMotion } from "@/lib/motion-preference";

const SettingsModal = dynamic(
  () => import("@/components/settings/settings-modal").then((m) => m.SettingsModal),
  { ssr: false }
);

/**
 * The settings modal's frame and dialog, fetched when it is first wanted
 * rather than with the shell.
 *
 * Opening Settings from anywhere in the app mounts a true Radix overlay over
 * the live workspace (Chat, Projects, Library, etc.) without changing the URL
 * or unmounting the active page, so there is never an empty scrim void or a
 * reload when opening or closing Settings.
 *
 * On `/settings` itself (direct URL visit, Stripe portal return, email link),
 * the route renders an in-flow page inside `<main>`, and `juno:settings`
 * updates `?section=` in place rather than stacking a modal over itself.
 *
 * Renders `null` until opened so zero useId values enter the initial SSR HTML.
 */

const RETURN_KEY = "alevr:settings-return";

/** Where "Back to chat" on the standalone `/settings` page goes. */
export function readReturnPath(): string {
  try {
    const path = window.sessionStorage.getItem(RETURN_KEY);
    if (path && path.startsWith("/") && !path.startsWith("/settings")) return path;
  } catch {
    // ignore
  }
  return "/chat";
}

export function SettingsModalLazy() {
  const router = useRouter();
  const pathname = usePathname();
  const [motionPreference] = useUiPref("motion");
  const onSettingsPage = pathname?.startsWith("/settings") ?? false;
  const onSettingsPageRef = React.useRef(onSettingsPage);
  React.useEffect(() => {
    onSettingsPageRef.current = onSettingsPage;
  }, [onSettingsPage]);

  const [open, setOpen] = React.useState(false);
  const [everOpened, setEverOpened] = React.useState(false);
  const [section, setSection] = React.useState<SettingsSectionId>(DEFAULT_SETTINGS_SECTION);
  const [via, setVia] = React.useState<SettingsOpenedVia>("pointer");

  // Text size is a device preference, applied as early as the shell can.
  React.useLayoutEffect(() => applyFontSize(readFontSize()), []);

  // Remember the most recent non-settings path for direct `/settings` visits.
  React.useEffect(() => {
    if (!pathname || pathname.startsWith("/settings")) return;
    try {
      window.sessionStorage.setItem(RETURN_KEY, window.location.pathname + window.location.search);
    } catch {
      // ignore
    }
  }, [pathname]);

  // If the user navigates to `/settings` directly while the modal is open, close the overlay.
  React.useEffect(() => {
    if (onSettingsPage && open) setOpen(false);
  }, [onSettingsPage, open]);

  React.useEffect(() => {
    const show = (next: SettingsSectionId, source: SettingsOpenedVia) => {
      if (onSettingsPageRef.current) {
        router.replace(settingsHref(next), { scroll: false });
        return;
      }
      setSection(next);
      setVia(source);
      setEverOpened(true);
      setOpen(true);
    };
    const handleOpen = (e: Event) => show(resolveSettingsSection((e as CustomEvent<string>).detail), "pointer");
    const handleKey = (e: KeyboardEvent) => {
      if (e.key !== "," || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      // Claimed everywhere so Chrome/Firefox do not hijack ⌘, for browser settings.
      e.preventDefault();
      if (onSettingsPageRef.current) {
        router.push(readReturnPath());
        return;
      }
      setVia("keyboard");
      setEverOpened(true);
      setOpen((prev) => !prev);
    };
    window.addEventListener("juno:settings", handleOpen);
    window.addEventListener("keydown", handleKey);
    return () => {
      window.removeEventListener("juno:settings", handleOpen);
      window.removeEventListener("keydown", handleKey);
    };
  }, [router]);

  // Warm the modal chunk when the browser is idle so first open is instant.
  React.useEffect(() => {
    const warm = () => {
      void import("@/components/settings/settings-modal");
    };
    if (typeof window.requestIdleCallback === "function") {
      const id = window.requestIdleCallback(warm, { timeout: 4000 });
      return () => window.cancelIdleCallback(id);
    }
    const id = window.setTimeout(warm, 2000);
    return () => window.clearTimeout(id);
  }, []);

  if (!everOpened) return null;

  return (
    <MotionConfig reducedMotion={framerReducedMotion(motionPreference)}>
      <SettingsModal
        open={open}
        onOpenChange={setOpen}
        section={section}
        onSectionChange={setSection}
        via={via}
      />
    </MotionConfig>
  );
}
