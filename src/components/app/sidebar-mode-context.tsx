"use client";

import * as React from "react";

export type SidebarMode = "normal" | "compact" | "focus";
export type PersistedSidebarMode = "normal" | "compact";
export type FocusReason = "user" | "canvas" | "reading" | "agent";
export type CanvasGlowState = "idle" | "active" | "streaming" | "agent" | "error";

export const SIDEBAR_MODE_KEY = "juno:sidebar-mode";
export const SIDEBAR_LEGACY_COLLAPSE_KEY = "juno:sidebar-collapsed";
export const SIDEBAR_WIDTH_KEY = "juno:sidebar:width";
export const SIDEBAR_MIN = 224;
export const SIDEBAR_MAX = 336;
export const SIDEBAR_DEFAULT = 272;
export const SIDEBAR_RAIL_WIDTH = 52;
export const SIDEBAR_FORMER_DEFAULTS = [256, 288, 304] as const;

const FOCUS_REASONS: ReadonlySet<string> = new Set<FocusReason>(["user", "canvas", "reading", "agent"]);
const GLOW_STATES: ReadonlySet<string> = new Set<CanvasGlowState>(["idle", "active", "streaming", "agent", "error"]);

export interface SidebarModeState {
  mode: SidebarMode;
  /** Last non-focus mode so leaving Focus / Canvas Mode restores the user's choice non-destructively. */
  previousMode: PersistedSidebarMode;
  focusReason: FocusReason | null;
}

export type SidebarModeAction =
  | { type: "hydrate"; mode: PersistedSidebarMode }
  | { type: "set-mode"; mode: SidebarMode }
  | { type: "enter-focus"; reason: FocusReason }
  | { type: "exit-focus"; reason?: FocusReason }
  | { type: "toggle-focus" }
  | { type: "toggle-compact" };

export const INITIAL_SIDEBAR_MODE_STATE: SidebarModeState = {
  mode: "normal",
  previousMode: "normal",
  focusReason: null,
};

export function clampSidebarWidth(w: number): number {
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(w)));
}

export function isValidFocusReason(value: unknown): value is FocusReason {
  return typeof value === "string" && FOCUS_REASONS.has(value);
}

export function isValidGlowState(value: unknown): value is CanvasGlowState {
  return typeof value === "string" && GLOW_STATES.has(value);
}

/**
 * Pure state machine for the adaptive 3-mode sidebar (`normal` | `compact` | `focus`).
 *
 * - Manual Focus Mode (`reason: "user"`) is never accidentally cancelled by a
 *   contextual `exitFocus("canvas" | "agent" | "reading")` call.
 * - Contextual `enterFocus("canvas" | "agent" | "reading")` snapshots the user's
 *   `previousMode` (`normal` or `compact`) in memory without overwriting persisted
 *   storage, and `exitFocus(reason)` restores it smoothly.
 */
export function reduceSidebarMode(state: SidebarModeState, action: SidebarModeAction): SidebarModeState {
  switch (action.type) {
    case "hydrate": {
      if (state.mode === "focus") {
        return { ...state, previousMode: action.mode };
      }
      return { mode: action.mode, previousMode: action.mode, focusReason: null };
    }
    case "set-mode": {
      if (action.mode === "focus") {
        const previousMode: PersistedSidebarMode = state.mode === "focus" ? state.previousMode : state.mode;
        return { mode: "focus", previousMode, focusReason: "user" };
      }
      return { mode: action.mode, previousMode: action.mode, focusReason: null };
    }
    case "enter-focus": {
      if (state.mode === "focus") {
        // Respect an explicit user Focus Mode session over automatic reasons.
        if (state.focusReason === "user" && action.reason !== "user") return state;
        return { ...state, focusReason: action.reason };
      }
      return { mode: "focus", previousMode: state.mode, focusReason: action.reason };
    }
    case "exit-focus": {
      if (state.mode !== "focus") return state;
      if (action.reason !== undefined && state.focusReason !== action.reason) return state;
      return { mode: state.previousMode, previousMode: state.previousMode, focusReason: null };
    }
    case "toggle-focus": {
      if (state.mode === "focus") {
        return { mode: state.previousMode, previousMode: state.previousMode, focusReason: null };
      }
      return { mode: "focus", previousMode: state.mode, focusReason: "user" };
    }
    case "toggle-compact": {
      if (state.mode === "focus") {
        return { mode: "normal", previousMode: "normal", focusReason: null };
      }
      const next: PersistedSidebarMode = state.mode === "compact" ? "normal" : "compact";
      return { mode: next, previousMode: next, focusReason: null };
    }
  }
}

export function readPersistedSidebarMode(storage?: Pick<Storage, "getItem"> | null): PersistedSidebarMode {
  if (!storage) return "normal";
  try {
    const mode = storage.getItem(SIDEBAR_MODE_KEY);
    if (mode === "compact" || mode === "normal") return mode;
    if (storage.getItem(SIDEBAR_LEGACY_COLLAPSE_KEY) === "1") return "compact";
  } catch {
    /* ignore storage errors */
  }
  return "normal";
}

export function writePersistedSidebarMode(mode: PersistedSidebarMode, storage?: Pick<Storage, "setItem"> | null): void {
  if (!storage) return;
  try {
    storage.setItem(SIDEBAR_MODE_KEY, mode);
    storage.setItem(SIDEBAR_LEGACY_COLLAPSE_KEY, mode === "compact" ? "1" : "0");
  } catch {
    /* ignore storage errors */
  }
}

