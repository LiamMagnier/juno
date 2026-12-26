"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  CalendarClock,
  Check,
  ChevronDown,
  Plug,
  Plus,
  Sparkles,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ComposerPrimaryAction,
  ComposerShell,
  composerChevronClass,
  composerChipClass,
  composerFieldClass,
} from "@/components/ui/composer-shell";
import { useOptionalApp } from "@/components/app/app-provider";
import { JunoMark } from "@/components/brand/logo";
import { ProviderLogo } from "@/components/brand/provider-logo";
import { ModelCombobox } from "@/components/settings/model-picker";
import { AUTO_MODEL_ID_SETTING, chatModels } from "@/components/settings/model-list";
import { resolveModel } from "@/lib/models";
import type { ClientAgent } from "@/lib/agents/types";
import {
  newAgentInput,
  nextAgentFace,
  nextAgentName,
} from "@/lib/agents/new-agent";
import {
  SCHEDULE_CHOICE_LABELS,
  deriveMissionTitle,
  matchSpecialistForMission,
  type MissionScheduleChoice,
} from "@/lib/agents/mission-router";
import { touchReturnBreaksLine } from "@/lib/touch-keyboard";
import { AGENT_NOUN, FEATURE_NAMES } from "@/lib/brand/names";
import { cn } from "@/lib/utils";
import { AgentFace } from "./agent-face";
import { useLinkedConnectors, type ConnectorOption } from "./agent-profile-fields";
import {
  announceAgentsChanged,
  createRoutine,
  formatEstimate,
  hireAgent,
  pressKey,
  startAgentTask,
  updateAgent,
} from "./agents-transport";
import { RunsOnChip, runsOnInput, type RunsOn } from "./orbit-computers";
import type { WorkHostsState } from "./use-work-hosts";

export type MissionAssignee = "auto" | "new" | string;

function hashSalt(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % 997;
}

function useAutosize(value: string, max: number) {
  const field = React.useRef<HTMLTextAreaElement | null>(null);
  React.useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
  }, [value, max]);
  return field;
}

function browserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function agentStageHref(agent: Pick<ClientAgent, "id" | "conversationId">): string {
  return agent.conversationId
    ? `/chat/${encodeURIComponent(agent.conversationId)}?agent=machine`
    : `/agents/${encodeURIComponent(agent.id)}?tab=machine`;
}

/**
 * Serene Mission Composer for Orbit Home, matching Alevr's main Chat composer:
 * `rounded-[24px]`, crisp `1px` `--border-hairline`, subtle `--elev-1` shadow,
 * clean `bg-surface-1` ground, single quiet bottom control strip, and crisp
 * monochrome ink Send arrow.
 */
