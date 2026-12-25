"use client";

import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import { useUiPref } from "@/lib/ui-prefs";
import { framerReducedMotion } from "@/lib/motion-preference";
import { Menu, MessageSquarePlus, PanelLeftOpen } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useModifierKeyLabel } from "@/components/ui/platform";
import { chordLabel } from "@/components/app/key-chord";
import { AppSidebar } from "@/components/app/app-sidebar";
import {
  INITIAL_SIDEBAR_MODE_STATE,
  SIDEBAR_DEFAULT,
  SIDEBAR_FORMER_DEFAULTS,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SIDEBAR_RAIL_WIDTH,
  SIDEBAR_WIDTH_KEY,
  SidebarModeProvider,
  clampSidebarWidth,
  effectiveSidebarWidthPx,
  isValidFocusReason,
  isValidGlowState,
  readPersistedSidebarMode,
  reduceSidebarMode,
  writePersistedSidebarMode,
  type CanvasGlowState,
  type FocusReason,
  type SidebarMode,
  type SidebarModeContextValue,
} from "@/components/app/sidebar-mode-context";
import { productOf } from "@/components/app/product-switch";
import { AnimatedTitle } from "@/components/app/animated-title";
import { SidebarMotionIcon } from "@/components/app/sidebar-motion-icon";
import { OnboardingLazy } from "@/components/app/onboarding-lazy";
import { CommandPaletteLazy } from "@/components/app/command-palette-lazy";
import { DocumentTitle } from "@/components/app/document-title";
import { PageTransition } from "@/components/app/page-transition";
import { AnnouncementPopupLazy } from "@/components/app/announcement-popup-lazy";
import { useApp } from "@/components/app/app-provider";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { useEdgeSwipeOpen } from "@/components/ui/sheet-gesture";
import { VerifyEmailBanner } from "@/components/auth/verify-email-banner";
import { useGlobalShortcuts } from "@/hooks/use-global-shortcuts";
import { duration, transition } from "@/lib/motion";
import { titleForPath } from "@/lib/route-title";
import { AlevrLockup } from "@/components/brand/alevr-lockup";
import { PRODUCT_NAME } from "@/lib/brand/names";
import { cn } from "@/lib/utils";

/**
 * The phone drawer's sheet, with the sidebar rungs re-based for its ground
 * (see the note at its use).
 *
 * ON THE GROUND'S OWN HUE, 225°. The rungs were written at 48°, left over
 * from the warm palette, so in dark mode the Chat/Code track and the selected
 * row came out olive (rgb 65 63 58) on the cool grey drawer, the one stray
 * colour in the column. The lightness steps are unchanged.
 */
export const DRAWER_CLASS =
  "p-0 dark:[--sidebar-accent:225_5%_24%] dark:[--sidebar-border:225_5%_22%] dark:[--sidebar-hover:225_5%_21%] dark:[--sidebar-selected:225_5%_24%] md:hidden";

const WIDTH_KEY = SIDEBAR_WIDTH_KEY;
const RAIL_WIDTH = SIDEBAR_RAIL_WIDTH;
// The landing route of every product mode belongs here: switching modes routes
// immediately, so a cold /code is the one navigation the user cannot absorb as
// "the page is loading".
/**
 * The routes worth holding warm: the two the product switch reaches.
 *
 * It listed ten. Eight of them are destinations behind a nav row or a menu,
 * reached once in a session if at all, and every one was a full prefetch of a
 * `force-dynamic` route — uncacheable on the server, so ten RSC requests left
 * the browser on every shell mount and competed with the page the reader was
 * looking at. The switch's own two are the ones pressed constantly, and they
 * are the ones this is for.
 */
const PREFETCH_ROUTES = ["/chat", "/code"];

function clampWidth(w: number) {
  return clampSidebarWidth(w);
}

/**
 * A 2px line along the top of the content while a reply streams AND the
 * composer's Stop button is off screen (a canvas or the thought dock covering
 * the chat column below lg) — the one case where nothing else on screen says
 * a generation is running. While Stop is visible it is the signal, and this
 * stays dark: one "working" indicator per surface. chat-view decides and
 * dispatches `juno:streaming`; `.stream-progress` (globals.css) owns the sweep.
 *
 * Mounted only while streaming (SPEC §7.11): an always-mounted sweep at
 * opacity 0 still ran its infinite animation on every page. It fades in with
 * `@starting-style`, and pauses while the page is hidden.
 */
