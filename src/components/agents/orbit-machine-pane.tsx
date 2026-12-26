"use client";

import * as React from "react";
import nextDynamic from "next/dynamic";
import { toast } from "sonner";
import {
  Activity,
  Folder,
  Hand,
  History,
  Laptop,
  Maximize2,
  Monitor,
  MoreHorizontal,
  Pause,
  Play,
  Settings,
  Terminal,
  X,
  Zap,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GalaxyMark } from "@/components/brand/galaxy-mark";
import { AgentPresence } from "@/components/agents/agent-presence";
import {
  AddFileButton,
  BuiltinDesktopSurface,
  ComputerPoster,
  FilesBrowser,
  consumeComputerControlRequest,
} from "@/components/agents/agent-computer";
import { ComputerTerminal } from "@/components/agents/computer-terminal";
import { SandboxControlsBar } from "@/components/agents/sandbox-controls-bar";
import { SandboxActivityStream } from "@/components/agents/sandbox-activity-stream";
import { SandboxAuditDrawer } from "@/components/agents/sandbox-audit-drawer";
import {
  TEACH_UI_COPY,
  TeachRecordingLine,
  TeachReviewCard,
  useComputerTeach,
} from "@/components/agents/computer-teach";
import { useComputerSession } from "@/components/agents/use-computer-session";
import {
  COMPUTER_INBOX_FOLDER,
  announceAgentsChanged,
  computerAction,
  computerHeartbeat,
  fetchComputerFiles,
  fetchSandboxTelemetry,
  promoteComputerFile,
  readComputerTakeover,
  triggerKillSwitch,
  uploadComputerFile,
  type ClientAgentComputerFolder,
} from "@/components/agents/agents-transport";
import { useConversationWork } from "@/components/chat/use-conversation-work";
import { WorkDocuments } from "@/components/work/work-documents";
import { WorkComputerSteps } from "@/components/work/computer-steps";
import { deriveArtifacts } from "@/components/work/work-detail-panels";
import {
  HAND_BACK_ANSWER,
  computerStateSentence,
  controlSentence,
  handBackQuestion,
  pinTakeover,
  type TakeoverPin,
} from "@/lib/agents/computer-handback";
import { dispatchOrbitFocusMode } from "@/lib/sandbox/runtime/stream-types";
import type { SandboxEgressPolicy, SandboxTelemetry } from "@/lib/sandbox/runtime/types";
import type { ClientAgent } from "@/lib/agents/types";
import { freezeFailedLine, takeoverInfoLine } from "@/lib/computer/access-copy";
import { cn } from "@/lib/utils";

const ComputerViewer = nextDynamic(
  () => import("@/components/agents/computer-viewer").then((m) => m.ComputerViewer),
  { ssr: false },
);

/**
 * Three razor-clean tabs (`desktop` | `activity` | `files`). Legacy aliases
 * (`live`, `artifacts`, `audit`) are accepted for backwards-compatibility with
 * callers like `chat-view.tsx` and normalized on entry.
 */
export type OrbitMachineTab = "desktop" | "activity" | "files" | "live" | "artifacts" | "audit";

type ResolvedMachineTab = "desktop" | "activity" | "files";

function normalizeMachineTab(raw?: OrbitMachineTab): ResolvedMachineTab {
  if (raw === "activity") return "activity";
  if (raw === "files" || raw === "artifacts") return "files";
  return "desktop";
}

export interface OrbitMachinePaneProps {
  agent: ClientAgent;
  initialTab?: OrbitMachineTab;
  onClose: () => void;
  onExpandFullscreen?: () => void;
}

/**
 * Calm Split-Canvas Right Pane for Orbit beside an agent's thread.
 * Uses strictly `@container/machine` / `@[50rem]/split:` container queries
 * (zero `lg:`), zero telemetry pill soup, zero nested tab mazes, and
 * `data-[state=inactive]:hidden` on every `TabsContent` so inactive tabs never
 * leave empty flex voids.
 */
