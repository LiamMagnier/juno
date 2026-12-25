"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  Copy,
  GitCompare,
  History,
  RotateCcw,
  Save,
  Undo2,
  WrapText,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { splitPath, splitRows, type DiffFile, type DiffLine } from "@/lib/code-v2/diff";
import {
  diffSessionRevisions,
  type PatchHunkDecision,
  type PatchRevisionOrigin,
  type PatchSession,
} from "@/lib/workspace/patch-session";

const ORIGIN_BADGE: Record<PatchRevisionOrigin, string> = {
  promoted: "Promoted",
  manual_edit: "Edited",
  ai_patch: "AI patch",
  hunk_revert: "Hunk revert",
  rollback: "Rollback",
};

function renderDiffText(line: DiffLine): React.ReactNode {
  const text = line.text;
  if (!text) return " ";
  const marks = line.marks;
  if (!marks || marks.length === 0) return text;
  const out: React.ReactNode[] = [];
  let cursor = 0;
  for (let i = 0; i < marks.length; i++) {
    const [start, end] = marks[i];
    if (start > cursor) out.push(text.slice(cursor, start));
    out.push(<mark key={i}>{text.slice(start, end)}</mark>);
    cursor = end;
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  return out;
}

function UnifiedLineRow({ line, dualGutter = true }: { line: DiffLine; dualGutter?: boolean }) {
  return (
    <div className="ws-diff-row" data-kind={line.kind}>
      {dualGutter ? (
        <>
          <span className="ws-diff-gutter">{line.kind === "add" ? "" : (line.oldNo ?? "")}</span>
          <span className="ws-diff-gutter">{line.kind === "del" ? "" : (line.newNo ?? "")}</span>
        </>
      ) : (
        <span className="ws-diff-gutter">{line.kind === "del" ? (line.oldNo ?? "") : (line.newNo ?? "")}</span>
      )}
      <span className="ws-diff-sign" aria-hidden>
        {line.kind === "add" ? "+" : line.kind === "del" ? "−" : ""}
      </span>
      <span className="ws-diff-code">{renderDiffText(line)}</span>
    </div>
  );
}

export interface PatchDiffPaneProps {
  session: PatchSession;
  focusPath?: string | null;
  onToggleHunk?: (path: string, hunkId: string, baseVersion: number, decision?: PatchHunkDecision) => void;
  onRollback: (targetVersion: number) => void | Promise<void>;
  onSaveWorking?: () => void | Promise<void>;
  onDiscardWorking?: () => void;
  onOpenFile?: (path: string) => void;
  rollingBack?: boolean;
  saving?: boolean;
}

/**
 * Unified Diff & Reversible History Pane:
 * - Compare any `(baseVersion -> targetVersion)` or `(head -> working edits)`
 * - Unified & Side-by-Side Split diff modes with word-level marks
 * - Per-hunk selective Revert / Undo
 * - Version History rail with one-click append-only Rollback (`vN -> v(head+1)`)
 */
export function PatchDiffPane({
  session,
  focusPath,
  onToggleHunk,
  onRollback,
  onSaveWorking,
  onDiscardWorking,
  onOpenFile,
  rollingBack = false,
  saving = false,
}: PatchDiffPaneProps) {
  const [splitMode, setSplitMode] = React.useState(false);
  const [wrapLines, setWrapLines] = React.useState(false);
  const [historyExpanded, setHistoryExpanded] = React.useState(session.revisions.length > 1);
  const [collapsedFiles, setCollapsedFiles] = React.useState<Record<string, boolean>>({});
  const [selectedTarget, setSelectedTarget] = React.useState<number | "working">(
    session.dirty ? "working" : session.currentVersion
  );
  const [selectedBase, setSelectedBase] = React.useState<number>(() =>
    session.dirty ? session.currentVersion : Math.max(0, session.currentVersion - 1)
  );

  // Follow live edits or newly saved revisions automatically.
  React.useEffect(() => {
    if (session.dirty) {
      setSelectedTarget("working");
      setSelectedBase(session.currentVersion);
    } else {
      setSelectedTarget(session.currentVersion);
      setSelectedBase(Math.max(0, session.currentVersion - 1));
    }
  }, [session.id, session.currentVersion, session.dirty]);

  const diffResult = React.useMemo(
    () => diffSessionRevisions(session, selectedBase, selectedTarget),
    [session, selectedBase, selectedTarget]
  );

  const rootRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!focusPath) return;
    setCollapsedFiles((prev) => ({ ...prev, [focusPath]: false }));
    requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector<HTMLElement>(`[data-ws-diff-file="${CSS.escape(focusPath)}"]`)
        ?.scrollIntoView({ block: "start" });
    });
  }, [focusPath]);

  const canRollbackTarget =
    typeof selectedTarget === "number" &&
    selectedTarget > 0 &&
    (selectedTarget !== session.currentVersion || session.dirty);

  const canRevertHunk =
    Boolean(onToggleHunk) &&
    ((selectedTarget === "working" && selectedBase === session.currentVersion) ||
      (selectedTarget === session.currentVersion && selectedBase > 0));

  const copyUnifiedPatch = async () => {
    if (!diffResult.unifiedDiff) return;
    try {
      await navigator.clipboard.writeText(diffResult.unifiedDiff);
      toast.success("Unified patch copied.");
    } catch {
      toast.error("Couldn’t copy patch.");
    }
  };

  const labelForTarget = selectedTarget === "working" ? "Working edits" : `v${selectedTarget}`;
  const labelForBase = selectedBase === 0 ? "Empty" : `v${selectedBase}`;

  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col" data-ws-diff-pane="">
      {/* Diff toolbar */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-card px-3">
        <GitCompare className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 truncate font-mono text-caption text-foreground">
          {labelForBase} → {labelForTarget}
        </span>
        <span className="shrink-0 font-mono text-caption tabular-nums">
          <span className="text-success">+{diffResult.stats.added}</span>{" "}
          <span className="text-destructive">−{diffResult.stats.removed}</span>
        </span>
        <span className="flex-1" />

        <Button
          type="button"
          variant={historyExpanded ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setHistoryExpanded((v) => !v)}
          aria-pressed={historyExpanded}
          className="h-7 gap-1 px-2 text-caption"
        >
          <History className="size-3.5" aria-hidden />
          <span className="tabular-nums">v{session.currentVersion}</span>
        </Button>

        <Button
          type="button"
          variant={splitMode ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setSplitMode((v) => !v)}
          aria-pressed={splitMode}
          aria-label={splitMode ? "Switch to unified diff" : "Switch to side-by-side split diff"}
          title={splitMode ? "Unified diff" : "Split diff"}
          className="h-7 px-2 text-caption"
        >
          <Columns2 className="size-3.5" aria-hidden />
        </Button>

        <Button
          type="button"
          variant={wrapLines ? "secondary" : "ghost"}
          size="sm"
          onClick={() => setWrapLines((v) => !v)}
          aria-pressed={wrapLines}
          aria-label="Wrap diff lines"
          title="Wrap diff lines"
          className="h-7 px-2 text-caption"
        >
          <WrapText className="size-3.5" aria-hidden />
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => void copyUnifiedPatch()}
          disabled={!diffResult.unifiedDiff}
          aria-label="Copy unified patch"
          title="Copy unified patch"
          className="h-7 px-2 text-caption"
        >
          <Copy className="size-3.5" aria-hidden />
        </Button>
      </div>

      {/* Collapsible Version History & One-Click Rollback bar */}
      {historyExpanded && (
        <div
          className="shrink-0 border-b border-border/60 bg-muted/30 px-3 py-2"
          role="region"
          aria-label="Patch session version history"
          data-ws-version-history=""
        >
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="font-mono text-label text-muted-foreground">
              Revision history ({session.revisions.length})
            </span>
            {canRollbackTarget && typeof selectedTarget === "number" && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                loading={rollingBack}
                onClick={() => void onRollback(selectedTarget)}
                className="h-6 gap-1.5 px-2 text-caption"
              >
                <RotateCcw className="size-3" aria-hidden />
                Rollback to v{selectedTarget}
              </Button>
            )}
          </div>
          <ol className="flex max-h-36 flex-col gap-1 overflow-y-auto pr-1">
            {session.dirty && (
              <li className="flex items-center gap-2 rounded-control border border-primary/30 bg-primary/5 px-2 py-1 text-caption">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedTarget("working");
                    setSelectedBase(session.currentVersion);
                  }}
                  className="flex min-w-0 flex-1 items-center gap-2 text-left"
                >
                  <span className="font-mono font-medium text-primary">Working</span>
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">Unsaved edits</span>
                </button>
                {onDiscardWorking && (
                  <Button type="button" variant="ghost" size="sm" onClick={onDiscardWorking} className="h-6 px-1.5 text-caption">
                    <Undo2 className="size-3" aria-hidden />
                  </Button>
                )}
                {onSaveWorking && (
                  <Button type="button" size="sm" loading={saving} onClick={() => void onSaveWorking()} className="h-6 gap-1 px-2 text-caption">
                    <Save className="size-3" aria-hidden />
                    Save
                  </Button>
                )}
              </li>
            )}
            {[...session.revisions].reverse().map((rev) => {
              const isSelected = selectedTarget === rev.version;
              const isHead = rev.version === session.currentVersion;
              return (
                <li
                  key={rev.id}
                  className={cn(
                    "flex items-center gap-2 rounded-control px-2 py-1 text-caption transition-colors duration-fast",
                    isSelected ? "bg-selected text-foreground" : "hover:bg-accent/60 text-muted-foreground"
                  )}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTarget(rev.version);
                      setSelectedBase(rev.parentVersion ?? 0);
                    }}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <span className="shrink-0 font-mono font-medium tabular-nums text-foreground">
                      v{rev.version}
                    </span>
                    <span className="shrink-0 rounded-control bg-muted px-1.5 py-px font-mono text-caption text-muted-foreground">
                      {ORIGIN_BADGE[rev.origin]}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{rev.summary}</span>
                    <span className="shrink-0 font-mono text-caption tabular-nums">
                      <span className="text-success">+{rev.stats.added}</span>{" "}
                      <span className="text-destructive">−{rev.stats.removed}</span>
                    </span>
                  </button>
                  {!isHead && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={rollingBack}
                      onClick={() => void onRollback(rev.version)}
                      aria-label={`One-click rollback to version ${rev.version}`}
                      title={`Rollback to v${rev.version}`}
                      className="h-6 shrink-0 gap-1 px-1.5 text-caption text-muted-foreground hover:text-foreground"
                    >
                      <RotateCcw className="size-3" aria-hidden />
                      <span className="hidden @[26rem]/shell:inline">Rollback</span>
                    </Button>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}

      {/* Diff body */}
      <div className="ws-pane-scroll flex-1">
        {diffResult.files.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-12 text-center">
            <GitCompare className="size-5 text-muted-foreground" aria-hidden />
            <p className="mt-2.5 text-ui font-medium text-foreground">No differences</p>
            <p className="mt-1 text-caption text-muted-foreground">
              {labelForBase} and {labelForTarget} have identical file contents.
            </p>
          </div>
        ) : (
          diffResult.files.map((file: DiffFile) => {
            const { name, dir } = splitPath(file.path);
            const isCollapsed = Boolean(collapsedFiles[file.path]);
            return (
              <section key={file.path} className="ws-diff-file" data-ws-diff-file={file.path}>
                <div className="flex h-9 items-center gap-1.5 bg-card/80 px-3">
                  <button
                    type="button"
                    onClick={() => setCollapsedFiles((prev) => ({ ...prev, [file.path]: !isCollapsed }))}
                    aria-expanded={!isCollapsed}
                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-caption"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    ) : (
                      <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    )}
                    <span className="truncate font-mono font-medium text-foreground">{name}</span>
                    {dir && <span className="truncate font-mono text-muted-foreground">{dir.replace(/\/$/, "")}</span>}
                    {file.change !== "modify" && (
                      <span className="shrink-0 rounded-control bg-muted px-1.5 py-px font-mono text-caption text-muted-foreground">
                        {file.change}
                      </span>
                    )}
                  </button>
                  <span className="shrink-0 font-mono text-label tabular-nums">
                    <span className="text-success">+{file.additions}</span>{" "}
                    <span className="text-destructive">−{file.deletions}</span>
                  </span>
                  {onOpenFile && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => onOpenFile(file.path)}
                      className="h-6 px-2 text-caption text-muted-foreground hover:text-foreground"
                    >
                      Edit
                    </Button>
                  )}
                </div>

                {!isCollapsed &&
                  file.hunks.map((hunk) => {
                    const decision = session.hunkDecisions[hunk.id];
                    return (
                      <div
                        key={hunk.id}
                        className={cn("ws-diff-hunk border-t border-border/40", wrapLines && "ws-diff-wrap")}
                        data-hunk={hunk.id}
                        data-decision={decision ?? "kept"}
                      >
                        <div className="flex items-center justify-between gap-2 bg-muted/40 px-3 py-1 text-caption text-muted-foreground">
                          <span className="truncate font-mono">{hunk.header}</span>
                          {canRevertHunk && onToggleHunk && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                onToggleHunk(
                                  file.path,
                                  hunk.id,
                                  selectedBase,
                                  decision === "reverted" ? "kept" : "reverted"
                                )
                              }
                              className="h-5 px-2 text-caption"
                            >
                              {decision === "reverted" ? "Undo revert" : "Revert hunk"}
                            </Button>
                          )}
                        </div>

                        {splitMode ? (
                          <div className="ws-diff-split">
                            <div>
                              {splitRows(hunk).map((row, idx) =>
                                row.left ? (
                                  <UnifiedLineRow key={idx} line={row.left} dualGutter={false} />
                                ) : (
                                  <div key={idx} className="ws-diff-row">
                                    <span className="ws-diff-code">&nbsp;</span>
                                  </div>
                                )
                              )}
                            </div>
                            <div className="ws-diff-split-right">
                              {splitRows(hunk).map((row, idx) =>
                                row.right ? (
                                  <UnifiedLineRow key={idx} line={row.right} dualGutter={false} />
                                ) : (
                                  <div key={idx} className="ws-diff-row">
                                    <span className="ws-diff-code">&nbsp;</span>
                                  </div>
                                )
                              )}
                            </div>
                          </div>
                        ) : (
                          hunk.lines.map((line, idx) => <UnifiedLineRow key={idx} line={line} dualGutter />)
                        )}
                      </div>
                    );
                  })}
              </section>
            );
          })
        )}
      </div>
    </div>
  );
}
