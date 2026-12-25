"use client";

import * as React from "react";
import type { LiveValue } from "@/lib/live-ui/expr";
import {
  liveChecklistIds,
  liveDefaults,
  liveInputs,
  liveLockingCards,
  type LiveSpec,
} from "@/lib/live-ui/spec";
import {
  fetchRemoteLiveState,
  readLocalLiveState,
  saveRemoteLiveState,
  scopedLiveStorageKey,
  writeLocalLiveState,
  type ExercisePersistedState,
  type FlashcardsPersistedState,
  type QuizPersistedState,
  type RecipePersistedState,
  type StepsPersistedState,
  type TimerPersistedState,
  type UnifiedLiveState,
} from "@/lib/live-ui/state-store";

/**
 * Unified state hook for a classic JSON Live UI view: inputs, checklist/schedule
 * ticks, locked picks, PLUS all component progress (quiz, steps, recipe,
 * flashcards, tabs, explorer, exercise drafts, timer).
 *
 * Persisted to LRU-bounded localStorage (500-key cap) AND synced silently to
 * authenticated `GET/PUT /api/live-ui/state` for real messages/documents.
 */
export interface LiveState {
  values: Record<string, LiveValue>;
  checks: Record<string, number[]>;
  picks: Record<string, number[]>;
  quizzes: Record<string, QuizPersistedState>;
  steps: Record<string, StepsPersistedState>;
  recipes: Record<string, RecipePersistedState>;
  flashcards: Record<string, FlashcardsPersistedState>;
  tabs: Record<string, number>;
  explorers: Record<string, string>;
  exercises: Record<string, ExercisePersistedState>;
  timers: Record<string, TimerPersistedState>;
  setValue: (id: string, value: LiveValue) => void;
  toggleCheck: (id: string, index: number) => void;
  pick: (key: string, indices: number[]) => void;
  setQuiz: (key: string, state: QuizPersistedState) => void;
  setSteps: (key: string, state: StepsPersistedState) => void;
  setRecipe: (key: string, state: RecipePersistedState) => void;
  setFlashcards: (key: string, state: FlashcardsPersistedState) => void;
  setTab: (key: string, index: number) => void;
  setExplorer: (key: string, partId: string) => void;
  setExercise: (key: string, state: ExercisePersistedState) => void;
  setTimer: (key: string, state: TimerPersistedState) => void;
  reset: () => void;
  undoReset: () => void;
  canUndo: boolean;
  dirty: boolean;
}

/** Backward-compatible alias for tests & callers expecting StoredLiveState. */
export type StoredLiveState = UnifiedLiveState;

function sameType(a: LiveValue, b: LiveValue): boolean {
  return typeof a === typeof b && Array.isArray(a) === Array.isArray(b);
}

const indexList = (list: unknown, limit = Infinity): number[] | null =>
  Array.isArray(list) ? list.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < limit).slice(0, 60) : null;

export interface RestoredLiveState {
  values: Record<string, LiveValue>;
  checks: Record<string, number[]>;
  picks: Record<string, number[]>;
  quizzes?: Record<string, QuizPersistedState>;
  steps?: Record<string, StepsPersistedState>;
  recipes?: Record<string, RecipePersistedState>;
  flashcards?: Record<string, FlashcardsPersistedState>;
  tabs?: Record<string, number>;
  explorers?: Record<string, string>;
  exercises?: Record<string, ExercisePersistedState>;
  timers?: Record<string, TimerPersistedState>;
}

/**
 * Restore stored state safely onto `spec`. Only ids/keys that still exist with
 * compatible types come back; invalid or out-of-range entries are dropped.
 */