export function OrbitMachinePane({
  agent,
  initialTab = "desktop",
  onClose,
  onExpandFullscreen,
}: OrbitMachinePaneProps) {
  const [tab, setTab] = React.useState<ResolvedMachineTab>(() => normalizeMachineTab(initialTab));
  const [activityView, setActivityView] = React.useState<"steps" | "terminal">("steps");

  React.useEffect(() => {
    setTab(normalizeMachineTab(initialTab));
  }, [initialTab]);

  const runsOnMac = agent.executionTarget === "mac";
  const session = useComputerSession(agent.id, !runsOnMac);
  const work = useConversationWork(agent.conversationId);
  const teach = useComputerTeach(agent.id, !runsOnMac);

  const [mode, setMode] = React.useState<"watch" | "control">("watch");
  const [busy, setBusy] = React.useState<string | null>(null);
  const [controlConnected, setControlConnected] = React.useState(false);
  const [notice, setNotice] = React.useState<string | null>(null);
  const [freeze, setFreeze] = React.useState<"ok" | "failed" | "unavailable" | null>(null);

  const [telemetry, setTelemetry] = React.useState<SandboxTelemetry | null>(null);
  const [egressPolicy, setEgressPolicy] = React.useState<SandboxEgressPolicy | null>(null);
  const [machineDialogOpen, setMachineDialogOpen] = React.useState(false);
  const [auditOpen, setAuditOpen] = React.useState(false);
  const [confirmKill, setConfirmKill] = React.useState(false);

  const [folder, setFolder] = React.useState<ClientAgentComputerFolder | null>(null);
  const [filesLoading, setFilesLoading] = React.useState(false);
  const [filesError, setFilesError] = React.useState<string | null>(null);
  const [uploading, setUploading] = React.useState(false);
  const [promotingPath, setPromotingPath] = React.useState<string | null>(null);

  const workRef = React.useRef(work);
  workRef.current = work;
  const recordOnControl = React.useRef(false);
  const handingBack = React.useRef(false);
  const takeover = React.useRef<TakeoverPin | null>(null);

  React.useEffect(() => {
    dispatchOrbitFocusMode(true);
    return () => {
      dispatchOrbitFocusMode(false);
    };
  }, []);

  React.useEffect(() => {
    const requested = consumeComputerControlRequest(agent.id);
    if (requested) {
      takeover.current = pinTakeover(workRef.current.questions);
      setMode("control");
      setTab("desktop");
    }
  }, [agent.id]);

  const refreshTelemetry = React.useCallback(async () => {
    if (runsOnMac) return;
    const res = await fetchSandboxTelemetry(agent.id);
    if (res.kind === "ok") {
      setTelemetry(res.value.telemetry);
      setEgressPolicy(res.value.egressPolicy);
    }
  }, [agent.id, runsOnMac]);

  React.useEffect(() => {
    if (runsOnMac) return;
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
  }, [runsOnMac, refreshTelemetry]);

  const loadFolder = React.useCallback(
    async (path?: string) => {
      if (runsOnMac) return;
      setFilesLoading(true);
      setFilesError(null);
      const outcome = await fetchComputerFiles(agent.id, path);
      setFilesLoading(false);
      if (outcome.kind === "ok") setFolder(outcome.value);
      else setFilesError(outcome.message);
    },
    [agent.id, runsOnMac],
  );

  React.useEffect(() => {
    if (!runsOnMac && tab === "files") {
      void loadFolder();
    }
  }, [tab, runsOnMac, loadFolder]);

  const computer = session.computer;
  const status = runsOnMac ? "mac" : session.loading ? "checking" : computer?.status ?? "disabled";
  const computerAccessOk = session.access?.ok;
  const computerSessionAction = session.action;
  const takeoverState = readComputerTakeover(computer);

  React.useEffect(() => {
    if (runsOnMac || status !== "resting" || computerAccessOk === false) return;
    void computerSessionAction("wake");
  }, [runsOnMac, status, computerAccessOk, computerSessionAction]);

  const runComputer = async (action: "wake" | "sleep") => {
    if (busy) return;
    setBusy(action);
    const res = await session.action(action);
    setBusy(null);
    if (res?.kind === "failed") toast.error(res.message);
    else void refreshTelemetry();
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

  const fireKillSwitch = async () => {
    setBusy("kill");
    const res = await triggerKillSwitch(agent.id, { reason: "Stopped from Orbit pane" });
    setBusy(null);
    setConfirmKill(false);
    if (res.kind === "ok") {
      toast.success(`${agent.name}’s computer stopped.`);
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

  const handBack = async () => {
    setBusy("handback");
    handingBack.current = true;
    const outcome = await computerHeartbeat(agent.id, "control", true);
    if (outcome.kind === "failed" && outcome.status !== 409) {
      handingBack.current = false;
      setBusy(null);
      toast.error(outcome.message);
      return;
    }
    recordOnControl.current = false;
    void teach.refresh();
    setControlConnected(false);
    setMode("watch");
    if (outcome.kind === "ok") {
      if (outcome.value) session.setComputer(outcome.value);
      setNotice(null);
      const question = handBackQuestion(work.questions, takeover.current);
      takeover.current = null;
      if (question) await work.answer(question.id, HAND_BACK_ANSWER).catch(() => false);
    } else {
      takeover.current = null;
      setNotice(outcome.message);
    }
    handingBack.current = false;
    setBusy(null);
    announceAgentsChanged();
  };

  const promoteFile = async (filePath: string) => {
    setPromotingPath(filePath);
    const outcome = await promoteComputerFile(agent.id, filePath);
    setPromotingPath(null);
    if (outcome.kind === "ok") {
      const note =
        outcome.value.dlpRedactions > 0
          ? `Saved "${outcome.value.title}" (${outcome.value.dlpRedactions} secret redacted).`
          : `Saved "${outcome.value.title}" to Library.`;
      toast.success(note);
      work.documents.reload();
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
    toast.success(`Added ${outcome.value.name} to ${agent.name}’s inbox.`);
    void loadFolder(COMPUTER_INBOX_FOLDER);
  };

  const terminalRunId = work.run?.id ?? null;
  const producedArtifacts = React.useMemo(() => deriveArtifacts(work.events), [work.events]);
  const posterUrl = computer?.hasPoster ? `/api/agents/${encodeURIComponent(agent.id)}/computer/poster` : null;
  const computerProviderName = (computer as { provider?: string } | null)?.provider;
  const isBuiltin = computerProviderName === "builtin" || (telemetry?.driver as string | undefined) === "builtin";
  const waking = status === "starting" || status === "resting";
  const serverOff = session.access?.reason === "server_off";
  const isPaused = telemetry?.status === "paused" || status === "resting";

  const statusLabel = runsOnMac
    ? "Mac"
    : status === "awake"
      ? mode === "control"
        ? controlConnected
          ? "In control"
          : "Connecting"
        : "Live"
      : waking
        ? "Starting"
        : status === "checking"
          ? "Checking"
          : "Standby";

  const caption = session.loading
    ? "Checking computer…"
    : serverOff
      ? "Cloud desktops aren’t enabled on this server yet."
      : session.access?.ok === false
        ? session.access.message
        : status === "disabled"
          ? "Start a Linux desktop to watch or take over."
          : computerStateSentence({
              status,
              agentName: agent.name,
              restMinutes: computer?.restMinutes,
              usingNow: computer?.usingNow?.summary ?? null,
              opened: true,
            });

  const telemetryLine = telemetry
    ? `${telemetry.driver} · ${telemetry.memoryMb}/${telemetry.memoryLimitMb} MB · ${telemetry.pids} PIDs`
    : null;

  return (
    <aside
      aria-label={`${agent.name}’s workspace`}
      data-orbit-machine-pane={agent.id}
      className="@container/machine flex h-full min-h-0 w-full flex-col bg-surface-1"
    >
      {/* Clean single-row header */}
      <header className="flex shrink-0 items-center gap-2.5 border-b border-hairline px-4 py-2.5">
        <AgentPresence
          avatar={agent.avatar}
          state={agent.status === "paused" ? "sleeping" : agent.state}
          size={24}
          still
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-ui font-medium text-foreground">{agent.name}</h2>
            <span
              className={cn(
                "inline-flex shrink-0 items-center gap-1.5 text-caption",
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
              {statusLabel}
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {!runsOnMac && onExpandFullscreen ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Open full-screen view"
                  onClick={onExpandFullscreen}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <Maximize2 className="size-4" aria-hidden="true" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Full screen</TooltipContent>
            </Tooltip>
          ) : null}

          {!runsOnMac ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Computer options"
                  className="text-muted-foreground hover:text-foreground"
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
                    Pause computer
                  </DropdownMenuItem>
                ) : isPaused ? (
                  <DropdownMenuItem disabled={busy !== null} onSelect={() => void runPauseResume("resume")}>
                    <Play className="size-4" aria-hidden="true" />
                    Resume computer
                  </DropdownMenuItem>
                ) : null}
                {status === "awake" && mode !== "control" ? (
                  <DropdownMenuItem disabled={busy !== null} onSelect={() => void runComputer("sleep")}>
                    <Monitor className="size-4" aria-hidden="true" />
                    Put to sleep
                  </DropdownMenuItem>
                ) : null}
                <DropdownMenuItem onSelect={() => setMachineDialogOpen(true)}>
                  <Settings className="size-4" aria-hidden="true" />
                  Snapshots &amp; network…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setAuditOpen(true)}>
                  <History className="size-4" aria-hidden="true" />
                  Audit log
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-destructive-ink focus:text-destructive-ink"
                  onSelect={() => setConfirmKill(true)}
                >
                  <Zap className="size-4" aria-hidden="true" />
                  Stop &amp; cut network…
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}

          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label="Close live machine"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* 3 razor-clean top tabs only: Desktop | Activity | Files */}
      <Tabs
        value={tab}
        onValueChange={(next) => setTab(next as ResolvedMachineTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="shrink-0 border-b border-hairline px-4 py-2">
          <TabsList size="sm" className="grid w-full grid-cols-3">
            <TabsTrigger value="desktop" className="gap-1.5 text-caption">
              <Monitor className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Desktop</span>
            </TabsTrigger>
            <TabsTrigger value="activity" className="gap-1.5 text-caption">
              <Activity className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Activity</span>
            </TabsTrigger>
            <TabsTrigger value="files" className="gap-1.5 text-caption">
              <Folder className="size-3.5 shrink-0" aria-hidden="true" />
              <span>Files</span>
            </TabsTrigger>
          </TabsList>
        </div>

        {/* 1. DESKTOP */}
        <TabsContent
          value="desktop"
          className="mt-0 flex min-h-0 flex-1 flex-col overflow-y-auto p-4 data-[state=inactive]:hidden"
        >
          {runsOnMac ? (
            <div className="space-y-4">
              <div className="rounded-card border border-hairline bg-surface-2 p-4">
                <div className="flex items-start gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-control border border-hairline bg-background text-foreground">
                    <Laptop className="size-4.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-ui font-medium text-foreground">Runs on your Mac</p>
                    <p className="mt-0.5 text-caption text-muted-foreground">
                      {agent.name} works directly on your paired Mac. Live captures appear below as it runs.
                    </p>
                  </div>
                </div>
              </div>
              <WorkComputerSteps runId={terminalRunId} events={work.events} />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              {session.error ? (
                <div
                  role="alert"
                  className="flex items-center justify-between gap-2 rounded-field border border-hairline bg-surface-2 px-3.5 py-2.5 text-caption text-foreground"
                >
                  <span className="min-w-0 flex-1 truncate">{session.error}</span>
                  <Button type="button" size="sm" variant="ghost" onClick={() => void session.refresh()}>
                    Retry
                  </Button>
                </div>
              ) : null}

              <div
                className={cn(
                  "overflow-hidden rounded-panel bg-muted transition-shadow duration-base ease-out-soft",
                  mode === "control" ? "ring-2 ring-primary" : "ring-1 ring-hairline",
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
                      }}
                      onFreeze={setFreeze}
                    />
                  )
                ) : (
                  <ComputerPoster agent={agent} computer={computer} status={status} />
                )}
              </div>

              {/* Single calm status + primary action bar */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-card border border-hairline bg-surface-2 px-3.5 py-2.5">
                {!isBuiltin && mode === "control" ? (
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-1.5 text-caption font-medium text-primary">
                      <Hand className="size-3.5 shrink-0" aria-hidden="true" />
                      {controlConnected ? controlSentence(agent.name) : "Taking control…"}
                    </p>
                    {controlConnected && freeze === "ok" ? (
                      <p className="mt-0.5 text-micro text-muted-foreground">{takeoverInfoLine(agent.name)}</p>
                    ) : null}
                    {freeze === "failed" ? (
                      <p className="mt-0.5 text-micro text-destructive-ink">{freezeFailedLine(agent.name)}</p>
                    ) : null}
                    <TeachRecordingLine teach={teach} />
                  </div>
                ) : (
                  <p className="flex min-w-0 flex-1 items-center gap-2 text-caption text-muted-foreground">
                    {waking ? <GalaxyMark phase="working" size={14} /> : null}
                    <span className="truncate">
                      {isBuiltin && status === "awake"
                        ? "Interactive sandbox · /home/agent/work"
                        : notice ?? caption}
                    </span>
                  </p>
                )}

                <div className="flex shrink-0 items-center gap-1.5">
                  {status === "awake" ? (
                    isBuiltin ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="rounded-full px-3 text-muted-foreground hover:text-foreground"
                        loading={busy === "sleep"}
                        onClick={() => void runComputer("sleep")}
                      >
                        Sleep
                      </Button>
                    ) : mode === "control" ? (
                      <>
                        {teach.state.enabled && controlConnected && !teach.state.recording ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            loading={teach.busy === "start"}
                            onClick={() => void teach.start()}
                          >
                            {TEACH_UI_COPY.record}
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="sm"
                          className="rounded-full px-3.5"
                          loading={busy === "handback"}
                          onClick={() => void handBack()}
                        >
                          Hand back
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="rounded-full px-3.5"
                        disabled={takeoverState?.active === true && takeoverState.holderKind === "app"}
                        onClick={() => takeControl()}
                      >
                        Take control
                      </Button>
                    )
                  ) : serverOff ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="rounded-full px-3 text-foreground"
                      onClick={() => setTab("activity")}
                    >
                      View activity
                    </Button>
                  ) : !session.loading &&
                    session.access?.ok !== false &&
                    (status === "error" || status === "asleep" || status === "disabled") ? (
                    <Button
                      type="button"
                      size="sm"
                      className="rounded-full px-3.5"
                      loading={busy === "wake"}
                      onClick={() => void runComputer("wake")}
                    >
                      {status === "error" ? "Reconnect" : "Start desktop"}
                    </Button>
                  ) : null}
                </div>
              </div>

              {mode !== "control" ? <TeachReviewCard teach={teach} /> : null}
            </div>
          )}
        </TabsContent>

        {/* 2. ACTIVITY — Full-height, zero empty white gap */}
        <TabsContent
          value="activity"
          className="mt-0 flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden p-4 data-[state=inactive]:hidden"
        >
          {terminalRunId ? (
            <div className="flex shrink-0 items-center justify-end gap-1">
              <button
                type="button"
                aria-pressed={activityView === "steps"}
                onClick={() => setActivityView("steps")}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-caption transition-colors duration-fast",
                  activityView === "steps"
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Activity className="size-3.5" aria-hidden="true" />
                Steps
              </button>
              <button
                type="button"
                aria-pressed={activityView === "terminal"}
                onClick={() => setActivityView("terminal")}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-caption transition-colors duration-fast",
                  activityView === "terminal"
                    ? "bg-accent font-medium text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Terminal className="size-3.5" aria-hidden="true" />
                Terminal
              </button>
            </div>
          ) : null}

          <div className="relative min-h-0 flex-1">
            {activityView === "terminal" && terminalRunId ? (
              <ComputerTerminal
                agentId={agent.id}
                agentName={agent.name}
                runId={terminalRunId}
                className="h-full"
              />
            ) : (
              <SandboxActivityStream
                agentId={agent.id}
                agentName={agent.name}
                runId={terminalRunId}
                className="h-full"
              />
            )}
          </div>
        </TabsContent>

        {/* 3. FILES — Workspace files + deliverables combined cleanly */}
        <TabsContent
          value="files"
          className="mt-0 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4 data-[state=inactive]:hidden"
        >
          {work.session && (work.documents.artifacts?.length || producedArtifacts.length > 0) ? (
            <section className="space-y-2">
              <h3 className="text-caption font-medium text-muted-foreground">Deliverables</h3>
              <WorkDocuments list={work.documents} fromEvents={producedArtifacts} />
            </section>
          ) : null}

          <section className="flex min-h-0 flex-1 flex-col space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-caption font-medium text-muted-foreground">Workspace files</h3>
              {!runsOnMac ? (
                <AddFileButton
                  busy={uploading}
                  disabled={status !== "awake" && status !== "resting"}
                  onFile={(file) => void addFile(file)}
                />
              ) : null}
            </div>
            <div className="rounded-card border border-hairline bg-surface-2 p-3">
              {runsOnMac ? (
                <p className="flex items-center gap-2 text-caption text-muted-foreground">
                  <Folder className="size-4 shrink-0" aria-hidden="true" />
                  Files live in your granted Mac folders and appear here once delivered.
                </p>
              ) : (
                <FilesBrowser
                  agentId={agent.id}
                  folder={folder}
                  loading={filesLoading}
                  error={filesError}
                  promotingPath={promotingPath}
                  onPromote={(path) => void promoteFile(path)}
                  onOpenFolder={(path) => void loadFolder(path)}
                />
              )}
            </div>
          </section>
        </TabsContent>
      </Tabs>

      {/* Secondary dialogs opened only from the quiet `...` menu */}
      {!runsOnMac ? (
        <>
          <Dialog open={machineDialogOpen} onOpenChange={setMachineDialogOpen}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{agent.name}’s computer</DialogTitle>
                <DialogDescription>
                  Manage workspace snapshots, network allowlist, and sandbox controls.
                </DialogDescription>
              </DialogHeader>
              {telemetryLine ? (
                <p className="rounded-control border border-hairline bg-surface-2 px-3 py-2 font-mono text-micro text-muted-foreground">
                  {telemetryLine}
                </p>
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
                onOpenAudit={() => {
                  setMachineDialogOpen(false);
                  setAuditOpen(true);
                }}
              />
            </DialogContent>
          </Dialog>

          <SandboxAuditDrawer
            agentId={agent.id}
            agentName={agent.name}
            open={auditOpen}
            onOpenChange={setAuditOpen}
          />

          <ConfirmDialog
            open={confirmKill}
            onOpenChange={setConfirmKill}
            title={`Stop ${agent.name}’s computer?`}
            description="Immediately stops the sandbox container, cuts outbound network access, and cancels any running task."
            confirmLabel="Stop computer"
            busy={busy === "kill"}
            onConfirm={() => void fireKillSwitch()}
          />
        </>
      ) : null}
    </aside>
  );
}
