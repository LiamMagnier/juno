"use client";

import * as React from "react";
import nextDynamic from "next/dynamic";
import { toast } from "sonner";
import { GalaxyMark } from "@/components/brand/galaxy-mark";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogCloseButton,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ChevronLeft,
  FileText,
  Folder,
  Hand,
  Maximize2,
  Monitor,
  MoreHorizontal,
  Pause,
  Play,
  Settings,
  Sparkles,
  Terminal,
  Upload,
  X,
} from "@/components/ui/icons";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ComputerTerminal } from "@/components/agents/computer-terminal";
import { SandboxControlsBar } from "@/components/agents/sandbox-controls-bar";
import { SandboxActivityStream } from "@/components/agents/sandbox-activity-stream";
import { SandboxAuditDrawer } from "@/components/agents/sandbox-audit-drawer";
import { dispatchOrbitFocusMode } from "@/lib/sandbox/runtime/stream-types";
import type { SandboxEgressPolicy, SandboxTelemetry } from "@/lib/sandbox/runtime/types";
import { TEACH_UI_COPY, TeachRecordingLine, TeachReviewCard, useComputerTeach } from "@/components/agents/computer-teach";
import { useConversationWork } from "@/components/chat/use-conversation-work";
import { AgentFace } from "@/components/agents/agent-face";
import { AgentPresence } from "@/components/agents/agent-presence";
import { useComputerSession } from "@/components/agents/use-computer-session";
import {
  COMPUTER_INBOX_FOLDER,
  COMPUTER_WORK_FOLDER,
  announceAgentsChanged,
  computerAction,
  computerFileDownloadUrl,
  computerHeartbeat,
  fetchComputerFiles,
  fetchSandboxTelemetry,
  promoteComputerFile,
  readComputerTakeover,
  uploadComputerFile,
  type ClientAgentComputerFolder,
  type ClientAgentComputerLive,
  type ClientComputerTakeover,
} from "@/components/agents/agents-transport";
import { COMPUTER_CHANNEL, type ComputerChannelMessage } from "@/components/agents/computer-viewer";
import {
  COMPUTER_STATE_COPY,
  HAND_BACK_ANSWER,
  computerStateSentence,
  controlSentence,
  handBackQuestion,
  pinTakeover,
  type TakeoverPin,
} from "@/lib/agents/computer-handback";
import type { ClientAgent } from "@/lib/agents/types";
import { freezeFailedLine, takeoverInfoLine } from "@/lib/computer/access-copy";
import { cn } from "@/lib/utils";

const ComputerViewer = nextDynamic(
  () => import("@/components/agents/computer-viewer").then((m) => m.ComputerViewer),
  { ssr: false }
);

/*
 * "Your turn · Take control" on the PiP opens the overlay already in control.
 * The PiP and the overlay are mounted side by side by the chat, which only
 * knows how to open the overlay; this is the note the PiP leaves for it.
 */
const controlRequests = new Set<string>();

/** Asks the overlay that opens next for this agent to open in control. */
export function requestComputerControl(agentId: string): void {
  controlRequests.add(agentId);
}

/** Whether a control request was waiting for this agent; it is spent by reading it. */
export function consumeComputerControlRequest(agentId: string): boolean {
  return controlRequests.delete(agentId);
}

function broadcastHandBack(agentId: string): void {
  try {
    const channel = new BroadcastChannel(COMPUTER_CHANNEL);
    channel.postMessage({ agentId, type: "handed-back" } satisfies ComputerChannelMessage);
    channel.close();
  } catch {
    // No other window to tell.
  }
}

/** Who holds control when it is not this overlay, as a sentence, or null. */
function holderSentence(takeover: ClientComputerTakeover | null): string | null {
  if (!takeover?.active) return null;
  return takeover.holderKind === "app" ? COMPUTER_STATE_COPY.heldByApp : COMPUTER_STATE_COPY.heldByWeb;
}

/**
 * The agent's computer, full screen over its thread (docs/design/agents-rework/
 * DIRECTION.md, "a place you can look into"). Watching is view-only on the server;
 * Take control mints a control session, Hand back ends it and tells the waiting
 * task to continue.
 */
