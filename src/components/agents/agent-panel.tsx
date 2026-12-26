"use client";

import * as React from "react";
import { toast } from "sonner";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CalendarClock, ChevronRight, Monitor, Plus, X } from "@/components/ui/icons";
import { SandboxAuditDrawer } from "@/components/agents/sandbox-audit-drawer";
import { AgentPresence } from "@/components/agents/agent-presence";
import { AgentFaceStudio } from "@/components/agents/agent-face-studio";
import { formatLocalWhen, localStateSentence } from "@/components/agents/agent-bits";
import { useAgentDetail } from "@/components/agents/use-agents";
import { useCostConfirmation } from "@/components/agents/confirm-cost-dialog";
import { AgentGoalRow } from "@/components/agents/agent-goal-row";
import { AgentLogins } from "@/components/agents/agent-logins";
import {
  advanceGoal,
  announceAgentsChanged,
  computerAction,
  createRoutine,
  decideIdea,
  deleteNote,
  keepNote,
  retireAgent,
  setAgentMemoryAccess,
  setComputerPolicy,
  type ComputerPolicySetting,
  updateAgent,
  updateGoal,
  updateRoutine,
} from "@/components/agents/agents-transport";
import type { ClientAgentDetail, ClientAgentIdea } from "@/lib/agents/types";
import {
  AGENT_EXECUTION_TARGETS,
  AGENT_NOTIFY_LEVELS,
  AGENT_NOTIFY_META,
  agentNotifyLevel,
  type AgentExecutionTarget,
  type AgentNotifyLevel,
  type AgentRoutineCadence,
} from "@/lib/agents/domain";
import { ModelPicker } from "@/components/agents/agent-profile-fields";
import { useOptionalApp } from "@/components/app/app-provider";
import { CLOUD_WORKER_DOWN_MESSAGE, macChoiceSaves, preferredHostGone, runsOnHostLabel } from "@/components/agents/thread-agent-state";
import { useWorkHosts } from "./use-work-hosts";
import { MAX_MEMBER_BUDGET_MICRO_USD } from "@/lib/agents/budget";
import { describeBudgetLine, type BudgetLine } from "@/lib/budgets";
import type { WorkPermissionPolicy } from "@/lib/work/domain";
import { cn } from "@/lib/utils";
import { AGENT_MEMORY_ACCESS, AGENT_MEMORY_ACCESS_META, DEFAULT_AGENT_MEMORY_ACCESS } from "@/lib/memory-scope";
import { AGENT_STATE_NAMES, PRODUCT_NAME } from "@/lib/brand/names";
import { COMPUTER_POLICY_CONTROL_LABEL } from "@/lib/computer/access-copy";

/**
 * `profile` is the agent's settings panel in the chat's side slot; `machine` is
 * the Split-Canvas Live Machine Pane; `computer` is preserved for full-screen /
 * desktop deep links (`?agent=computer`).
 */
export type AgentPanelTab = "profile" | "machine" | "computer";

/** Old links said `now`, `setup`, `goals`…: every one of them now means the profile. */
export function normalizeAgentPanelTab(raw: string | null | undefined): AgentPanelTab | null {
  if (!raw) return null;
  if (raw === "machine") return "machine";
  if (raw === "computer") return "computer";
  return "profile";
}

/** Composer focus, for "Message": the profile's one invitation is to talk. */
export const COMPOSER_FOCUS_EVENT = "juno:composer-focus";

const ASKS_COPY: Record<WorkPermissionPolicy, string> = {
  conservative: "Asks before anything that changes something.",
  balanced: "Works on its own and asks before anything important.",
  permissive: "Just does it, and still asks before sending, paying or deleting.",
};

const APPROVAL_OPTIONS: readonly { value: WorkPermissionPolicy; label: string }[] = [
  { value: "conservative", label: "Always ask" },
  { value: "balanced", label: "Balanced" },
  { value: "permissive", label: "Autonomous" },
];

const QUICK_SCHEDULES: readonly { cadence: AgentRoutineCadence; label: string; detail: string }[] = [
  { cadence: "daily", label: "Daily", detail: "Every day at 9:00 AM" },
  { cadence: "weekdays", label: "Weekdays", detail: "Mon–Fri at 9:00 AM" },
  { cadence: "weekly", label: "Weekly", detail: "Mondays at 9:00 AM" },
];

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

/**
 * Effortless 3-second Agent Settings panel:
 * Name, What it does / Instructions, and Schedule right at the top;
 * Model, Approvals, Connected Apps, Sandbox/Computer, Memory, Budget, and Retire
 * tucked cleanly inside a single collapsed `Advanced settings` disclosure.
 */