export function effectiveSidebarWidthPx(
  mode: SidebarMode,
  sidebarWidth: number,
  options: { narrow?: boolean; phone?: boolean } = {}
): number {
  if (options.phone) return 0;
  if (mode === "focus") return 0;
  if (options.narrow || mode === "compact") return SIDEBAR_RAIL_WIDTH;
  return clampSidebarWidth(sidebarWidth);
}

export interface SidebarModeContextValue {
  mode: SidebarMode;
  focusReason: FocusReason | null;
  effectiveWidthPx: number;
  glowState: CanvasGlowState;
  setMode: (mode: SidebarMode) => void;
  enterFocus: (reason: FocusReason) => void;
  exitFocus: (reason?: FocusReason) => void;
  toggleFocus: () => void;
  toggleCompact: () => void;
  setGlowState: (state: CanvasGlowState) => void;
}

const SidebarModeContext = React.createContext<SidebarModeContextValue | null>(null);

export function useSidebarMode(): SidebarModeContextValue {
  const ctx = React.useContext(SidebarModeContext);
  if (!ctx) throw new Error("useSidebarMode must be used within SidebarModeProvider");
  return ctx;
}

export function useOptionalSidebarMode(): SidebarModeContextValue | null {
  return React.useContext(SidebarModeContext);
}

export interface SidebarModeProviderProps {
  children: React.ReactNode;
  sidebarWidth?: number;
  narrow?: boolean;
  phone?: boolean;
  /** Controlled externally by AppShell when syncing with narrow overlay/resize. */
  value?: SidebarModeContextValue;
}

export function SidebarModeProvider({
  children,
  sidebarWidth = SIDEBAR_DEFAULT,
  narrow = false,
  phone = false,
  value: controlledValue,
}: SidebarModeProviderProps) {
  const [state, dispatch] = React.useReducer(reduceSidebarMode, INITIAL_SIDEBAR_MODE_STATE);
  const [glowState, setGlowState] = React.useState<CanvasGlowState>("idle");

  React.useEffect(() => {
    if (controlledValue) return;
    dispatch({ type: "hydrate", mode: readPersistedSidebarMode(window.localStorage) });
  }, [controlledValue]);

  const setMode = React.useCallback((mode: SidebarMode) => {
    if (mode !== "focus") writePersistedSidebarMode(mode, window.localStorage);
    dispatch({ type: "set-mode", mode });
  }, []);

  const enterFocus = React.useCallback((reason: FocusReason) => {
    dispatch({ type: "enter-focus", reason });
  }, []);

  const exitFocus = React.useCallback((reason?: FocusReason) => {
    dispatch({ type: "exit-focus", reason });
  }, []);

  const toggleFocus = React.useCallback(() => {
    dispatch({ type: "toggle-focus" });
  }, []);

  const toggleCompact = React.useCallback(() => {
    dispatch({ type: "toggle-compact" });
  }, []);

  React.useEffect(() => {
    if (controlledValue) return;
    if (state.mode !== "focus") {
      writePersistedSidebarMode(state.mode, window.localStorage);
    }
  }, [controlledValue, state.mode]);

  React.useEffect(() => {
    if (controlledValue) return;
    const onEnterFocus = (event: Event) => {
      const detail = (event as CustomEvent<{ reason?: unknown }>).detail;
      enterFocus(isValidFocusReason(detail?.reason) ? detail.reason : "user");
    };
    const onExitFocus = (event: Event) => {
      const detail = (event as CustomEvent<{ reason?: unknown }>).detail;
      exitFocus(isValidFocusReason(detail?.reason) ? detail.reason : undefined);
    };
    const onToggleFocus = () => toggleFocus();
    const onCanvasGlow = (event: Event) => {
      const detail = (event as CustomEvent<{ state?: unknown }>).detail;
      if (isValidGlowState(detail?.state)) setGlowState(detail.state);
    };
    window.addEventListener("juno:enter-focus", onEnterFocus);
    window.addEventListener("juno:exit-focus", onExitFocus);
    window.addEventListener("juno:toggle-focus", onToggleFocus);
    window.addEventListener("juno:canvas-glow", onCanvasGlow);
    return () => {
      window.removeEventListener("juno:enter-focus", onEnterFocus);
      window.removeEventListener("juno:exit-focus", onExitFocus);
      window.removeEventListener("juno:toggle-focus", onToggleFocus);
      window.removeEventListener("juno:canvas-glow", onCanvasGlow);
    };
  }, [controlledValue, enterFocus, exitFocus, toggleFocus]);

  const effectiveWidthPx = effectiveSidebarWidthPx(state.mode, sidebarWidth, { narrow, phone });

  const internalValue = React.useMemo<SidebarModeContextValue>(
    () => ({
      mode: state.mode,
      focusReason: state.focusReason,
      effectiveWidthPx,
      glowState,
      setMode,
      enterFocus,
      exitFocus,
      toggleFocus,
      toggleCompact,
      setGlowState,
    }),
    [state.mode, state.focusReason, effectiveWidthPx, glowState, setMode, enterFocus, exitFocus, toggleFocus, toggleCompact]
  );

  return <SidebarModeContext.Provider value={controlledValue ?? internalValue}>{children}</SidebarModeContext.Provider>;
}
