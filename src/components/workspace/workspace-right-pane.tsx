"use client";

import * as React from "react";
import { flushSync } from "react-dom";
import {
  ChevronLeft,
  GripVertical,
  Maximize2,
  Minimize2,
  X,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { SplitPane } from "@/hooks/use-split-pane";
import { reducedMotionAt } from "@/lib/motion-preference";
import { supportsViewTransitions, withViewTransition } from "@/lib/view-transition";
import { cn } from "@/lib/utils";
import {
  dispatchFocusMode,
  resolveActiveWorkspaceTab,
  visibleWorkspaceTabs,
  type FocusModeReason,
  type WorkspacePaneCapabilities,
  type WorkspacePaneTab,
} from "@/lib/workspace/workspace-pane-state";
import type { PatchHunkDecision, PatchSession } from "@/lib/workspace/patch-session";
import type { ConsoleEntry } from "@/components/canvas/sandbox-frame";
import type { TerminalSession } from "@/components/code/v2/types";
import {
  isBoilerplateStreamPlan,
  type FoldedStreamTechnicalState,
  type OrbitPaneAdapter,
} from "@/lib/workspace/stream-events";
import { canPreviewPatchSession } from "@/lib/workspace/project-preview";
import { PatchFilesPane } from "./patch-files-pane";
import { PatchDiffPane } from "./patch-diff-pane";
import { WorkspaceProjectPreview } from "./workspace-project-preview";
import { WorkspaceTerminalPane } from "./workspace-terminal-pane";
import { StreamingTechnicalTray } from "./plan-stream-card";
import "./workspace-pane.css";

export interface WorkspaceRightPaneProps {
  open: boolean;
  title: string;
  subtitle?: string | null;
  mode: "column" | "sheet";
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onClose: () => void;
  pane: SplitPane;
  ssrWidth?: number;
  activeTab: WorkspacePaneTab;
  onTabChange: (tab: WorkspacePaneTab) => void;
  focusReason?: FocusModeReason;
  /** Reversible patch session powering Files & Diff tabs. */
  patchSession: PatchSession | null;
  selectedFilePath: string | null;
  onSelectFilePath: (path: string) => void;
  onEditFile?: (path: string, content: string) => void;
  onAddFile?: (path: string) => void;
  onSavePatchVersion?: () => void | Promise<void>;
  onDiscardPatchWorking?: () => void;
  onToggleHunk?: (path: string, hunkId: string, baseVersion: number, decision?: PatchHunkDecision) => void;
  onRollbackPatch?: (targetVersion: number) => void | Promise<void>;
  savingPatch?: boolean;
  rollingBackPatch?: boolean;
  /** Preview tab body (e.g., embedded CanvasPanel or dev-server iframe). */
  previewNode?: React.ReactNode;
  /** Activity tab body (ActivityPanel / ThoughtProcessPanel + live plans/tests). */
  activityNode?: React.ReactNode;
  technicalState?: FoldedStreamTechnicalState | null;
  /** Terminal & Logs tab inputs (Code PTY, sandbox console, or Orbit adapter). */
  terminals?: readonly TerminalSession[];
  consoleEntries?: readonly ConsoleEntry[];
  onClearConsole?: () => void;
  orbit?: OrbitPaneAdapter | null;
  headerActions?: React.ReactNode;
}

/**
 * Unified contextual Split/Canvas Code & Diff Right Pane.
 *
 * Uses `@[50rem]/split:` container queries exclusively (zero `lg:` viewport
 * queries), integrates non-destructively with Phase 1 Focus/Canvas sidebar
 * collapse (`juno:enter-focus` / `juno:exit-focus`), and exposes contextual
 * Radix Tabs (`Files`, `Diff`, `Preview`, `Terminal`, `Activity`).
 */
export function WorkspaceRightPane({
  open,
  title,
  subtitle,
  mode,
  fullscreen,
  onToggleFullscreen,
  onClose,
  pane,
  ssrWidth = 560,
  activeTab,
  onTabChange,
  focusReason = "canvas",
  patchSession,
  selectedFilePath,
  onSelectFilePath,
  onEditFile,
  onAddFile,
  onSavePatchVersion,
  onDiscardPatchWorking,
  onToggleHunk,
  onRollbackPatch,
  savingPatch = false,
  rollingBackPatch = false,
  previewNode,
  activityNode,
  technicalState,
  terminals,
  consoleEntries,
  onClearConsole,
  orbit,
  headerActions,
}: WorkspaceRightPaneProps) {
  const rootRef = React.useRef<HTMLElement>(null);
  const [previewConsoleEntries, setPreviewConsoleEntries] = React.useState<ConsoleEntry[]>([]);
  const handlePreviewConsoleEntry = React.useCallback((entry: ConsoleEntry) => {
    setPreviewConsoleEntries((prev) => [...prev.slice(-199), entry]);
  }, []);
  const handleClearMergedConsole = React.useCallback(() => {
    setPreviewConsoleEntries([]);
    onClearConsole?.();
  }, [onClearConsole]);
  const commandConsoleEntries = React.useMemo<ConsoleEntry[]>(() => {
    const out: ConsoleEntry[] = [];
    const seenCmdIds = new Set<string>();
    const cmds = technicalState?.commands ?? [];
    for (const cmd of cmds) {
      seenCmdIds.add(cmd.id);
      if (cmd.callId) seenCmdIds.add(cmd.callId);
      const cwdPrefix = cmd.cwd ? `[${cmd.cwd}] ` : "";
      out.push({ level: "info", text: `$ ${cwdPrefix}${cmd.command}` });
      if (cmd.status === "running") {
        out.push({ level: "info", text: "running…" });
        continue;
      }
      if (cmd.stdout && cmd.stdout.trim()) {
        for (const line of cmd.stdout.trimEnd().split("\n")) {
          out.push({ level: "log", text: line });
        }
      }
      if (cmd.stderr && cmd.stderr.trim()) {
        for (const line of cmd.stderr.trimEnd().split("\n")) {
          out.push({ level: "error", text: line });
        }
      }
      if (!cmd.stdout?.trim() && !cmd.stderr?.trim() && cmd.output?.trim()) {
        const lvl: ConsoleEntry["level"] = cmd.status === "failed" ? "error" : "log";
        for (const line of cmd.output.trimEnd().split("\n")) {
          out.push({ level: lvl, text: line });
        }
      }
      const dur =
        cmd.durationMs != null && Number.isFinite(cmd.durationMs)
          ? cmd.durationMs < 1000
            ? `${Math.round(cmd.durationMs)}ms`
            : `${(cmd.durationMs / 1000).toFixed(1)}s`
          : null;
      if (cmd.status === "unavailable") {
        out.push({ level: "info", text: `static verification${dur ? ` · ${dur}` : ""}` });
      } else {
        const exitCode = cmd.exitCode ?? (cmd.status === "failed" ? 1 : 0);
        out.push({
          level: cmd.status === "failed" ? "error" : "info",
          text: `exit ${exitCode}${dur ? ` · ${dur}` : ""}`,
        });
      }
    }
    for (const ver of technicalState?.verifications ?? []) {
      if (seenCmdIds.has(ver.runId)) continue;
      if (!ver.command && !ver.output) continue;
      out.push({ level: "info", text: `$ ${ver.command || ver.summary}` });
      if (ver.output?.trim()) {
        const lvl: ConsoleEntry["level"] = ver.status === "failed" ? "error" : "log";
        for (const line of ver.output.trimEnd().split("\n")) {
          out.push({ level: lvl, text: line });
        }
      }
    }
    return out;
  }, [technicalState?.commands, technicalState?.verifications]);

  const mergedConsoleEntries = React.useMemo(
    () => [
      ...commandConsoleEntries,
      ...(consoleEntries ?? []),
      ...previewConsoleEntries,
    ],
    [commandConsoleEntries, consoleEntries, previewConsoleEntries],
  );

  // Coordinate Focus/Canvas sidebar collapse non-destructively (Phase 1 contract).
  const focusEnteredRef = React.useRef(false);
  React.useEffect(() => {
    if (open && !focusEnteredRef.current) {
      focusEnteredRef.current = true;
      dispatchFocusMode(true, focusReason);
    } else if (!open && focusEnteredRef.current) {
      focusEnteredRef.current = false;
      dispatchFocusMode(false, focusReason);
    }
  }, [open, focusReason]);
  React.useEffect(
    () => () => {
      if (focusEnteredRef.current) {
        focusEnteredRef.current = false;
        dispatchFocusMode(false, focusReason);
      }
    },
    [focusReason]
  );

  // Escape closes fullscreen first, then closes the pane.
  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (fullscreen) {
        e.preventDefault();
        onToggleFullscreen();
        return;
      }
      if (rootRef.current?.contains(e.target as Node)) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, fullscreen, onToggleFullscreen, onClose]);

  const toggleFullscreenSmooth = React.useCallback(() => {
    const el = rootRef.current;
    if (!el || !supportsViewTransitions()) {
      onToggleFullscreen();
      return;
    }
    if (!reducedMotionAt(el)) el.style.viewTransitionName = "workspace-pane";
    void withViewTransition("canvas", () => flushSync(onToggleFullscreen), {
      dir: fullscreen ? "close" : "open",
    }).finally(() => {
      el.style.viewTransitionName = "";
    });
  }, [fullscreen, onToggleFullscreen]);

  const hasBuiltInProjectPreview = React.useMemo(
    () => Boolean(!previewNode && !orbit?.previewUrl && patchSession && canPreviewPatchSession(patchSession.workingFiles)),
    [previewNode, orbit?.previewUrl, patchSession],
  );

  // Auto-select newly streamed files so users watch the project come alive
  // file-by-file without hijacking a file the user manually clicked.
  const seenFilePathsRef = React.useRef<Set<string>>(new Set());
  const lastAutoSelectedRef = React.useRef<string | null>(null);
  const lastSessionIdRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!patchSession) {
      seenFilePathsRef.current = new Set();
      lastAutoSelectedRef.current = null;
      lastSessionIdRef.current = null;
      return;
    }
    const isNewSession = lastSessionIdRef.current !== patchSession.id;
    if (isNewSession) {
      lastSessionIdRef.current = patchSession.id;
      seenFilePathsRef.current = new Set();
      lastAutoSelectedRef.current = null;
    }
    const currentPaths = Object.keys(patchSession.workingFiles);
    const newlyAdded = currentPaths.filter((p) => !seenFilePathsRef.current.has(p));
    seenFilePathsRef.current = new Set(currentPaths);

    if (newlyAdded.length === 0) return;

    const latestPatchFile =
      technicalState?.patches[technicalState.patches.length - 1]?.files[0]?.path ?? null;
    const candidate =
      latestPatchFile && patchSession.workingFiles[latestPatchFile] && newlyAdded.includes(latestPatchFile)
        ? latestPatchFile
        : newlyAdded[newlyAdded.length - 1];

    const userPinnedDifferentFile =
      selectedFilePath !== null &&
      selectedFilePath !== lastAutoSelectedRef.current &&
      Boolean(patchSession.workingFiles[selectedFilePath]);

    if (!userPinnedDifferentFile && candidate && candidate !== selectedFilePath) {
      lastAutoSelectedRef.current = candidate;
      onSelectFilePath(candidate);
    }
  }, [patchSession, selectedFilePath, onSelectFilePath, technicalState?.patches]);

  const codeWorkspaceActive =
    technicalState?.modeTransition?.to === "code" ||
    technicalState?.modeTransition?.mode === "code";

  const capabilities: WorkspacePaneCapabilities = React.useMemo(() => {
    const workingFileCount = patchSession ? Object.keys(patchSession.workingFiles).length : 0;
    const hasFiles = workingFileCount > 0 || codeWorkspaceActive;
    const hasDiff = Boolean(patchSession);
    const hasPreview = Boolean(previewNode || orbit?.previewUrl || hasBuiltInProjectPreview);
    const commandCount = technicalState?.commands?.length ?? 0;
    const failedCommandCount =
      (technicalState?.commands ?? []).filter((c) => c.status === "failed").length;
    const hasTerminal = Boolean(
      (terminals && terminals.length > 0) ||
        mergedConsoleEntries.length > 0 ||
        commandCount > 0 ||
        (technicalState?.verifications.length ?? 0) > 0 ||
        orbit ||
        patchSession
    );
    const visiblePlans = (technicalState?.plans ?? []).filter(
      (p) => !isBoilerplateStreamPlan(p) || p.completedCount > 0 || Boolean(p.awaitingApproval),
    );
    const liveWorkspaceStepCount = (technicalState?.workspaceSteps ?? []).filter(
      (s) => s.operation !== "enter" || s.status === "running" || s.status === "error",
    ).length;
    const realActivityCount =
      liveWorkspaceStepCount +
      visiblePlans.reduce((sum, p) => sum + p.totalCount, 0);
    const hasActivity = Boolean(activityNode || technicalState?.hasTechnicalContent);
    const headRev = patchSession?.revisions[patchSession.revisions.length - 1];
    const previewErrorCount =
      (consoleEntries ?? []).filter((e) => e.level === "error").length +
      previewConsoleEntries.filter((e) => e.level === "error").length;
    return {
      hasFiles,
      codeWorkspaceActive,
      fileCount: workingFileCount > 0 ? workingFileCount : undefined,
      hasDiff,
      hasPreview,
      hasTerminal,
      hasActivity,
      changedFilesCount: patchSession?.dirty
        ? workingFileCount
        : headRev?.stats.filesChanged,
      terminalErrorCount: failedCommandCount + previewErrorCount,
      activityCount: realActivityCount > 0 ? realActivityCount : undefined,
    };
  }, [
    patchSession,
    codeWorkspaceActive,
    previewNode,
    orbit,
    hasBuiltInProjectPreview,
    terminals,
    consoleEntries,
    previewConsoleEntries,
    mergedConsoleEntries,
    activityNode,
    technicalState,
  ]);

  const tabs = React.useMemo(() => visibleWorkspaceTabs(capabilities), [capabilities]);
  const currentTab = resolveActiveWorkspaceTab(activeTab, tabs);
  const sheet = mode === "sheet";

  if (!open) return null;

  return (
    <aside
      ref={rootRef}
      aria-label={title}
      data-ws-right-pane=""
      data-mode={mode}
      data-resizing={pane.resizing ? "" : undefined}
      style={{ "--juno-canvas-width": `${pane.width ?? ssrWidth}px` } as React.CSSProperties}
      className={cn(
        "ws-pane @container/shell relative z-40 flex size-full flex-col overflow-hidden",
        !fullscreen &&
          "@[50rem]/split:w-[var(--juno-canvas-width)] @[50rem]/split:min-w-[420px] @[50rem]/split:shrink-0 @[50rem]/split:border-l @[50rem]/split:border-border/70",
        fullscreen && "fixed inset-0 z-modal",
        pane.resizing && "select-none transition-none"
      )}
    >
      {/* Drag resize handle (desktop split only) */}
      {!sheet && !fullscreen && (
        <button
          type="button"
          {...pane.separatorProps}
          aria-label="Resize workspace panel"
          title="Drag to resize. Arrow keys adjust, Home resets."
          className="group absolute inset-y-0 left-0 z-popper hidden w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-transparent before:transition-colors before:duration-fast before:ease-out-soft motion-reduce:before:transition-none @[50rem]/split:flex @[50rem]/split:hover:bg-primary/10 @[50rem]/split:hover:before:bg-primary/40"
        >
          <span className="flex h-12 w-1.5 items-center justify-center rounded-full border border-border/70 bg-popover text-muted-foreground opacity-0 shadow-soft transition-opacity duration-fast ease-out-soft group-hover:opacity-100 group-focus-visible:opacity-100">
            <GripVertical className="size-3.5" aria-hidden />
          </span>
        </button>
      )}

      {/* Monochrome hairline header */}
      <header className="ws-pane-header flex shrink-0 items-center gap-2 px-3 py-1.5">
        {sheet && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onClose}
            aria-label="Back to chat"
            className="-ml-1 shrink-0"
          >
            <ChevronLeft className="size-4" aria-hidden />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-ui font-medium leading-tight text-foreground">{title}</h2>
          {subtitle && (
            <p className="truncate font-mono text-caption text-muted-foreground">{subtitle}</p>
          )}
        </div>
        {headerActions}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={toggleFullscreenSmooth}
              aria-label={fullscreen ? "Exit fullscreen" : "Expand workspace"}
              className="hidden text-muted-foreground hover:text-foreground @[50rem]/split:inline-flex"
            >
              {fullscreen ? <Minimize2 className="size-4" aria-hidden /> : <Maximize2 className="size-4" aria-hidden />}
            </Button>
          </TooltipTrigger>
          <TooltipContent>{fullscreen ? "Exit fullscreen" : "Expand workspace"}</TooltipContent>
        </Tooltip>
        {!sheet && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={onClose}
                aria-label="Close workspace panel"
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="size-4" aria-hidden />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Close workspace panel</TooltipContent>
          </Tooltip>
        )}
      </header>

      {/* Contextual Radix Tabs */}
      <Tabs
        value={currentTab}
        onValueChange={(value) => onTabChange(value as WorkspacePaneTab)}
        className="flex min-h-0 flex-1 flex-col overflow-hidden"
      >
        <div className="ws-pane-tabs shrink-0">
          <TabsList className="ws-pane-tablist">
            {tabs.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="ws-pane-tab gap-1.5">
                <span>{tab.label}</span>
                {tab.count != null && tab.count > 0 && (
                  <span className="font-mono text-caption tabular-nums text-muted-foreground">
                    {tab.count}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        {capabilities.hasFiles && (
          <TabsContent value="files" className="m-0 min-h-0 flex-1 overflow-hidden">
            <PatchFilesPane
              session={patchSession}
              selectedPath={selectedFilePath}
              onSelectPath={onSelectFilePath}
              onEditFile={(path, content) => onEditFile?.(path, content)}
              onAddFile={onAddFile}
              onSaveVersion={() => onSavePatchVersion?.()}
              onDiscard={() => onDiscardPatchWorking?.()}
              onOpenDiff={capabilities.hasDiff ? () => onTabChange("diff") : undefined}
              onOpenPreview={capabilities.hasPreview ? () => onTabChange("preview") : undefined}
              saving={savingPatch}
              readOnly={!onEditFile}
              liveSteps={technicalState?.workspaceSteps}
              workspaceTitle={technicalState?.modeTransition?.title ?? title}
              workspaceStack={technicalState?.modeTransition?.stack}
            />
          </TabsContent>
        )}

        {capabilities.hasDiff && (
          <TabsContent value="diff" className="m-0 min-h-0 flex-1 overflow-hidden">
            {patchSession && (
              <PatchDiffPane
                session={patchSession}
                focusPath={selectedFilePath}
                onToggleHunk={onToggleHunk}
                onRollback={(v) => onRollbackPatch?.(v)}
                onSaveWorking={onSavePatchVersion}
                onDiscardWorking={onDiscardPatchWorking}
                onOpenFile={(path) => {
                  onSelectFilePath(path);
                  onTabChange("files");
                }}
                rollingBack={rollingBackPatch}
                saving={savingPatch}
              />
            )}
          </TabsContent>
        )}

        {capabilities.hasPreview && (
          <TabsContent value="preview" className="m-0 min-h-0 flex-1 overflow-hidden">
            {previewNode ??
              (orbit?.previewUrl ? (
                <iframe
                  title="Sandbox live preview"
                  src={orbit.previewUrl}
                  sandbox="allow-scripts allow-forms"
                  className="size-full border-0 bg-background"
                />
              ) : patchSession && hasBuiltInProjectPreview ? (
                <WorkspaceProjectPreview
                  session={patchSession}
                  onConsoleEntry={handlePreviewConsoleEntry}
                  onOpenEntryFile={(path) => {
                    onSelectFilePath(path);
                    onTabChange("files");
                  }}
                />
              ) : null)}
          </TabsContent>
        )}

        {capabilities.hasTerminal && (
          <TabsContent value="terminal" className="m-0 min-h-0 flex-1 overflow-hidden">
            <WorkspaceTerminalPane
              terminals={terminals}
              consoleEntries={mergedConsoleEntries}
              onClearConsole={handleClearMergedConsole}
              orbit={orbit}
            />
          </TabsContent>
        )}

        {capabilities.hasActivity && (
          <TabsContent value="activity" className="ws-pane-scroll m-0 min-h-0 flex-1 p-3">
            {technicalState?.hasTechnicalContent && (
              <StreamingTechnicalTray
                variant="pane"
                state={technicalState}
                onOpenFile={(path) => {
                  onSelectFilePath(path);
                  onTabChange("files");
                }}
                onOpenDiff={(path) => {
                  if (path) onSelectFilePath(path);
                  onTabChange("diff");
                }}
                onOpenPreview={() => onTabChange("preview")}
                onOpenTerminal={() => onTabChange("terminal")}
              />
            )}
            {activityNode}
          </TabsContent>
        )}
      </Tabs>
    </aside>
  );
}
