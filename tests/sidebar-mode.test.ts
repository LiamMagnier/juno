import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  INITIAL_SIDEBAR_MODE_STATE,
  SIDEBAR_DEFAULT,
  SIDEBAR_LEGACY_COLLAPSE_KEY,
  SIDEBAR_MAX,
  SIDEBAR_MIN,
  SIDEBAR_MODE_KEY,
  SIDEBAR_RAIL_WIDTH,
  clampSidebarWidth,
  effectiveSidebarWidthPx,
  isValidFocusReason,
  isValidGlowState,
  readPersistedSidebarMode,
  reduceSidebarMode,
  writePersistedSidebarMode,
} from "@/components/app/sidebar-mode-context";
import { UI_PREFS_BOOT_SCRIPT } from "@/lib/ui-prefs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

test("3-mode state machine transitions cleanly between normal, compact, and focus", () => {
  let state = INITIAL_SIDEBAR_MODE_STATE;
  assert.deepEqual(state, { mode: "normal", previousMode: "normal", focusReason: null });

  // normal -> compact
  state = reduceSidebarMode(state, { type: "toggle-compact" });
  assert.deepEqual(state, { mode: "compact", previousMode: "compact", focusReason: null });

  // compact -> focus (canvas): snapshots compact as previousMode
  state = reduceSidebarMode(state, { type: "enter-focus", reason: "canvas" });
  assert.deepEqual(state, { mode: "focus", previousMode: "compact", focusReason: "canvas" });

  // exitFocus with mismatched reason does NOT cancel canvas focus
  assert.deepEqual(reduceSidebarMode(state, { type: "exit-focus", reason: "agent" }), state);

  // exitFocus with matching reason restores compact non-destructively
  state = reduceSidebarMode(state, { type: "exit-focus", reason: "canvas" });
  assert.deepEqual(state, { mode: "compact", previousMode: "compact", focusReason: null });

  // compact -> normal
  state = reduceSidebarMode(state, { type: "toggle-compact" });
  assert.deepEqual(state, { mode: "normal", previousMode: "normal", focusReason: null });
});

test("manual user Focus Mode is protected from contextual exitFocus(canvas|agent|reading)", () => {
  let state = reduceSidebarMode(INITIAL_SIDEBAR_MODE_STATE, { type: "toggle-focus" });
  assert.deepEqual(state, { mode: "focus", previousMode: "normal", focusReason: "user" });

  // Contextual enter-focus from agent does not hijack manual user focus reason
  state = reduceSidebarMode(state, { type: "enter-focus", reason: "agent" });
  assert.equal(state.focusReason, "user");

  // Contextual exit-focus from agent leaves manual focus intact
  state = reduceSidebarMode(state, { type: "exit-focus", reason: "agent" });
  assert.equal(state.mode, "focus");

  // Explicit toggle-focus (⌘⇧F) or toggle-compact (⌘⇧S) cleanly restores
  const toggledOut = reduceSidebarMode(state, { type: "toggle-focus" });
  assert.deepEqual(toggledOut, { mode: "normal", previousMode: "normal", focusReason: null });

  const revealedViaSidebarToggle = reduceSidebarMode(state, { type: "toggle-compact" });
  assert.deepEqual(revealedViaSidebarToggle, { mode: "normal", previousMode: "normal", focusReason: null });
});

test("effectiveSidebarWidthPx reports exact px across desktop, narrow, phone, and focus", () => {
  assert.equal(effectiveSidebarWidthPx("normal", SIDEBAR_DEFAULT), 272);
  assert.equal(effectiveSidebarWidthPx("normal", 999), SIDEBAR_MAX);
  assert.equal(effectiveSidebarWidthPx("normal", 10), SIDEBAR_MIN);
  assert.equal(effectiveSidebarWidthPx("compact", 300), SIDEBAR_RAIL_WIDTH);
  assert.equal(effectiveSidebarWidthPx("focus", 300), 0);
  assert.equal(effectiveSidebarWidthPx("normal", 300, { narrow: true }), SIDEBAR_RAIL_WIDTH);
  assert.equal(effectiveSidebarWidthPx("focus", 300, { narrow: true }), 0);
  assert.equal(effectiveSidebarWidthPx("normal", 300, { phone: true }), 0);
  assert.equal(clampSidebarWidth(249.6), 250);
});

test("storage persistence reads legacy collapse key and syncs both keys without persisting focus", () => {
  const storage = new MemoryStorage();
  assert.equal(readPersistedSidebarMode(storage), "normal");

  // Legacy migration
  storage.setItem(SIDEBAR_LEGACY_COLLAPSE_KEY, "1");
  assert.equal(readPersistedSidebarMode(storage), "compact");

  // Explicit mode write keeps legacy key synchronized
  writePersistedSidebarMode("normal", storage);
  assert.equal(storage.getItem(SIDEBAR_MODE_KEY), "normal");
  assert.equal(storage.getItem(SIDEBAR_LEGACY_COLLAPSE_KEY), "0");
  assert.equal(readPersistedSidebarMode(storage), "normal");

  writePersistedSidebarMode("compact", storage);
  assert.equal(storage.getItem(SIDEBAR_MODE_KEY), "compact");
  assert.equal(storage.getItem(SIDEBAR_LEGACY_COLLAPSE_KEY), "1");
  assert.equal(readPersistedSidebarMode(storage), "compact");
});

test("reason and ambient glow validators reject arbitrary values", () => {
  for (const r of ["user", "canvas", "reading", "agent"]) assert.equal(isValidFocusReason(r), true);
  assert.equal(isValidFocusReason("other"), false);
  assert.equal(isValidFocusReason(null), false);

  for (const g of ["idle", "active", "streaming", "agent", "error"]) assert.equal(isValidGlowState(g), true);
  assert.equal(isValidGlowState("neon"), false);
});

test("pre-paint UI_PREFS_BOOT_SCRIPT mirrors desktop sidebar mode and width for zero CLS", () => {
  assert.match(UI_PREFS_BOOT_SCRIPT, /juno:sidebar-mode/);
  assert.match(UI_PREFS_BOOT_SCRIPT, /juno:sidebar-collapsed/);
  assert.match(UI_PREFS_BOOT_SCRIPT, /data-sidebar-mode/);
  assert.match(UI_PREFS_BOOT_SCRIPT, /--juno-sidebar-boot-w/);
});

test("AppShell, AppSidebar, global shortcuts, and command palette wire Focus Mode and ambient chrome", () => {
  const shell = read("src/components/app/app-shell.tsx");
  const sidebar = read("src/components/app/app-sidebar.tsx");
  const shortcuts = read("src/hooks/use-global-shortcuts.ts");
  const palette = read("src/components/app/command-palette.tsx");

  assert.match(shell, /<SidebarModeProvider value=\{sidebarContextValue\}>/);
  assert.match(shell, /juno:enter-focus/);
  assert.match(shell, /juno:exit-focus/);
  assert.match(shell, /juno:canvas-glow/);
  assert.match(shell, /className="canvas-ambient-glow"/);
  assert.match(shell, /data-focus-exit=""/);
  assert.match(shell, /data-focus-mode=\{inFocus \? "" : undefined\}/);

  assert.doesNotMatch(sidebar, /data-focus-trigger=""/);
  assert.match(shortcuts, /key === "f"/);
  assert.match(shortcuts, /juno:toggle-focus/);
  assert.match(palette, /id: "toggle-focus"/);
  assert.match(palette, /juno:toggle-focus/);
});