export function OrbitMissionComposer({
  team,
  hosts,
  assignee,
  onAssigneeChange,
  autoFocus = false,
  fieldRef,
  onLaunched,
}: {
  team: readonly ClientAgent[];
  hosts: WorkHostsState;
  assignee: MissionAssignee;
  onAssigneeChange: (next: MissionAssignee) => void;
  autoFocus?: boolean;
  fieldRef?: React.MutableRefObject<HTMLTextAreaElement | null>;
  onLaunched?: () => void;
}) {
  const router = useRouter();
  const app = useOptionalApp();
  const connectors = useLinkedConnectors();

  const [value, setValue] = React.useState("");
  const [runsOn, setRunsOn] = React.useState<RunsOn>({ target: "cloud" });
  const [modelId, setModelId] = React.useState<string | null>(null);
  const [schedule, setSchedule] = React.useState<MissionScheduleChoice>("once");
  const [connectorIds, setConnectorIds] = React.useState<string[]>([]);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirmCost, setConfirmCost] = React.useState<{
    agent: ClientAgent;
    estimateMicroUsd: number;
    message: string;
    key: string;
  } | null>(null);

  const autosized = useAutosize(value, 220);
  const bindField = React.useCallback(
    (el: HTMLTextAreaElement | null) => {
      autosized.current = el;
      if (fieldRef) fieldRef.current = el;
    },
    [autosized, fieldRef],
  );

  const userId = app?.user.id ?? "";
  const salt = React.useMemo(() => hashSalt(userId), [userId]);
  const freshFace = React.useMemo(() => nextAgentFace(team, salt), [team, salt]);
  const freshName = React.useMemo(() => nextAgentName(team, salt), [team, salt]);

  const activeAgents = React.useMemo(() => team.filter((a) => a.status === "active"), [team]);
  const selectedAgent = React.useMemo(
    () => (assignee !== "auto" && assignee !== "new" ? team.find((a) => a.id === assignee) ?? null : null),
    [team, assignee],
  );
  const autoMatch = React.useMemo(
    () => (assignee === "auto" && value.trim().length >= 3 ? matchSpecialistForMission(value, activeAgents) : null),
    [assignee, value, activeAgents],
  );

  const requestRef = React.useRef<{ key: string; text: string } | null>(null);

  const attachScheduleIfNeeded = async (agentId: string, prompt: string) => {
    if (schedule === "once") return;
    const res = await createRoutine(agentId, {
      name: deriveMissionTitle(prompt),
      instructions: prompt,
      cadence: schedule,
      hour: 9,
      minute: 0,
      ...(schedule === "weekly" ? { weekday: 1 } : {}),
      timezone: browserTimezone(),
    });
    if (res.kind === "failed") {
      toast.error(`Mission started, but schedule could not be saved: ${res.message}`);
    }
  };

  const dispatchToExisting = async (agent: ClientAgent, prompt: string, key: string, confirmed = false) => {
    const patch: Parameters<typeof updateAgent>[1] = {};
    if (modelId && modelId !== agent.model) patch.model = modelId;
    if (connectorIds.length > 0) {
      const merged = [...new Set([...agent.connectorIds, ...connectorIds])];
      if (merged.length !== agent.connectorIds.length) patch.connectorIds = merged;
    }
    if (Object.keys(patch).length > 0) {
      await updateAgent(agent.id, patch);
    }

    const title = deriveMissionTitle(prompt);
    const outcome = await startAgentTask(agent.id, {
      title,
      goal: prompt,
      idempotencyKey: key,
      ...(confirmed ? { confirmExpensive: true } : {}),
    });

    if (outcome.kind === "confirm") {
      setConfirmCost({
        agent,
        estimateMicroUsd: outcome.estimatedCostMicroUsd,
        message: outcome.message,
        key,
      });
      setBusy(false);
      return;
    }

    if (outcome.kind === "failed") {
      setError(outcome.message);
      setBusy(false);
      return;
    }

    await attachScheduleIfNeeded(agent.id, prompt);
    setConfirmCost(null);
    announceAgentsChanged();
    onLaunched?.();
    const targetUrl = outcome.value.conversationId
      ? `/chat/${encodeURIComponent(outcome.value.conversationId)}?agent=machine`
      : agentStageHref(agent);
    router.push(targetUrl);
  };

  const launch = async (confirmed = false) => {
    const prompt = value.trim();
    if (!prompt || busy) return;
    setBusy(true);
    setError(null);
    if (!requestRef.current || requestRef.current.text !== prompt) {
      requestRef.current = { key: pressKey(), text: prompt };
    }
    const key = confirmCost?.key ?? requestRef.current.key;

    try {
      const targetExisting =
        confirmCost?.agent ??
        selectedAgent ??
        (assignee === "auto" && autoMatch?.kind === "existing" ? autoMatch.agent : null);

      if (targetExisting) {
        if (targetExisting.status === "paused") {
          setError(`${targetExisting.name} is paused. Resume it first or choose another agent.`);
          setBusy(false);
          return;
        }
        await dispatchToExisting(targetExisting, prompt, key, confirmed);
        return;
      }

      const base = newAgentInput({
        text: prompt,
        name: freshName,
        avatar: freshFace,
        creationKey: key,
        ...runsOnInput(runsOn),
      });
      const outcome = await hireAgent({
        ...base,
        ...(connectorIds.length > 0 ? { connectorIds } : {}),
        ...(modelId ? { model: modelId } : {}),
      } as Parameters<typeof hireAgent>[0]);

      if (outcome.kind !== "ok") {
        setError(outcome.message);
        setBusy(false);
        return;
      }

      await attachScheduleIfNeeded(outcome.value.id, prompt);
      announceAgentsChanged();
      onLaunched?.();
      router.push(agentStageHref(outcome.value));
    } catch {
      setError(`Couldn’t launch that mission. Your prompt is still here; try again.`);
      setBusy(false);
    }
  };

  const statusLine = (() => {
    if (error) return null;
    if (busy) {
      if (selectedAgent) return `Starting with ${selectedAgent.name}…`;
      if (autoMatch?.kind === "existing" && autoMatch.agent) return `Assigning to ${autoMatch.agent.name}…`;
      return `Creating ${freshName}…`;
    }
    if (selectedAgent) {
      return `Assigned to ${selectedAgent.name}${schedule !== "once" ? ` · ${SCHEDULE_CHOICE_LABELS[schedule].label}` : ""}`;
    }
    if (autoMatch?.kind === "existing" && autoMatch.agent) {
      return `Routing to ${autoMatch.agent.name} (${autoMatch.reason})`;
    }
    if (assignee === "new") {
      return `New agent ${freshName}${schedule !== "once" ? ` · ${SCHEDULE_CHOICE_LABELS[schedule].label}` : ""}`;
    }
    return null;
  })();

  return (
    <form
      className="orbit-mission-composer"
      aria-labelledby="orbit-mission-heading"
      onSubmit={(event) => {
        event.preventDefault();
        void launch(false);
      }}
    >
      <h2 id="orbit-mission-heading" className="sr-only">
        What should Orbit work on?
      </h2>

      <ComposerShell
        className="rounded-composer border border-hairline bg-surface-1 shadow-elev-1"
        field={
          <textarea
            ref={bindField}
            value={value}
            rows={2}
            autoFocus={autoFocus}
            disabled={busy}
            maxLength={6000}
            onChange={(event) => {
              setValue(event.target.value);
              setConfirmCost(null);
              if (error) setError(null);
            }}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing &&
                !touchReturnBreaksLine(event)
              ) {
                event.preventDefault();
                void launch(false);
              }
            }}
            placeholder={
              selectedAgent
                ? `Give ${selectedAgent.name} a task…`
                : "What should Orbit work on?"
            }
            aria-label="What should Orbit work on?"
            className={composerFieldClass}
          />
        }
        leading={
          <div className="flex flex-wrap items-center gap-0.5">
            <AssigneeChip
              team={team}
              value={assignee}
              autoCandidate={autoMatch?.agent ?? null}
              freshName={freshName}
              onChange={(next) => {
                onAssigneeChange(next);
                setConfirmCost(null);
              }}
              disabled={busy}
            />
            {!selectedAgent ? (
              <RunsOnChip value={runsOn} onChange={setRunsOn} hosts={hosts} disabled={busy} />
            ) : null}
            <ScheduleChip value={schedule} onChange={setSchedule} disabled={busy} />
            {connectors && connectors.length > 0 ? (
              <ConnectorsChip
                options={connectors}
                value={connectorIds}
                onChange={setConnectorIds}
                disabled={busy}
              />
            ) : null}
          </div>
        }
        trailing={
          app ? (
            <MissionModelChip modelId={modelId} onChange={setModelId} disabled={busy} />
          ) : undefined
        }
        action={
          <ComposerPrimaryAction
            face={busy ? "busy" : "send"}
            type="submit"
            disabled={busy || !value.trim()}
            aria-label={selectedAgent ? `Start mission with ${selectedAgent.name}` : FEATURE_NAMES.createAgent.label}
          />
        }
        dimmed={busy}
      />

      {confirmCost ? (
        <div
          role="status"
          className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-hairline bg-surface-1 px-4 py-2.5 text-caption"
        >
          <p className="min-w-0 flex-1 text-foreground">
            {confirmCost.message} ({formatEstimate(confirmCost.estimateMicroUsd)})
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmCost(null)}>
              Cancel
            </Button>
            <Button type="button" size="sm" loading={busy} onClick={() => void launch(true)}>
              Confirm &amp; launch
            </Button>
          </div>
        </div>
      ) : null}

      {error || statusLine ? (
        <div className="mt-2 flex items-center justify-between gap-2 px-1 text-caption leading-4 text-muted-foreground" aria-live="polite">
          {error ? (
            <span role="alert" className="text-destructive-ink">
              {error}
            </span>
          ) : (
            <span>{statusLine}</span>
          )}
          {selectedAgent && !busy ? (
            <button
              type="button"
              onClick={() => onAssigneeChange("auto")}
              className="shrink-0 text-caption text-muted-foreground transition-colors duration-fast hover:text-foreground"
            >
              Reset assignee
            </button>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}

function AssigneeChip({
  team,
  value,
  autoCandidate,
  freshName,
  onChange,
  disabled,
}: {
  team: readonly ClientAgent[];
  value: MissionAssignee;
  autoCandidate: ClientAgent | null;
  freshName: string;
  onChange: (next: MissionAssignee) => void;
  disabled?: boolean;
}) {
  const chosen = value !== "auto" && value !== "new" ? team.find((a) => a.id === value) ?? null : null;
  const label = chosen
    ? chosen.name
    : value === "new"
      ? `New · ${freshName}`
      : autoCandidate
        ? autoCandidate.name
        : "Auto";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={`Assign mission to: ${label}`}
        className={cn(composerChipClass, "max-w-[12rem] shrink-0")}
      >
        {chosen ? (
          <AgentFace avatar={chosen.avatar} state={chosen.status === "paused" ? "sleeping" : chosen.state} size={16} still />
        ) : value === "new" ? (
          <Plus className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <span className="truncate">{label}</span>
        <ChevronDown className={composerChevronClass} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Assignee</DropdownMenuLabel>
        <DropdownMenuItem onSelect={() => onChange("auto")} className="items-start py-2">
          <Sparkles className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block text-ui font-medium">Auto-pick</span>
            <span className="block text-caption text-muted-foreground">Matches your best agent or creates one</span>
          </span>
          <Check className={cn("mt-0.5 size-4 shrink-0", value === "auto" ? "opacity-100" : "opacity-0")} aria-hidden="true" />
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => onChange("new")} className="items-start py-2">
          <Plus className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className="block text-ui font-medium">New {AGENT_NOUN.singular} ({freshName})</span>
            <span className="block text-caption text-muted-foreground">Dedicated brief, memory, and sandbox</span>
          </span>
          <Check className={cn("mt-0.5 size-4 shrink-0", value === "new" ? "opacity-100" : "opacity-0")} aria-hidden="true" />
        </DropdownMenuItem>
        {team.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel>Your agents</DropdownMenuLabel>
            {team.map((agent) => (
              <DropdownMenuItem
                key={agent.id}
                disabled={agent.status === "paused"}
                onSelect={() => onChange(agent.id)}
                className="items-center py-1.5"
              >
                <AgentFace avatar={agent.avatar} state={agent.status === "paused" ? "sleeping" : agent.state} size={20} still />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui font-medium">{agent.name}</span>
                  {agent.role ? <span className="block truncate text-caption text-muted-foreground">{agent.role}</span> : null}
                </span>
                <Check className={cn("size-4 shrink-0", value === agent.id ? "opacity-100" : "opacity-0")} aria-hidden="true" />
              </DropdownMenuItem>
            ))}
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function MissionModelChip({
  modelId,
  onChange,
  disabled,
}: {
  modelId: string | null;
  onChange: (next: string | null) => void;
  disabled?: boolean;
}) {
  const app = useOptionalApp();
  const chat = React.useMemo(() => (app ? chatModels(app.models) : []), [app]);
  const chosen = React.useMemo(
    () => (modelId && modelId !== AUTO_MODEL_ID_SETTING ? chat.find((m) => m.id === modelId) ?? resolveModel(modelId) : null),
    [chat, modelId],
  );
  const selected = React.useMemo(() => new Set(modelId ? [modelId] : []), [modelId]);
  if (!app) return null;

  return (
    <ModelCombobox
      models={chat}
      plan={app.quota.plan}
      mode="single"
      includeAuto
      selected={selected}
      label="Mission model"
      onSelect={(next) => onChange(next === AUTO_MODEL_ID_SETTING ? null : next)}
    >
      <button
        type="button"
        disabled={disabled}
        aria-label={`Model: ${chosen ? chosen.name : "Default"}`}
        className={cn(composerChipClass, "max-w-[10.5rem] shrink-0", chosen && "text-foreground")}
      >
        {chosen ? (
          <ProviderLogo provider={chosen.provider} className="size-3.5 shrink-0 text-foreground" />
        ) : (
          <JunoMark className="size-3.5 shrink-0" />
        )}
        <span className="truncate" translate={chosen ? "no" : undefined}>
          {chosen ? chosen.name : "Model"}
        </span>
        <ChevronDown className={composerChevronClass} aria-hidden="true" />
      </button>
    </ModelCombobox>
  );
}

function ScheduleChip({
  value,
  onChange,
  disabled,
}: {
  value: MissionScheduleChoice;
  onChange: (next: MissionScheduleChoice) => void;
  disabled?: boolean;
}) {
  const options: MissionScheduleChoice[] = ["once", "daily", "weekdays", "weekly"];
  const isScheduled = value !== "once";
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={`Schedule: ${SCHEDULE_CHOICE_LABELS[value].label}`}
        className={cn(composerChipClass, "shrink-0", isScheduled && "text-foreground")}
      >
        <CalendarClock className="size-3.5 shrink-0" aria-hidden="true" />
        {isScheduled ? <span>{SCHEDULE_CHOICE_LABELS[value].label}</span> : null}
        <ChevronDown className={composerChevronClass} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel>Schedule</DropdownMenuLabel>
        {options.map((opt) => (
          <DropdownMenuItem key={opt} onSelect={() => onChange(opt)} className="items-start py-2">
            <span className="min-w-0 flex-1">
              <span className="block text-ui font-medium">{SCHEDULE_CHOICE_LABELS[opt].label}</span>
              <span className="block text-caption text-muted-foreground">{SCHEDULE_CHOICE_LABELS[opt].detail}</span>
            </span>
            <Check className={cn("mt-0.5 size-4 shrink-0", value === opt ? "opacity-100" : "opacity-0")} aria-hidden="true" />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ConnectorsChip({
  options,
  value,
  onChange,
  disabled,
}: {
  options: readonly ConnectorOption[];
  value: readonly string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const chosen = new Set(value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={value.length > 0 ? `Connected apps: ${value.length} selected` : "Connected apps"}
        className={cn(composerChipClass, "shrink-0", value.length > 0 && "text-foreground")}
      >
        <Plug className="size-3.5 shrink-0" aria-hidden="true" />
        {value.length > 0 ? <span>{value.length}</span> : null}
        <ChevronDown className={composerChevronClass} aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-60 p-1">
        <DropdownMenuLabel>Connected apps</DropdownMenuLabel>
        <div className="space-y-0.5">
          {options.map((opt) => {
            const checked = chosen.has(opt.id);
            return (
              <label
                key={opt.id}
                className="flex cursor-pointer items-center gap-2.5 rounded-control px-2 py-1.5 text-ui text-foreground hover:bg-accent"
              >
                <Checkbox
                  checked={checked}
                  onCheckedChange={(next) => {
                    const set = new Set(chosen);
                    if (next === true) set.add(opt.id);
                    else set.delete(opt.id);
                    onChange([...set]);
                  }}
                />
                <span className="min-w-0 flex-1 truncate">{opt.label}</span>
              </label>
            );
          })}
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