export function AgentComputerOverlay({
  agent,
  open,
  initialMode = "watch",
  initialSurface = "desktop",
  autoStart = false,
  onClose,
}: {
  agent: ClientAgent;
  open: boolean;
  initialMode?: "watch" | "control";
  initialSurface?: "desktop" | "terminal" | "files";
  /** Automatically wake an asleep or uninitialized sandbox container on open. */
  autoStart?: boolean;
  onClose: () => void;
}) {
  const session = useComputerSession(agent.id, open);
  const computerAccessOk = session.access?.ok;
  const computerSessionAction = session.action;
  const work = useConversationWork(open ? agent.conversationId : null);
  const teach = useComputerTeach(agent.id, open);
  const recordOnControl = React.useRef(false);
  const workRef = React.useRef(work);
  workRef.current = work;
  const [mode, setMode] = React.useState<"watch" | "control">(initialMode);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [confirmReset, setConfirmReset] = React.useState(false);
  const [confirmClose, setConfirmClose] = React.useState(false);
  const [controlConnected, setControlConnected] = React.useState(false);
  const [controlInWindow, setControlInWindow] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [announcement, setAnnouncement] = React.useState("");
  const [freeze, setFreeze] = React.useState<"ok" | "failed" | "unavailable" | null>(null);

  const [filesOpen, setFilesOpen] = React.useState(false);
  const [controlsOpen, setControlsOpen] = React.useState(false);
  const [auditOpen, setAuditOpen] = React.useState(false);
  const [telemetry, setTelemetry] = React.useState<SandboxTelemetry | null>(null);
  const [egressPolicy, setEgressPolicy] = React.useState<SandboxEgressPolicy | null>(null);
  const [folder, setFolder] = React.useState<ClientAgentComputerFolder | null>(null);
  const [filesError, setFilesError] = React.useState<string | null>(null);
  const [filesLoading, setFilesLoading] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [promotingPath, setPromotingPath] = React.useState<string | null>(null);
  const [terminalOpen, setTerminalOpen] = React.useState(false);
  const [sideTab, setSideTab] = React.useState<"terminal" | "activity">("terminal");

  const refreshTelemetry = React.useCallback(async () => {
    const res = await fetchSandboxTelemetry(agent.id);
    if (res.kind === "ok") {
      setTelemetry(res.value.telemetry);
      setEgressPolicy(res.value.egressPolicy);
    }
  }, [agent.id]);

  React.useEffect(() => {
    if (!open) return;
    dispatchOrbitFocusMode(true);
    return () => {
      dispatchOrbitFocusMode(false);
    };
  }, [open]);

  React.useEffect(() => {
    if (!open) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      if (cancelled) return;
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        await refreshTelemetry();
      }
      if (!cancelled) timer = setTimeout(() => void poll(), 6_000);
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [open, refreshTelemetry]);

  const promoteFile = async (filePath: string) => {
    setPromotingPath(filePath);
    const outcome = await promoteComputerFile(agent.id, filePath);
    setPromotingPath(null);
    if (outcome.kind === "ok") {
      toast.success(`Saved "${outcome.value.title}" to Library.`);
    } else if (outcome.kind === "failed") {
      toast.error(outcome.message);
    }
  };
  const addFile = async (file: File) => {
    setUploading(true);
    const outcome = await uploadComputerFile(agent.id, file);
    setUploading(false);
    if (outcome.kind !== "ok") {
      toast.error(outcome.message);
      return;
    }
    toast.success(
      outcome.value.name === file.name
        ? `Added ${outcome.value.name} to ${agent.name}’s inbox.`
        : `Added ${file.name} to ${agent.name}’s inbox as ${outcome.value.name}.`
    );
    void loadFolder(COMPUTER_INBOX_FOLDER);
  };
  const loadFolder = React.useCallback(async (path?: string) => {
    setFilesLoading(true);
    setFilesError(null);
    const outcome = await fetchComputerFiles(agent.id, path);
    setFilesLoading(false);
    if (outcome.kind === "ok") setFolder(outcome.value);
    else setFilesError(outcome.message);
  }, [agent.id]);
  const openFiles = React.useCallback(() => {
    setFilesOpen(true);
    setFolder(null);
    void loadFolder();
  }, [loadFolder]);

  const computer = session.computer;
  const status = session.loading ? "checking" : computer?.status ?? "disabled";
  const takeoverState = readComputerTakeover(computer);
  const takeover = React.useRef<TakeoverPin | null>(null);
  const autoWokeRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      autoWokeRef.current = null;
      return;
    }
    const requested = consumeComputerControlRequest(agent.id);
    takeover.current = requested ? pinTakeover(workRef.current.questions) : null;
    setMode(requested ? "control" : initialMode);
    setControlConnected(false);
    setControlInWindow(false);
    setNotice(null);
    if (initialSurface === "terminal") {
      setTerminalOpen(true);
      setSideTab("terminal");
      setFilesOpen(false);
    } else if (initialSurface === "files") {
      setTerminalOpen(false);
      setFilesOpen(true);
      setFolder(null);
      void loadFolder();
    } else {
      setTerminalOpen(false);
      setFilesOpen(false);
    }
  }, [open, initialMode, initialSurface, agent.id, loadFolder]);

  const inControl = mode === "control" || controlInWindow;
  const requestClose = React.useCallback(() => {
    if (inControl) setConfirmClose(true);
    else onClose();
  }, [inControl, onClose]);

  React.useEffect(() => {
    if (!open || session.loading || computerAccessOk === false) return;
    const shouldWake =
      status === "resting" ||
      (autoStart && (status === "asleep" || status === "disabled"));
    if (!shouldWake) return;
    const key = `${agent.id}:${status}`;
    if (autoWokeRef.current === key) return;
    autoWokeRef.current = key;
    void computerSessionAction("wake");
  }, [open, session.loading, status, autoStart, agent.id, computerAccessOk, computerSessionAction]);

  const announce = (text: string) => {
    setAnnouncement("");
    window.setTimeout(() => setAnnouncement(text), 30);
  };

  const run = async (action: "wake" | "reset" | "sleep") => {
    if (busy) return;
    setBusy(action);
    const res = await session.action(action);
    setBusy(null);
    if (res?.kind === "failed") toast.error(res.message);
  };

  const runPauseResume = async (kind: "pause" | "resume") => {
    if (busy) return;
    setBusy(kind);
    const res = await computerAction(agent.id, kind);
    setBusy(null);
    if (res.kind === "ok") {
      toast.success(kind === "pause" ? "Computer paused." : "Computer resumed.");
      announceAgentsChanged();
      void session.refresh();
      void refreshTelemetry();
    } else if (res.kind === "failed") {
      toast.error(res.message);
    }
  };

  const takeControl = (opts?: { record?: boolean }) => {
    recordOnControl.current = opts?.record === true;
    takeover.current = pinTakeover(work.questions);
    setNotice(null);
    setFreeze(null);
    setControlConnected(false);
    setMode("control");
  };

  const answerPinned = async () => {
    const question = handBackQuestion(work.questions, takeover.current);
    takeover.current = null;
    if (question) await work.answer(question.id, HAND_BACK_ANSWER).catch(() => false);
  };

  const handingBack = React.useRef(false);

  const handBack = async (): Promise<boolean> => {
    setBusy("handback");
    handingBack.current = true;
    const outcome = await computerHeartbeat(agent.id, "control", true);
    if (outcome.kind === "failed" && outcome.status !== 409) {
      handingBack.current = false;
      setBusy(null);
      toast.error(outcome.message);
      return false;
    }
    broadcastHandBack(agent.id);
    recordOnControl.current = false;
    void teach.refresh();
    setControlConnected(false);
    setControlInWindow(false);
    setMode("watch");
    if (outcome.kind === "ok") {
      if (outcome.value) session.setComputer(outcome.value);
      setNotice(null);
      await answerPinned();
      announce(COMPUTER_STATE_COPY.handedBack);
    } else {
      takeover.current = null;
      setNotice(outcome.message);
      announce(outcome.message);
    }
    handingBack.current = false;
    setBusy(null);
    announceAgentsChanged();
    return true;
  };

  // A browser window this overlay opened handed back: the pinned question is
  // answered here, where the conversation is.
  React.useEffect(() => {
    if (!open || !controlInWindow || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel(COMPUTER_CHANNEL);
    channel.onmessage = (event: MessageEvent<ComputerChannelMessage>) => {
      if (event.data?.agentId !== agent.id || event.data.type !== "handed-back") return;
      const question = handBackQuestion(workRef.current.questions, takeover.current);
      takeover.current = null;
      if (question) void workRef.current.answer(question.id, HAND_BACK_ANSWER).catch(() => false);
      setControlInWindow(false);
      announce(COMPUTER_STATE_COPY.handedBack);
      announceAgentsChanged();
    };
    return () => channel.close();
  }, [open, controlInWindow, agent.id]);

  const openInWindow = () => {
    const opened = window.open("about:blank", "_blank");
    if (!opened) {
      toast.error("Your browser blocked the new window. Allow pop-ups for this site, then try again.");
      return;
    }
    try {
      opened.opener = null;
    } catch {
      // Already detached.
    }
    void fetch(`/api/agents/${encodeURIComponent(agent.id)}/computer/view`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode, handoff: true }),
    })
      .then(async (r) => {
        const data = (await r.json().catch(() => ({}))) as { url?: string; message?: string };
        if (!r.ok || !data.url) throw new Error(data.message || "Couldn’t open a new window.");
        const url = new URL(data.url, window.location.origin);
        url.searchParams.set("w", "1");
        opened.location.replace(url.toString());
        if (mode === "control") {
          setControlInWindow(true);
          setControlConnected(false);
          setMode("watch");
        }
      })
      .catch((error: unknown) => {
        try {
          opened.close();
        } catch {
          // Already gone.
        }
        toast.error(error instanceof Error ? error.message : "Couldn’t open a new window.");
      });
  };

  const usingNow = computer?.usingNow?.summary ?? null;
  const heldElsewhere = !inControl ? holderSentence(takeoverState) : null;
  const caption = session.loading
    ? "Checking the computer…"
    : session.access?.ok === false
      ? session.access.message
      : inControl
        ? null
        : status === "disabled"
          ? "Start a Linux desktop to get started."
          : status === "awake" && heldElsewhere
            ? heldElsewhere
            : computerStateSentence({ status, agentName: agent.name, restMinutes: computer?.restMinutes, usingNow, opened: true });
  const waking = status === "starting" || status === "resting";
  const isPaused = telemetry?.status === "paused" || status === "resting";
  const posterUrl = computer?.hasPoster ? `/api/agents/${encodeURIComponent(agent.id)}/computer/poster` : null;
  const computerProviderName = (computer as { provider?: string } | null)?.provider;
  const isBuiltin = computerProviderName === "builtin" || (telemetry?.driver as string | undefined) === "builtin";
  const terminalRunId = work.run?.id ?? null;
  const telemetryLine = telemetry
    ? `${telemetry.driver} · ${telemetry.memoryMb}/${telemetry.memoryLimitMb} MB · ${telemetry.pids} PIDs`
    : null;

  return (
    <Dialog open={open} onOpenChange={(next) => !next && requestClose()}>
      <DialogContent
        bare
        hideClose
        sheet={false}
        aria-describedby={undefined}
        className="inset-0 left-0 top-0 flex h-dvh max-h-none w-screen max-w-none flex-col gap-0 overflow-hidden rounded-none border-0 bg-background [translate:none] data-[state=open]:animate-fade-in data-[state=closed]:animate-[fade-out_var(--dur-exit)_var(--ease-in)_both]"
      >
      <p role="status" aria-live="polite" className="sr-only">
        {announcement}
      </p>

      {/* Streamlined monochrome header: Agent name + Watch/Take control + Files/Terminal + ... + Close */}
      <div className="orbit-computer-header flex shrink-0 items-center gap-3 bg-surface-1 px-5 py-3">
        <AgentPresence avatar={agent.avatar} state={agent.state} size={26} haloScale={1.6} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <DialogTitle className="truncate text-ui font-medium text-foreground">{agent.name}</DialogTitle>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 text-caption",
                status === "awake" ? "text-success-ink" : "text-muted-foreground",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  status === "awake" ? "bg-success" : waking ? "bg-foreground/60" : "bg-muted-foreground/40",
                )}
              />
              {status === "awake"
                ? inControl
                  ? controlConnected
                    ? "In control"
                    : "Connecting"
                  : "Live"
                : waking
                  ? "Starting"
                  : status === "checking"
                    ? "Checking"
                    : "Standby"}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {status === "awake" && !isBuiltin ? (
            <SegmentedControl
              value={inControl ? "control" : "watch"}
              onChange={(next) => {
                if (next === "control" && !inControl) takeControl();
                else if (next === "watch" && inControl) void handBack();
              }}
              options={[
                { value: "watch", label: "Watch" },
                { value: "control", label: "Take control" },
              ]}
              ariaLabel="Desktop interaction mode"
              size="sm"
            />
          ) : null}

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="Files on computer"
            disabled={status !== "awake" && status !== "resting"}
            onClick={openFiles}
            className="h-8 gap-1.5 rounded-full px-3 text-caption text-muted-foreground hover:text-foreground"
          >
            <Folder className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Files</span>
          </Button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={terminalOpen}
            aria-label="Toggle terminal"
            onClick={() => setTerminalOpen((v) => !v)}
            className={cn(
              "h-8 gap-1.5 rounded-full px-3 text-caption text-muted-foreground hover:text-foreground",
              terminalOpen && "bg-accent text-foreground",
            )}
          >
            <Terminal className="size-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">Terminal</span>
          </Button>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label="Computer options"
                className="text-muted-foreground hover:text-foreground coarse:size-11"
              >
                <MoreHorizontal className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-52">
              {telemetryLine ? (
                <>
                  <DropdownMenuLabel className="font-mono text-micro font-normal text-muted-foreground">
                    {telemetryLine}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                </>
              ) : null}
              {status === "awake" ? (
                <DropdownMenuItem disabled={busy !== null} onSelect={() => void runPauseResume("pause")}>
                  <Pause className="size-4" aria-hidden="true" />
                  Pause
                </DropdownMenuItem>
              ) : isPaused ? (
                <DropdownMenuItem disabled={busy !== null} onSelect={() => void runPauseResume("resume")}>
                  <Play className="size-4" aria-hidden="true" />
                  Resume
                </DropdownMenuItem>
              ) : null}
              {status === "awake" && !isBuiltin ? (
                <DropdownMenuItem onSelect={openInWindow}>Open in a new window</DropdownMenuItem>
              ) : null}
              <DropdownMenuItem onSelect={() => setControlsOpen(true)}>
                <Settings className="size-4" aria-hidden="true" />
                Snapshots &amp; network…
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setAuditOpen(true)}>Audit log</DropdownMenuItem>
              {status === "awake" && !inControl ? (
                <DropdownMenuItem disabled={busy !== null} onSelect={() => void run("sleep")}>
                  Put computer to sleep
                </DropdownMenuItem>
              ) : null}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => setConfirmReset(true)}
              >
                Reset computer
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          <DialogCloseButton size="md" className="static" />
        </div>
      </div>

      {session.error ? (
        <div
          role="alert"
          className="mx-5 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-field border border-destructive/20 bg-destructive/5 px-4 py-3 text-ui"
        >
          <span>{session.error}</span>
          <Button type="button" size="sm" variant="outline" onClick={() => void session.refresh()}>
            Check again
          </Button>
        </div>
      ) : null}

      <div className="@container/overlay flex min-h-0 flex-1 items-center justify-center px-5 pb-5">
        <div
          className={cn(
            "w-full",
            terminalOpen
              ? "max-w-[min(100%,calc((100dvh-11rem)*1.6+23rem))]"
              : "max-w-[min(100%,calc((100dvh-11rem)*1.6))]",
          )}
        >
          <div className="flex gap-4">
            <div
              className={cn(
                "min-w-0 flex-1 overflow-hidden rounded-panel bg-muted shadow-[0_30px_80px_-20px_hsl(var(--shadow-ink)/0.35)]",
                "transition-shadow duration-base ease-out-soft",
                mode === "control" ? "ring-2 ring-primary" : "ring-1 ring-border/60",
              )}
            >
              {status === "awake" ? (
                isBuiltin ? (
                  <BuiltinDesktopSurface
                    agentId={agent.id}
                    agentName={agent.name}
                    onChanged={() => void session.refresh()}
                  />
                ) : (
                  <ComputerViewer
                    agentId={agent.id}
                    agentName={agent.name}
                    initialMode={mode}
                    mode={mode}
                    inputTools
                    posterUrl={posterUrl}
                    onModeChange={setMode}
                    onConnected={(connected) => {
                      if (connected === "control") {
                        setControlConnected(true);
                        announce("You have control");
                        if (recordOnControl.current) {
                          recordOnControl.current = false;
                          void teach.start();
                        }
                      } else {
                        setControlConnected(false);
                      }
                    }}
                    onComputer={(next) => {
                      if (next) session.setComputer(next);
                    }}
                    onControlLost={(message) => {
                      if (handingBack.current) return;
                      takeover.current = null;
                      setControlConnected(false);
                      setNotice(message);
                      announce(message);
                    }}
                    onFreeze={(next) => {
                      setFreeze(next);
                      if (next === "failed") announce(freezeFailedLine(agent.name));
                    }}
                  />
                )
              ) : (
                <ComputerPoster agent={agent} computer={computer} status={status} />
              )}
            </div>

            {terminalOpen ? (
              <div className="relative flex min-w-0 flex-col gap-2 w-[23rem] shrink-0">
                <SegmentedControl
                  value={sideTab}
                  onChange={setSideTab}
                  options={[
                    { value: "terminal", label: "Terminal" },
                    { value: "activity", label: "Steps" },
                  ]}
                  ariaLabel={`Inspect ${agent.name}’s terminal or steps`}
                  size="sm"
                  className="shrink-0"
                />
                <div className="relative min-h-0 flex-1">
                  {sideTab === "terminal" ? (
                    <ComputerTerminal
                      agentId={agent.id}
                      agentName={agent.name}
                      runId={terminalRunId}
                      className="absolute inset-0"
                    />
                  ) : (
                    <SandboxActivityStream
                      agentId={agent.id}
                      agentName={agent.name}
                      runId={terminalRunId}
                      className="absolute inset-0"
                    />
                  )}
                </div>
              </div>
            ) : null}
          </div>

          <div className="mt-4 flex min-h-10 flex-wrap items-center justify-between gap-3">
            {mode === "control" ? (
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-ui font-medium text-primary">
                  <Hand className="size-4 shrink-0" aria-hidden="true" />
                  {controlConnected ? controlSentence(agent.name) : "Taking control…"}
                </p>
                {controlConnected && freeze === "ok" ? (
                  <p className="mt-1 text-ui text-muted-foreground">{takeoverInfoLine(agent.name)}</p>
                ) : null}
                {freeze === "failed" ? (
                  <p className="mt-1 text-ui text-destructive-ink">{freezeFailedLine(agent.name)}</p>
                ) : null}
                <TeachRecordingLine teach={teach} />
              </div>
            ) : controlInWindow ? (
              <p className="flex items-center gap-2 text-ui font-medium text-primary">
                <Hand className="size-4 shrink-0" aria-hidden="true" />
                You have control in another window.
              </p>
            ) : (
              <p className="flex min-w-0 items-center gap-2 text-ui text-muted-foreground">
                {waking ? <GalaxyMark phase="working" size={16} /> : null}
                <span className="truncate">{notice ?? caption}</span>
              </p>
            )}
            <div className="flex items-center gap-2">
              {status === "awake" ? (
                isBuiltin ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="rounded-full px-5 coarse:min-h-11"
                    loading={busy === "sleep"}
                    onClick={() => void run("sleep")}
                  >
                    Put to sleep
                  </Button>
                ) : inControl ? (
                  <>
                    {teach.state.enabled && mode === "control" && controlConnected && !teach.state.recording ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="rounded-full px-4 coarse:min-h-11"
                        loading={teach.busy === "start"}
                        onClick={() => void teach.start()}
                      >
                        {TEACH_UI_COPY.record}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      className="rounded-full px-5 coarse:min-h-11"
                      loading={busy === "handback"}
                      onClick={() => void handBack()}
                    >
                      Hand back
                    </Button>
                  </>
                ) : (
                  <>
                    {teach.state.enabled ? (
                      <Button
                        type="button"
                        variant="ghost"
                        className="rounded-full px-4 coarse:min-h-11"
                        disabled={takeoverState?.active === true}
                        onClick={() => takeControl({ record: true })}
                      >
                        {TEACH_UI_COPY.showItHow}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      variant="outline"
                      className="rounded-full px-5 coarse:min-h-11"
                      disabled={takeoverState?.active === true && takeoverState.holderKind === "app"}
                      onClick={() => takeControl()}
                    >
                      Take control
                    </Button>
                  </>
                )
              ) : !session.loading &&
                session.access?.ok !== false &&
                (status === "error" || status === "asleep" || status === "disabled") ? (
                <Button
                  type="button"
                  className="rounded-full px-5 coarse:min-h-11"
                  loading={busy === "wake"}
                  onClick={() => void run("wake")}
                >
                  <Monitor className="size-4" aria-hidden="true" />
                  {status === "error" ? "Try again" : "Start computer"}
                </Button>
              ) : null}
              {session.access?.reason === "plan" && session.access.upgradePlan ? (
                <Button asChild variant="outline">
                  <a href="/upgrade">See plans</a>
                </Button>
              ) : null}
            </div>
          </div>
          {!inControl ? <TeachReviewCard teach={teach} className="mt-3 max-w-xl" /> : null}
        </div>
      </div>

      <Dialog open={filesOpen} onOpenChange={setFilesOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Files on {agent.name}’s computer</DialogTitle>
            <DialogDescription>
              What it saved in its work folder. Open a folder, download anything you need, or add a file for it to use.
            </DialogDescription>
          </DialogHeader>
          <FilesBrowser
            agentId={agent.id}
            folder={folder}
            loading={filesLoading}
            error={filesError}
            promotingPath={promotingPath}
            onPromote={(p) => void promoteFile(p)}
            onOpenFolder={(path) => void loadFolder(path)}
          />
          <DialogFooter className="items-center sm:justify-between">
            <p className="text-caption text-muted-foreground">Files you add go to its inbox folder.</p>
            <AddFileButton
              busy={uploading}
              disabled={status !== "awake" && status !== "resting"}
              onFile={(file) => void addFile(file)}
            />
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={controlsOpen} onOpenChange={setControlsOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Snapshots &amp; network</DialogTitle>
            <DialogDescription>
              Capture workspace checkpoints, configure network access, or stop the sandbox.
            </DialogDescription>
          </DialogHeader>
          <SandboxControlsBar
            agentId={agent.id}
            agentName={agent.name}
            telemetry={telemetry}
            egressPolicy={egressPolicy}
            onChanged={() => {
              void session.refresh();
              void refreshTelemetry();
            }}
            onOpenAudit={() => {
              setControlsOpen(false);
              setAuditOpen(true);
            }}
          />
        </DialogContent>
      </Dialog>

      <SandboxAuditDrawer agentId={agent.id} agentName={agent.name} open={auditOpen} onOpenChange={setAuditOpen} />
      <ConfirmDialog
        open={confirmClose}
        onOpenChange={setConfirmClose}
        tone="default"
        busy={busy === "handback"}
        title={`Hand back to ${agent.name}?`}
        description={`You have control of ${agent.name}’s computer. It waits until you hand back.`}
        cancelLabel="Keep control"
        confirmLabel="Hand back"
        onConfirm={() => {
          void handBack().then((done) => {
            setConfirmClose(false);
            if (done) onClose();
          });
        }}
      />
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={`Reset ${agent.name}’s computer?`}
        description="Everything it signed in to and every file on it is deleted, and it starts again with a clean desktop."
        confirmLabel="Reset"
        onConfirm={() => {
          setConfirmReset(false);
          void run("reset");
        }}
      />
      </DialogContent>
    </Dialog>
  );
}

/**
 * "Add a file": a native file picker behind a button. The file goes to the
 * computer's ~/work/inbox (the server checks the size, the name and the
 * plan, and works while the person has control).
 */
export function AddFileButton({ busy, disabled, onFile }: { busy: boolean; disabled: boolean; onFile: (file: File) => void }) {
  const input = React.useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={input}
        type="file"
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) onFile(file);
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5 coarse:min-h-11"
        loading={busy}
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        <Upload className="size-4" aria-hidden="true" />
        Add a file
      </Button>
    </>
  );
}

