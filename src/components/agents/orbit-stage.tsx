"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { toast } from "sonner";
import {
  ArrowUpRight,
  Cloud,
  Laptop,
  Monitor,
  MoreHorizontal,
  Pause,
  Pin,
  Play,
  Plus,
  Shapes,
  ShieldCheck,
  Trash2,
} from "@/components/ui/icons";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { intentPrefetch } from "@/lib/intent-prefetch";
import type { AgentState } from "@/lib/agents/domain";
import type { ClientAgent } from "@/lib/agents/types";
import { AGENT_STATE_NAMES } from "@/lib/brand/names";
import { cn } from "@/lib/utils";
import { AgentPresence } from "./agent-presence";
import { formatAgo, localStateSentence } from "./agent-bits";
import { announceAgentsChanged, computerAction, retireAgent, updateAgent } from "./agents-transport";

const CREW_FACE = 44;
const AgentFaceStudio = dynamic(() => import("./agent-face-studio").then((module) => module.AgentFaceStudio));

function drawnState(agent: ClientAgent): AgentState {
  return agent.status === "paused" ? "sleeping" : agent.state;
}

function stateWords(agent: ClientAgent): string {
  if (agent.status === "paused") return "Paused";
  if (agent.state === "idle") return agent.nextRoutine ? localStateSentence(agent, "idle") : AGENT_STATE_NAMES.ready;
  return localStateSentence(agent, agent.state) || AGENT_STATE_NAMES.working;
}

function statusDotClass(agent: ClientAgent): string {
  if (agent.status === "paused") return "bg-muted-foreground/40";
  if (agent.needsYou > 0 || agent.state === "waiting") return "bg-status-needs-you-ink";
  if (agent.state === "blocked") return "bg-destructive-ink";
  if (agent.state === "working" || agent.state === "thinking") return "bg-presence";
  return "bg-success";
}

function statusLabel(agent: ClientAgent): string {
  if (agent.status === "paused") return "Paused";
  if (agent.needsYou > 0 || agent.state === "waiting") return "Needs you";
  if (agent.state === "blocked") return "Blocked";
  if (agent.state === "working" || agent.state === "thinking") return "Working";
  if (agent.state === "done") return "Done";
  return "Ready";
}

function sandboxPostureLabel(agent: ClientAgent, machine: { kind: "cloud" | "mac"; name: string }): string {
  if (machine.kind === "mac") return machine.name;
  if (!agent.computer) return "Cloud";
  if (agent.computer.enabled && agent.computer.status === "awake") return "Sandbox · Awake";
  if (agent.computer.enabled && agent.computer.status === "resting") return "Sandbox · Ready";
  if (agent.computer.enabled && agent.computer.status === "starting") return "Sandbox · Starting";
  return "Cloud · Isolated";
}

export function OrbitCrew({
  agents,
  asked,
  hrefOf,
  machineOf = () => ({ kind: "cloud", name: "Cloud computer" }),
  onAssignTask,
  onChanged,
}: {
  agents: readonly ClientAgent[];
  /** Agents already surfaced in an active Needs you strip above. */
  asked: ReadonlySet<string>;
  hrefOf: (agent: ClientAgent) => string;
  machineOf?: (agent: ClientAgent) => { kind: "cloud" | "mac"; name: string };
  /** Pre-selects this agent in the Universal Mission Composer at the top of Orbit Home. */
  onAssignTask?: (agent: ClientAgent) => void;
  onChanged: () => void;
}) {
  return (
    <ul
      role="list"
      className="orbit-crew-grid grid grid-cols-1 gap-3 @[36rem]/orbit:grid-cols-2 @[54rem]/orbit:grid-cols-3"
    >
      {agents.map((agent) => (
        <li key={agent.id} className="group/card relative min-w-0">
          <CrewCard
            agent={agent}
            size={CREW_FACE}
            asked={asked.has(agent.id)}
            href={hrefOf(agent)}
            machine={machineOf(agent)}
            onAssignTask={onAssignTask}
            onChanged={onChanged}
          />
        </li>
      ))}
    </ul>
  );
}

