"use client";

import * as React from "react";
import nextDynamic from "next/dynamic";
import {
  Eye,
  FileCode2,
  FilePlus,
  Folder,
  FolderOpen,
  GitCompare,
  Loader2,
  Save,
  Search,
  Undo2,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { PatchSession } from "@/lib/workspace/patch-session";
import { sanitizeWorkspacePath } from "@/lib/workspace/patch-apply";
import type { WorkspaceStepStreamView } from "@/lib/workspace/stream-events";
import { WorkspaceStepFeed } from "./plan-stream-card";

const CodeSurface = nextDynamic(
  () => import("@/components/canvas/code-surface").then((m) => m.CodeSurface),
  {
    ssr: false,
    loading: () => (
      <div className="ws-lazy-skeleton flex h-full flex-col gap-2.5 bg-muted p-4" aria-hidden>
        <div className="skeleton h-3.5 w-2/3 rounded-control" />
        <div className="skeleton h-3.5 w-4/5 rounded-control" />
        <div className="skeleton h-3.5 w-1/2 rounded-control" />
      </div>
    ),
  }
);

interface FileTreeNode {
  name: string;
  path: string;
  isFile: boolean;
  children: Map<string, FileTreeNode>;
}

function buildFileTree(paths: readonly string[]): FileTreeNode {
  const root: FileTreeNode = { name: "", path: "", isFile: false, children: new Map() };
  for (const fullPath of paths) {
    const parts = fullPath.split("/");
    let cur = root;
    parts.forEach((part, idx) => {
      const path = parts.slice(0, idx + 1).join("/");
      const isFile = idx === parts.length - 1;
      if (!cur.children.has(part)) {
        cur.children.set(part, { name: part, path, isFile, children: new Map() });
      }
      cur = cur.children.get(part)!;
    });
  }
  return root;
}

export interface PatchFilesPaneProps {
  session: PatchSession | null;
  selectedPath: string | null;
  onSelectPath: (path: string) => void;
  onEditFile: (path: string, content: string) => void;
  onAddFile?: (path: string) => void;
  onSaveVersion: () => void | Promise<void>;
  onDiscard: () => void;
  onOpenDiff?: () => void;
  onOpenPreview?: () => void;
  saving?: boolean;
  readOnly?: boolean;
  /** Real live workspace operations shown while files are being created. */
  liveSteps?: readonly WorkspaceStepStreamView[];
  workspaceTitle?: string | null;
  workspaceStack?: string | null;
}

/**
 * Unified Files & Editor tab for promoted Chat patch sessions and multi-file
 * workspaces: shows a calm live building state before the first file arrives,
 * then transitions seamlessly into the interactive File Tree + `CodeSurface`
 * editor with non-destructive Save Version / Discard controls.
 */
export function PatchFilesPane({
  session,
  selectedPath,
  onSelectPath,
  onEditFile,
  onAddFile,
  onSaveVersion,
  onDiscard,
  onOpenDiff,
  onOpenPreview,
  saving = false,
  readOnly = false,
  liveSteps = [],
  workspaceTitle,
  workspaceStack,
}: PatchFilesPaneProps) {
  const paths = React.useMemo(
    () => (session ? Object.keys(session.workingFiles).sort() : []),
    [session]
  );
  const activePath =
    session && selectedPath && session.workingFiles[selectedPath]
      ? selectedPath
      : paths[0] ?? null;
  const activeFile = session && activePath ? session.workingFiles[activePath] : null;
  const headFiles = React.useMemo(
    () => (session ? session.revisions.find((r) => r.version === session.currentVersion)?.files ?? {} : {}),
    [session]
  );

  const [query, setQuery] = React.useState("");
  const [expandedDirs, setExpandedDirs] = React.useState<Record<string, boolean>>({});
  const [addingFile, setAddingFile] = React.useState(false);
  const [newPathInput, setNewPathInput] = React.useState("");
  const [newPathError, setNewPathError] = React.useState<string | null>(null);

  const showTree = paths.length > 1 || addingFile;
  const tree = React.useMemo(() => buildFileTree(paths), [paths]);
  const filtered = query.trim()
    ? paths.filter((p) => p.toLowerCase().includes(query.trim().toLowerCase()))
    : null;

  // Calm live building state when Code Workspace is open before the first file finishes writing.
  if (!session || paths.length === 0) {
    const visibleSteps = liveSteps.filter(
      (s) => s.operation !== "enter" || s.status === "running" || s.status === "error"
    );
    return (
      <div className="flex h-full min-h-0 flex-col" data-ws-files-building="">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-card px-3">
          <Loader2 className="size-3.5 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-caption font-medium text-foreground">
            {workspaceTitle ? `${workspaceTitle} · Preparing files` : "Preparing workspace"}
          </span>
          {workspaceStack && (
            <span className="shrink-0 font-mono text-label text-muted-foreground">{workspaceStack}</span>
          )}
        </div>
        <div className="ws-pane-scroll flex flex-1 flex-col justify-center p-6">
          <div className="ws-files-building mx-auto w-full max-w-md space-y-3 rounded-panel border border-hairline bg-surface-2 p-4">
            <div className="flex items-start gap-2.5">
              <Loader2
                className="mt-0.5 size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none"
                aria-hidden
              />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-ui font-medium text-foreground">
                  Workspace ready — creating project files…
                </p>
                <p className="text-caption text-muted-foreground">
                  Files stream into the editor automatically as they are written, lighting up Diff and Live Preview.
                </p>
              </div>
            </div>
            {visibleSteps.length > 0 && (
              <div className="rounded-control border border-border/50 bg-background/60">
                <WorkspaceStepFeed steps={visibleSteps} onOpenFile={onSelectPath} compact />
              </div>
            )}
          </div>
        </div>
      </div>
    );
  }

  const handleCreateFile = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = sanitizeWorkspacePath(newPathInput);
    if (!clean) {
      setNewPathError("Use a relative path without '..' or leading slash.");
      return;
    }
    if (session.workingFiles[clean]) {
      setNewPathError("A file at that path already exists.");
      return;
    }
    onAddFile?.(clean);
    onSelectPath(clean);
    setNewPathInput("");
    setNewPathError(null);
    setAddingFile(false);
  };

  const renderTree = (node: FileTreeNode, depth: number): React.ReactNode =>
    [...node.children.values()]
      .sort((a, b) => Number(a.isFile) - Number(b.isFile) || a.name.localeCompare(b.name))
      .map((child) => {
        const isOpen = expandedDirs[child.path] ?? depth < 2;
        const isModified =
          child.isFile &&
          session.workingFiles[child.path]?.checksum !== headFiles[child.path]?.checksum;
        return (
          <React.Fragment key={child.path}>
            <button
              type="button"
              onClick={() =>
                child.isFile
                  ? onSelectPath(child.path)
                  : setExpandedDirs((prev) => ({ ...prev, [child.path]: !isOpen }))
              }
              aria-current={child.isFile && activePath === child.path ? "true" : undefined}
              aria-expanded={child.isFile ? undefined : isOpen}
              style={{ paddingLeft: 8 + depth * 12 }}
              className={cn(
                "flex h-7 w-full items-center gap-1.5 rounded-control pr-2 text-left text-caption transition-colors duration-fast",
                child.isFile && activePath === child.path
                  ? "bg-selected font-medium text-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
              title={child.path}
            >
              {child.isFile ? (
                <FileCode2 className="size-3.5 shrink-0" aria-hidden />
              ) : isOpen ? (
                <FolderOpen className="size-3.5 shrink-0" aria-hidden />
              ) : (
                <Folder className="size-3.5 shrink-0" aria-hidden />
              )}
              <span className="min-w-0 flex-1 truncate font-mono text-label">{child.name}</span>
              {isModified && (
                <span
                  aria-label="Modified"
                  className="size-1.5 shrink-0 rounded-full bg-primary"
                />
              )}
            </button>
            {!child.isFile && isOpen && renderTree(child, depth + 1)}
          </React.Fragment>
        );
      });

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Sub-toolbar: active file path + add file + jump to diff/preview */}
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-card px-3">
        <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-mono text-caption text-foreground" title={activePath ?? ""}>
          {activePath ?? "No files"}
        </span>
        <span className="shrink-0 font-mono text-label tabular-nums text-muted-foreground">
          v{session.currentVersion}
        </span>
        {!readOnly && onAddFile && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setAddingFile((v) => !v)}
            className="h-7 gap-1 px-2 text-caption text-muted-foreground hover:text-foreground"
            aria-label="Add file to patch session"
          >
            <FilePlus className="size-3.5" aria-hidden />
            <span className="hidden @[28rem]/shell:inline">Add file</span>
          </Button>
        )}
        {onOpenPreview && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenPreview}
            className="h-7 gap-1 px-2 text-caption text-muted-foreground hover:text-foreground"
          >
            <Eye className="size-3.5" aria-hidden />
            <span>Preview</span>
          </Button>
        )}
        {onOpenDiff && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onOpenDiff}
            className="h-7 gap-1 px-2 text-caption text-muted-foreground hover:text-foreground"
          >
            <GitCompare className="size-3.5" aria-hidden />
            <span>Diff</span>
          </Button>
        )}
      </div>

      {addingFile && (
        <form
          onSubmit={handleCreateFile}
          className="flex flex-wrap items-center gap-2 border-b border-border/60 bg-muted/40 px-3 py-2"
        >
          <input
            type="text"
            value={newPathInput}
            onChange={(e) => {
              setNewPathInput(e.target.value);
              setNewPathError(null);
            }}
            placeholder="src/utils/helper.ts"
            aria-label="New file relative path"
            autoFocus
            className="h-7 min-w-0 flex-1 rounded-control border border-border bg-background px-2 font-mono text-caption text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <Button type="submit" size="sm" className="h-7 px-2.5 text-caption">
            Create
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setAddingFile(false);
              setNewPathError(null);
            }}
            className="h-7 px-2 text-caption"
          >
            Cancel
          </Button>
          {newPathError && (
            <p role="alert" className="basis-full text-caption text-destructive">
              {newPathError}
            </p>
          )}
        </form>
      )}

      {/* Split tree + editor body */}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {showTree && (
          <div className="flex w-44 shrink-0 flex-col border-r border-border/60 bg-card/60">
            <label className="flex h-8 shrink-0 items-center gap-1.5 border-b border-border/50 px-2.5">
              <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter files"
                aria-label="Filter patch session files"
                className="min-w-0 flex-1 bg-transparent text-caption text-foreground placeholder:text-muted-foreground focus:outline-none"
              />
            </label>
            <div className="ws-pane-scroll flex-1 p-1.5">
              {filtered
                ? filtered.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => onSelectPath(p)}
                      aria-current={activePath === p ? "true" : undefined}
                      className={cn(
                        "flex h-7 w-full items-center gap-1.5 rounded-control px-2 text-left font-mono text-label",
                        activePath === p
                          ? "bg-selected font-medium text-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-foreground"
                      )}
                      title={p}
                    >
                      <FileCode2 className="size-3.5 shrink-0" aria-hidden />
                      <span className="truncate">{p}</span>
                    </button>
                  ))
                : renderTree(tree, 0)}
            </div>
          </div>
        )}

        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          {activeFile ? (
            <CodeSurface
              key={activeFile.path}
              value={activeFile.content}
              language={activeFile.language}
              readOnly={readOnly}
              onChange={readOnly ? undefined : (next) => onEditFile(activeFile.path, next)}
              onSave={readOnly || !session.dirty ? undefined : () => void onSaveVersion()}
              wrap={activeFile.language === "markdown" || activeFile.language === "md"}
              ariaLabel={`Edit ${activeFile.path}`}
            />
          ) : (
            <div className="flex h-full items-center justify-center p-6 text-caption text-muted-foreground">
              No file selected.
            </div>
          )}
        </div>
      </div>

      {/* Dirty / Save bar */}
      {session.dirty && !readOnly && (
        <div className="flex shrink-0 items-center gap-2 border-t border-border/60 bg-card px-3 py-2">
          <span className="min-w-0 flex-1 truncate font-mono text-caption tabular-nums text-muted-foreground">
            Unsaved changes · saves as v{session.currentVersion + 1}
          </span>
          <Button type="button" variant="ghost" size="sm" onClick={onDiscard} disabled={saving} className="h-7 gap-1 px-2.5 text-caption">
            <Undo2 className="size-3.5" aria-hidden />
            Discard
          </Button>
          <Button type="button" size="sm" onClick={() => void onSaveVersion()} loading={saving} className="h-7 gap-1 px-2.5 text-caption">
            <Save className="size-3.5" aria-hidden />
            Save v{session.currentVersion + 1}
          </Button>
        </div>
      )}
    </div>
  );
}
