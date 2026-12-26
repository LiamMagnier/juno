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
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ChevronLeft, FileText, Folder, Hand, Maximize2, Monitor, MoreHorizontal, Sparkles, Upload, X } from "@/components/ui/icons";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ComputerTerminal } from "@/components/agents/computer-terminal";
import { SandboxTelemetryBar } from "@/components/agents/sandbox-telemetry-bar";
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
  // Teach by demonstration: shown only when the server says it is on.
  const teach = useComputerTeach(agent.id, open);
  // "Show it how" asked for control; recording starts once control is live.
  const recordOnControl = React.useRef(false);
  const workRef = React.useRef(work);
  workRef.current = work;
  const [mode, setMode] = React.useState<"watch" | "control">(initialMode);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [confirmReset, setConfirmReset] = React.useState(false);
  const [confirmClose, setConfirmClose] = React.useState(false);
  // Control is real once the control stream is up, not when it was asked for.
  const [controlConnected, setControlConnected] = React.useState(false);
  // "Open in a new window" moved control to a browser window this overlay opened.
  const [controlInWindow, setControlInWindow] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [announcement, setAnnouncement] = React.useState("");
  // Whether the agent's processes were paused for this take over (the view
  // route says so for a new one). Only "ok" earns the line that says so.
  const [freeze, setFreeze] = React.useState<"ok" | "failed" | "unavailable" | null>(null);

  const [filesOpen, setFilesOpen] = React.useState(false);
  const [auditOpen, setAuditOpen] = React.useState(false);
  const [telemetry, setTelemetry] = React.useState<SandboxTelemetry | null>(null);
  const [egressPolicy, setEgressPolicy] = React.useState<SandboxEgressPolicy | null>(null);
  const [folder, setFolder] = React.useState<ClientAgentComputerFolder | null>(null);
  const [filesError, setFilesError] = React.useState<string | null>(null);
  const [filesLoading, setFilesLoading] = React.useState(false);
  const [uploading, setUploading] = React.useState(false);
  const [promotingPath, setPromotingPath] = React.useState<string | null>(null);
  // Side inspector tab on desktop & narrow screens: Terminal or Steps & Modified Files.
  const [sideTab, setSideTab] = React.useState<"terminal" | "activity">("terminal");
  // Narrow screens show the screen, terminal, or activity one at a time.
  const [pane, setPane] = React.useState<"screen" | "terminal" | "activity">("screen");

  const refreshTelemetry = React.useCallback(async () => {
    const res = await fetchSandboxTelemetry(agent.id);
    if (res.kind === "ok") {
      setTelemetry(res.value.telemetry);
      setEgressPolicy(res.value.egressPolicy);
    }
  }, [agent.id]);

  // Enter Phase 1 Focus/Canvas mode when Orbit's sandbox overlay opens and restore on close.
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
      if (!cancelled) timer = setTimeout(() => void poll(), 4_000);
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
      toast.success(`Promoted "${outcome.value.title}" to Artifacts.`);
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
  // The question this takeover is for, pinned when control is taken, so Hand
  // back answers that one and never whichever question happens to be first.
  const takeover = React.useRef<TakeoverPin | null>(null);
  const autoWokeRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!open) {
      autoWokeRef.current = null;
      return;
    }
    // The PiP's "Your turn · Take control" opens straight into control.
    const requested = consumeComputerControlRequest(agent.id);
    takeover.current = requested ? pinTakeover(workRef.current.questions) : null;
    setMode(requested ? "control" : initialMode);
    setControlConnected(false);
    setControlInWindow(false);
    setNotice(null);
    if (initialSurface === "terminal") {
      setPane("terminal");
      setSideTab("terminal");
      setFilesOpen(false);
    } else if (initialSurface === "files") {
      setPane("screen");
      setFilesOpen(true);
      setFolder(null);
      void loadFolder();
    } else {
      setPane("screen");
      setFilesOpen(false);
    }
  }, [open, initialMode, initialSurface, agent.id, loadFolder]);

  const inControl = mode === "control" || controlInWindow;
  const requestClose = React.useCallback(() => {
    // One rule everywhere: closing while in control asks first, so the agent
    // is never left blocked behind a view nobody is looking at.
    if (inControl) setConfirmClose(true);
    else onClose();
  }, [inControl, onClose]);

  // A resting computer opens instantly; when `autoStart` is requested (e.g.
  // one-click Live Desktop launch), also boot an asleep or uninitialized
  // container once automatically so the live X11 desktop starts immediately.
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
    // Cleared first so the same words twice in a row are announced twice.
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

  const takeControl = (opts?: { record?: boolean }) => {
    recordOnControl.current = opts?.record === true;
    takeover.current = pinTakeover(work.questions);
    setNotice(null);
    setFreeze(null);
    setControlConnected(false);
    setMode("control");
  };

  /** Answers the pinned takeover question, and nothing when unsure. */
  const answerPinned = async () => {
    const question = handBackQuestion(work.questions, takeover.current);
    takeover.current = null;
    if (question) await work.answer(question.id, HAND_BACK_ANSWER).catch(() => false);
  };

  // Hand back rotates the computer's VNC passwords, which drops the control
  // stream. The viewer's reconnect then finds the takeover closed and reports
  // control as lost; while this overlay is handing back that is its own doing,
  // not "{agent} took the computer back", and must not drop the pinned question.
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
    // The server stopped any recording before handing back; show what it kept.
    void teach.refresh();
    // Watching from here on, before the answer goes out: the viewer swaps to
    // a watch stream instead of retrying control.
    setControlConnected(false);
    setControlInWindow(false);
    setMode("watch");
    if (outcome.kind === "ok") {
      if (outcome.value) session.setComputer(outcome.value);
      setNotice(null);
      // Only the question that asked for the computer, and nothing when it has
      // gone: anything else is still the person's to answer in the composer.
      await answerPinned();
      announce(COMPUTER_STATE_COPY.handedBack);
    } else {
      // Someone else holds control: this overlay had nothing to hand back.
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
    // The window opens now, inside the click: opened after the link comes
    // back it is a popup Safari and Firefox block, and this view would drop
    // to watching while control sat in a window that never appeared. A
    // window opened with `noopener` cannot even say whether it opened.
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
        // The window has this browser's session: it shows Hand back itself.
        url.searchParams.set("w", "1");
        opened.location.replace(url.toString());
        if (mode === "control") {
          // Control moves to the window; this view watches. Nothing is handed
          // back, and the pinned question waits for the window's Hand back.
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
          ? "Create a private computer to get started."
          : status === "awake" && heldElsewhere
            ? heldElsewhere
            : computerStateSentence({ status, agentName: agent.name, restMinutes: computer?.restMinutes, usingNow, opened: true });
  const waking = status === "starting" || status === "resting";
  const posterUrl = computer?.hasPoster ? `/api/agents/${encodeURIComponent(agent.id)}/computer/poster` : null;
  // The newest task's shell output, read-only, beside the screen (S5.1).
  const terminalRunId = work.run?.id ?? null;

  return (
    // The house dialog, full screen: focus is trapped in the view and handed
    // back to whatever opened it, the page behind is scroll-locked, and it
    // fades out the way it faded in. Escape and the ✕ both go through
    // onOpenChange, so closing while in control always asks first; Radix gives
    // Escape to the top layer, so an open menu or confirm closes before the
    // view does (a window listener used to skip the confirms but not the menu).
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
      <div className="orbit-computer-header flex shrink-0 flex-wrap items-center gap-3 bg-surface-1 px-5 py-3">
        <AgentPresence avatar={agent.avatar} state={agent.state} size={26} haloScale={1.6} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <DialogTitle className="truncate text-ui font-medium text-foreground">{agent.name}</DialogTitle>
            <span
              className={cn(
                "inline-flex items-center gap-1.5 font-mono text-micro",
                status === "awake" ? "text-success-ink" : "text-muted-foreground",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  status === "awake"
                    ? "bg-success"
                    : waking
                      ? "bg-foreground/60"
                      : "bg-muted-foreground/40",
                )}
              />
              {status === "awake"
                ? inControl
                  ? controlConnected
                    ? "Interactive"
                    : "Connecting"
                  : "Live"
                : waking
                  ? "Starting"
                  : status === "checking"
                    ? "Checking"
                    : "Standby"}
            </span>
          </div>
          <p className="truncate text-caption text-muted-foreground">Isolated Linux sandbox desktop</p>
        </div>

        {status === "awake" ? (
          <SegmentedControl
            value={inControl ? "control" : "watch"}
            onChange={(next) => {
              if (next === "control" && !inControl) takeControl();
              else if (next === "watch" && inControl) void handBack();
            }}
            options={[
              { value: "watch", label: "Watch" },
              { value: "control", label: "Control" },
            ]}
            ariaLabel="Desktop interaction mode"
            size="sm"
          />
        ) : null}

        <SandboxControlsBar
          agentId={agent.id}
          agentName={agent.name}
          telemetry={telemetry}
          egressPolicy={egressPolicy}
          onChanged={() => {
            void session.refresh();
            void refreshTelemetry();
          }}
          onOpenAudit={() => setAuditOpen(true)}
        />
        <Button type="button" variant="outline" size="sm" aria-label="Files on computer" disabled={status !== "awake" && status !== "resting"} onClick={openFiles}><Folder className="size-4" aria-hidden="true" /><span className="hidden sm:inline">Files</span></Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="icon-sm" variant="ghost" aria-label="Computer options" className="text-muted-foreground coarse:size-11">
              <MoreHorizontal className="size-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {status === "awake" ? <DropdownMenuItem onSelect={openInWindow}>Open in a new window</DropdownMenuItem> : null}
            <DropdownMenuItem onSelect={openFiles}>Files</DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setAuditOpen(true)}>Audit log &amp; export</DropdownMenuItem>
            {status === "awake" && !inControl ? <DropdownMenuItem disabled={busy !== null} onSelect={() => void run("sleep")}>Put computer to sleep</DropdownMenuItem> : null}
            <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setConfirmReset(true)}>
              Reset computer
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <DialogCloseButton size="md" className="static" />
      </div>
      <div className="shrink-0 px-5 pb-2.5">
        <SandboxTelemetryBar telemetry={telemetry} />
      </div>
      {session.error ? <div role="alert" className="mx-5 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-field border border-destructive/20 bg-destructive/5 px-4 py-3 text-ui"><span>{session.error}</span><Button type="button" size="sm" variant="outline" onClick={() => void session.refresh()}>Check again</Button></div> : null}

      <div className="@container/overlay flex min-h-0 flex-1 items-center justify-center px-5 pb-5">
        <div
          className={cn(
            "w-full",
            // Beside the screen on a wide container, the side inspector takes 23rem;
            // uses container queries instead of viewport `lg:`.
            terminalRunId
              ? "max-w-[min(100%,calc((100dvh-14rem)*1.6))] @[60rem]/overlay:max-w-[min(100%,calc((100dvh-11rem)*1.6+23rem))]"
              : "max-w-[min(100%,calc((100dvh-11rem)*1.6))]"
          )}
        >
          <SegmentedControl
            value={pane}
            onChange={setPane}
            options={[
              { value: "screen", label: "Screen" },
              { value: "terminal", label: "Terminal" },
              { value: "activity", label: "Steps & Files" },
            ]}
            ariaLabel={`Show ${agent.name}’s screen, terminal, or steps`}
            size="sm"
            className="mb-3 w-full max-w-[22rem] @[60rem]/overlay:hidden"
          />
          <div className="flex gap-4">
            <div
              className={cn(
                // Cut from --shadow-ink, never --foreground: a foreground-tinted
                // shadow is a light glow on the dark theme.
                "min-w-0 flex-1 overflow-hidden rounded-panel bg-muted shadow-[0_30px_80px_-20px_hsl(var(--shadow-ink)/0.35)]",
                // On a narrow container the terminal/activity tab hides the screen without
                // unmounting it, so the live view stays connected.
                pane !== "screen" && "hidden @[60rem]/overlay:block",
                // The ring is the one sign of who drives: it eases between
                // watching and control on the motion tokens, and snaps when
                // motion is reduced.
                "transition-shadow duration-base ease-out-soft",
                mode === "control" ? "ring-2 ring-primary" : "ring-1 ring-border/60"
              )}
            >
              {status === "awake" ? (
                // One viewer for watching and control: switching swaps the
                // stream under the last frame instead of remounting it.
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
              ) : (
                <ComputerPoster agent={agent} computer={computer} status={status} />
              )}
            </div>
            <div
              className={cn(
                "relative flex min-w-0 flex-col gap-2 @[60rem]/overlay:w-[23rem] @[60rem]/overlay:shrink-0",
                pane !== "screen" ? "h-[min(60dvh,34rem)] flex-1 @[60rem]/overlay:h-auto @[60rem]/overlay:flex-none" : "hidden @[60rem]/overlay:flex"
              )}
            >
              <SegmentedControl
                value={sideTab}
                onChange={setSideTab}
                options={[
                  { value: "terminal", label: "Terminal" },
                  { value: "activity", label: "Steps & Files" },
                ]}
                ariaLabel={`Inspect ${agent.name}’s terminal or steps`}
                size="sm"
                className="hidden shrink-0 @[60rem]/overlay:grid"
              />
              <div className="relative min-h-0 flex-1">
                {(pane === "terminal" || (pane === "screen" && sideTab === "terminal")) ? (
                  <ComputerTerminal agentId={agent.id} agentName={agent.name} runId={terminalRunId} className="absolute inset-0" />
                ) : (
                  <SandboxActivityStream agentId={agent.id} agentName={agent.name} runId={terminalRunId} className="absolute inset-0" />
                )}
              </div>
            </div>
          </div>

          <div className="mt-4 flex min-h-10 flex-wrap items-center justify-between gap-3">
            {mode === "control" ? (
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-ui font-medium text-primary">
                  <Hand className="size-4 shrink-0" aria-hidden="true" />
                  {controlConnected ? controlSentence(agent.name) : "Taking control…"}
                </p>
                {/* Said only when it is true: the pause worked, or it did not. */}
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
                inControl ? (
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
                    <Button type="button" className="rounded-full px-5 coarse:min-h-11" loading={busy === "handback"} onClick={() => void handBack()}>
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
              ) : !session.loading && session.access?.ok !== false && (status === "error" || status === "asleep" || status === "disabled") ? (
                <Button type="button" className="rounded-full px-5 coarse:min-h-11" loading={busy === "wake"} onClick={() => void run("wake")}>
                  <Monitor className="size-4" aria-hidden="true" />{status === "error" ? "Try again" : "Start computer"}
                </Button>
              ) : null}
              {session.access?.reason === "plan" && session.access.upgradePlan ? <Button asChild variant="outline"><a href="/upgrade">See plans</a></Button> : null}
            </div>
          </div>
          {!inControl ? <TeachReviewCard teach={teach} className="mt-3 max-w-xl" /> : null}
        </div>
      </div>

      <Dialog open={filesOpen} onOpenChange={setFilesOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Files on {agent.name}’s computer</DialogTitle>
            <DialogDescription>What it saved in its work folder. Open a folder, download anything you need, or add a file for it to use.</DialogDescription>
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
            <AddFileButton busy={uploading} disabled={status !== "awake" && status !== "resting"} onFile={(file) => void addFile(file)} />
          </DialogFooter>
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
                    Promote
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
      {/* A still: the header above already carries the live face, and only
          one copy moves. Resting, never "sleeping": a computer that is
          asleep is not a paused agent, and the dormant grey would say so. */}
      <div className="absolute inset-0 flex flex-col items-center justify-center gap-5">
        <div className="orbit-computer-mark"><AgentFace avatar={agent.avatar} state={status === "error" ? "blocked" : agent.status === "paused" ? "sleeping" : "idle"} size={64} still /></div>
        <div className="px-5 text-center"><p className="text-body font-medium">{status === "starting" || status === "resting" ? "Preparing your workspace" : status === "error" ? "Let’s reconnect" : "Room to do real work"}</p><p className="mt-1 text-ui text-muted-foreground">{status === "starting" || status === "resting" ? "The desktop will appear as soon as it’s ready." : "A browser, terminal, and files. All in one place."}</p></div>
        {status === "starting" || status === "resting" ? <div className="orbit-startup-track" role="status" aria-label="Starting Linux computer"><span /></div> : null}
      </div>
    </div>
  );
}

/**
 * The live picture-in-picture: while the agent works on its computer, or waits
 * for the person, a small view of the screen docks above the composer.
 * Clicking it opens the full view. It stays mounted through approvals, so a
 * run that asks to type five times opens one view session, not five; when the
 * agent waits, it rises with the signal edge and offers Take control.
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
