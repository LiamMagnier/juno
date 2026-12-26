"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { toast } from "sonner";
import {
  ArrowUpRight,
  Monitor,
  MoreHorizontal,
  Pause,
  Pin,
  Play,
  Shapes,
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
import { cn } from "@/lib/utils";
import { AgentPresence } from "./agent-presence";
import { formatAgo, localStateSentence } from "./agent-bits";
import { announceAgentsChanged, computerAction, retireAgent, updateAgent } from "./agents-transport";

const ROW_FACE = 28;
const AgentFaceStudio = dynamic(() => import("./agent-face-studio").then((module) => module.AgentFaceStudio));

function drawnState(agent: ClientAgent): AgentState {
  return agent.status === "paused" ? "sleeping" : agent.state;
}

function statusWord(agent: ClientAgent): { label: string; toneClass: string } {
  if (agent.status === "paused") return { label: "Paused", toneClass: "text-muted-foreground" };
  if (agent.needsYou > 0 || agent.state === "waiting") return { label: "Needs you", toneClass: "text-status-needs-you-ink font-medium" };
  if (agent.state === "blocked") return { label: "Blocked", toneClass: "text-destructive-ink font-medium" };
  if (agent.state === "working" || agent.state === "thinking") return { label: "Active", toneClass: "text-foreground font-medium" };
  if (agent.state === "done") return { label: "Done", toneClass: "text-muted-foreground" };
  return { label: "Ready", toneClass: "text-muted-foreground" };
}

function subtitleOf(agent: ClientAgent): string {
  if (agent.status !== "paused" && (agent.state === "working" || agent.state === "thinking" || agent.state === "waiting" || agent.state === "blocked")) {
    const live = localStateSentence(agent, agent.state);
    if (live) return live;
  }
  return agent.role?.trim() || (agent.nextRoutine ? localStateSentence(agent, "idle") : "Personal agent");
}

function targetWord(agent: ClientAgent, machine: { kind: "cloud" | "mac"; name: string }): string {
  if (machine.kind === "mac") return machine.name;
  if (agent.computer?.enabled && agent.computer.status === "awake") return "Cloud sandbox · Live";
  return "Cloud sandbox";
}

/**
 * Linear-style hairline-divided roster rows for Your Agents.
 *
 * Replaces chunky multi-badge card grids with one calm, scannable list:
 * avatar + name + quiet role subtitle, single understated state word,
 * execution target, relative timestamp, and hover-revealed actions.
 */
export function OrbitCrew({
  agents,
  asked,
  hrefOf,
  machineOf = () => ({ kind: "cloud", name: "Cloud sandbox" }),
  onAssignTask,
  onOpenDesktop,
  onChanged,
}: {
  agents: readonly ClientAgent[];
  asked: ReadonlySet<string>;
  hrefOf: (agent: ClientAgent) => string;
  machineOf?: (agent: ClientAgent) => { kind: "cloud" | "mac"; name: string };
  onAssignTask?: (agent: ClientAgent) => void;
  onOpenDesktop?: (agent: ClientAgent) => void;
  onChanged: () => void;
}) {
  return (
    <ul
      role="list"
      className="orbit-crew-list overflow-hidden rounded-2xl border border-hairline bg-surface-1"
    >
      {agents.map((agent) => (
        <li
          key={agent.id}
          className="border-b border-hairline last:border-b-0"
        >
          <CrewRow
            agent={agent}
            asked={asked.has(agent.id)}
            href={hrefOf(agent)}
            machine={machineOf(agent)}
            onAssignTask={onAssignTask}
            onOpenDesktop={onOpenDesktop}
            onChanged={onChanged}
          />
        </li>
      ))}
    </ul>
  );
}

function CrewRow({
  agent,
  asked,
  href,
  machine,
  onAssignTask,
  onOpenDesktop,
  onChanged,
}: {
  agent: ClientAgent;
  asked: boolean;
  href: string;
  machine: { kind: "cloud" | "mac"; name: string };
  onAssignTask?: (agent: ClientAgent) => void;
  onOpenDesktop?: (agent: ClientAgent) => void;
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
  const state = statusWord(agent);
  const subtitle = subtitleOf(agent);
  const target = targetWord(agent, machine);
  const last = agent.task && !asked ? formatAgo(agent.task.lastActivityAt) : formatAgo(agent.updatedAt);
  const isCloud = machine.kind === "cloud";
  const machineHref = `${href}${href.includes("?") ? "&" : "?"}agent=machine`;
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

  const handleOpenDesktop = async () => {
    if (isCloud && onOpenDesktop) {
      onOpenDesktop(agent);
      return;
    }
    if (!isCloud || computerAwake) {
      router.push(machineHref);
      return;
    }
    if (waking) return;
    setWaking(true);
    const res = await computerAction(agent.id, "wake");
    setWaking(false);
    if (res.kind !== "ok") {
      toast.error(res.kind === "failed" ? res.message : "Couldn’t start desktop.");
      return;
    }
    announceAgentsChanged();
    onChanged();
    router.push(machineHref);
  };

  return (
    <div
      data-agent-row={agent.id}
      data-state={paused ? "sleeping" : agent.state}
      className="orbit-row relative flex min-h-[3.5rem] items-center gap-3 px-4 py-2.5"
    >
      {/* Primary clickable area: avatar + name + quiet subtitle */}
      <Link
        href={href}
        prefetch={false}
        {...intentPrefetch(router, href)}
        data-face-trigger
        data-state={paused ? "sleeping" : agent.state}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-control py-0.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="shrink-0">
          <AgentPresence avatar={agent.avatar} state={drawnState(agent)} size={ROW_FACE} still />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-ui font-medium text-foreground">{agent.name}</span>
            {agent.pinnedAt ? (
              <Pin className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            ) : null}
          </span>
          <span className="block truncate text-caption text-muted-foreground">{subtitle}</span>
        </span>
      </Link>

      {/* Understated tabular metadata columns */}
      <div className="hidden shrink-0 items-center gap-5 text-caption @[34rem]/orbit:flex">
        <span className={cn("w-20 text-right", state.toneClass)}>{state.label}</span>
        <span className="hidden w-36 truncate text-right text-muted-foreground @[46rem]/orbit:inline">
          {target}
        </span>
        <span className="hidden w-14 text-right font-mono text-micro tabular-nums text-muted-foreground @[54rem]/orbit:inline">
          {last}
        </span>
      </div>

      {/* Hover/focus-revealed actions + overflow menu */}
      <div className="flex shrink-0 items-center gap-0.5">
        {isCloud ? (
          <button
            type="button"
            disabled={waking}
            onClick={() => void handleOpenDesktop()}
            className="orbit-row__action inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-caption text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground disabled:opacity-50 coarse:min-h-10"
            aria-label={`Open ${agent.name}’s desktop`}
          >
            <Monitor className="size-3.5" aria-hidden="true" />
            <span className="hidden @[40rem]/orbit:inline">{waking ? "Starting…" : "Open desktop"}</span>
          </button>
        ) : null}

        {onAssignTask ? (
          <button
            type="button"
            disabled={paused}
            onClick={() => onAssignTask(agent)}
            className="orbit-row__action inline-flex h-7 items-center rounded-full px-2.5 text-caption text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground disabled:opacity-45 coarse:min-h-10"
          >
            Assign
          </button>
        ) : null}

        <Link
          href={href}
          className="orbit-row__action inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-caption text-foreground transition-colors duration-fast hover:bg-accent coarse:min-h-10"
        >
          <span>Open</span>
          <ArrowUpRight className="orbit-row__go size-3.5 text-muted-foreground" aria-hidden="true" />
        </Link>

        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`More for ${agent.name}`}
            disabled={saving}
            aria-busy={saving || undefined}
            className="grid size-7 place-items-center rounded-control text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring coarse:size-10"
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-44">
            {isCloud ? (
              <DropdownMenuItem onSelect={() => void handleOpenDesktop()}>
                <Monitor className="size-4" aria-hidden="true" /> Open live desktop
              </DropdownMenuItem>
            ) : null}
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