export function restoreLiveState(
  stored: StoredLiveState | null,
  spec: LiveSpec,
): RestoredLiveState {
  const out: RestoredLiveState = { values: {}, checks: {}, picks: {} };
  if (!stored || typeof stored !== "object") return out;

  const inputs = new Map(liveInputs(spec.ui).map((i) => [i.id, i.value as LiveValue]));
  for (const [id, v] of Object.entries(stored.v ?? {})) {
    const d = inputs.get(id);
    if (d !== undefined && sameType(d, v)) out.values[id] = v;
  }

  const lists = liveChecklistIds(spec.ui);
  for (const [id, list] of Object.entries(stored.c ?? {})) {
    const restored = lists.has(id) ? indexList(list) : null;
    if (restored) out.checks[id] = restored;
  }

  const cards = liveLockingCards(spec.ui);
  for (const [key, list] of Object.entries(stored.p ?? {})) {
    const restored = cards.has(key) ? indexList(list, cards.get(key)) : null;
    if (restored && restored.length > 0) out.picks[key] = restored;
  }

  if (stored.q && typeof stored.q === "object") {
    const qOut: Record<string, QuizPersistedState> = {};
    for (const [k, v] of Object.entries(stored.q)) {
      if (v && typeof v === "object" && Number.isInteger(v.i) && v.i >= 0 && Array.isArray(v.a)) {
        qOut[k] = {
          i: v.i,
          a: v.a.slice(0, 20).map((x) => (Number.isInteger(x) && (x as number) >= 0 ? (x as number) : null)),
          d: Boolean(v.d),
        };
      }
    }
    if (Object.keys(qOut).length) out.quizzes = qOut;
  }

  if (stored.s && typeof stored.s === "object") {
    const sOut: Record<string, StepsPersistedState> = {};
    for (const [k, v] of Object.entries(stored.s)) {
      if (v && typeof v === "object" && Number.isInteger(v.a) && v.a >= 0 && Number.isInteger(v.r) && v.r >= 0) {
        sOut[k] = { a: v.a, r: v.r };
      }
    }
    if (Object.keys(sOut).length) out.steps = sOut;
  }

  if (stored.r && typeof stored.r === "object") {
    const rOut: Record<string, RecipePersistedState> = {};
    for (const [k, v] of Object.entries(stored.r)) {
      if (v && typeof v === "object" && typeof v.n === "number" && v.n >= 1 && v.n <= 100) {
        rOut[k] = {
          n: Math.round(v.n),
          h: indexList(v.h, 60) ?? [],
          d: indexList(v.d, 40) ?? [],
        };
      }
    }
    if (Object.keys(rOut).length) out.recipes = rOut;
  }

  if (stored.f && typeof stored.f === "object") {
    const fOut: Record<string, FlashcardsPersistedState> = {};
    for (const [k, v] of Object.entries(stored.f)) {
      if (v && typeof v === "object" && Number.isInteger(v.i) && v.i >= 0) {
        fOut[k] = { i: v.i, k: indexList(v.k, 50) ?? [] };
      }
    }
    if (Object.keys(fOut).length) out.flashcards = fOut;
  }

  if (stored.t && typeof stored.t === "object") {
    const tOut: Record<string, number> = {};
    for (const [k, v] of Object.entries(stored.t)) {
      if (Number.isInteger(v) && v >= 0 && v < 12) tOut[k] = v;
    }
    if (Object.keys(tOut).length) out.tabs = tOut;
  }

  if (stored.e && typeof stored.e === "object") {
    const eOut: Record<string, string> = {};
    for (const [k, v] of Object.entries(stored.e)) {
      if (typeof v === "string" && v.trim()) eOut[k] = v.slice(0, 120);
    }
    if (Object.keys(eOut).length) out.explorers = eOut;
  }

  if (stored.x && typeof stored.x === "object") {
    const xOut: Record<string, ExercisePersistedState> = {};
    for (const [k, v] of Object.entries(stored.x)) {
      if (v && typeof v === "object" && typeof v.draft === "string") {
        xOut[k] = {
          draft: v.draft.slice(0, 4_000),
          shown: Number.isInteger(v.shown) && v.shown >= 0 ? Math.min(v.shown, 10) : 0,
          sent: Boolean(v.sent),
        };
      }
    }
    if (Object.keys(xOut).length) out.exercises = xOut;
  }

  if (stored.tm && typeof stored.tm === "object") {
    const tmOut: Record<string, TimerPersistedState> = {};
    for (const [k, v] of Object.entries(stored.tm)) {
      if (v && typeof v === "object" && Number.isInteger(v.at) && v.at >= 0 && typeof v.left === "number" && v.left >= 0) {
        tmOut[k] = { at: v.at, left: v.left, finished: Boolean(v.finished) };
      }
    }
    if (Object.keys(tmOut).length) out.timers = tmOut;
  }

  return out;
}

