"use client";

import * as React from "react";
import nextDynamic from "next/dynamic";
import {
  Camera,
  Eraser,
  Pause,
  Play,
  Plus,
  ShieldAlert,
  Terminal,
  Trash2,
  X,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ConsoleEntry } from "@/components/canvas/sandbox-frame";
import type { TerminalSession } from "@/components/code/v2/types";
import type { OrbitLogChunk, OrbitPaneAdapter } from "@/lib/workspace/stream-events";

const XtermView = nextDynamic(
  () => import("@/components/code/v2/xterm-view").then((m) => m.XtermView),
  {
    ssr: false,
    loading: () => (
      <div className="ws-lazy-skeleton flex h-full items-center justify-center bg-muted/50 font-mono text-caption text-muted-foreground">
        Loading terminal…
      </div>
    ),
  }
);

export interface WorkspaceTerminalPaneProps {
  /** Interactive or read-only PTY terminal sessions (Code v2 / Mac host). */
  terminals?: readonly TerminalSession[];
  activeTerminalId?: string | null;
  onSelectTerminal?: (id: string) => void;
  onTerminalInput?: (terminalId: string, data: string) => void;
  onTerminalResize?: (terminalId: string, cols: number, rows: number) => void;
  onOpenTerminal?: () => void;
  onCloseTerminal?: (terminalId: string) => void;
  /** Sandbox / browser console entries (Canvas / inline code execution). */
  consoleEntries?: readonly ConsoleEntry[];
  onClearConsole?: () => void;
  /** Phase 5 (`orbit-lead`) live isolated sandbox adapter. */
  orbit?: OrbitPaneAdapter | null;
  offlineMessage?: string | null;
}

const MAX_ORBIT_LOG_LINES = 600;

/**
 * Unified Terminal & Logs pane serving Chat sandbox output, Code v2 PTY shells,
 * and Phase 5 Orbit isolated sandbox live streams inside fixed-height zero-CLS
 * scroll containers.
 */
