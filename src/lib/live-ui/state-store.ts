/**
 * Unified, LRU-bounded persistence store for ALL Live UI stateful components
 * (classic JSON widgets AND MDX `useState` hooks) across both browser
 * `localStorage` and authenticated server sync (`GET/PUT /api/live-ui/state`).
 *
 * Fixes:
 * - Unbounded localStorage growth -> strict 500-key LRU eviction (`live-ui:lru:v1`).
 * - DocumentView key collision -> explicit `storageScope` (e.g. `doc:<id>:<blockId>`).
 * - Ephemeral React state on quiz, steps, recipe, flashcards, tabs, explorer,
 *   exercise drafts, timer, and MDX `useState` hooks -> all persisted & restored!
 */

import type { LiveValue } from "@/lib/live-ui/expr";
import { liveHash } from "@/lib/live-ui/spec";
import type { SandboxValue } from "@/lib/live-ui/runtime/sandbox-eval";

export const LIVE_UI_LRU_KEY = "live-ui:lru:v1";
export const LIVE_UI_MAX_STORED_KEYS = 500;
export const LIVE_UI_MAX_STATE_BYTES = 16_384;

export interface QuizPersistedState {
  /** Current question index */
  i: number;
  /** Chosen answer per question (null if unanswered) */
  a: (number | null)[];
  /** Finished score screen shown */
  d: boolean;
}

export interface StepsPersistedState {
  /** Active step index */
  a: number;
  /** Highest reached step index */
  r: number;
}

export interface RecipePersistedState {
  /** Scaled servings */
  n: number;
  /** Ingredient indices checked off */
  h: number[];
  /** Method step indices marked done */
  d: number[];
}

export interface FlashcardsPersistedState {
  /** Current card index */
  i: number;
  /** Known card indices */
  k: number[];
}

export interface ExercisePersistedState {
  /** User draft text (capped at 4000 chars) */
  draft: string;
  /** Number of hints revealed */
  shown: number;
  /** Whether answer has been sent */
  sent: boolean;
}

export interface TimerPersistedState {
  /** Interval index */
  at: number;
  /** Seconds remaining while paused */
  left: number;
  /** Whether the run finished */
  finished: boolean;
}

/**
 * Unified persisted shape for one Live UI widget. Every key is optional so
 * older records written before a field existed continue to read cleanly.
 */
export interface UnifiedLiveState {
  /** Classic JSON inputs */
  v?: Record<string, LiveValue>;
  /** Checklists & schedule ticks */
  c?: Record<string, number[]>;
  /** Locked choices / compare picks */
  p?: Record<string, number[]>;
  /** Quiz progress by component key */
  q?: Record<string, QuizPersistedState>;
  /** Steps walkthrough progress by component key */
  s?: Record<string, StepsPersistedState>;
  /** Recipe servings & ticks by component key */
  r?: Record<string, RecipePersistedState>;
  /** Flashcard deck progress by component key */
  f?: Record<string, FlashcardsPersistedState>;
  /** Active tab index by component key */
  t?: Record<string, number>;
  /** Selected explorer part id by component key */
  e?: Record<string, string>;
  /** Exercise draft & submission state by component key */
  x?: Record<string, ExercisePersistedState>;
  /** Timer progress by component key */
  tm?: Record<string, TimerPersistedState>;
  /** MDX `useState` hook values by hook name */
  h?: Record<string, SandboxValue>;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function scopedLiveStorageKey(scope: string | undefined, source: string): { key: string; scope: string; hash: string } {
  const cleanScope = (scope?.trim() || "-").slice(0, 140);
  const hash = liveHash(source.trim());
  return {
    key: `live-ui:v1:${cleanScope}:${hash}`,
    scope: cleanScope,
    hash,
  };
}

function readLru(storage: StorageLike): string[] {
  try {
    const raw = storage.getItem(LIVE_UI_LRU_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function writeLru(storage: StorageLike, keys: string[]): void {
  try {
    storage.setItem(LIVE_UI_LRU_KEY, JSON.stringify(keys));
  } catch {
    // ignore quota errors
  }
}

/** Read a saved widget state from localStorage (or custom StorageLike). */
export function readLocalLiveState(key: string, storage?: StorageLike | null): UnifiedLiveState | null {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return null;
  try {
    const raw = store.getItem(key);
    if (!raw || raw.length > LIVE_UI_MAX_STATE_BYTES) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as UnifiedLiveState) : null;
  } catch {
    return null;
  }
}

/** Write (or delete when `null`) widget state with strict 500-key LRU eviction. */
export function writeLocalLiveState(
  key: string,
  state: UnifiedLiveState | null,
  storage?: StorageLike | null,
  maxKeys: number = LIVE_UI_MAX_STORED_KEYS,
): void {
  const store = storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!store) return;
  try {
    const lru = readLru(store).filter((k) => k !== key);
    if (!state) {
      store.removeItem(key);
      writeLru(store, lru);
      return;
    }
    const serialized = JSON.stringify(state);
    if (serialized.length > LIVE_UI_MAX_STATE_BYTES) return;
    store.setItem(key, serialized);
    lru.push(key);
    while (lru.length > maxKeys) {
      const oldest = lru.shift();
      if (oldest && oldest !== key) {
        try {
          store.removeItem(oldest);
        } catch {
          // ignore
        }
      }
    }
    writeLru(store, lru);
  } catch {
    // Storage blocked or full — view still works locally
  }
}

/** True when the scope represents a real authenticated message/document (not dev gallery or anonymous). */
export function isRemoteSyncableScope(scope: string): boolean {
  if (!scope || scope === "-" || scope.startsWith("dev-")) return false;
  return /^[A-Za-z0-9_.:-]{4,140}$/.test(scope);
}

/** Fetch persisted state from authenticated `GET /api/live-ui/state`. */
export async function fetchRemoteLiveState(
  scope: string,
  hash: string,
  messageId?: string,
  signal?: AbortSignal,
): Promise<UnifiedLiveState | null> {
  if (typeof fetch === "undefined" || !isRemoteSyncableScope(scope)) return null;
  try {
    const params = new URLSearchParams({ scope, hash });
    if (messageId && !messageId.startsWith("dev-") && !messageId.startsWith("doc:")) {
      params.set("messageId", messageId);
    }
    const res = await fetch(`/api/live-ui/state?${params.toString()}`, {
      method: "GET",
      credentials: "same-origin",
      signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { found?: boolean; state?: UnifiedLiveState | null };
    return data.found && data.state && typeof data.state === "object" ? data.state : null;
  } catch {
    return null;
  }
}

/** Save (or clear when `null`) widget state via authenticated `PUT /api/live-ui/state`. */
export async function saveRemoteLiveState(
  scope: string,
  hash: string,
  state: UnifiedLiveState | null,
  messageId?: string,
): Promise<boolean> {
  if (typeof fetch === "undefined" || !isRemoteSyncableScope(scope)) return false;
  try {
    const body: Record<string, unknown> = { scope, hash, state };
    if (messageId && !messageId.startsWith("dev-") && !messageId.startsWith("doc:")) {
      body.messageId = messageId;
    }
    const json = JSON.stringify(body);
    if (json.length > LIVE_UI_MAX_STATE_BYTES) return false;
    const res = await fetch("/api/live-ui/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: json,
    });
    return res.ok;
  } catch {
    return false;
  }
}