/** What to store for this state, or null when there is nothing to keep. */
export function storedLiveState(input: {
  touched: Record<string, LiveValue>;
  defaults: Record<string, LiveValue>;
  checks: Record<string, number[]>;
  picks: Record<string, number[]>;
  dirty: boolean;
  quizzes?: Record<string, QuizPersistedState>;
  steps?: Record<string, StepsPersistedState>;
  recipes?: Record<string, RecipePersistedState>;
  flashcards?: Record<string, FlashcardsPersistedState>;
  tabs?: Record<string, number>;
  explorers?: Record<string, string>;
  exercises?: Record<string, ExercisePersistedState>;
  timers?: Record<string, TimerPersistedState>;
}): StoredLiveState | null {
  const picked = Object.keys(input.picks).length > 0;
  const hasExtras =
    Object.keys(input.quizzes ?? {}).length > 0 ||
    Object.keys(input.steps ?? {}).length > 0 ||
    Object.keys(input.recipes ?? {}).length > 0 ||
    Object.keys(input.flashcards ?? {}).length > 0 ||
    Object.keys(input.tabs ?? {}).length > 0 ||
    Object.keys(input.explorers ?? {}).length > 0 ||
    Object.keys(input.exercises ?? {}).length > 0 ||
    Object.keys(input.timers ?? {}).length > 0;

  if (!input.dirty && !picked && !hasExtras) return null;
  const v: Record<string, LiveValue> = {};
  for (const [id, value] of Object.entries(input.touched)) {
    if (input.defaults[id] !== value) v[id] = value;
  }
  return {
    v,
    c: input.checks,
    ...(picked ? { p: input.picks } : {}),
    ...(Object.keys(input.quizzes ?? {}).length ? { q: input.quizzes } : {}),
    ...(Object.keys(input.steps ?? {}).length ? { s: input.steps } : {}),
    ...(Object.keys(input.recipes ?? {}).length ? { r: input.recipes } : {}),
    ...(Object.keys(input.flashcards ?? {}).length ? { f: input.flashcards } : {}),
    ...(Object.keys(input.tabs ?? {}).length ? { t: input.tabs } : {}),
    ...(Object.keys(input.explorers ?? {}).length ? { e: input.explorers } : {}),
    ...(Object.keys(input.exercises ?? {}).length ? { x: input.exercises } : {}),
    ...(Object.keys(input.timers ?? {}).length ? { tm: input.timers } : {}),
  };
}