export function WorkspaceTerminalPane({
  terminals = [],
  activeTerminalId,
  onSelectTerminal,
  onTerminalInput,
  onTerminalResize,
  onOpenTerminal,
  onCloseTerminal,
  consoleEntries = [],
  onClearConsole,
  orbit = null,
  offlineMessage = null,
}: WorkspaceTerminalPaneProps) {
  const [selectedId, setSelectedId] = React.useState<string | null>(activeTerminalId ?? null);
  const [orbitLogs, setOrbitLogs] = React.useState<OrbitLogChunk[]>(() =>
    orbit?.initialLogs ? [...orbit.initialLogs] : []
  );
  const [controlBusy, setControlBusy] = React.useState<string | null>(null);
  const logEndRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (activeTerminalId) setSelectedId(activeTerminalId);
  }, [activeTerminalId]);

  React.useEffect(() => {
    if (!orbit) {
      setOrbitLogs([]);
      return;
    }
    setOrbitLogs(orbit.initialLogs ? [...orbit.initialLogs] : []);
    return orbit.subscribeLogs((chunk) => {
      setOrbitLogs((prev) => {
        const next = [...prev, chunk];
        return next.length > MAX_ORBIT_LOG_LINES ? next.slice(-MAX_ORBIT_LOG_LINES) : next;
      });
    });
  }, [orbit]);

  React.useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "end" });
  }, [orbitLogs.length, consoleEntries.length]);

  const runOrbitControl = async (name: string, fn?: () => Promise<unknown>) => {
    if (!fn || controlBusy) return;
    setControlBusy(name);
    try {
      await fn();
    } finally {
      setControlBusy(null);
    }
  };

  if (offlineMessage) {
    return (
      <div className="flex h-full items-center justify-center p-6 text-center text-caption text-muted-foreground">
        {offlineMessage}
      </div>
    );
  }

  // Determine available modes: Orbit sandbox stream, Code PTY terminals, or Console entries.
  const hasTerminals = terminals.length > 0;
  const activeTerminal =
    terminals.find((t) => t.id === selectedId) ?? terminals[terminals.length - 1] ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col bg-muted/40" data-ws-terminal-pane="">
      {/* Orbit telemetry & live control header when attached */}
      {orbit && (
        <div
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 bg-card px-3 py-1.5"
          data-ws-orbit-header=""
        >
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-control px-2 py-0.5 font-mono text-caption font-medium",
              orbit.status === "running"
                ? "bg-success/10 text-success"
                : orbit.status === "error" || orbit.status === "killed"
                  ? "bg-destructive/10 text-destructive"
                  : "bg-muted text-muted-foreground"
            )}
          >
            <Terminal className="size-3" aria-hidden />
            {orbit.label || `Sandbox ${orbit.sandboxId.slice(0, 8)}`} · {orbit.status}
          </span>

          {orbit.telemetry && (
            <div className="flex items-center gap-2 font-mono text-caption tabular-nums text-muted-foreground">
              {orbit.telemetry.cpuPct != null && <span>CPU {Math.round(orbit.telemetry.cpuPct)}%</span>}
              {orbit.telemetry.memoryMb != null && (
                <span>
                  RAM {Math.round(orbit.telemetry.memoryMb)}
                  {orbit.telemetry.memoryLimitMb ? `/${Math.round(orbit.telemetry.memoryLimitMb)}` : ""}MB
                </span>
              )}
              {orbit.telemetry.ttlRemainingSec != null && (
                <span>TTL {Math.max(0, Math.round(orbit.telemetry.ttlRemainingSec))}s</span>
              )}
              {orbit.telemetry.egressCutOff && (
                <span className="inline-flex items-center gap-1 text-warning-foreground">
                  <ShieldAlert className="size-3" aria-hidden />
                  Egress locked
                </span>
              )}
            </div>
          )}

          <span className="flex-1" />

          <div className="flex items-center gap-1">
            {orbit.status === "paused" ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={controlBusy !== null}
                onClick={() => void runOrbitControl("resume", orbit.controls.resume)}
                className="h-6 gap-1 px-2 text-caption"
              >
                <Play className="size-3" aria-hidden />
                Resume
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={controlBusy !== null || orbit.status !== "running"}
                onClick={() => void runOrbitControl("pause", orbit.controls.pause)}
                className="h-6 gap-1 px-2 text-caption"
              >
                <Pause className="size-3" aria-hidden />
                Pause
              </Button>
            )}
            {orbit.controls.snapshot && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={controlBusy !== null}
                onClick={() => void runOrbitControl("snapshot", orbit.controls.snapshot)}
                className="h-6 gap-1 px-2 text-caption"
              >
                <Camera className="size-3" aria-hidden />
                Snapshot
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={controlBusy !== null || orbit.status === "killed" || orbit.status === "stopped"}
              onClick={() => void runOrbitControl("destroy", orbit.controls.destroy)}
              aria-label="Kill sandbox"
              className="h-6 gap-1 px-2 text-caption text-destructive hover:bg-destructive/10 hover:text-destructive"
            >
              <Trash2 className="size-3" aria-hidden />
              Kill
            </Button>
          </div>
        </div>
      )}

      {/* PTY session selector bar when terminals exist */}
      {hasTerminals && (
        <div
          role="tablist"
          aria-label="Terminal sessions"
          className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-border/60 bg-card px-2"
        >
          {terminals.map((term) => {
            const active = term.id === activeTerminal?.id;
            return (
              <span key={term.id} className="inline-flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setSelectedId(term.id);
                    onSelectTerminal?.(term.id);
                  }}
                  className={cn(
                    "flex h-7 max-w-44 items-center gap-1.5 rounded-control px-2 font-mono text-caption transition-colors duration-fast",
                    active
                      ? "bg-selected text-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                  title={term.title}
                >
                  <Terminal className="size-3 shrink-0" aria-hidden />
                  <span className="truncate">{term.title}</span>
                </button>
                {!term.readOnly && onCloseTerminal && (
                  <button
                    type="button"
                    aria-label={`Close ${term.title}`}
                    onClick={() => onCloseTerminal(term.id)}
                    className="flex size-5 items-center justify-center rounded-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                  >
                    <X className="size-3" aria-hidden />
                  </button>
                )}
              </span>
            );
          })}
          <span className="flex-1" />
          {onOpenTerminal && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="New terminal"
              onClick={onOpenTerminal}
              className="size-7"
            >
              <Plus className="size-3.5" aria-hidden />
            </Button>
          )}
        </div>
      )}

      {/* Primary terminal / log viewport */}
      <div className="min-h-0 flex-1 overflow-hidden">
        {activeTerminal ? (
          <div className="flex h-full flex-col">
            <div className="min-h-0 flex-1">
              <XtermView
                terminalId={activeTerminal.id}
                buffer={{ output: activeTerminal.output, offset: activeTerminal.offset ?? 0 }}
                readOnly={activeTerminal.readOnly || Boolean(activeTerminal.exited) || !onTerminalInput}
                label={activeTerminal.title}
                onInput={(data) => onTerminalInput?.(activeTerminal.id, data)}
                onResize={
                  activeTerminal.readOnly || !onTerminalResize
                    ? undefined
                    : (cols, rows) => onTerminalResize(activeTerminal.id, cols, rows)
                }
              />
            </div>
            {(activeTerminal.readOnly || activeTerminal.exited) && (
              <div className="shrink-0 border-t border-border/50 bg-card px-3 py-1 font-mono text-caption text-muted-foreground">
                {activeTerminal.readOnly ? "Run by the agent · read-only" : "This shell has exited."}
              </div>
            )}
          </div>
        ) : orbit ? (
          <div
            role="log"
            aria-label="Sandbox output"
            tabIndex={0}
            className="ws-orbit-terminal-body p-3"
          >
            {orbitLogs.length === 0 ? (
              <p className="text-muted-foreground">Waiting for sandbox output…</p>
            ) : (
              orbitLogs.map((entry, idx) => (
                <div
                  key={entry.id ?? idx}
                  className={cn(
                    "whitespace-pre-wrap break-words py-0.5",
                    entry.stream === "stderr"
                      ? "text-destructive"
                      : entry.stream === "system"
                        ? "text-muted-foreground"
                        : "text-foreground"
                  )}
                >
                  {entry.text}
                </div>
              ))
            )}
            <div ref={logEndRef} />
          </div>
        ) : (
          <div className="flex h-full flex-col">
            <div className="flex h-9 shrink-0 items-center justify-between border-b border-border/60 bg-card px-3">
              <span className="inline-flex items-center gap-1.5 font-mono text-caption text-muted-foreground">
                <Terminal className="size-3.5" aria-hidden />
                Console & Logs
              </span>
              {onClearConsole && consoleEntries.length > 0 && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={onClearConsole}
                  className="h-6 gap-1 px-2 font-mono text-caption text-muted-foreground hover:text-foreground"
                >
                  <Eraser className="size-3" aria-hidden />
                  Clear
                </Button>
              )}
            </div>
            <div role="log" aria-label="Console output" className="ws-orbit-terminal-body p-3">
              {consoleEntries.length === 0 ? (
                <p className="text-muted-foreground">
                  No terminal or console output yet. Run a code block or attach a sandbox to stream logs here.
                </p>
              ) : (
                consoleEntries.map((entry, idx) => (
                  <div
                    key={idx}
                    className={cn(
                      "whitespace-pre-wrap break-words py-0.5",
                      entry.level === "error"
                        ? "text-destructive"
                        : entry.level === "warn"
                          ? "text-warning-foreground"
                          : entry.level === "info"
                            ? "text-source"
                            : "text-foreground"
                    )}
                  >
                    {entry.text}
                  </div>
                ))
              )}
              <div ref={logEndRef} />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
