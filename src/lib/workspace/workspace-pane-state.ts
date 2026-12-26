/**
 * Pure state machine & tab-visibility controller for the unified Chat + Code
 * Split/Canvas right pane (`WorkspaceRightPane`).
 *
 * Zero DOM dependencies inside the reducer so every transition (open, close,
 * tab switch, contextual visibility, Focus-mode enter/exit, sheet vs column
 * degradation below `SPLIT_MIN_WIDTH`) is unit-testable in milliseconds.
 */

export const WORKSPACE_PANE_TABS = ["files", "diff", "preview", "terminal", "activity"] as const;
export type WorkspacePaneTab = (typeof WORKSPACE_PANE_TABS)[number];

export const WORKSPACE_TAB_LABELS: Record<WorkspacePaneTab, string> = {
  files: "Files",
  diff: "Diff",
  preview: "Preview",
  terminal: "Terminal",
  activity: "Activity",
};

export type WorkspacePaneSurface = "workspace" | "document" | "agent";

export type FocusModeReason = "canvas" | "code" | "agent";

export interface WorkspacePaneCapabilities {
  hasFiles: boolean;
  /** True while Code Workspace mode is active (shows Files tab immediately even at 0 files). */
  codeWorkspaceActive?: boolean;
  fileCount?: number;
  hasDiff: boolean;
  hasPreview: boolean;
  hasTerminal: boolean;
  hasActivity: boolean;
  changedFilesCount?: number;
  revisionCount?: number;
  terminalErrorCount?: number;
  activityCount?: number;
}

export interface WorkspaceTabDescriptor {
  id: WorkspacePaneTab;
  label: string;
  count?: number;
}

export interface WorkspacePaneState {
  open: boolean;
  surface: WorkspacePaneSurface;
  tab: WorkspacePaneTab;
  activeFilePath: string | null;
  fullscreen: boolean;
  focusModeActive: boolean;
  focusReason: FocusModeReason | null;
  lastTabByConversation: Record<string, WorkspacePaneTab>;
}

export const initialWorkspacePaneState = (): WorkspacePaneState => ({
  open: false,
  surface: "workspace",
  tab: "files",
  activeFilePath: null,
  fullscreen: false,
  focusModeActive: false,
  focusReason: null,
  lastTabByConversation: {},
});

export type WorkspacePaneAction =
  | { type: "open_workspace"; tab?: WorkspacePaneTab; filePath?: string | null; conversationId?: string | null; fullscreen?: boolean; focusReason?: FocusModeReason }
  | { type: "toggle_tab"; tab: WorkspacePaneTab; conversationId?: string | null }
  | { type: "select_tab"; tab: WorkspacePaneTab; conversationId?: string | null }
  | { type: "select_file"; filePath: string | null }
  | { type: "open_document"; fullscreen?: boolean }
  | { type: "open_agent" }
  | { type: "set_fullscreen"; fullscreen: boolean }
  | { type: "toggle_fullscreen" }
  | { type: "close" }
  | { type: "conversation_changed"; conversationId: string | null };

/**
 * Return only tabs relevant to the current conversation/workspace state so the
 * right pane never shows decorative empty tabs.
 */
export function visibleWorkspaceTabs(caps: WorkspacePaneCapabilities): WorkspaceTabDescriptor[] {
  const tabs: WorkspaceTabDescriptor[] = [];
  if (caps.hasFiles || caps.codeWorkspaceActive) {
    tabs.push({
      id: "files",
      label: WORKSPACE_TAB_LABELS.files,
      count: caps.fileCount && caps.fileCount > 0 ? caps.fileCount : undefined,
    });
  }
  if (caps.hasDiff) {
    tabs.push({
      id: "diff",
      label: WORKSPACE_TAB_LABELS.diff,
      count: caps.changedFilesCount && caps.changedFilesCount > 0 ? caps.changedFilesCount : undefined,
    });
  }
  if (caps.hasPreview) {
    tabs.push({ id: "preview", label: WORKSPACE_TAB_LABELS.preview });
  }
  if (caps.hasTerminal) {
    tabs.push({
      id: "terminal",
      label: WORKSPACE_TAB_LABELS.terminal,
      count: caps.terminalErrorCount && caps.terminalErrorCount > 0 ? caps.terminalErrorCount : undefined,
    });
  }
  if (caps.hasActivity) {
    tabs.push({
      id: "activity",
      label: WORKSPACE_TAB_LABELS.activity,
      count: caps.activityCount && caps.activityCount > 0 ? caps.activityCount : undefined,
    });
  }
  return tabs;
}