export function useLiveState(
  spec: LiveSpec | null,
  source: string,
  messageId: string | undefined,
  storageScope?: string,
): LiveState {
  const defaults = React.useMemo(() => (spec ? liveDefaults(spec) : {}), [spec]);
  const [touched, setTouched] = React.useState<Record<string, LiveValue>>({});
  const [checks, setChecks] = React.useState<Record<string, number[]>>({});
  const [picks, setPicks] = React.useState<Record<string, number[]>>({});
  const [quizzes, setQuizzes] = React.useState<Record<string, QuizPersistedState>>({});
  const [steps, setStepsMap] = React.useState<Record<string, StepsPersistedState>>({});
  const [recipes, setRecipes] = React.useState<Record<string, RecipePersistedState>>({});
  const [flashcards, setFlashcardsMap] = React.useState<Record<string, FlashcardsPersistedState>>({});
  const [tabs, setTabsMap] = React.useState<Record<string, number>>({});
  const [explorers, setExplorers] = React.useState<Record<string, string>>({});
  const [exercises, setExercises] = React.useState<Record<string, ExercisePersistedState>>({});
  const [timers, setTimers] = React.useState<Record<string, TimerPersistedState>>({});

  const complete = !!spec && !spec.streaming;
  const scoped = React.useMemo(
    () => (complete ? scopedLiveStorageKey(storageScope ?? messageId, source) : null),
    [complete, storageScope, messageId, source],
  );
  const key = scoped?.key ?? null;
  const loadedKey = React.useRef<string | null>(null);

  const applyRestored = React.useCallback((restored: RestoredLiveState) => {
    setTouched((t) => ({ ...restored.values, ...t }));
    setChecks((c) => ({ ...restored.checks, ...c }));
    setPicks((p) => ({ ...restored.picks, ...p }));
    if (restored.quizzes) setQuizzes((q) => ({ ...restored.quizzes, ...q }));
    if (restored.steps) setStepsMap((s) => ({ ...restored.steps, ...s }));
    if (restored.recipes) setRecipes((r) => ({ ...restored.recipes, ...r }));
    if (restored.flashcards) setFlashcardsMap((f) => ({ ...restored.flashcards, ...f }));
    if (restored.tabs) setTabsMap((t) => ({ ...restored.tabs, ...t }));
    if (restored.explorers) setExplorers((e) => ({ ...restored.explorers, ...e }));
    if (restored.exercises) setExercises((x) => ({ ...restored.exercises, ...x }));
    if (restored.timers) setTimers((tm) => ({ ...restored.timers, ...tm }));
  }, []);

  // Restore once the block is whole (localStorage immediate + authenticated remote merge).
  React.useEffect(() => {
    if (!key || !scoped || loadedKey.current === key || !spec) return;
    loadedKey.current = key;
    const localStored = readLocalLiveState(key);
    if (localStored) {
      applyRestored(restoreLiveState(localStored, spec));
    }
    const ctrl = new AbortController();
    void fetchRemoteLiveState(scoped.scope, scoped.hash, messageId, ctrl.signal).then((remote) => {
      if (remote && !ctrl.signal.aborted) {
        applyRestored(restoreLiveState(remote, spec));
      }
    });
    return () => ctrl.abort();
  }, [key, scoped, spec, messageId, applyRestored]);

  const values = React.useMemo(() => ({ ...defaults, ...touched }), [defaults, touched]);

  const dirty = React.useMemo(
    () =>
      Object.entries(touched).some(([id, v]) => id in defaults && defaults[id] !== v) ||
      Object.values(checks).some((list) => list.length > 0) ||
      Object.keys(quizzes).length > 0 ||
      Object.keys(steps).length > 0 ||
      Object.keys(recipes).length > 0 ||
      Object.keys(flashcards).length > 0 ||
      Object.keys(timers).length > 0,
    [touched, defaults, checks, quizzes, steps, recipes, flashcards, timers],
  );

  // Save to LRU-bounded localStorage (300ms) + remote server (900ms).
  React.useEffect(() => {
    if (!key || !scoped || loadedKey.current !== key) return;
    const payload = storedLiveState({
      touched,
      defaults,
      checks,
      picks,
      dirty,
      quizzes,
      steps,
      recipes,
      flashcards,
      tabs,
      explorers,
      exercises,
      timers,
    });
    const localTimer = window.setTimeout(() => {
      writeLocalLiveState(key, payload);
    }, 300);
    const remoteTimer = window.setTimeout(() => {
      void saveRemoteLiveState(scoped.scope, scoped.hash, payload, messageId);
    }, 900);
    return () => {
      window.clearTimeout(localTimer);
      window.clearTimeout(remoteTimer);
    };
  }, [key, scoped, messageId, touched, checks, picks, dirty, defaults, quizzes, steps, recipes, flashcards, tabs, explorers, exercises, timers]);

  const setValue = React.useCallback((id: string, value: LiveValue) => {
    setTouched((t) => (t[id] === value ? t : { ...t, [id]: value }));
  }, []);

  const toggleCheck = React.useCallback((id: string, index: number) => {
    setChecks((c) => {
      const list = c[id] ?? [];
      return { ...c, [id]: list.includes(index) ? list.filter((n) => n !== index) : [...list, index] };
    });
  }, []);

  const pick = React.useCallback((cardKey: string, indices: number[]) => {
    if (indices.length === 0) return;
    setPicks((p) => (p[cardKey] ? p : { ...p, [cardKey]: indices }));
  }, []);

  const setQuiz = React.useCallback((k: string, s: QuizPersistedState) => setQuizzes((m) => ({ ...m, [k]: s })), []);
  const setSteps = React.useCallback((k: string, s: StepsPersistedState) => setStepsMap((m) => ({ ...m, [k]: s })), []);
  const setRecipe = React.useCallback((k: string, s: RecipePersistedState) => setRecipes((m) => ({ ...m, [k]: s })), []);
  const setFlashcards = React.useCallback((k: string, s: FlashcardsPersistedState) => setFlashcardsMap((m) => ({ ...m, [k]: s })), []);
  const setTab = React.useCallback((k: string, i: number) => setTabsMap((m) => (m[k] === i ? m : { ...m, [k]: i })), []);
  const setExplorer = React.useCallback((k: string, id: string) => setExplorers((m) => (m[k] === id ? m : { ...m, [k]: id })), []);
  const setExercise = React.useCallback((k: string, s: ExercisePersistedState) => setExercises((m) => ({ ...m, [k]: s })), []);
  const setTimer = React.useCallback((k: string, s: TimerPersistedState) => setTimers((m) => ({ ...m, [k]: s })), []);

  const [cleared, setCleared] = React.useState<{
    touched: Record<string, LiveValue>;
    checks: Record<string, number[]>;
    quizzes: Record<string, QuizPersistedState>;
    steps: Record<string, StepsPersistedState>;
    recipes: Record<string, RecipePersistedState>;
    flashcards: Record<string, FlashcardsPersistedState>;
    timers: Record<string, TimerPersistedState>;
  } | null>(null);

  const reset = React.useCallback(() => {
    setCleared({ touched, checks, quizzes, steps, recipes, flashcards, timers });
    setTouched({});
    setChecks({});
    setQuizzes({});
    setStepsMap({});
    setRecipes({});
    setFlashcardsMap({});
    setTimers({});
  }, [touched, checks, quizzes, steps, recipes, flashcards, timers]);

  const undoReset = React.useCallback(() => {
    if (!cleared) return;
    setTouched(cleared.touched);
    setChecks(cleared.checks);
    setQuizzes(cleared.quizzes);
    setStepsMap(cleared.steps);
    setRecipes(cleared.recipes);
    setFlashcardsMap(cleared.flashcards);
    setTimers(cleared.timers);
    setCleared(null);
  }, [cleared]);

  const settle = React.useRef({ touched, checks });
  React.useEffect(() => {
    const was = settle.current;
    settle.current = { touched, checks };
    if (cleared && (was.touched !== touched || was.checks !== checks) && (Object.keys(touched).length || Object.keys(checks).length)) {
      setCleared(null);
    }
  }, [touched, checks, cleared]);

  return {
    values,
    checks,
    picks,
    quizzes,
    steps,
    recipes,
    flashcards,
    tabs,
    explorers,
    exercises,
    timers,
    setValue,
    toggleCheck,
    pick,
    setQuiz,
    setSteps,
    setRecipe,
    setFlashcards,
    setTab,
    setExplorer,
    setExercise,
    setTimer,
    reset,
    undoReset,
    canUndo: cleared !== null,
    dirty,
  };
}
