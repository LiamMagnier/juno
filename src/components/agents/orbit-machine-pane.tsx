"use client";

import * as React from "react";
import nextDynamic from "next/dynamic";
import { toast } from "sonner";
import {
  Activity,
  Folder,
  Hand,
  Laptop,
  Layers,
  Maximize2,
  Monitor,
  ShieldCheck,
  Sparkles,
  Terminal,
  X,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { GalaxyMark } from "@/components/brand/galaxy-mark";
import { AgentPresence } from "@/components/agents/agent-presence";
import { AddFileButton, ComputerPoster, FilesBrowser, consumeComputerControlRequest } from "@/components/agents/agent-computer";
import { ComputerTerminal } from "@/components/agents/computer-terminal";
import { SandboxTelemetryBar } from "@/components/agents/sandbox-telemetry-bar";
import { SandboxControlsBar } from "@/components/agents/sandbox-controls-bar";
import { SandboxActivityStream } from "@/components/agents/sandbox-activity-stream";
import { SandboxAuditView } from "@/components/agents/sandbox-audit-drawer";
import { TEACH_UI_COPY, TeachRecordingLine, TeachReviewCard, useComputerTeach } from "@/components/agents/computer-teach";
import { useComputerSession } from "@/components/agents/use-computer-session";
import {
  COMPUTER_INBOX_FOLDER,
  announceAgentsChanged,
  computerHeartbeat,
  fetchComputerFiles,
  fetchSandboxTelemetry,
  promoteComputerFile,
  readComputerTakeover,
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

export type OrbitMachineTab = "live" | "activity" | "artifacts" | "audit";

export interface OrbitMachinePaneProps {
  agent: ClientAgent;
  initialTab?: OrbitMachineTab;
  onClose: () => void;
  onExpandFullscreen?: () => void;
}

/**
 * Right Contextual Live Machine Pane for Orbit's Split-Canvas Duet / Gemini-Agent
 * stage. Mounted beside the conversational mission thread using `@[50rem]/split:`
 * container queries (zero `lg:` viewport breakpoints).
 *
 * Four calm, unified tabs:
 *   1. Live View         — Embedded screen/browser viewer, Take Control / Hand Back, Teach
 *   2. Activity & Files  — Live steps, modified files, read-only shell terminal, file browser
 *   3. Artifacts         — Mission deliverables (WorkDocuments) + one-click sandbox promotion
 *   4. Audit & Machine   — Full telemetry, Pause/Resume/Snapshots/Egress/Kill-Switch, hash-chain audit
 */
export function OrbitMachinePane({
  agent,
  initialTab = "live",
  onClose,
  onExpandFullscreen,
}: OrbitMachinePaneProps) {
  const [tab, setTab] = React.useState<OrbitMachineTab>(initialTab);
  const [activityView, setActivityView] = React.useState<"steps" | "terminal" | "files">("steps");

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

  // Coordinate Focus/Canvas sidebar collapse non-destructively (Phase 1 contract).
  React.useEffect(() => {
    dispatchOrbitFocusMode(true);
    return () => {
      dispatchOrbitFocusMode(false);
    };
  }, []);

  // Honor pending Take Control requests coming from PiP.
  React.useEffect(() => {
    const requested = consumeComputerControlRequest(agent.id);
    if (requested) {
      takeover.current = pinTakeover(workRef.current.questions);
      setMode("control");
      setTab("live");
    }
  }, [agent.id]);

  // Poll live SandboxRuntime telemetry while mounted and visible.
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
      if (!cancelled) timer = setTimeout(() => void poll(), 4_000);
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
    if (!runsOnMac && ((tab === "activity" && activityView === "files") || tab === "artifacts")) {
      void loadFolder();
    }
  }, [tab, activityView, runsOnMac, loadFolder]);

  const computer = session.computer;
  const status = runsOnMac ? "mac" : session.loading ? "checking" : computer?.status ?? "disabled";
  const computerAccessOk = session.access?.ok;
  const computerSessionAction = session.action;
  const takeoverState = readComputerTakeover(computer);

  // Auto-wake a resting sandbox when opening the live machine pane.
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
          ? `Promoted "${outcome.value.title}" (${outcome.value.dlpRedactions} secret pattern redacted).`
          : `Promoted "${outcome.value.title}" to Library & Artifacts.`;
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
  const waking = status === "starting" || status === "resting";
  const caption = session.loading
    ? "Checking machine…"
    : session.access?.ok === false
      ? session.access.message
      : status === "disabled"
        ? "Start an isolated cloud computer to watch live."
        : computerStateSentence({
            status,
            agentName: agent.name,
            restMinutes: computer?.restMinutes,
            usingNow: computer?.usingNow?.summary ?? null,
            opened: true,
          });

  return (
    <aside
      aria-label={`${agent.name}’s live machine`}
      data-orbit-machine-pane={agent.id}
      className="@container/machine flex h-full min-h-0 w-full flex-col bg-surface-1"
    >
      {/* Calm native-feeling monochrome top bar */}
      <header className="flex shrink-0 items-center gap-2.5 border-b border-hairline px-4 py-2.5">
        <AgentPresence avatar={agent.avatar} state={agent.status === "paused" ? "sleeping" : agent.state} size={24} still />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-ui font-medium text-foreground">{agent.name}</h2>
            {!runsOnMac ? (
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
                    status === "awake" ? "bg-success" : waking ? "bg-foreground/60" : "bg-muted-foreground/40",
                  )}
                />
                {status === "awake"
                  ? mode === "control"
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
            ) : null}
          </div>
          <p className="truncate text-micro text-muted-foreground">
            {runsOnMac ? "Connected Mac via Work" : "Isolated Linux sandbox"}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {!runsOnMac && status === "awake" ? (
            <SegmentedControl
              value={mode}
              onChange={(next) => {
                if (next === "control" && mode !== "control") takeControl();
                else if (next === "watch" && mode === "control") void handBack();
              }}
              options={[
                { value: "watch", label: "Watch" },
                { value: "control", label: "Control" },
              ]}
              ariaLabel="Desktop interaction mode"
              size="sm"
              className="hidden @[26rem]/machine:grid"
            />
          ) : null}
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

      {/* Compact live telemetry ribbon for cloud sandboxes */}
      {!runsOnMac ? (
        <div className="shrink-0 border-b border-hairline px-4 py-2">
          <SandboxTelemetryBar telemetry={telemetry} compact className="border-hairline bg-background" />
        </div>
      ) : null}

      {/* Four contextual tabs */}
      <Tabs
        value={tab}
        onValueChange={(next) => setTab(next as OrbitMachineTab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        <div className="shrink-0 border-b border-hairline px-4 py-2">
          <TabsList size="sm" className="grid w-full grid-cols-4">
            <TabsTrigger value="live" className="gap-1.5 text-caption">
              <Monitor className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Live View</span>
            </TabsTrigger>
            <TabsTrigger value="activity" className="gap-1.5 text-caption">
              <Activity className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Activity<span className="hidden @[34rem]/machine:inline"> &amp; Files</span>
              </span>
            </TabsTrigger>
            <TabsTrigger value="artifacts" className="gap-1.5 text-caption">
              <Layers className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">Artifacts</span>
            </TabsTrigger>
            <TabsTrigger value="audit" className="gap-1.5 text-caption">
              <ShieldCheck className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">
                Audit<span className="hidden @[34rem]/machine:inline"> &amp; Machine</span>
              </span>
            </TabsTrigger>
          </TabsList>
        </div>

        {/* 1. LIVE VIEW */}
        <TabsContent value="live" className="mt-0 flex min-h-0 flex-1 flex-col overflow-y-auto p-4">
          {runsOnMac ? (
            <div className="space-y-4">
              <div className="rounded-card border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] p-4">
                <div className="flex items-start gap-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-control border border-[hsl(var(--border-hairline))] bg-background text-foreground">
                    <Laptop className="size-4.5" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-ui font-medium text-foreground">Runs on your Mac</p>
                    <p className="mt-0.5 text-caption text-muted-foreground">
                      {agent.name} executes directly on your connected Mac via Alevr Work. Live step captures appear below as it operates.
                    </p>
                  </div>
                </div>
              </div>
              <WorkComputerSteps runId={terminalRunId} events={work.events} />
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              {session.error ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-field border border-destructive/20 bg-destructive/5 px-3.5 py-2.5 text-caption">
                  <span>{session.error}</span>
                  <Button type="button" size="sm" variant="outline" onClick={() => void session.refresh()}>
                    Check again
                  </Button>
                </div>
              ) : null}

              <div
                className={cn(
                  "overflow-hidden rounded-panel bg-muted transition-shadow duration-base ease-out-soft",
                  mode === "control" ? "ring-2 ring-primary" : "ring-1 ring-[hsl(var(--border-hairline))]",
                )}
              >
                {status === "awake" ? (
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
                ) : (
                  <ComputerPoster agent={agent} computer={computer} status={status} />
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-card border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] px-3.5 py-2.5">
                {mode === "control" ? (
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
                    <span className="truncate">{notice ?? caption}</span>
                  </p>
                )}

                <div className="flex shrink-0 items-center gap-1.5">
                  {status === "awake" ? (
                    mode === "control" ? (
                      <>
                        {teach.state.enabled && controlConnected && !teach.state.recording ? (
                          <Button type="button" size="sm" variant="ghost" loading={teach.busy === "start"} onClick={() => void teach.start()}>
                            {TEACH_UI_COPY.record}
                          </Button>
                        ) : null}
                        <Button type="button" size="sm" className="rounded-full px-3.5" loading={busy === "handback"} onClick={() => void handBack()}>
                          Hand back
                        </Button>
                      </>
                    ) : (
                      <>
                        {teach.state.enabled ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={takeoverState?.active === true}
                            onClick={() => takeControl({ record: true })}
                          >
                            {TEACH_UI_COPY.showItHow}
                          </Button>
                        ) : null}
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
                      </>
                    )
                  ) : !session.loading && session.access?.ok !== false && (status === "error" || status === "asleep" || status === "disabled") ? (
                    <Button type="button" size="sm" className="rounded-full px-3.5" loading={busy === "wake"} onClick={() => void runComputer("wake")}>
                      <Monitor className="size-3.5" aria-hidden="true" />
                      {status === "error" ? "Reconnect" : "Start machine"}
                    </Button>
                  ) : null}
                </div>
              </div>

              {mode !== "control" ? <TeachReviewCard teach={teach} /> : null}
              <WorkComputerSteps runId={terminalRunId} events={work.events} />
            </div>
          )}
        </TabsContent>

        {/* 2. ACTIVITY & FILES */}
        <TabsContent value="activity" className="mt-0 flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-4">
          <div className="flex shrink-0 items-center justify-between gap-2">
            <SegmentedControl
              value={activityView}
              onChange={setActivityView}
              options={[
                { value: "steps", label: "Steps & Diffs" },
                { value: "terminal", label: "Terminal" },
                { value: "files", label: "Workspace Files" },
              ]}
              ariaLabel={`Inspect ${agent.name}’s steps, terminal, or files`}
              size="sm"
            />
            {activityView === "files" && !runsOnMac ? (
              <AddFileButton
                busy={uploading}
                disabled={status !== "awake" && status !== "resting"}
                onFile={(file) => void addFile(file)}
              />
            ) : null}
          </div>

          <div className="relative min-h-0 flex-1">
            {activityView === "steps" ? (
              <SandboxActivityStream
                agentId={agent.id}
                agentName={agent.name}
                runId={terminalRunId}
                className="h-full"
              />
            ) : activityView === "terminal" ? (
              <div className="relative h-full min-h-[18rem]">
                <ComputerTerminal
                  agentId={agent.id}
                  agentName={agent.name}
                  runId={terminalRunId}
                  className="absolute inset-0"
                />
              </div>
            ) : (
              <div className="h-full overflow-y-auto rounded-panel border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] p-3.5">
                {runsOnMac ? (
                  <p className="flex items-center gap-2 text-caption text-muted-foreground">
                    <Folder className="size-4 shrink-0" aria-hidden="true" />
                    Files live in your granted Mac folders and appear under Artifacts once delivered.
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
            )}
          </div>
        </TabsContent>

        {/* 3. ARTIFACTS */}
        <TabsContent value="artifacts" className="mt-0 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          <section className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-caption font-medium text-foreground">Mission Deliverables</h3>
              {work.session ? (
                <span className="font-mono text-micro tabular-nums text-muted-foreground">
                  {work.documents.artifacts?.length ?? producedArtifacts.length} saved
                </span>
              ) : null}
            </div>
            {work.session ? (
              <WorkDocuments list={work.documents} fromEvents={producedArtifacts} />
            ) : (
              <div className="rounded-card border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] p-4 text-caption text-muted-foreground">
                Deliverables produced by {agent.name}’s missions (documents, spreadsheets, decks, sites) appear here with verified downloads.
              </div>
            )}
          </section>

          {!runsOnMac && folder && folder.entries.some((e) => e.type === "file") ? (
            <section className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-caption font-medium text-foreground">
                  <Sparkles className="size-3.5 text-muted-foreground" aria-hidden="true" />
                  Promote from Sandbox to Chat / Library
                </h3>
              </div>
              <div className="rounded-card border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] p-3">
                <FilesBrowser
                  agentId={agent.id}
                  folder={folder}
                  loading={filesLoading}
                  error={filesError}
                  promotingPath={promotingPath}
                  onPromote={(path) => void promoteFile(path)}
                  onOpenFolder={(path) => void loadFolder(path)}
                />
              </div>
            </section>
          ) : null}
        </TabsContent>

        {/* 4. AUDIT & MACHINE */}
        <TabsContent value="audit" className="mt-0 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
          {!runsOnMac ? (
            <>
              <section className="space-y-2.5">
                <h3 className="text-caption font-medium text-foreground">Sandbox Telemetry</h3>
                <SandboxTelemetryBar
                  telemetry={telemetry}
                  className="border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))]"
                />
              </section>

              <section className="space-y-2.5">
                <h3 className="text-caption font-medium text-foreground">Isolation &amp; Lifecycle Controls</h3>
                <div className="rounded-card border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] p-3">
                  <SandboxControlsBar
                    agentId={agent.id}
                    agentName={agent.name}
                    telemetry={telemetry}
                    egressPolicy={egressPolicy}
                    onChanged={() => {
                      void session.refresh();
                      void refreshTelemetry();
                    }}
                    onOpenAudit={() => setTab("audit")}
                  />
                </div>
              </section>

              <section className="space-y-2.5">
                <SandboxAuditView
                  agentId={agent.id}
                  agentName={agent.name}
                  active={tab === "audit"}
                  compact
                />
              </section>
            </>
          ) : (
            <div className="rounded-card border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] p-4 text-caption text-muted-foreground">
              <p className="flex items-center gap-2 font-medium text-foreground">
                <Terminal className="size-4" aria-hidden="true" />
                Mac Host Security
              </p>
              <p className="mt-1">
                {agent.name} executes through your paired Mac host rather than a cloud sandbox. Manage folder grants, shell access, and screen control in Settings → Devices.
              </p>
            </div>
          )}
        </TabsContent>
      </Tabs>
    </aside>
  );
}