/** Resolve the effective active tab, falling back to the first visible tab if the preferred one is absent. */
export function resolveActiveWorkspaceTab(
  preferred: WorkspacePaneTab,
  visible: readonly WorkspaceTabDescriptor[]
): WorkspacePaneTab {
  if (visible.some((t) => t.id === preferred)) return preferred;
  return visible[0]?.id ?? preferred;
}

export function workspacePaneReducer(
  state: WorkspacePaneState,
  action: WorkspacePaneAction
): WorkspacePaneState {
  switch (action.type) {
    case "open_workspace": {
      const nextTab = action.tab ?? state.tab;
      const nextFocusReason = action.focusReason ?? (nextTab === "preview" ? "canvas" : "code");
      return {
        ...state,
        open: true,
        surface: "workspace",
        tab: nextTab,
        activeFilePath: action.filePath !== undefined ? action.filePath : state.activeFilePath,
        fullscreen: action.fullscreen ?? state.fullscreen,
        focusModeActive: true,
        focusReason: nextFocusReason,
        lastTabByConversation: action.conversationId
          ? { ...state.lastTabByConversation, [action.conversationId]: nextTab }
          : state.lastTabByConversation,
      };
    }
    case "toggle_tab": {
      if (state.open && state.surface === "workspace" && state.tab === action.tab) {
        return {
          ...state,
          open: false,
          fullscreen: false,
          focusModeActive: false,
          focusReason: null,
        };
      }
      return workspacePaneReducer(state, {
        type: "open_workspace",
        tab: action.tab,
        conversationId: action.conversationId,
      });
    }
    case "select_tab":
      return {
        ...state,
        surface: "workspace",
        tab: action.tab,
        lastTabByConversation: action.conversationId
          ? { ...state.lastTabByConversation, [action.conversationId]: action.tab }
          : state.lastTabByConversation,
      };
    case "select_file":
      return {
        ...state,
        activeFilePath: action.filePath,
      };
    case "open_document":
      return {
        ...state,
        open: true,
        surface: "document",
        fullscreen: action.fullscreen ?? false,
        focusModeActive: true,
        focusReason: "canvas",
      };
    case "open_agent":
      return {
        ...state,
        open: true,
        surface: "agent",
        fullscreen: false,
        focusModeActive: true,
        focusReason: "agent",
      };
    case "set_fullscreen":
      return state.open ? { ...state, fullscreen: action.fullscreen } : state;
    case "toggle_fullscreen":
      return state.open ? { ...state, fullscreen: !state.fullscreen } : state;
    case "close":
      return {
        ...state,
        open: false,
        fullscreen: false,
        focusModeActive: false,
        focusReason: null,
      };
    case "conversation_changed": {
      const remembered = action.conversationId ? state.lastTabByConversation[action.conversationId] : undefined;
      return {
        ...state,
        open: false,
        fullscreen: false,
        focusModeActive: false,
        focusReason: null,
        activeFilePath: null,
        tab: remembered ?? "files",
      };
    }
  }
}

/**
 * Phase 1 (`design-lead`) non-destructive Focus/Canvas sidebar collapse contract.
 * Dispatches `juno:enter-focus` / `juno:exit-focus` so opening the split pane
 * cleanly collapses the sidebar without clobbering persisted user preferences.
 *
 * Normalizes `"code"` -> `"canvas"` on the wire so `SidebarModeProvider`'s
 * `FocusReason` validator (`"user" | "canvas" | "reading" | "agent"`) treats
 * code/split docks as contextual focus and never overrides manual user Focus Mode.
 */
export function dispatchFocusMode(
  enter: boolean,
  reason: FocusModeReason = "canvas",
  target: Pick<EventTarget, "dispatchEvent"> | null = typeof window !== "undefined" ? window : null
): void {
  if (!target || typeof CustomEvent === "undefined") return;
  const wireReason = reason === "code" ? "canvas" : reason;
  target.dispatchEvent(
    new CustomEvent(enter ? "juno:enter-focus" : "juno:exit-focus", {
      detail: { reason: wireReason },
    })
  );
}
