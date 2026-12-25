"use client";

import * as React from "react";
import { Code2, RefreshCw } from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { SandboxDocumentFrame } from "@/components/canvas/sandbox-document-frame";
import type { ConsoleEntry } from "@/components/canvas/sandbox-frame";
import type { PatchSession } from "@/lib/workspace/patch-session";
import { assembleWorkspacePreviewDocument } from "@/lib/workspace/project-preview";

export interface WorkspaceProjectPreviewProps {
  session: PatchSession;
  onConsoleEntry?: (entry: ConsoleEntry) => void;
  onOpenEntryFile?: (path: string) => void;
}

/**
 * Live Multi-File Code Project Preview for `WorkspaceRightPane`.
 *
 * Assembles the PatchSession's multi-file HTML/CSS/JS or React/TSX workspace
 * and renders it inside `SandboxDocumentFrame` (opaque origin, ZERO `srcDoc`,
 * ZERO `allow-same-origin`), forwarding console output to the Terminal tab.
 */
export function WorkspaceProjectPreview({
  session,
  onConsoleEntry,
  onOpenEntryFile,
}: WorkspaceProjectPreviewProps) {
  const iframeRef = React.useRef<HTMLIFrameElement | null>(null);
  const [reloadNonce, setReloadNonce] = React.useState(0);

  const previewDoc = React.useMemo(
    () => assembleWorkspacePreviewDocument(session.workingFiles, "private"),
    [session.workingFiles],
  );

  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = iframeRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      const data = event.data as { type?: unknown; level?: unknown; text?: unknown; url?: unknown } | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "juno:console" && typeof data.text === "string") {
        const level =
          data.level === "error" || data.level === "warn" || data.level === "info"
            ? data.level
            : "log";
        onConsoleEntry?.({
          level,
          text: data.text,
        });
      } else if (data.type === "juno:open" && typeof data.url === "string") {
        try {
          const parsed = new URL(data.url);
          if (parsed.protocol === "http:" || parsed.protocol === "https:") {
            window.open(parsed.href, "_blank", "noopener,noreferrer");
          }
        } catch {
          /* ignore malformed external URL */
        }
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [onConsoleEntry]);

  if (!previewDoc) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-caption text-muted-foreground">
        No web entry file (index.html or React component) found in this workspace yet.
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-background" data-ws-project-preview="">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border/60 bg-card px-3">
        <span className="truncate font-mono text-caption text-foreground" title={previewDoc.entryPath}>
          {previewDoc.entryPath}
        </span>
        <span className="shrink-0 rounded-control bg-muted px-1.5 py-px font-mono text-label text-muted-foreground">
          {previewDoc.mode === "react" ? "React" : previewDoc.mode.toUpperCase()} · {previewDoc.fileCount}{" "}
          {previewDoc.fileCount === 1 ? "file" : "files"}
        </span>
        <span className="flex-1" />
        {onOpenEntryFile && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenEntryFile(previewDoc.entryPath)}
            className="h-7 gap-1 px-2 text-caption text-muted-foreground hover:text-foreground"
          >
            <Code2 className="size-3.5" aria-hidden />
            <span>Source</span>
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setReloadNonce((n) => n + 1)}
          aria-label="Reload project preview"
          title="Reload project preview"
          className="h-7 gap-1 px-2 text-caption text-muted-foreground hover:text-foreground"
        >
          <RefreshCw className="size-3.5" aria-hidden />
          <span>Reload</span>
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden bg-background">
        <SandboxDocumentFrame
          key={reloadNonce}
          ref={iframeRef}
          html={previewDoc.html}
          title={`${session.title} — Live project preview`}
          profile="private"
          className="size-full border-0 bg-background"
        />
      </div>
    </div>
  );
}