function StreamProgress() {
  const [hidden, setHidden] = React.useState(false);
  React.useEffect(() => {
    const sync = () => setHidden(document.visibilityState === "hidden");
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  return (
    <div
      aria-hidden
      data-paused={hidden ? "" : undefined}
      className="stream-progress pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5 transition-opacity duration-base ease-out-soft"
    />
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { sidebarOpen, setSidebarOpen, activeConversationId, conversations } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const requestedSurface = useSearchParams().get("surface");
  const [motionPreference] = useUiPref("motion");
  const mod = useModifierKeyLabel();

  const [modeState, dispatchMode] = React.useReducer(reduceSidebarMode, INITIAL_SIDEBAR_MODE_STATE);
  const [glowState, setGlowState] = React.useState<CanvasGlowState>("idle");
  const [sidebarHydrated, setSidebarHydrated] = React.useState(false);
  // md–lg: the expanded panel FLOATS over the content instead of pushing it,
  // with a soft dismiss. A 288px column in a 900px window leaves a transcript
  // narrower than a phone; the rail stays in flow and the full panel becomes
  // an overlay you summon and dismiss.
  const [narrow, setNarrow] = React.useState(false);
  const [narrowOpen, setNarrowOpen] = React.useState(false);
  /** `narrow`, readable from handlers that were built before this render. */
  const narrowRef = React.useRef(false);
  narrowRef.current = narrow;
  const [streaming, setStreaming] = React.useState(false);
  // Resizable sidebar (desktop). Width lives in state + a CSS var on the aside;
  // the ref mirrors it so pointermove handlers never read a stale closure.
  const [sidebarWidth, setSidebarWidth] = React.useState(SIDEBAR_DEFAULT);
  const [resizing, setResizing] = React.useState(false);
  /*
   * KEYBOARD AND DOUBLE-CLICK RESIZES LAND IN ONE FRAME, like a drag does.
   *
   * The width sweep is for the column folding and unfolding, an A-to-B the
   * reader asked to watch. A resize is direct manipulation: a 16px arrow-key
   * step riding a 220ms curve trailed a held key, and a reset is a drag that
   * has been finished for you. `resizing` only covers the pointer, so these
   * two raise this flag for the one commit that changes the width.
   */
  const [snapWidth, setSnapWidth] = React.useState(false);
  const asideRef = React.useRef<HTMLElement>(null);
  React.useLayoutEffect(() => {
    if (!snapWidth) return;
    // Flush the new width while the transition is off. Without this read the
    // browser can see the width change and the transition's return in one
    // style pass, and animate anyway.
    void asideRef.current?.offsetWidth;
    setSnapWidth(false);
  }, [snapWidth]);
  /*
   * THE FRAME ANIMATES ONLY ONCE THE PAGE HAS SETTLED.
   *
   * The stored width and the stored collapse are both read after the first
   * render (the width in a layout effect, the collapse in an effect), so the
   * frame's first real change is a correction, not a gesture — and a width
   * transition starting from the SSR default played the sidebar folding shut on every
   * load for anyone who keeps it collapsed. One frame after mount the frame
   * starts answering the reader instead.
   */
  const [frameLive, setFrameLive] = React.useState(false);
  React.useEffect(() => {
    const id = window.requestAnimationFrame(() => setFrameLive(true));
    return () => window.cancelAnimationFrame(id);
  }, []);
  const widthRef = React.useRef(SIDEBAR_DEFAULT);
  const activeConversation = activeConversationId ? conversations.find((c) => c.id === activeConversationId) : null;
  const activeTitle = activeConversation?.title ?? null;
  // The mobile bar is captioned by the ROUTE, and only borrows the conversation
  // title while you are inside a conversation. `activeConversationId` is set on
  // chat mount and never cleared, so the bar used to keep naming the last chat
  // you read while you stood on /library or /settings — a header that names a
  // page you are not on. Everywhere else it said "Juno", which named nothing.
  const inConversation = pathname.startsWith("/chat/");
  const mobileTitle = (inConversation ? activeTitle : null) ?? titleForPath(pathname);
  /*
   * Which product's sidebar this is, decided ONCE.
   *
   * A Juno Code session is served at /chat/<id> — `app/(app)/chat/[id]/page.tsx`
   * renders `<CodeSessionView>` when the conversation's kind is "code" — so the
   * path alone says "Chat" for the entire time somebody is inside a Code
   * session, which is precisely when the column must not be Chat's. The open
   * conversation's own kind is the tiebreak; `productOf` holds that rule, and
   * holds the anchor with it — the kind is consulted only on /chat/<id>, so
   * the stale `activeConversationId` described just above cannot follow you to
   * /library and swap the whole column for Code's.
   *
   * It is computed here rather than inside the sidebar because the sidebar
   * mounts twice (the desktop aside and the phone drawer) and two copies of a
   * derivation are two things that can disagree.
   */
  const product = productOf(pathname, activeConversation?.kind ?? null, requestedSurface);

  const applyWidth = React.useCallback((w: number) => {
    widthRef.current = w;
    setSidebarWidth(w);
  }, []);

  const persistWidth = React.useCallback((w: number) => {
    try {
      localStorage.setItem(WIDTH_KEY, String(w));
    } catch {
      /* ignore */
    }
  }, []);

  // Hydrate persisted sidebar mode (normal | compact) and custom width before
  // paint so initial desktop paint matches UI_PREFS_BOOT_SCRIPT with 0 CLS.
  React.useLayoutEffect(() => {
    const persistedMode = readPersistedSidebarMode(window.localStorage);
    dispatchMode({ type: "hydrate", mode: persistedMode });
    try {
      const stored = Number(localStorage.getItem(WIDTH_KEY));
      const chosen =
        Number.isFinite(stored) &&
        stored > 0 &&
        !(SIDEBAR_FORMER_DEFAULTS as readonly number[]).includes(stored);
      if (chosen) applyWidth(clampWidth(stored));
    } catch {
      /* ignore */
    }
    setSidebarHydrated(true);
  }, [applyWidth]);

  // ⌘⇧1 / ⌘⇧2 / ⌘⇧3 — the web's only keyboard route to a product.
  // `use-global-shortcuts` owns the chord and names the destination; the shell
  // owns `router`, so the hook dispatches and this pushes. (⌘1–⌘3 are browser
  // tab switching on macOS and cannot be reliably preempted, which is why the
  // Mac app's ⌘1/2/3 could not simply be copied.)
  React.useEffect(() => {
    const go = (e: Event) => {
      const href = (e as CustomEvent<string>).detail;
      if (href) router.push(href);
    };
    window.addEventListener("juno:go-product", go);
    return () => window.removeEventListener("juno:go-product", go);
  }, [router]);

  React.useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px) and (max-width: 1023px)");
    const sync = () => {
      setNarrow(mq.matches);
      // Leaving the band forgets the overlay. Entering it needs nothing: the
      // flag is already false, which is the rail.
      if (!mq.matches) setNarrowOpen(false);
    };
    mq.addEventListener("change", sync);
    sync();
    return () => mq.removeEventListener("change", sync);
  }, []);

  React.useEffect(() => {
    const onStreaming = (e: Event) => setStreaming(Boolean((e as CustomEvent<boolean>).detail));
    window.addEventListener("juno:streaming", onStreaming);
    return () => window.removeEventListener("juno:streaming", onStreaming);
  }, []);

  const startResize = React.useCallback(
    (e: React.PointerEvent) => {
      // Left button / primary touch only.
      if (e.button !== 0) return;
      e.preventDefault();
      const startX = e.clientX;
      const startWidth = widthRef.current;
      setResizing(true);
      // Keep the resize cursor (and kill text selection) even when the pointer
      // outruns the 6px handle mid-drag.
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;
      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      const onMove = (ev: PointerEvent) => applyWidth(clampWidth(startWidth + (ev.clientX - startX)));
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        setResizing(false);
        persistWidth(widthRef.current);
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [applyWidth, persistWidth]
  );

  const resetWidth = React.useCallback(() => {
    setSnapWidth(true);
    applyWidth(SIDEBAR_DEFAULT);
    persistWidth(SIDEBAR_DEFAULT);
  }, [applyWidth, persistWidth]);

  const setMode = React.useCallback((nextMode: SidebarMode) => {
    if (nextMode === "focus") {
      setNarrowOpen(false);
    } else {
      writePersistedSidebarMode(nextMode, window.localStorage);
      if (nextMode === "compact") document.documentElement.setAttribute("data-sidebar-mode", "compact");
      else document.documentElement.removeAttribute("data-sidebar-mode");
    }
    dispatchMode({ type: "set-mode", mode: nextMode });
  }, []);

  const enterFocus = React.useCallback((reason: FocusReason) => {
    setNarrowOpen(false);
    dispatchMode({ type: "enter-focus", reason });
  }, []);

  const exitFocus = React.useCallback((reason?: FocusReason) => {
    dispatchMode({ type: "exit-focus", reason });
  }, []);

  const toggleFocus = React.useCallback(() => {
    setNarrowOpen(false);
    dispatchMode({ type: "toggle-focus" });
  }, []);

  const toggleCompact = React.useCallback(() => {
    if (narrowRef.current) {
      if (modeState.mode === "focus") {
        dispatchMode({ type: "exit-focus" });
        setNarrowOpen(true);
      } else {
        setNarrowOpen((prev) => !prev);
      }
      return;
    }
    dispatchMode({ type: "toggle-compact" });
  }, [modeState.mode]);

  React.useEffect(() => {
    if (!sidebarHydrated) return;
    if (modeState.mode !== "focus") {
      writePersistedSidebarMode(modeState.mode, window.localStorage);
      if (modeState.mode === "compact") document.documentElement.setAttribute("data-sidebar-mode", "compact");
      else document.documentElement.removeAttribute("data-sidebar-mode");
    }
  }, [sidebarHydrated, modeState.mode]);

  React.useEffect(() => {
    const collapseSidebar = () => {
      if (narrowRef.current) setNarrowOpen(false);
      else dispatchMode({ type: "enter-focus", reason: "canvas" });
    };
    const onEnterFocus = (e: Event) => {
      const detail = (e as CustomEvent<{ reason?: unknown }>).detail;
      enterFocus(isValidFocusReason(detail?.reason) ? detail.reason : "user");
    };
    const onExitFocus = (e: Event) => {
      const detail = (e as CustomEvent<{ reason?: unknown }>).detail;
      exitFocus(isValidFocusReason(detail?.reason) ? detail.reason : undefined);
    };
    const onToggleFocus = () => toggleFocus();
    const onCanvasGlow = (e: Event) => {
      const detail = (e as CustomEvent<{ state?: unknown }>).detail;
      if (isValidGlowState(detail?.state)) setGlowState(detail.state);
    };
    window.addEventListener("juno:collapse-sidebar", collapseSidebar);
    window.addEventListener("juno:enter-focus", onEnterFocus);
    window.addEventListener("juno:exit-focus", onExitFocus);
    window.addEventListener("juno:toggle-focus", onToggleFocus);
    window.addEventListener("juno:canvas-glow", onCanvasGlow);
    return () => {
      window.removeEventListener("juno:collapse-sidebar", collapseSidebar);
      window.removeEventListener("juno:enter-focus", onEnterFocus);
      window.removeEventListener("juno:exit-focus", onExitFocus);
      window.removeEventListener("juno:toggle-focus", onToggleFocus);
      window.removeEventListener("juno:canvas-glow", onCanvasGlow);
    };
  }, [enterFocus, exitFocus, toggleFocus]);

  /*
   * WARM THE TWO ROUTES THE SWITCHER REACHES, when the browser is idle.
   *
   * This fired ten full prefetches of `force-dynamic` routes at once, on mount,
   * and never again. Three things were wrong with that. They all left at the
   * same moment as the page the reader was actually looking at, competing with
   * it for connections; they were one-shot, so a `router.refresh()` — which the
   * app provider and the settings modal both call — emptied the router cache
   * and nothing ever rebuilt it; and eight of the ten were destinations nobody
   * reaches in one click from here.
   *
   * Now: the two the product switch points at, re-armed whenever the route
   * changes, behind `requestIdleCallback` so they wait for a gap rather than
   * taking one. With `staleTimes.dynamic` back on (next.config.mjs) a warm
   * entry makes the switch instant instead of merely quick.
   */
  React.useEffect(() => {
    const warm = () => {
      for (const href of PREFETCH_ROUTES) router.prefetch(href);
    };
    const idle = window.requestIdleCallback;
    if (typeof idle === "function") {
      const handle = idle(warm, { timeout: 2000 });
      return () => window.cancelIdleCallback?.(handle);
    }
    // Safari has no requestIdleCallback; a macrotask is close enough for a
    // warm-up whose only requirement is "not during first paint".
    const timer = setTimeout(warm, 600);
    return () => clearTimeout(timer);
  }, [router, pathname]);

  /**
   * Close the mobile drawer when the viewport crosses into desktop.
   *
   * Both the SheetContent and its scrim are `md:hidden`, so after opening the
   * drawer at phone width and rotating (or dragging the window wider) NOTHING
   * renders — but Radix keeps the Dialog open, and an open Dialog keeps its
   * scroll lock and focus trap live. Firing the handler once on mount also
   * covers the case where the breakpoint was already crossed before this
   * listener attached.
   */
  const [phone, setPhone] = React.useState(false);
  React.useEffect(() => {
    const mq = window.matchMedia("(min-width: 768px)");
    const sync = () => {
      setPhone(!mq.matches);
      if (mq.matches) setSidebarOpen(false);
    };
    mq.addEventListener("change", sync);
    sync();
    return () => mq.removeEventListener("change", sync);
  }, [setSidebarOpen]);

  // A pull from the left edge brings the drawer in under the finger (G54).
  const sidebarOpenRef = React.useRef(sidebarOpen);
  sidebarOpenRef.current = sidebarOpen;
  useEdgeSwipeOpen({
    enabled: phone,
    canStart: () => !sidebarOpenRef.current,
    edge: "left",
    // The drawer's own width: w-[280px] max-w-[85vw] (ui/sheet.tsx).
    width: () => Math.min(280, window.innerWidth * 0.85),
    onOpen: () => setSidebarOpen(true),
    onCancel: () => setSidebarOpen(false),
  });

  const toggleCollapse = toggleCompact;

  // ⌘⇧S at any width: below md it opens the drawer, which is the sidebar there.
  const toggleAnySidebar = React.useCallback(() => {
    if (window.matchMedia("(max-width: 767px)").matches) setSidebarOpen(!sidebarOpen);
    else toggleCollapse();
  }, [setSidebarOpen, sidebarOpen, toggleCollapse]);
  useGlobalShortcuts({ onToggleSidebar: toggleAnySidebar, onToggleFocus: toggleFocus });
  React.useEffect(() => {
    window.addEventListener("juno:toggle-sidebar", toggleAnySidebar);
    return () => window.removeEventListener("juno:toggle-sidebar", toggleAnySidebar);
  }, [toggleAnySidebar]);

  const inFocus = modeState.mode === "focus";
  // The floating panel dismisses on navigation, like a menu that did its job.
  const floating = narrow && narrowOpen && !inFocus;
  /*
   * What the COLUMN is, at this width. Inside the band it is the narrow
   * overlay's flag; outside it, `normal` vs `compact`/`focus`. Every consumer
   * below reads this rather than `collapsed`, so there is one answer to "is
   * the panel showing" instead of two that can disagree at the breakpoint.
   */
  const shown = inFocus ? false : narrow ? narrowOpen : modeState.mode === "normal";
  const effectiveWidthPx = effectiveSidebarWidthPx(modeState.mode, sidebarWidth, { narrow, phone });
  const effectiveGlowState: CanvasGlowState =
    glowState !== "idle" ? glowState : streaming ? "streaming" : "idle";
  const sidebarContextValue = React.useMemo<SidebarModeContextValue>(
    () => ({
      mode: modeState.mode,
      focusReason: modeState.focusReason,
      effectiveWidthPx,
      glowState: effectiveGlowState,
      setMode,
      enterFocus,
      exitFocus,
      toggleFocus,
      toggleCompact,
      setGlowState,
    }),
    [modeState.mode, modeState.focusReason, effectiveWidthPx, effectiveGlowState, setMode, enterFocus, exitFocus, toggleFocus, toggleCompact]
  );
  /*
   * THE OVERLAY LEAVES THE WAY IT ARRIVED: OVER THE PAGE.
   *
   * `floating` drops the moment the overlay is dismissed, and what follows is
   * the frame's 220ms fold. Positioned by `floating`, the panel went back into
   * the row for the whole of that fold: a 288px column in the flow for a
   * quarter of a second, shoving the transcript right and letting it back. So
   * the frame keeps its floating position and elevation until the fold lands
   * (the width's own `transitionend`; at once where nothing transitions).
   *
   * Adjusted during render, not in an effect, so the frame the overlay closes
   * in is already a held one and never paints in the flow.
   */
  const [floatHeld, setFloatHeld] = React.useState(false);
  const [wasFloating, setWasFloating] = React.useState(floating);
  if (wasFloating !== floating) {
    setWasFloating(floating);
    setFloatHeld(!floating && narrow);
  }
  const floatingFrame = floating || (floatHeld && narrow);
  React.useEffect(() => {
    if (!floatHeld) return;
    // Nothing to wait for when the width is not transitioning (reduced
    // motion, or a frame that has not gone live): the panel is already the
    // rail, so it rejoins the row now rather than wearing the float shadow.
    const style = asideRef.current ? window.getComputedStyle(asideRef.current) : null;
    if (!style || style.transitionProperty === "none" || parseFloat(style.transitionDuration) === 0) {
      setFloatHeld(false);
      return;
    }
    // Otherwise `transitionend` releases it; this is the backstop for one that
    // never arrives, with slack past the rung so it never beats the fold.
    const timer = window.setTimeout(() => setFloatHeld(false), Math.round(duration.base * 1000) + 120);
    return () => window.clearTimeout(timer);
  }, [floatHeld]);
  const floatingRef = React.useRef(floating);
  floatingRef.current = floating;
  React.useEffect(() => {
    if (floatingRef.current) setNarrowOpen(false);
    // Only the route change should dismiss it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  return (
    /*
     * REDUCED MOTION, ONCE, FOR EVERYTHING THE SHELL HOLDS.
     *
     * A handful of framer surfaces asked `useReducedMotion()` themselves and
     * the rest did not, so a reader who had asked the OS for less motion still
     * got panels sliding and cards springing wherever someone had forgotten
     * to. `reducedMotion="user"` is framer's own reading of the tiered policy
     * in globals.css: transform and layout animations become instant, opacity
     * and colour keep their timing (ICONS_AND_MOTION.md §2.2, rule 10). It is
     * context, so it reaches the dialogs and menus the shell portals out too.
     * Keep the app's Reduced choice here as well: a nested "user" provider
     * otherwise overrides the root provider's "always" choice.
     */
    <MotionConfig reducedMotion={framerReducedMotion(motionPreference)}>
      <SidebarModeProvider value={sidebarContextValue}>
      <div className="juno-frame relative flex h-dvh overflow-hidden" data-sidebar-mode={modeState.mode}>
        {/* Bypass Blocks (SC 2.4.1, Level A). */}
        <a
          href="#juno-main"
          className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:left-3 focus-visible:top-3 focus-visible:z-toast focus-visible:rounded-field focus-visible:border focus-visible:border-border focus-visible:bg-popover focus-visible:px-4 focus-visible:py-2 focus-visible:text-ui focus-visible:shadow-float"
        >
          Skip to content
        </a>

        {/* At md–lg the rail keeps its 52px in flow and the expanded panel floats
            over the content; a click anywhere outside it folds it back.

            IN FLOW, which is what the sentence above always said and what the
            spacer was not: it was `absolute`, so while the panel floated
            `<main>` slid under it to x=0 and the page re-centred 32px to the
            left, then jumped back when the panel landed. Holding the rail's
            place in the row is what lets the panel float out and fold home
            without the content under it moving at all. */}
        {floatingFrame && (
          /* w-[52px] IS RAIL_WIDTH. Two more places spell the rail's width — this
             spacer and app-sidebar's collapsed column — and a mismatch leaves
             a seam of page showing through beside the rail at md–lg. */
          <div aria-hidden className="hidden h-full w-[52px] shrink-0 bg-sidebar md:block" />
        )}
        {/* The scrim fades out as well as in. It used to cut on close while the
            panel it belonged to was still folding away, so the page brightened
            a frame before the panel had left it. Opacity only, so the reduced
            tier keeps it unchanged. */}
        <AnimatePresence>
          {floating && (
            <motion.button
              key="sidebar-scrim"
              type="button"
              aria-label="Close sidebar"
              onClick={() => setNarrowOpen(false)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1, transition: transition.base }}
              exit={{ opacity: 0, transition: transition.exit }}
              /* /10, not /5. At a twentieth the wash was imperceptible on paper
                 — the page behind the panel looked exactly as it had a frame
                 earlier, so nothing said the panel was a layer you could
                 dismiss by clicking past it. A tenth is still light enough to
                 read the transcript through, which is the point of a soft
                 dismiss rather than a modal. */
              className="absolute inset-0 z-30 hidden cursor-default bg-foreground/10 md:block"
            />
          )}
        </AnimatePresence>

        {/* overflow-hidden + fixed-width sidebar layouts: the width sweep reveals/clips
            the content instead of reflowing it mid-animation.

            A CSS width transition on the symmetric rung (220ms, `ease-in-out`:
            both endpoints of a collapse are on screen, so this is an A-to-B
            move). It is the one sanctioned width animation in the product
            (tailwind.config.ts names "sidebar width" beside the curve), and it
            stays the SHORT rung on purpose: `<main>` re-flows on every frame
            of it. The rows inside ride this same 220ms curve
            (`layoutTransition` in app-sidebar.tsx), so the glyphs land on the
            frame the edge does. Dropped while dragging so resize follows
            the pointer 1:1,
            for the commit of a keyboard or double-click resize (`snapWidth`),
            before the page has settled (see `frameLive`), and under reduced
            motion, where a panel that slides is travel. */}
        <aside
          ref={asideRef}
          data-mode={modeState.mode}
          data-sidebar-live={sidebarHydrated ? "" : undefined}
          data-floating={floatingFrame ? "" : undefined}
          aria-hidden={inFocus || undefined}
          inert={inFocus}
          onTransitionEnd={(e) => {
            // The fold has landed: the held overlay can rejoin the row.
            if (e.target === e.currentTarget && e.propertyName === "width") setFloatHeld(false);
          }}
          className={cn(
            "app-sidebar-frame surface-textured hidden shrink-0 overflow-hidden bg-surface-0 md:block",
            floatingFrame ? "absolute inset-y-0 left-0 z-40 shadow-elev-3" : "relative",
            inFocus && "pointer-events-none opacity-0",
            !inFocus && "opacity-100",
            frameLive && !resizing && !snapWidth && "transition-[width,opacity] duration-base ease-in-out motion-reduce:transition-none"
          )}
          style={
            {
              width: inFocus ? 0 : shown ? sidebarWidth : RAIL_WIDTH,
              "--juno-sidebar-width": `${sidebarWidth}px`,
            } as React.CSSProperties
          }
        >
          {/* One column for both products: Code routes swap only the list
              inside it (code-work-list.tsx), never the chrome around it. */}
          <div className="relative z-[1] h-full">
            <AppSidebar collapsed={!shown} onToggleCollapse={toggleCollapse} onEnterFocus={() => enterFocus("user")} product={product} />
          </div>
          {shown && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sidebar"
              aria-valuemin={SIDEBAR_MIN}
              aria-valuemax={SIDEBAR_MAX}
              aria-valuenow={sidebarWidth}
              tabIndex={0}
              title="Drag to resize · double-click to reset"
              onPointerDown={startResize}
              onDoubleClick={resetWidth}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  const next = clampWidth(widthRef.current + (e.key === "ArrowLeft" ? -16 : 16));
                  setSnapWidth(true);
                  applyWidth(next);
                  persistWidth(next);
                } else if (e.key === "Enter") {
                  resetWidth();
                }
              }}
              className="group absolute inset-y-0 right-0 z-10 w-1.5 cursor-col-resize touch-none outline-none"
            >
              {/* Invisible until engaged: a neutral hairline on hover/drag/focus. */}
              <span
                aria-hidden
                className={cn(
                  "absolute inset-y-0 right-0 w-[2px] bg-foreground/25 opacity-0 transition-opacity duration-fast ease-out-soft group-hover:opacity-100 group-focus-visible:opacity-100",
                  resizing && "opacity-100"
                )}
              />
            </div>
          )}
        </aside>

        {/* Mobile drawer — Radix-backed Sheet (focus trap, Escape, scroll lock),
            sliding in on `sheet-in`. The sidebar's rungs are re-based for the
            popover ground it lands on (see the note in sheet.tsx).

            THE ROW STATES ARE RE-BASED, not just the accent. Hover and selection
            are separate fills (globals.css), both authored against a panel at
            8.8%; on the sheet's 16.5% popover ground they would land below
            their own ground or barely above it. Each is re-stated at a
            distance from THIS ground:

              ground     16.5%   (the popover, not --sidebar)
              hover      21.0%   +4.5
              selected   24.0%   +7.5

            Selected stops at 24%: the open account row sets its plan line in
            `--muted-foreground`, which measures 4.53:1 there and fell to 4.34
            at the 25% this used to be. The row draws no edge, so
            `--sidebar-selected-border` is not re-based.

            `--sidebar-accent` keeps its own re-basing for the same reason it
            always had one: the product switch's track draws with it directly. */}
        <Sheet open={sidebarOpen} onOpenChange={setSidebarOpen}>
          <SheetContent className={DRAWER_CLASS} title="Conversations" edgeSwipe>
            <AppSidebar product={product} drawer />
          </SheetContent>
        </Sheet>

        <main
          id="juno-main"
          data-product={product}
          data-focus-mode={inFocus ? "" : undefined}
          tabIndex={-1}
          className="app-main-canvas juno-content-panel surface-textured relative flex min-w-0 flex-1 flex-col"
          style={{ "--juno-sidebar-width": `${effectiveWidthPx}px` } as React.CSSProperties}
        >
          {/* Controlled directional ambient glow: opacity-only Tier A layer,
              contain: paint, zero layout shift. */}
          <div aria-hidden="true" className="canvas-ambient-glow" data-glow-state={effectiveGlowState} />

          {/* Focus / Canvas Mode reveal pill: minimal, keyboard-accessible
              escape hatch when the desktop sidebar is smoothly collapsed to 0px. */}
          {inFocus && (
            <div className="pointer-events-none fixed left-3 top-3 z-toolbar hidden md:block">
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => exitFocus()}
                    aria-label="Exit focus mode"
                    aria-keyshortcuts={mod === "⌘" ? "Meta+Shift+F" : "Control+Shift+F"}
                    data-focus-exit=""
                    className="focus-mode-reveal pointer-events-auto h-8 gap-1.5 rounded-full px-2.5 text-ui font-medium hover:bg-surface-3"
                  >
                    <PanelLeftOpen className="size-4" aria-hidden="true" />
                    <span>Exit focus</span>
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right" className="flex items-center gap-1.5">
                  Restore sidebar
                  <Kbd>{chordLabel(`${mod}⇧F`, mod)}</Kbd>
                </TooltipContent>
              </Tooltip>
            </div>
          )}

          {streaming ? <StreamProgress /> : null}

          {/* No voice light over the column. The ambient aura that tinted the
              whole conversation during a call is retired: the call lives in
              the composer now, whose meter and label already say it is live,
              and a page-wide wash made the screen look busy without saying
              anything more (premium pass, 2026-09-26). */}

          {/* An account that has never confirmed its address can read everything
              it owns and export it, but cannot spend — so the refusal has to be
              explained before it is hit, not after. The banner renders null until
              it has confirmed the address is unverified, so a verified account
              pays nothing for it. */}
          <VerifyEmailBanner />

          {/* The phone's bar (the V3 gallery's MobileBar): plain 44 px icon
              buttons on the page itself, no bordered discs, so the content's
              ground runs to the top of the screen. Full ink, like every
              interface glyph (owner, 18 Nov 2026: "make them black"). */}
          <div className="workspace-mobile-toolbar relative z-40 shrink-0 md:hidden">
            <Button
              variant="ghost"
              size="icon"
              className="jicon-trigger size-11 shrink-0 rounded-control text-foreground hover:bg-accent"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open menu"
            >
              <Menu className="size-[18px]" />
            </Button>
            {/* Where the page has no title of its own (a new chat), the bar
                names the product with its lockup, as the sidebar and the
                public pages do, not the word in the UI sans. */}
            {mobileTitle === PRODUCT_NAME ? (
              <div className="flex min-w-0 flex-1 items-center px-1">
                <AlevrLockup height={20} title={PRODUCT_NAME} />
              </div>
            ) : (
              <AnimatedTitle
                title={mobileTitle}
                animate={inConversation && activeConversation?.titleSource === "ai"}
                className="min-w-0 flex-1 px-1"
                textClassName="text-body font-medium text-foreground"
              />
            )}
            <Button
              variant="ghost"
              size="icon"
              className="jicon-trigger size-11 shrink-0 rounded-control text-foreground hover:bg-accent"
              onClick={() => window.dispatchEvent(new CustomEvent("juno:search"))}
              aria-label="Search chats and projects"
            >
              <SidebarMotionIcon kind="search" className="size-[18px]" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="jicon-trigger size-11 shrink-0 rounded-control text-foreground hover:bg-accent"
              onClick={() => {
                router.push("/chat");
                window.dispatchEvent(new CustomEvent("juno:new-chat"));
              }}
              aria-label="New chat"
              data-new-chat-trigger=""
            >
              <MessageSquarePlus className="size-[18px]" />
            </Button>
          </div>

          {/* The retired page-wide voice aura no longer needs this wrapper
              to create a stacking context. Content sits above z-0 ambient/noise layers. */}
          <div className="relative z-[1] min-h-0 flex-1">
            <PageTransition>{children}</PageTransition>
          </div>
        </main>

        <OnboardingLazy />
        <AnnouncementPopupLazy />
        <CommandPaletteLazy />
        <DocumentTitle />
      </div>
      </SidebarModeProvider>
    </MotionConfig>
  );
}