export function AgentPanel({
  agentId,
  onClose,
  onOpenComputer,
  initialDetail,
}: {
  agentId: string;
  onClose: () => void;
  onOpenComputer?: () => void;
  initialDetail?: ClientAgentDetail | null;
}) {
  const { detail, error, refresh } = useAgentDetail(agentId, initialDetail ?? null);

  return (
    <aside
      aria-label={detail ? `${detail.agent.name}’s settings` : "Agent settings"}
      className="relative flex h-full w-full flex-col bg-background"
    >
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        onClick={onClose}
        aria-label="Close settings"
        className="absolute right-3 top-3 z-10 text-muted-foreground hover:text-foreground"
      >
        <X className="size-4" aria-hidden="true" />
      </Button>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {error && !detail ? (
          <div className="p-6">
            <LoadError title="Couldn’t load this agent" description={error} onRetry={refresh} />
          </div>
        ) : !detail ? (
          <div className="flex flex-col items-center gap-4 px-6 pt-14" role="status" aria-label="Loading settings">
            <Skeleton className="size-16 rounded-full" />
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (
          <AgentProfile detail={detail} onChanged={refresh} onClose={onClose} onOpenComputer={onOpenComputer} />
        )}
      </div>
    </aside>
  );
}

export function AgentProfile({
  detail,
  onChanged,
  onClose,
  onOpenComputer,
}: {
  detail: ClientAgentDetail;
  onChanged: () => void;
  onClose?: () => void;
  onOpenComputer?: () => void;
}) {
  const { agent } = detail;
  const [confirm, setConfirm] = React.useState<null | "retire" | "computer-off" | "computer-on">(null);
  const [auditOpen, setAuditOpen] = React.useState(false);
  const [studio, setStudio] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [addingSchedule, setAddingSchedule] = React.useState(false);

  // Fast 3-second core fields: Name + What it does / Instructions
  const [nameDraft, setNameDraft] = React.useState(agent.name);
  const [instructionsDraft, setInstructionsDraft] = React.useState(agent.instructions || agent.role || "");
  React.useEffect(() => {
    setNameDraft(agent.name);
    setInstructionsDraft(agent.instructions || agent.role || "");
  }, [agent.id, agent.name, agent.instructions, agent.role]);

  const nameId = React.useId();
  const instructionsId = React.useId();

  const coreDirty =
    nameDraft.trim() !== agent.name.trim() ||
    instructionsDraft.trim() !== (agent.instructions || agent.role || "").trim();

  const activeGoals = detail.goals.filter(
    (goal) => goal.status === "active" || goal.status === "unverified" || (goal.status === "paused" && (goal.blockers?.length ?? 0) > 0)
  );
  const needsYou = agent.state === "waiting" || agent.needsYou > 0;
  const task = agent.task;
  const computer = detail.computerConfigured ? detail.computer ?? null : null;
  const computerAccess = detail.computerAccess ?? (detail.computerConfigured ? { ok: true, reason: null, message: null, upgradePlan: null } : null);
  const computerOpen = computerAccess?.ok === true;
  const hasComputer = !!computer && computer.status !== "disabled";
  const runsOnMac = agent.executionTarget === "mac";
  const canGetComputer = computerOpen && !hasComputer && !runsOnMac;
  const computerPolicy: ComputerPolicySetting = agent.computerPolicy ?? "ask";
  const notify = agentNotifyLevel(agent.notify);
  const pendingNotes = detail.pendingNotes ?? [];
  const hasApp = useOptionalApp() !== null;

  const act = async (key: string, fn: () => Promise<{ kind: string; message?: string }>) => {
    setBusy(key);
    const res = await fn();
    setBusy(null);
    if (res.kind === "failed") {
      toast.error(res.message ?? "That didn’t work. Try again.");
      return false;
    }
    announceAgentsChanged();
    onChanged();
    return true;
  };

  const saveCore = async (event?: React.FormEvent) => {
    event?.preventDefault();
    const trimmedName = nameDraft.trim();
    if (!trimmedName) {
      toast.error("Give your agent a name.");
      return;
    }
    if (!coreDirty || busy === "core") return;
    const trimmedInstructions = instructionsDraft.trim();
    const ok = await act("core", () =>
      updateAgent(agent.id, {
        name: trimmedName,
        instructions: trimmedInstructions,
      }),
    );
    if (ok) toast.success("Saved.");
  };

  const addQuickSchedule = async (cadence: AgentRoutineCadence) => {
    const prompt = instructionsDraft.trim() || agent.role.trim() || `Run ${agent.name}’s scheduled check.`;
    const ok = await act(`sched-${cadence}`, () =>
      createRoutine(agent.id, {
        name: `${agent.name} (${cadence})`,
        instructions: prompt,
        cadence,
        hour: 9,
        minute: 0,
        ...(cadence === "weekly" ? { weekday: 1 } : {}),
        timezone: browserTimezone(),
      }),
    );
    if (ok) {
      setAddingSchedule(false);
      toast.success("Schedule added.");
    }
  };

  const message = () => {
    onClose?.();
    window.dispatchEvent(new CustomEvent(COMPOSER_FOCUS_EVENT));
  };

  const showInChat = () => {
    onClose?.();
    const panels = Array.from(document.querySelectorAll<HTMLElement>("[data-work-run-panel]"));
    const el = panels.find((panel) => panel.dataset.workRunPanel === task?.sessionId) ?? panels[0];
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <div className="px-6 pb-10 pt-10">
      {/* Compact identity header */}
      <header className="flex items-center gap-3.5 pr-8">
        <button
          type="button"
          onClick={() => setStudio(true)}
          className="group relative shrink-0 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`${agent.name}’s appearance`}
        >
          <AgentPresence
            avatar={agent.avatar}
            state={agent.state}
            size={52}
            haloScale={1.7}
            gaze
            className="transition-transform duration-base ease-spring group-hover:scale-[1.04] group-active:scale-[0.98] motion-reduce:transform-none"
          />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate font-sans text-title font-medium tracking-[-0.02em] text-foreground">
            {agent.name}
          </h2>
          <p className="truncate text-caption text-muted-foreground">
            {agent.status === "paused" ? "Paused" : agent.role.trim() || "Personal agent"}
          </p>
        </div>
        <Button type="button" size="sm" variant="outline" className="shrink-0 rounded-full px-3.5" onClick={message}>
          Message
        </Button>
      </header>

      <div className="mt-7 space-y-6">
        {/* Live task banner (only when working or waiting on you) */}
        {needsYou || task ? (
          <Section title={needsYou ? AGENT_STATE_NAMES.needsAnswer : "Working on"}>
            <div className="rounded-card border border-hairline bg-surface-1 px-3.5 py-2.5">
              <p className={cn("text-ui", needsYou ? "font-medium text-status-needs-you-ink" : "text-foreground")}>
                {task?.title ?? localStateSentence(agent, agent.state)}
              </p>
              <button
                type="button"
                onClick={showInChat}
                className="mt-1 text-caption text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                {needsYou ? "Answer in chat" : "Show in chat"}
              </button>
            </div>
          </Section>
        ) : null}

        {/* 1 & 2. Core 3-second Setup: Name + What it does / Instructions */}
        <form onSubmit={(e) => void saveCore(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor={nameId} className="block text-caption font-medium text-muted-foreground">
              Name
            </label>
            <Input
              id={nameId}
              value={nameDraft}
              maxLength={60}
              onChange={(e) => setNameDraft(e.target.value)}
              placeholder="Agent name"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor={instructionsId} className="block text-caption font-medium text-muted-foreground">
              What it does
            </label>
            <Textarea
              id={instructionsId}
              rows={4}
              value={instructionsDraft}
              onChange={(e) => setInstructionsDraft(e.target.value)}
              placeholder="Describe what this agent should handle, its tone, or any rules to follow…"
              className="resize-none"
            />
          </div>

          {coreDirty ? (
            <div className="flex items-center justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy === "core"}
                onClick={() => {
                  setNameDraft(agent.name);
                  setInstructionsDraft(agent.instructions || agent.role || "");
                }}
              >
                Reset
              </Button>
              <Button type="submit" size="sm" className="rounded-full px-4" loading={busy === "core"}>
                Save changes
              </Button>
            </div>
          ) : null}
        </form>

        {/* 3. Schedule */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-caption font-medium text-muted-foreground">Schedule</h3>
            <button
              type="button"
              onClick={() => setAddingSchedule((v) => !v)}
              className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>{addingSchedule ? "Done" : "Add"}</span>
            </button>
          </div>

          {detail.routines.length > 0 ? (
            <ul className="overflow-hidden rounded-card border border-hairline bg-surface-1">
              {detail.routines.map((routine) => (
                <li
                  key={routine.id}
                  className="flex items-center gap-3 border-b border-hairline px-3.5 py-2.5 last:border-b-0"
                >
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-ui", routine.enabled ? "text-foreground" : "text-muted-foreground")}>
                      {routine.name}
                    </span>
                    <span className="block truncate text-caption text-muted-foreground">
                      {routine.enabled
                        ? routine.nextRunAt
                          ? `${routine.schedule} · Next ${formatLocalWhen(new Date(routine.nextRunAt), new Date())}`
                          : routine.schedule
                        : "Paused"}
                    </span>
                  </span>
                  <Switch
                    checked={routine.enabled}
                    disabled={busy === routine.id}
                    onCheckedChange={(on) => void act(routine.id, () => updateRoutine(routine.id, on))}
                    aria-label={`${routine.enabled ? "Pause" : "Resume"} ${routine.name}`}
                  />
                </li>
              ))}
            </ul>
          ) : !addingSchedule ? (
            <p className="text-caption text-muted-foreground">Runs only when you message it.</p>
          ) : null}

          {addingSchedule ? (
            <div className="grid grid-cols-3 gap-1.5 pt-1">
              {QUICK_SCHEDULES.map((item) => (
                <button
                  key={item.cadence}
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void addQuickSchedule(item.cadence)}
                  className="flex flex-col items-start rounded-card border border-hairline bg-surface-1 px-2.5 py-2 text-left transition-colors duration-fast hover:bg-accent disabled:opacity-50"
                >
                  <span className="flex items-center gap-1 text-caption font-medium text-foreground">
                    <CalendarClock className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    {item.label}
                  </span>
                  <span className="mt-0.5 text-micro text-muted-foreground">{item.detail}</span>
                </button>
              ))}
            </div>
          ) : null}
        </section>

        <IdeasSection detail={detail} onChanged={onChanged} />

        {activeGoals.length > 0 ? (
          <Section title="Working toward">
            <ul className="space-y-4">
              {activeGoals.map((goal) => (
                <AgentGoalRow
                  key={goal.id}
                  goal={goal}
                  busy={busy === goal.id}
                  onAchieved={() => void act(goal.id, () => updateGoal(agent.id, goal.id, { status: "achieved" }))}
                  onAdvance={() => void act(goal.id, () => advanceGoal(agent.id, goal.id))}
                />
              ))}
            </ul>
          </Section>
        ) : null}

        {/* Single collapsed Advanced settings disclosure */}
        <details className="group border-t border-hairline pt-5">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-control py-1 text-ui font-medium text-foreground select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <span>
              <span className="block text-ui font-medium text-foreground">Advanced settings</span>
              <span className="block text-caption font-normal text-muted-foreground">
                Model, approvals, apps, computer &amp; retire
              </span>
            </span>
            <ChevronRight
              className="size-4 shrink-0 text-muted-foreground transition-transform duration-fast group-open:rotate-90"
              aria-hidden="true"
            />
          </summary>

          <div className="mt-6 space-y-8">
            <Section title="What it thinks with">
              {hasApp ? (
                <ModelPicker
                  model={agent.model}
                  reasoningEffort={agent.reasoningEffort}
                  onChange={(next) => {
                    if (busy === "model") return;
                    void act("model", () => updateAgent(agent.id, next));
                  }}
                />
              ) : (
                <p className="text-body text-foreground">{agent.model ?? "Your default"}</p>
              )}
              <p className="mt-2 text-caption text-muted-foreground">
                Its tasks use this model, and so do its replies here unless you pick another one for a message.
              </p>
            </Section>

            <Section title="How much it asks">
              <SegmentedControl<WorkPermissionPolicy>
                value={agent.approvalMode}
                onChange={(next) => {
                  if (next === agent.approvalMode || busy === "approval") return;
                  void act("approval", () => updateAgent(agent.id, { approvalMode: next }));
                }}
                options={APPROVAL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                ariaLabel={`Approval mode for ${agent.name}`}
                size="sm"
                columns="content"
                optionClassName="whitespace-nowrap text-caption"
              />
              <p className="mt-2 text-caption text-muted-foreground">{ASKS_COPY[agent.approvalMode]}</p>
            </Section>

            <Section title="When it tells you">
              <p className="text-body text-foreground">{AGENT_NOTIFY_META[notify].label}</p>
              <div className="mt-2">
                <SegmentedControl<AgentNotifyLevel>
                  value={notify}
                  onChange={(next) => {
                    if (next === notify || busy === "notify") return;
                    void act("notify", () => updateAgent(agent.id, { notify: next }));
                  }}
                  options={AGENT_NOTIFY_LEVELS.map((value) => ({ value, label: AGENT_NOTIFY_META[value].short }))}
                  ariaLabel={`When ${agent.name} notifies you`}
                  size="sm"
                  columns="content"
                  optionClassName="whitespace-nowrap text-caption"
                />
              </div>
            </Section>

            {agent.connectorIds.length > 0 || hasComputer || computerAccess ? (
              <Section title="What it can use">
                <ul className="space-y-3">
                  {computerAccess && !computerOpen ? (
                    <li className="flex items-center gap-3">
                      <Monitor className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 text-ui text-muted-foreground">
                        {computerAccess.message}
                        {computerAccess.reason === "plan" && computerAccess.upgradePlan ? (
                          <>
                            {" "}
                            <Link href="/upgrade" className="text-foreground underline-offset-4 hover:underline">
                              See plans
                            </Link>
                          </>
                        ) : null}
                      </span>
                      {hasComputer ? (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-muted-foreground"
                          onClick={() => setConfirm("computer-off")}
                        >
                          Delete computer
                        </Button>
                      ) : null}
                    </li>
                  ) : null}
                  {computerOpen ? (
                    <li className="space-y-2">
                      <div className="flex items-center gap-3">
                        <Monitor className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="block text-body text-foreground">{hasComputer ? "Its own computer" : "A computer of its own"}</span>
                          <span className="block text-ui text-muted-foreground">
                            {hasComputer
                              ? computerWords(computer!.status)
                              : runsOnMac
                                ? MAC_AGENT_NO_COMPUTER_LINE
                                : computerPolicyWords(computerPolicy)}
                          </span>
                        </span>
                        {hasComputer && onOpenComputer ? (
                          <Button type="button" size="sm" variant="outline" className="rounded-full" onClick={onOpenComputer}>
                            Open
                          </Button>
                        ) : null}
                        {hasComputer ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="text-muted-foreground"
                            onClick={() => setAuditOpen(true)}
                          >
                            Audit
                          </Button>
                        ) : null}
                        {hasComputer ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            className="text-muted-foreground"
                            onClick={() => setConfirm("computer-off")}
                          >
                            Delete computer
                          </Button>
                        ) : null}
                        {canGetComputer ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="rounded-full"
                            loading={busy === "computer"}
                            onClick={() => setConfirm("computer-on")}
                          >
                            Give it one
                          </Button>
                        ) : null}
                      </div>
                      {runsOnMac ? (
                        hasComputer ? (
                          <p className="pl-7 text-ui text-muted-foreground">{MAC_AGENT_COMPUTER_LINE}</p>
                        ) : null
                      ) : (
                        <div className="flex items-center gap-3 pl-7">
                          <span className="min-w-0 flex-1 text-ui text-muted-foreground">Its tasks may use it</span>
                          <SegmentedControl<ComputerPolicySetting>
                            value={computerPolicy}
                            onChange={(next) => {
                              if (next === computerPolicy) return;
                              void act("computer-policy", () => setComputerPolicy(agent.id, next));
                            }}
                            options={(["off", "ask", "allowed"] as const).map((value) => ({
                              value,
                              label: COMPUTER_POLICY_CONTROL_LABEL[value],
                            }))}
                            ariaLabel={`Whether ${agent.name}’s tasks may use its computer`}
                            size="sm"
                            columns="content"
                            optionClassName="whitespace-nowrap text-caption"
                          />
                        </div>
                      )}
                    </li>
                  ) : null}
                  {agent.connectorIds.map((id) => (
                    <li key={id} className="group flex items-center gap-3">
                      <span className="min-w-0 flex-1 text-body text-foreground">{appName(id)}</span>
                      <button
                        type="button"
                        disabled={busy === `app-${id}`}
                        onClick={() =>
                          void act(`app-${id}`, () =>
                            updateAgent(agent.id, { connectorIds: agent.connectorIds.filter((c) => c !== id) })
                          )
                        }
                        className="text-ui text-muted-foreground opacity-0 transition-opacity duration-fast ease-out-soft hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 coarse:opacity-100"
                      >
                        Remove
                      </button>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}

            {computerOpen && hasComputer && !runsOnMac ? <AgentLogins agentId={agent.id} agentName={agent.name} /> : null}

            {detail.notes.length > 0 || pendingNotes.length > 0 ? (
              <Section title="What it knows">
                {pendingNotes.length > 0 ? (
                  <div className={detail.notes.length > 0 ? "mb-5" : undefined}>
                    <p className="text-ui text-muted-foreground">
                      {`Learned in its tasks. ${agent.name} uses ${pendingNotes.length === 1 ? "this" : "these"} only once you keep ${pendingNotes.length === 1 ? "it" : "them"}.`}
                    </p>
                    <ul className="mt-2 space-y-2.5">
                      {pendingNotes.map((note) => (
                        <li key={note.id} className="flex items-start gap-3" data-pending-note={note.id}>
                          <p className="min-w-0 flex-1 text-body text-foreground">{note.content}</p>
                          <span className="flex shrink-0 items-center gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="rounded-full"
                              loading={busy === `keep-${note.id}`}
                              disabled={busy === note.id}
                              onClick={() => void act(`keep-${note.id}`, () => keepNote(agent.id, note.id))}
                            >
                              Keep
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="text-muted-foreground"
                              loading={busy === note.id}
                              disabled={busy === `keep-${note.id}`}
                              onClick={() => void act(note.id, () => deleteNote(agent.id, note.id))}
                            >
                              Forget
                            </Button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                {detail.notes.length > 0 ? (
                  <ul className="space-y-2.5">
                    {detail.notes.map((note) => (
                      <li key={note.id} className="group flex items-start gap-3">
                        <p className="min-w-0 flex-1 text-body text-foreground">{note.content}</p>
                        <button
                          type="button"
                          disabled={busy === note.id}
                          onClick={() => void act(note.id, () => deleteNote(agent.id, note.id))}
                          aria-label="Forget this"
                          className="mt-0.5 shrink-0 rounded-sm p-0.5 text-muted-foreground opacity-0 transition-opacity duration-fast ease-out-soft hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 coarse:opacity-100"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </Section>
            ) : null}

            <RunsOnSection
              agent={agent}
              busy={busy === "runs-on"}
              onSave={(patch) => act("runs-on", () => updateAgent(agent.id, patch))}
            />

            <Section title="What it may remember about you">
              <div role="radiogroup" aria-label={`What ${agent.name} may read of your memory`} className="flex flex-col gap-1">
                {AGENT_MEMORY_ACCESS.map((access) => {
                  const current = (agent.memoryAccess ?? DEFAULT_AGENT_MEMORY_ACCESS) === access;
                  return (
                    <button
                      key={access}
                      type="button"
                      role="radio"
                      aria-checked={current}
                      disabled={busy === "memory"}
                      data-memory-access={access}
                      onClick={() => {
                        if (!current) void act("memory", () => setAgentMemoryAccess(agent.id, access));
                      }}
                      className={cn(
                        "-mx-2 rounded-control px-2 py-1.5 text-left transition-colors duration-fast ease-out-soft hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        current && "bg-secondary/60"
                      )}
                    >
                      <span className={cn("block text-body", current ? "font-medium text-foreground" : "text-foreground")}>
                        {AGENT_MEMORY_ACCESS_META[access].label}
                      </span>
                      <span className="block text-ui text-muted-foreground">{AGENT_MEMORY_ACCESS_META[access].description}</span>
                    </button>
                  );
                })}
              </div>
              <p className="mt-2 text-ui text-muted-foreground">Its own notes stay its own either way.</p>
            </Section>

            {detail.budget ? (
              <BudgetSection
                name={agent.name}
                line={detail.budget}
                busy={busy === "budget"}
                onSave={(budgetMicroUsd) => act("budget", () => updateAgent(agent.id, { budgetMicroUsd }))}
              />
            ) : null}

            <div className="flex items-center gap-2 border-t border-hairline pt-4">
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="rounded-full"
                loading={busy === "pause"}
                onClick={() =>
                  void act("pause", () =>
                    updateAgent(agent.id, { status: agent.status === "paused" ? "active" : "paused" })
                  )
                }
              >
                {agent.status === "paused" ? "Resume" : "Pause"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="danger-hover rounded-full text-muted-foreground"
                onClick={() => setConfirm("retire")}
              >
                Retire agent
              </Button>
            </div>
          </div>
        </details>
      </div>

      <AgentFaceStudio agent={agent} open={studio} onOpenChange={setStudio} onSaved={() => onChanged()} />
      <SandboxAuditDrawer agentId={agent.id} agentName={agent.name} open={auditOpen} onOpenChange={setAuditOpen} />

      <ConfirmDialog
        open={confirm !== null}
        onOpenChange={(open) => !open && setConfirm(null)}
        tone={confirm === "computer-on" ? "default" : "destructive"}
        title={
          confirm === "retire"
            ? `Retire ${agent.name}?`
            : confirm === "computer-on"
              ? `Give ${agent.name} a computer?`
              : `Delete ${agent.name}’s computer?`
        }
        description={
          confirm === "retire"
            ? "Its routines stop and it leaves your agents. This conversation stays in your history."
            : confirm === "computer-on"
              ? "It gets a private desktop on your server, and its tasks start it on their own. What it signs in to and the files it keeps stay there between tasks, until you reset or delete it."
              : "The computer is deleted, with everything it signed in to and every file on it."
        }
        confirmLabel={confirm === "retire" ? "Retire" : confirm === "computer-on" ? "Give it one" : "Delete computer"}
        onConfirm={() => {
          const which = confirm;
          setConfirm(null);
          if (which === "retire") {
            void act("retire", () => retireAgent(agent.id)).then((ok) => {
              if (ok) window.location.assign("/agents");
            });
          } else if (which === "computer-on") {
            void act("computer", () => computerAction(agent.id, "enable"));
          } else {
            void act("computer", () => computerAction(agent.id, "disable"));
          }
        }}
      />
    </div>
  );
}

function BudgetSection({
  name,
  line,
  busy,
  onSave,
}: {
  name: string;
  line: BudgetLine;
  busy: boolean;
  onSave: (budgetMicroUsd: number | null) => Promise<boolean>;
}) {
  const current = line.ceilingMicroUsd == null ? "" : (line.ceilingMicroUsd / 1_000_000).toFixed(2);
  const [draft, setDraft] = React.useState(current);
  React.useEffect(() => setDraft(current), [current]);
  const parsed = draft.trim() === "" ? null : Number(draft);
  const valid = parsed === null || (Number.isFinite(parsed) && parsed >= 0 && parsed <= MAX_MEMBER_BUDGET_MICRO_USD / 1_000_000);
  const dirty = draft.trim() !== current;
  const id = React.useId();
  return (
    <Section title="What it may spend">
      <p className="font-mono text-caption tabular-nums text-muted-foreground">{describeBudgetLine(line)}</p>
      <form
        className="mt-3 flex items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid || !dirty) return;
          void onSave(parsed === null ? null : Math.round(parsed * 1_000_000));
        }}
      >
        <div className="min-w-0 flex-1">
          <label htmlFor={id} className="text-ui text-muted-foreground">
            Weekly cap, US dollars
          </label>
          <Input
            id={id}
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={draft}
            placeholder="No cap of its own"
            onChange={(event) => setDraft(event.target.value)}
            className="mt-1"
            aria-invalid={!valid || undefined}
          />
        </div>
        <Button type="submit" size="sm" variant="outline" className="rounded-full" disabled={!valid || !dirty} loading={busy}>
          Save
        </Button>
      </form>
      <p className="mt-1.5 text-caption text-muted-foreground">
        {valid
          ? `${name} stops when this or your account’s own limit runs out, whichever comes first.`
          : "Leave it empty, or enter an amount up to $2,000."}
      </p>
    </Section>
  );
}

const RUNS_ON_COPY: Record<AgentExecutionTarget, { label: string; description: string }> = {
  cloud: { label: "Cloud", description: "Works with your laptop closed." },
  mac: { label: "Your Mac", description: `Needs the ${PRODUCT_NAME} Mac app open. If your Mac is offline, tasks don’t start.` },
};

const RUNS_ON_MESSAGE = {
  noMac: `No Mac is set up yet. Open the ${PRODUCT_NAME} Mac app and turn on Allow ${PRODUCT_NAME} Work on this Mac.`,
  anyMac: "Any of your Macs",
  checking: "Checking your Macs…",
  retry: "Try again",
  goneMac: "The Mac it used is no longer connected, so its tasks go to any of your Macs. Pick one to keep them on it.",
  pickMac: "Pick the Mac it should use.",
} as const;

function RunsOnSection({
  agent,
  busy,
  onSave,
}: {
  agent: ClientAgentDetail["agent"];
  busy: boolean;
  onSave: (patch: { executionTarget?: AgentExecutionTarget; preferredHostId?: string | null }) => Promise<boolean>;
}) {
  const target: AgentExecutionTarget = agent.executionTarget ?? "cloud";
  const [choosingMac, setChoosingMac] = React.useState(false);
  const showMacs = target === "mac" || choosingMac;
  const { state: hostsState, retry } = useWorkHosts(showMacs);
  const preferredHostId = agent.preferredHostId ?? null;

  const chooseMac = (id: string | null) => {
    if (target === "mac") {
      if (id !== preferredHostId) void onSave({ preferredHostId: id });
      return;
    }
    void onSave({ executionTarget: "mac", preferredHostId: id }).then((saved) => {
      if (saved) setChoosingMac(false);
    });
  };

  return (
    <Section title="Runs on">
      <div role="radiogroup" aria-label={`Where ${agent.name}’s tasks run`} className="flex flex-col gap-1">
        {AGENT_EXECUTION_TARGETS.map((option) => {
          const current = target === option;
          return (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={current}
              disabled={busy}
              data-execution-target={option}
              onClick={() => {
                if (current) return;
                void onSave({ executionTarget: option }).then((saved) => {
                  setChoosingMac(!saved && option === "mac");
                });
              }}
              className={cn(
                "-mx-2 rounded-control px-2 py-1.5 text-left transition-colors duration-fast ease-out-soft hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                current && "bg-secondary/60"
              )}
            >
              <span className={cn("block text-body", current ? "font-medium text-foreground" : "text-foreground")}>
                {RUNS_ON_COPY[option].label}
              </span>
              <span className="block text-ui text-muted-foreground">{RUNS_ON_COPY[option].description}</span>
            </button>
          );
        })}
      </div>
      {target === "cloud" && agent.cloudWorkAvailable === false ? (
        <p className="mt-2 text-ui font-medium text-[hsl(var(--attention))]" role="status">
          {CLOUD_WORKER_DOWN_MESSAGE}
        </p>
      ) : null}
      {showMacs ? (
        hostsState.kind === "loading" ? (
          <p className="mt-2 text-ui text-muted-foreground" role="status" aria-live="polite">
            {RUNS_ON_MESSAGE.checking}
          </p>
        ) : hostsState.kind === "failed" ? (
          <p className="mt-2 flex flex-wrap items-baseline gap-x-2 text-ui text-[hsl(var(--attention))]" role="alert">
            <span>{hostsState.message}</span>
            <button
              type="button"
              onClick={retry}
              className="rounded-sm font-medium text-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {RUNS_ON_MESSAGE.retry}
            </button>
          </p>
        ) : hostsState.hosts.length === 0 ? (
          <p className="mt-2 text-ui text-[hsl(var(--attention))]" role="status">
            {RUNS_ON_MESSAGE.noMac}
          </p>
        ) : (
          <>
            {target === "mac" && preferredHostGone(preferredHostId, hostsState.hosts) ? (
              <p className="mt-2 text-ui text-[hsl(var(--attention))]" role="status">
                {RUNS_ON_MESSAGE.goneMac}
              </p>
            ) : null}
            {target !== "mac" ? <p className="mt-2 text-ui text-muted-foreground">{RUNS_ON_MESSAGE.pickMac}</p> : null}
            <div role="radiogroup" aria-label={`Which Mac ${agent.name} uses`} className="mt-2 flex flex-col gap-1">
              {[null, ...hostsState.hosts].map((host) => {
                const id = host?.id ?? null;
                const effective = preferredHostGone(preferredHostId, hostsState.hosts) ? null : preferredHostId;
                const current = target === "mac" && effective === id;
                const state = host ? runsOnHostLabel(host) : null;
                if (host === null && hostsState.hosts.length < 2 && !current) return null;
                return (
                  <button
                    key={id ?? "any"}
                    type="button"
                    role="radio"
                    aria-checked={current}
                    disabled={busy}
                    data-preferred-host={id ?? "any"}
                    onClick={() => {
                      if (macChoiceSaves({ target, storedPreferredHostId: preferredHostId, choice: id })) chooseMac(id);
                    }}
                    className={cn(
                      "-mx-2 flex items-baseline gap-2 rounded-control px-2 py-1.5 text-left transition-colors duration-fast ease-out-soft hover:bg-secondary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      current && "bg-secondary/60"
                    )}
                  >
                    <span className={cn("min-w-0 flex-1 truncate text-body text-foreground", current && "font-medium")} translate={host ? "no" : undefined}>
                      {host ? host.displayName : RUNS_ON_MESSAGE.anyMac}
                    </span>
                    {state ? <span className="shrink-0 text-ui text-muted-foreground">{state}</span> : null}
                  </button>
                );
              })}
            </div>
          </>
        )
      ) : null}
    </Section>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <h3 className="mb-3 text-caption font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function IdeasSection({ detail, onChanged }: { detail: ClientAgentDetail; onChanged: () => void }) {
  const { agent, ideas } = detail;
  const [busy, setBusy] = React.useState<string | null>(null);
  const { ask, dialog } = useCostConfirmation();

  const decide = async (idea: ClientAgentIdea, action: "start" | "dismiss") => {
    setBusy(idea.id);
    let outcome = await decideIdea(agent.id, idea.id, action);
    if (outcome.kind === "confirm") {
      const yes = await ask(idea.title, outcome.estimatedCostMicroUsd);
      if (!yes) {
        setBusy(null);
        return;
      }
      outcome = await decideIdea(agent.id, idea.id, action, true);
    }
    setBusy(null);
    if (outcome.kind === "failed") {
      toast.error(outcome.message);
      return;
    }
    announceAgentsChanged();
    onChanged();
  };

  if (ideas.length === 0) return null;
  return (
    <Section title="Ideas">
      <ul className="space-y-4">
        {ideas.slice(0, 3).map((idea) => (
          <li key={idea.id}>
            <p className="text-body text-foreground">{idea.title}</p>
            {idea.detail ? <p className="mt-0.5 text-caption text-muted-foreground">{idea.detail}</p> : null}
            <div className="mt-2 flex items-center gap-1">
              <Button
                type="button"
                size="sm"
                className="rounded-full px-4"
                loading={busy === idea.id}
                onClick={() => void decide(idea, "start")}
              >
                Start
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="rounded-full text-muted-foreground"
                disabled={busy === idea.id}
                onClick={() => void decide(idea, "dismiss")}
              >
                Not now
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {dialog}
    </Section>
  );
}

const MAC_AGENT_NO_COMPUTER_LINE = "Its tasks run on your Mac, so they don’t use one.";
const MAC_AGENT_COMPUTER_LINE = "Its tasks run on your Mac and don’t use this computer.";

function computerPolicyWords(policy: ComputerPolicySetting): string {
  switch (policy) {
    case "off":
      return "Its tasks don’t use a computer.";
    case "allowed":
      return "Its tasks start one on their own when they need it.";
    default:
      return "Its tasks ask you before starting one.";
  }
}

function computerWords(status: string): string {
  switch (status) {
    case "awake":
      return "Awake";
    case "resting":
      return "Resting. Opens instantly.";
    case "waking":
    case "starting":
      return "Waking up";
    case "error":
      return "Couldn’t be reached";
    default:
      return "Asleep. Wakes when it starts working.";
  }
}

const APP_NAMES: Record<string, string> = {
  gmail: "Gmail",
  googlecalendar: "Google Calendar",
  google_calendar: "Google Calendar",
  googledrive: "Google Drive",
  notion: "Notion",
  slack: "Slack",
  github: "GitHub",
  linear: "Linear",
  outlook: "Outlook",
};

function appName(id: string): string {
  const key = id.toLowerCase();
  if (APP_NAMES[key]) return APP_NAMES[key];
  return id
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}