function CrewCard({
  agent,
  size,
  asked,
  href,
  machine,
  onAssignTask,
  onChanged,
}: {
  agent: ClientAgent;
  size: number;
  asked: boolean;
  href: string;
  machine: { kind: "cloud" | "mac"; name: string };
  onAssignTask?: (agent: ClientAgent) => void;
  onChanged: () => void;
}) {
  const router = useRouter();
  const paused = agent.status === "paused";
  const [saving, setSaving] = React.useState(false);
  const [waking, setWaking] = React.useState(false);
  const [studio, setStudio] = React.useState(false);
  const [retiring, setRetiring] = React.useState(false);
  const [retireError, setRetireError] = React.useState<string | null>(null);

  const busy = !paused && (agent.state === "working" || agent.state === "thinking");
  const waiting = !paused && (agent.needsYou > 0 || agent.state === "waiting");
  const words = stateWords(agent);
  const last = agent.task && !asked ? formatAgo(agent.task.lastActivityAt) : null;
  const MachineIcon = machine.kind === "mac" ? Laptop : agent.computer?.enabled ? ShieldCheck : Cloud;
  const posture = sandboxPostureLabel(agent, machine);
  const machineHref = `${href}${href.includes("?") ? "&" : "?"}agent=machine`;
  const canOpenMachine = machine.kind === "mac" || agent.computer != null;
  const computerAwake = agent.computer?.enabled && agent.computer.status === "awake";

  const act = async (patch: Parameters<typeof updateAgent>[1]) => {
    if (saving) return;
    setSaving(true);
    const outcome = await updateAgent(agent.id, patch);
    setSaving(false);
    if (outcome.kind === "ok") {
      announceAgentsChanged();
      onChanged();
    } else if (outcome.kind === "failed") {
      toast.error(outcome.message);
    }
  };

  const remove = async () => {
    if (saving) return;
    setSaving(true);
    setRetireError(null);
    const outcome = await retireAgent(agent.id);
    setSaving(false);
    if (outcome.kind === "ok") {
      setRetiring(false);
      announceAgentsChanged();
      onChanged();
      toast.success(`${agent.name} was removed from Orbit.`);
    } else {
      setRetireError(outcome.message);
    }
  };

  const openMachine = async () => {
    if (machine.kind === "mac" || computerAwake) {
      router.push(machineHref);
      return;
    }
    if (waking) return;
    setWaking(true);
    const res = await computerAction(agent.id, "wake");
    setWaking(false);
    if (res.kind !== "ok") {
      toast.error(res.kind === "failed" ? res.message : "Couldn’t wake machine.");
      return;
    }
    announceAgentsChanged();
    onChanged();
    router.push(machineHref);
  };

  return (
    <div
      data-agent-card={agent.id}
      data-state={paused ? "sleeping" : agent.state}
      className={cn(
        "orbit-card relative flex h-full flex-col overflow-hidden rounded-card border bg-[hsl(var(--surface-2))]",
        waiting
          ? "border-[hsl(var(--status-needs-you-ink)/0.38)]"
          : "border-[hsl(var(--border-hairline))]",
      )}
    >
      {/* Main clickable body → opens agent mission thread */}
      <Link
        href={href}
        prefetch={false}
        {...intentPrefetch(router, href)}
        data-face-trigger
        data-state={paused ? "sleeping" : agent.state}
        className="flex min-w-0 flex-1 flex-col gap-3 p-4 pr-11 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
        <div className="flex items-center gap-3">
          <span className="shrink-0">
            <AgentPresence avatar={agent.avatar} state={drawnState(agent)} size={size} gaze />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="truncate text-ui font-medium text-foreground">{agent.name}</span>
              <span
                className={cn("size-2 shrink-0 rounded-full", statusDotClass(agent))}
                title={statusLabel(agent)}
                aria-label={statusLabel(agent)}
              />
              {agent.pinnedAt ? (
                <Pin className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
              ) : null}
            </div>
            {agent.role ? (
              <p className="mt-0.5 truncate text-caption text-muted-foreground">{agent.role}</p>
            ) : (
              <p className="mt-0.5 truncate text-caption text-muted-foreground">{statusLabel(agent)}</p>
            )}
          </div>
        </div>

        <p
          className={cn(
            "line-clamp-2 text-caption leading-5",
            busy ? "text-foreground" : waiting ? "font-medium text-status-needs-you-ink" : "text-muted-foreground",
          )}
          aria-live="polite"
        >
          {words}
        </p>
      </Link>

      {/* Overflow menu */}
      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`More for ${agent.name}`}
          disabled={saving}
          aria-busy={saving || undefined}
          className="orbit-card__more absolute right-2.5 top-2.5 grid size-8 place-items-center rounded-control text-muted-foreground transition-[background-color,color,opacity] duration-fast ease-out-soft hover:bg-foreground/[0.06] hover:text-foreground coarse:size-11"
        >
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-44">
          <DropdownMenuItem onSelect={() => setStudio(true)}>
            <Shapes className="size-4" aria-hidden="true" /> Personalize
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void act({ pinned: !agent.pinnedAt })}>
            <Pin className="size-4" aria-hidden="true" /> {agent.pinnedAt ? "Unpin" : "Pin"}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void act({ status: paused ? "active" : "paused" })}>
            {paused ? <Play className="size-4" aria-hidden="true" /> : <Pause className="size-4" aria-hidden="true" />}
            {paused ? "Resume" : "Pause"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="text-destructive-ink focus:text-destructive-ink"
            onSelect={() => {
              setRetireError(null);
              setRetiring(true);
            }}
          >
            <Trash2 className="size-4" aria-hidden="true" /> Remove agent…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {/* Quiet card footer: Sandbox posture + Assign task + Open machine */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[hsl(var(--border-hairline))] px-3.5 py-2">
        <span className="inline-flex min-w-0 items-center gap-1.5 font-mono text-micro text-muted-foreground">
          <MachineIcon
            className={cn("size-3.5 shrink-0", computerAwake && "text-success-ink")}
            aria-hidden="true"
          />
          <span className="truncate">{posture}</span>
          {last ? <span className="shrink-0 tabular-nums opacity-75">· {last}</span> : null}
        </span>

        <div className="flex shrink-0 items-center gap-1">
          {onAssignTask ? (
            <button
              type="button"
              disabled={paused}
              onClick={() => onAssignTask(agent)}
              className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-caption font-medium text-foreground transition-colors duration-fast hover:bg-accent disabled:opacity-45 coarse:min-h-10"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Assign task</span>
            </button>
          ) : null}
          {canOpenMachine ? (
            <button
              type="button"
              disabled={waking}
              onClick={() => void openMachine()}
              className="inline-flex h-7 items-center gap-1 rounded-control px-2 text-caption text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground disabled:opacity-50 coarse:min-h-10"
              aria-label={`Open ${agent.name}’s machine`}
            >
              <Monitor className="size-3.5" aria-hidden="true" />
              <span>{waking ? "Starting…" : "Machine"}</span>
              <ArrowUpRight className="size-3 opacity-65" aria-hidden="true" />
            </button>
          ) : null}
        </div>
      </div>

      {busy ? <span aria-hidden="true" className="orbit-card__work" /> : null}

      {studio && <AgentFaceStudio agent={agent} open onOpenChange={setStudio} onSaved={onChanged} />}
      <ConfirmDialog
        open={retiring}
        onOpenChange={setRetiring}
        title={`Remove ${agent.name}?`}
        description="This pauses its routines and removes its saved computer logins. Your conversations stay in history."
        confirmLabel="Remove agent"
        busy={retiring && saving}
        onConfirm={() => void remove()}
      >
        {retireError && <p role="alert" className="text-ui text-destructive-ink">{retireError}</p>}
      </ConfirmDialog>
    </div>
  );
}
