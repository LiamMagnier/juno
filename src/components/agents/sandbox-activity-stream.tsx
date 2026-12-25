"use client";

import * as React from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Activity, CheckCircle2, Download, FileCode, RefreshCw, Sparkles, XCircle } from "@/components/ui/icons";
import type { SandboxPaneStreamEvent } from "@/lib/sandbox/runtime/stream-types";
import type { SandboxFileDelta } from "@/lib/sandbox/runtime/types";
import { computerFileDownloadUrl, fetchSandboxStream, promoteComputerFile } from "./agents-transport";
import { cn } from "@/lib/utils";

/**
 * Live stream of Orbit sandbox steps and modified files with one-click
 * download and artifact promotion. Fixed-height internal scroll (zero CLS),
 * directly embeddable in both Orbit overlay and Workspace right pane.
 */
export function SandboxActivityStream({
  agentId,
  agentName,
  runId,
  className,
}: {
  agentId: string;
  agentName: string;
  runId: string | null;
  className?: string;
}) {
  const [steps, setSteps] = React.useState<Array<Extract<SandboxPaneStreamEvent, { type: "step" }>>>([]);
  const [files, setFiles] = React.useState<SandboxFileDelta[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [promoting, setPromoting] = React.useState<string | null>(null);
  const cursorRef = React.useRef(0);

  const poll = React.useCallback(async () => {
    const res = await fetchSandboxStream(agentId, { runId, afterSeq: cursorRef.current });
    setLoading(false);
    if (res.kind !== "ok") return;
    cursorRef.current = Math.max(cursorRef.current, res.value.nextSeq);
    const freshSteps = res.value.events.filter(
      (ev): ev is Extract<SandboxPaneStreamEvent, { type: "step" }> => ev.type === "step",
    );
    if (freshSteps.length > 0) {
      setSteps((prev) => {
        const seen = new Set(prev.map((s) => s.stepId));
        const merged = [...prev, ...freshSteps.filter((s) => !seen.has(s.stepId))];
        return merged.slice(-200);
      });
    }
    setFiles(res.value.modifiedFiles);
  }, [agentId, runId]);

  React.useEffect(() => {
    cursorRef.current = 0;
    setSteps([]);
    setFiles([]);
    setLoading(true);
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loop = async () => {
      if (cancelled) return;
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        await poll();
      }
      if (!cancelled) timer = setTimeout(() => void loop(), 2_500);
    };
    void loop();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [poll]);

  const promote = async (filePath: string) => {
    setPromoting(filePath);
    const res = await promoteComputerFile(agentId, filePath);
    setPromoting(null);
    if (res.kind === "ok") {
      const note =
        res.value.dlpRedactions > 0
          ? `Promoted "${res.value.title}" (${res.value.dlpRedactions} secret pattern redacted).`
          : `Promoted "${res.value.title}" to Artifacts.`;
      toast.success(note);
    } else if (res.kind === "failed") {
      toast.error(res.message);
    }
  };

  return (
    <section
      aria-label={`${agentName}’s live activity and modified files`}
      className={cn("flex min-h-0 flex-col overflow-hidden rounded-panel bg-card ring-1 ring-border/60", className)}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <p className="flex items-center gap-1.5 text-caption font-medium text-foreground">
          <Activity className="size-3.5 text-muted-foreground" aria-hidden="true" />
          Steps &amp; Modified Files
        </p>
        <Button type="button" size="icon-sm" variant="ghost" aria-label="Refresh sandbox stream" onClick={() => void poll()}>
          <RefreshCw className="size-3.5 text-muted-foreground" aria-hidden="true" />
        </Button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3">
        <div>
          <p className="mb-1.5 text-micro font-medium uppercase tracking-wider text-muted-foreground">
            Modified Files ({files.length})
          </p>
          {files.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {loading ? "Inspecting workspace…" : "No modified files detected in /home/agent/work yet."}
            </p>
          ) : (
            <ul className="space-y-1.5">
              {files.map((file) => (
                <li
                  key={file.path}
                  className="flex items-center gap-2 rounded-control border border-border/50 bg-background/60 px-2.5 py-1.5"
                >
                  <FileCode className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-mono text-caption text-foreground" translate="no">
                      {file.path.replace(/^\/home\/agent\/work\//, "")}
                    </p>
                    <p className="font-mono text-micro text-muted-foreground">
                      {file.change} · {Math.max(1, Math.round(file.sizeBytes / 1024))} KB
                    </p>
                  </div>
                  <a
                    href={computerFileDownloadUrl(agentId, file.path)}
                    download
                    className="inline-flex size-7 items-center justify-center rounded-control text-muted-foreground hover:bg-accent hover:text-foreground"
                    aria-label={`Download ${file.path}`}
                  >
                    <Download className="size-3.5" aria-hidden="true" />
                  </a>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 px-2 text-micro"
                    loading={promoting === file.path}
                    onClick={() => void promote(file.path)}
                  >
                    <Sparkles className="size-3" aria-hidden="true" />
                    Promote
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <p className="mb-1.5 text-micro font-medium uppercase tracking-wider text-muted-foreground">
            Live Steps ({steps.length})
          </p>
          {steps.length === 0 ? (
            <p className="text-caption text-muted-foreground">
              {loading ? "Loading steps…" : "Steps will stream here as the agent works."}
            </p>
          ) : (
            <ol className="space-y-1.5">
              {steps.map((step) => (
                <li key={step.stepId} className="flex items-start gap-2 text-caption">
                  {step.status === "failed" ? (
                    <XCircle className="mt-0.5 size-3.5 shrink-0 text-destructive-ink" aria-hidden="true" />
                  ) : (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  )}
                  <span className="min-w-0 flex-1 text-foreground">{step.summary}</span>
                  <span className="shrink-0 font-mono text-micro tabular-nums text-muted-foreground">
                    {step.ts.slice(11, 19)}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}
