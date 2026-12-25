"use client";

import * as React from "react";
import { AlevrBridgeProvider } from "@/components/canvas/sandbox-document-frame";
import { usePathname, useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import type { AppBootstrap, AppUser, ClientFolder, ClientSettings, ClientSpend } from "@/types/app";
import type { ClientConversation, ClientQuota, ReasoningEffort as ComposerReasoningEffort } from "@/types/chat";
import { FREE_DEFAULT_EFFORT, MODEL_LIST } from "@/lib/models";
import { withSupersededMarked } from "@/lib/model-metrics";
import type { EnrichedModelInfo, RegistrySummaryMeta } from "@/lib/model-registry/schema";

function hexToHsl(hex: string): { h: number; s: number; l: number } {
  hex = hex.replace(/^#/, "");
  if (hex.length === 3) {
    hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
  }
  const r = parseInt(hex.substring(0, 2), 16) / 255;
  const g = parseInt(hex.substring(2, 4), 16) / 255;
  const b = parseInt(hex.substring(4, 6), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let h = 0;
  let s = 0;
  const l = (max + min) / 2;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case r:
        h = (g - b) / d + (g < b ? 6 : 0);
        break;
      case g:
        h = (b - r) / d + 2;
        break;
      case b:
        h = (r - g) / d + 4;
        break;
    }
    h /= 6;
  }

  return {
    h: Math.round(h * 360),
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

export type ReasoningEffort = ComposerReasoningEffort | null;

/**
 * Composer toggles that should stick across chats, navigation, and refreshes —
 * lifted here (persistent across ChatView remounts) and mirrored to localStorage.
 */
export interface ComposerPrefs {
  reasoningEffort: ReasoningEffort;
  webSearch: boolean;
  /** Premium "fast mode" — only ever applied to models that support it. */
  fastMode: boolean;
  /**
   * OpenAI's Ultrafast tier (GPT-6.1 Sol, GPT-6 Astra) — only ever applied to
   * models that have it. Mutually exclusive with fastMode: they are two
   * premiums for one thing, and the chat view turns one off as the other
   * goes on. Defaults off, like proMode: it is 6x the standard rate.
   */
  ultraFast: boolean;
  /** GPT-5.6 pro execution — only ever applied to models that support it. */
  proMode: boolean;
}

// webSearch defaults ON — it's only ever applied to models that actually support
// native web search, so leaving it on gives up-to-date answers by default.
// proMode defaults OFF, unlike webSearch: it spends materially more output
// tokens per turn, so it is a thing the user opts into rather than discovers
// on their bill.
const DEFAULT_COMPOSER_PREFS: ComposerPrefs = { reasoningEffort: "high", webSearch: true, fastMode: false, ultraFast: false, proMode: false };

/** The bundled catalog, marked the same way /api/models marks it a moment
 *  later. It is filtered against the server bootstrap before becoming visible:
 *  showing every bundled model while the live request loads let users select an
 *  unconfigured provider, which the server then silently replaced. */
const INITIAL_MODELS = withSupersededMarked(MODEL_LIST);
const COMPOSER_PREFS_KEY = "juno:composer-prefs";

function sanitizeComposerPrefs(v: unknown): Partial<ComposerPrefs> {
  if (!v || typeof v !== "object") return {};
  const o = v as Record<string, unknown>;
  const out: Partial<ComposerPrefs> = {};
  if (
    o.reasoningEffort === null ||
    o.reasoningEffort === "minimal" ||
    o.reasoningEffort === "low" ||
    o.reasoningEffort === "medium" ||
    o.reasoningEffort === "high" ||
    o.reasoningEffort === "xhigh" ||
    o.reasoningEffort === "max"
  ) {
    out.reasoningEffort = o.reasoningEffort as ReasoningEffort;
  }
  if (typeof o.webSearch === "boolean") out.webSearch = o.webSearch;
  // No `canvas` key: it was a user toggle until canvas became the model's own
  // decision. This is an ALLOWLIST, which is what makes the removal safe — a
  // browser still holding {"canvas":false} from before drops it on read and
  // overwrites it on the next write, so nobody stays silently artifact-less.
  if (typeof o.fastMode === "boolean") out.fastMode = o.fastMode;
  if (typeof o.ultraFast === "boolean") out.ultraFast = o.ultraFast;
  if (typeof o.proMode === "boolean") out.proMode = o.proMode;
  return out;
}

interface AppContextValue {
  user: AppUser;
  settings: ClientSettings;
  features: AppBootstrap["features"];
  quota: ClientQuota;
  spend: ClientSpend;
  conversations: ClientConversation[];
  folders: ClientFolder[];
  models: EnrichedModelInfo[];
  registry: RegistrySummaryMeta | null;
  setUser: (patch: Partial<AppUser>) => void;
  setSpend: (patch: Partial<ClientSpend>) => void;
  setQuota: (q: ClientQuota) => void;
  setSettings: (patch: Partial<ClientSettings>) => void;
  upsertConversation: (c: ClientConversation) => void;
  updateConversation: (id: string, patch: Partial<ClientConversation>) => void;
  removeConversation: (id: string) => void;
  setConversations: (c: ClientConversation[]) => void;
  setFolders: (f: ClientFolder[]) => void;
  activeConversationId: string | null;
  setActiveConversationId: (id: string | null) => void;
  // Sticky composer preferences (persist across chats + refresh via localStorage).
  composerPrefs: ComposerPrefs;
  setComposerPrefs: (patch: Partial<ComposerPrefs>) => void;
  // mobile sidebar
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
}

const AppContext = React.createContext<AppContextValue | null>(null);

export function useApp(): AppContextValue {
  const ctx = React.useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used within AppProvider");
  return ctx;
}

/** The app context where there may be none (a gallery, a test render): null outside a provider. */
export function useOptionalApp(): AppContextValue | null {
  return React.useContext(AppContext);
}

export function AppProvider({ bootstrap, children }: { bootstrap: AppBootstrap; children: React.ReactNode }) {
  const router = useRouter();
  const [user, setUserState] = React.useState(bootstrap.user);
  const [settings, setSettingsState] = React.useState(bootstrap.settings);
  const [quota, setQuota] = React.useState(bootstrap.quota);
  const [spend, setSpendState] = React.useState(bootstrap.spend);
  const [conversations, setConversations] = React.useState(bootstrap.conversations);
  const [folders, setFolders] = React.useState(bootstrap.folders);
  const [activeConversationId, setActiveConversationId] = React.useState<string | null>(null);
  const [sidebarOpen, setSidebarOpen] = React.useState(false);
  // Start from defaults so SSR and first client render match; load the persisted
  // values right after mount to avoid a hydration mismatch.
  // Free starts its thinking at Low (its default is GPT-6 Luna Low, models.ts
  // FREE_DEFAULT_EFFORT); a level the reader chose is restored over it below.
  const [composerPrefs, setComposerPrefsState] = React.useState<ComposerPrefs>(() =>
    bootstrap.quota.plan === "FREE" ? { ...DEFAULT_COMPOSER_PREFS, reasoningEffort: FREE_DEFAULT_EFFORT } : DEFAULT_COMPOSER_PREFS
  );
  // Live list of models from each configured provider's API. The lazy initial
  // value uses the authoritative bootstrap provider set, so SSR/hydration never
  // exposes models whose API key is absent.
  const [models, setModels] = React.useState<EnrichedModelInfo[]>(() => {
    const configured = new Set(bootstrap.features.providers);
    return INITIAL_MODELS.filter((model) => configured.has(model.provider));
  });
  const [registry, setRegistry] = React.useState<RegistrySummaryMeta | null>(null);
  const { resolvedTheme } = useTheme();

  // A server-component refresh delivers a new bootstrap object. Mirror that
  // authoritative account snapshot into the provider without remounting the
  // shell, so open drawers, composer state, and the current route stay put.
  React.useEffect(() => {
    React.startTransition(() => {
      setUserState(bootstrap.user);
      setSettingsState(bootstrap.settings);
      setQuota(bootstrap.quota);
      setSpendState(bootstrap.spend);
      setConversations(bootstrap.conversations);
      setFolders(bootstrap.folders);
    });
  }, [bootstrap.user, bootstrap.settings, bootstrap.quota, bootstrap.spend, bootstrap.conversations, bootstrap.folders]);

  // The native clients already publish into the account change feed. Keep the
  // website on that same path: a cursor advance refreshes the server bootstrap,
  // making changes from iPhone, iPad, Mac, or another browser visible without a
  // manual reload. Cursor events can arrive in bursts for one user action, so
  // coalesce them into one refresh while retaining the latest cursor.
  const pathname = usePathname();
  const deferredRefreshRef = React.useRef(false);
  React.useEffect(() => {
    if (!deferredRefreshRef.current) return;
    if (window.__junoSoftRoutePath && window.location.pathname === window.__junoSoftRoutePath) return;
    deferredRefreshRef.current = false;
    React.startTransition(() => router.refresh());
  }, [pathname, router]);

  React.useEffect(() => {
    const stream = new EventSource("/api/sync/stream");
    let lastCursor: string | null = null;
    let refreshTimer: number | null = null;

    const refresh = () => {
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
      refreshTimer = window.setTimeout(() => {
        refreshTimer = null;
        // A brand-new chat rewrites its URL to /chat/<id> with replaceState
        // while the /chat page stays mounted. Refreshing there resolves the
        // URL to the [id] page file and remounts ChatView mid-conversation,
        // so the refresh waits for the next real route change instead.
        const soft = window.__junoSoftRoutePath;
        if (soft && window.location.pathname === soft) {
          deferredRefreshRef.current = true;
          return;
        }
        React.startTransition(() => router.refresh());
      }, 120);
    };

    const onCursor = (event: Event) => {
      try {
        const cursor = String(JSON.parse((event as MessageEvent<string>).data)?.cursor ?? "");
        if (!cursor || cursor === lastCursor) return;
        lastCursor = cursor;
        window.dispatchEvent(new CustomEvent("juno:sync", { detail: { cursor } }));
        refresh();
      } catch {
        // A malformed wake-up is ignored; EventSource reconnects automatically
        // and the next valid cursor remains authoritative.
      }
    };

    stream.addEventListener("cursor", onCursor);
    return () => {
      stream.removeEventListener("cursor", onCursor);
      stream.close();
      if (refreshTimer !== null) window.clearTimeout(refreshTimer);
    };
  }, [router]);

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    const isCustom = settings.accent.startsWith("#");

    if (isCustom) {
      try {
        const hex = settings.accent;
        const hsl = hexToHsl(hex);
        
        let l = hsl.l;
        const isDark = resolvedTheme === "dark";
        if (isDark) {
          if (l < 55) l = 55;
        } else {
          if (l > 55) l = 55;
        }

        const hslStr = `${hsl.h} ${hsl.s}% ${l}%`;
        const fgStr = l >= 60 ? (isDark ? "40 6% 10%" : "30 3% 12%") : "0 0% 100%";

        document.documentElement.style.setProperty("--primary", hslStr);
        document.documentElement.style.setProperty("--ring", hslStr);
        document.documentElement.style.setProperty("--primary-foreground", fgStr);
      } catch (err) {
        console.error("Failed to parse custom accent color", err);
      }
    } else {
      document.documentElement.style.removeProperty("--primary");
      document.documentElement.style.removeProperty("--ring");
      document.documentElement.style.removeProperty("--primary-foreground");
    }
  }, [settings.accent, resolvedTheme]);

  React.useEffect(() => {
    let cancelled = false;
    fetch("/api/models")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        // An empty array is authoritative too (no provider configured). Keeping
        // the bundled fallback in that case was the selector half of the bug.
        if (!cancelled && Array.isArray(d?.models)) {
          React.startTransition(() => {
            setModels(d.models);
            if (d.registry && typeof d.registry === "object") {
              setRegistry(d.registry as RegistrySummaryMeta);
            }
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem(COMPOSER_PREFS_KEY);
      if (raw) setComposerPrefsState((prev) => ({ ...prev, ...sanitizeComposerPrefs(JSON.parse(raw)) }));
    } catch {
      /* ignore malformed / unavailable storage */
    }
  }, []);

  const setComposerPrefs = React.useCallback((patch: Partial<ComposerPrefs>) => {
    setComposerPrefsState((prev) => {
      const next = { ...prev, ...patch };
      try {
        window.localStorage.setItem(COMPOSER_PREFS_KEY, JSON.stringify(next));
      } catch {
        /* storage may be unavailable (private mode / quota) */
      }
      return next;
    });
  }, []);

  const setUser = React.useCallback((patch: Partial<AppUser>) => {
    setUserState((prev) => ({ ...prev, ...patch }));
  }, []);

  const setSpend = React.useCallback((patch: Partial<ClientSpend>) => {
    setSpendState((prev) => ({ ...prev, ...patch }));
  }, []);

  const setSettings = React.useCallback((patch: Partial<ClientSettings>) => {
    setSettingsState((prev) => ({ ...prev, ...patch }));
  }, []);

  const upsertConversation = React.useCallback((c: ClientConversation) => {
    setConversations((prev) => {
      const without = prev.filter((p) => p.id !== c.id);
      return [c, ...without];
    });
  }, []);

  const updateConversation = React.useCallback((id: string, patch: Partial<ClientConversation>) => {
    setConversations((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }, []);

  const removeConversation = React.useCallback((id: string) => {
    setConversations((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const value = React.useMemo<AppContextValue>(
    () => ({
      user,
      settings,
      features: bootstrap.features,
      quota,
      spend,
      conversations,
      folders,
      models,
      registry,
      setUser,
      setSpend,
      setQuota,
      setSettings,
      upsertConversation,
      updateConversation,
      removeConversation,
      setConversations,
      setFolders,
      activeConversationId,
      setActiveConversationId,
      composerPrefs,
      setComposerPrefs,
      sidebarOpen,
      setSidebarOpen,
    }),
    [
      activeConversationId,
      bootstrap.features,
      spend,
      user,
      setUser,
      setSpend,
      composerPrefs,
      setComposerPrefs,
      conversations,
      folders,
      models,
      registry,
      quota,
      removeConversation,
      settings,
      setSettings,
      sidebarOpen,
      updateConversation,
      upsertConversation,
    ]
  );

  return (
    <AppContext.Provider value={value}>
      {/* `window.alevr` in app previews, only while ARTIFACT_AI_ENABLED is on. */}
      <AlevrBridgeProvider enabled={bootstrap.features.artifactAi === true}>{children}</AlevrBridgeProvider>
    </AppContext.Provider>
  );
}