/** The parent folder, never above the agent's home (the files route refuses anything outside it). */
function parentFolder(path: string): string | null {
  const trimmed = path.replace(/\/+$/, "");
  if (trimmed === COMPUTER_WORK_FOLDER || trimmed === "/home/agent" || !trimmed.startsWith("/home/agent/")) return null;
  return trimmed.slice(0, trimmed.lastIndexOf("/")) || null;
}

export function FilesBrowser({
  agentId,
  folder,
  loading,
  error,
  promotingPath,
  onPromote,
  onOpenFolder,
}: {
  agentId: string;
  folder: ClientAgentComputerFolder | null;
  loading: boolean;
  error: string | null;
  promotingPath: string | null;
  onPromote: (path: string) => void;
  onOpenFolder: (path: string) => void;
}) {
  const parent = folder ? parentFolder(folder.path) : null;
  const where = folder ? folder.path.replace(/^\/home\/agent\/?/, "") || "home" : null;
  return (
    <div className="min-h-24">
      {folder && parent ? (
        <div className="mb-2 flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" className="-ml-2 coarse:min-h-11" onClick={() => onOpenFolder(parent)}>
            <ChevronLeft className="size-4" aria-hidden="true" />
            Back
          </Button>
          <span className="min-w-0 truncate text-caption text-muted-foreground" translate="no">
            {where}
          </span>
        </div>
      ) : null}
      {loading ? (
        <p role="status" className="py-4 text-ui text-muted-foreground">
          Loading…
        </p>
      ) : error ? (
        <div role="alert" className="flex flex-col items-start gap-2 py-4">
          <p className="text-ui text-foreground">{error}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenFolder(folder?.path ?? COMPUTER_WORK_FOLDER)}>
            Try again
          </Button>
        </div>
      ) : !folder ? null : folder.entries.length === 0 ? (
        <p className="py-4 text-ui text-muted-foreground">{parent ? "This folder is empty." : "Nothing saved yet."}</p>
      ) : (
        <ul className="max-h-80 overflow-y-auto">
          {folder.entries.map((entry) => (
            <li key={entry.path}>
              {entry.type === "directory" ? (
                <button
                  type="button"
                  onClick={() => onOpenFolder(entry.path)}
                  className="flex w-full items-center gap-3 rounded-control px-2 py-2 text-left text-body text-foreground hover:bg-accent coarse:min-h-11"
                >
                  <Folder className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate" translate="no">
                    {entry.name}
                  </span>
                </button>
              ) : (
                <div className="flex items-center gap-2 rounded-control px-2 py-1.5 hover:bg-accent">
                  <a
                    href={computerFileDownloadUrl(agentId, entry.path)}
                    download={entry.name}
                    className="flex min-w-0 flex-1 items-center gap-3 text-body text-foreground coarse:min-h-11"
                  >
                    <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1 truncate" translate="no">
                      {entry.name}
                    </span>
                    <span className="shrink-0 text-caption tabular-nums text-muted-foreground">{formatSize(entry.sizeBytes)}</span>
                  </a>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 shrink-0 px-2 text-micro"
                    loading={promotingPath === entry.path}
                    onClick={() => onPromote(entry.path)}
                  >
                    <Sparkles className="size-3" aria-hidden="true" />
                    Save
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function ComputerPoster({
  agent,
  computer,
  status,
}: {
  agent: ClientAgent;
  computer: ClientAgentComputerLive | null;
  status: string;
}) {
  return (
    <div className="relative aspect-[16/10] w-full">
      {computer?.hasPoster ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`/api/agents/${encodeURIComponent(agent.id)}/computer/poster`}
          alt=""
          className={cn("absolute inset-0 h-full w-full object-cover", status === "error" ? "opacity-20" : "opacity-45")}
        />
      ) : null}
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-5">
        <div className="orbit-computer-mark">
          <AgentFace
            avatar={agent.avatar}
            state={status === "error" ? "blocked" : agent.status === "paused" ? "sleeping" : "idle"}
            size={64}
            still
          />
        </div>
        <div className="px-5 text-center">
          <p className="text-body font-medium">
            {status === "starting" || status === "resting"
              ? "Preparing desktop"
              : status === "error"
                ? "Let’s reconnect"
                : "Linux desktop"}
          </p>
          <p className="mt-1 text-ui text-muted-foreground">
            {status === "starting" || status === "resting"
              ? "Your desktop will appear in a moment."
              : "A private browser, terminal, and workspace."}
          </p>
        </div>
        {status === "starting" || status === "resting" ? (
          <div className="orbit-startup-track" role="status" aria-label="Starting Linux computer">
            <span />
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The live picture-in-picture: while the agent works on its computer, or waits
 * for the person, a small view of the screen docks above the composer.
 */
export function AgentComputerPip({ agent, onOpen }: { agent: ClientAgent; onOpen: () => void }) {
  const [dismissedFor, setDismissedFor] = React.useState<string | null>(null);
  const [takeoverState, setTakeoverState] = React.useState<ClientComputerTakeover | null>(null);
  const awake = agent.computer?.status === "awake";
  const waiting = agent.state === "waiting";
  const active = awake && (agent.state === "working" || waiting);
  const key = agent.task?.sessionId ?? "live";
  if (!active || dismissedFor === key) return null;
  const holder = takeoverState?.active
    ? takeoverState.holderKind === "app"
      ? "Your app has control"
      : "You have control"
    : null;
  return (
    <div className="pointer-events-auto relative w-[17.5rem] motion-safe:animate-rise-in">
      <div
        className={cn(
          "overflow-hidden rounded-card bg-card",
          "transition-[box-shadow,transform] duration-base ease-out-soft motion-reduce:transition-[box-shadow]",
          waiting
            ? "shadow-[0_24px_60px_-18px_hsl(var(--foreground)/0.55)] ring-2 ring-[hsl(var(--signal))] motion-safe:-translate-y-1"
            : "shadow-[0_18px_50px_-18px_hsl(var(--foreground)/0.45)] ring-1 ring-border/60"
        )}
      >
        <button
          type="button"
          onClick={onOpen}
          aria-label={`Open ${agent.name}’s computer`}
          className="group block w-full text-left"
        >
          <div className="pointer-events-none">
            <ComputerViewer
              agentId={agent.id}
              agentName={agent.name}
              initialMode="watch"
              onComputer={(computer) => setTakeoverState(readComputerTakeover(computer))}
            />
          </div>
          {waiting ? null : (
            <span className="flex items-center gap-2 bg-card px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">{holder ?? "Using its computer"}</span>
              <Maximize2 className="size-3.5 shrink-0 text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden="true" />
            </span>
          )}
        </button>
        {waiting ? (
          holder ? (
            <p className="bg-card px-3 py-2 text-caption text-muted-foreground">{holder}</p>
          ) : (
            <button
              type="button"
              onClick={() => {
                requestComputerControl(agent.id);
                onOpen();
              }}
              className="flex w-full items-center justify-center gap-2 bg-card px-3 py-2 text-caption font-medium text-[hsl(var(--signal-ink))] transition-colors hover:bg-accent coarse:min-h-11"
            >
              <Hand className="size-3.5 shrink-0" aria-hidden="true" />
              Your turn · Take control
            </button>
          )
        ) : null}
      </div>
      <button
        type="button"
        onClick={() => setDismissedFor(key)}
        aria-label="Hide"
        className="group/hide absolute -right-2 -top-2 grid size-6 place-items-center rounded-full coarse:-right-4 coarse:-top-4 coarse:size-11"
      >
        <span className="grid size-6 place-items-center rounded-full bg-card text-muted-foreground shadow-soft ring-1 ring-border/70 group-hover/hide:text-foreground">
          <X className="size-3" aria-hidden="true" />
        </span>
      </button>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

interface BuiltinLogEntry {
  id: number;
  kind: "cmd" | "url" | "click" | "err";
  input: string;
  output: string;
  exitCode?: number;
  durationMs?: number;
}

/**
 * Interactive built-in sandbox desktop surface (used when `provider === "builtin"`
 * with no VNC stream). Displays the live 1280x800 rendered JPEG frame, forwards
 * pointer clicks, provides a safe URL preview bar, and executes sandboxed shell
 * commands via `POST /api/agents/[id]/computer/exec`.
 */
export function BuiltinDesktopSurface({
  agentId,
  agentName,
  onChanged,
}: {
  agentId: string;
  agentName: string;
  onChanged?: () => void;
}) {
  const [frameVersion, setFrameVersion] = React.useState(() => Date.now());
  const [command, setCommand] = React.useState("");
  const [urlInput, setUrlInput] = React.useState("");
  const [running, setRunning] = React.useState(false);
  const [openingUrl, setOpeningUrl] = React.useState(false);
  const [logs, setLogs] = React.useState<BuiltinLogEntry[]>([]);
  const nextId = React.useRef(1);
  const logEndRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    let active = true;
    const timer = window.setInterval(() => {
      if (!active) return;
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        setFrameVersion(Date.now());
      }
    }, 2500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [agentId]);

  React.useEffect(() => {
    logEndRef.current?.scrollIntoView({ block: "nearest" });
  }, [logs.length]);

  const shellUrl = `/api/agents/${encodeURIComponent(agentId)}/computer/exec`;
  const frameSrc = `/api/agents/${encodeURIComponent(agentId)}/computer/poster?live=1&v=${frameVersion}`;

  const pushLog = (entry: Omit<BuiltinLogEntry, "id">) => {
    const id = nextId.current++;
    setLogs((prev) => [...prev.slice(-39), { id, ...entry }]);
  };

  const handleFrameClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.round(((event.clientX - rect.left) / rect.width) * 1280);
    const y = Math.round(((event.clientY - rect.top) / rect.height) * 800);
    try {
      const res = await fetch(shellUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "click", x, y, button: "left" }),
      });
      const data = (await res.json().catch(() => ({}))) as { frameVersion?: number; message?: string };
      if (!res.ok) {
        if (data.message) pushLog({ kind: "err", input: `click(${x}, ${y})`, output: data.message });
        return;
      }
      setFrameVersion(data.frameVersion ?? Date.now());
    } catch {
      // Quietly retry on next refresh.
    }
  };

  const submitCommand = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = command.trim();
    if (!trimmed || running) return;
    setRunning(true);
    setCommand("");
    try {
      const res = await fetch(shellUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        stdout?: string;
        stderr?: string;
        exitCode?: number;
        durationMs?: number;
        frameVersion?: number;
        message?: string;
      };
      if (!res.ok) {
        pushLog({
          kind: "err",
          input: trimmed,
          output: data.message || "Command failed.",
        });
      } else {
        const combined = [data.stdout, data.stderr].filter(Boolean).join("\n").trim();
        pushLog({
          kind: data.exitCode && data.exitCode !== 0 ? "err" : "cmd",
          input: trimmed,
          output: combined || "(no output)",
          exitCode: data.exitCode,
          durationMs: data.durationMs,
        });
        setFrameVersion(data.frameVersion ?? Date.now());
        onChanged?.();
      }
    } catch {
      pushLog({ kind: "err", input: trimmed, output: "Could not reach the sandbox." });
    } finally {
      setRunning(false);
    }
  };

  const submitUrl = async (event: React.FormEvent) => {
    event.preventDefault();
    const raw = urlInput.trim();
    if (!raw || openingUrl) return;
    const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    setOpeningUrl(true);
    try {
      const res = await fetch(shellUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "open_url", url: normalized }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        title?: string;
        url?: string;
        frameVersion?: number;
        message?: string;
      };
      if (!res.ok) {
        pushLog({ kind: "err", input: normalized, output: data.message || "Could not open URL." });
      } else {
        pushLog({
          kind: "url",
          input: data.url ?? normalized,
          output: data.title ? `Opened “${data.title}”` : "Opened page preview",
        });
        setUrlInput("");
        setFrameVersion(data.frameVersion ?? Date.now());
      }
    } catch {
      pushLog({ kind: "err", input: normalized, output: "Could not reach the sandbox." });
    } finally {
      setOpeningUrl(false);
    }
  };

  return (
    <div
      data-builtin-desktop={agentId}
      className="flex flex-col bg-surface-2"
    >
      <form
        onSubmit={(e) => void submitUrl(e)}
        className="flex items-center gap-2 border-b border-hairline bg-surface-1 px-3 py-2"
      >
        <input
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder="Open URL preview (https://…)"
          aria-label={`Open URL in ${agentName}’s desktop`}
          className="h-7 min-w-0 flex-1 rounded-control border border-hairline bg-background px-2.5 text-caption text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring/40"
        />
        <Button type="submit" size="sm" variant="ghost" loading={openingUrl} className="h-7 shrink-0 px-2.5 text-caption">
          Open
        </Button>
      </form>

      <button
        type="button"
        onClick={(e) => void handleFrameClick(e)}
        aria-label={`${agentName}’s live desktop frame. Click to interact.`}
        className="relative block aspect-[16/10] w-full cursor-crosshair overflow-hidden bg-[#0b0f14] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={frameSrc}
          alt={`${agentName}’s sandbox desktop`}
          className="block h-full w-full select-none object-cover"
          draggable={false}
        />
      </button>

      <form
        onSubmit={(e) => void submitCommand(e)}
        className="flex items-center gap-2 border-t border-hairline bg-surface-1 px-3 py-2"
      >
        <span className="shrink-0 font-mono text-caption text-muted-foreground" aria-hidden="true">
          $
        </span>
        <input
          type="text"
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          placeholder="Run command in /home/agent/work…"
          aria-label={`Run shell command on ${agentName}’s computer`}
          autoComplete="off"
          spellCheck={false}
          className="h-7 min-w-0 flex-1 bg-transparent font-mono text-caption text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        <Button type="submit" size="sm" variant="outline" loading={running} className="h-7 shrink-0 rounded-full px-3 text-caption">
          Run
        </Button>
      </form>

      {logs.length > 0 ? (
        <div
          role="log"
          aria-label={`${agentName}’s command output`}
          className="max-h-36 overflow-y-auto border-t border-hairline bg-[#0b0f14] px-3 py-2 font-mono text-micro text-[#cbd5e1]"
        >
          {logs.map((entry) => (
            <div key={entry.id} className="py-1">
              <div className="flex items-center justify-between gap-2 text-[#94a3b8]">
                <span className="truncate">
                  {entry.kind === "url" ? "→ " : "$ "}
                  {entry.input}
                </span>
                {entry.exitCode !== undefined ? (
                  <span
                    className={cn(
                      "shrink-0 tabular-nums",
                      entry.exitCode === 0 ? "text-[#34d399]" : "text-[#fca5a5]",
                    )}
                  >
                    exit {entry.exitCode}
                  </span>
                ) : null}
              </div>
              <pre
                className={cn(
                  "mt-0.5 whitespace-pre-wrap break-words",
                  entry.kind === "err" ? "text-[#fca5a5]" : "text-[#e2e8f0]",
                )}
              >
                {entry.output}
              </pre>
            </div>
          ))}
          <div ref={logEndRef} />
        </div>
      ) : null}
    </div>
  );
}
