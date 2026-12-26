"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Monitor, MoreHorizontal, Pause, Play, Settings, Shapes } from "@/components/ui/icons";
import { AgentPresence, AgentStatusLine } from "@/components/agents/agent-presence";
import { AgentFaceStudio } from "@/components/agents/agent-face-studio";
import { localStateSentence } from "@/components/agents/agent-bits";
import type { AgentPanelTab } from "@/components/agents/agent-panel";
import {
  announceAgentsChanged,
  duplicateAgent,
  retireAgent,
  updateAgent,
} from "@/components/agents/agents-transport";
import type { AgentState } from "@/lib/agents/domain";
import type { ClientAgent } from "@/lib/agents/types";
import { cn } from "@/lib/utils";
import { prefersReducedMotion } from "@/lib/motion-preference";
import { staggerDelay } from "@/lib/motion";
import { TIMING_TOKENS } from "@/lib/design/tokens.generated";

import { threadWorkNotice } from "@/components/agents/thread-agent-state";

export { threadAgentState } from "@/components/agents/thread-agent-state";

/**
 * Serene agent thread header:
 * clean avatar + agent name + subtle live status word + ONE clean `Desktop`
 * button + `Settings` button + `...` menu. Zero noisy badges.
 */
export function AgentThreadHeader({
  agent,
  state,
  taskTitle,
  levelRef,
  activePanelTab,
  onTogglePanel,
}: {
  agent: ClientAgent;
  state: AgentState;
  taskTitle: string | null;
  levelRef?: React.RefObject<number>;
  activePanelTab?: AgentPanelTab | null;
  onTogglePanel?: (tab: AgentPanelTab) => void;
}) {
  const router = useRouter();
  const faceRef = React.useRef<HTMLButtonElement | null>(null);
  const listening = state === "listening" && !!levelRef;
  const [confirmRetire, setConfirmRetire] = React.useState(false);
  const [studio, setStudio] = React.useState(false);

  React.useEffect(() => {
    const face = faceRef.current;
    if (!listening || !levelRef || !face) return;
    if (prefersReducedMotion()) return;
    let raf = 0;
    const tick = () => {
      face.style.setProperty("--level", levelRef.current.toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      face.style.removeProperty("--level");
    };
  }, [listening, levelRef]);

  const usingComputer = agent.computer?.status === "awake" && (state === "working" || state === "waiting");
  const sentence =
    state === "thinking"
      ? "Thinking"
      : usingComputer && state === "working"
        ? "Using desktop"
        : localStateSentence(
            taskTitle ? { ...agent, task: agent.task ? { ...agent.task, title: taskTitle } : agent.task } : agent,
            state
          );
  const computerFeatureOn = agent.computer != null || agent.executionTarget === "mac";
  const machineOpen = activePanelTab === "machine" || activePanelTab === "computer";
  const computerAwake = agent.computer?.enabled && agent.computer.status === "awake";

  const run = async (label: string, action: () => Promise<{ kind: string; message?: string }>) => {
    const res = await action();
    if (res.kind === "failed") {
      toast.error(res.message ?? `Couldn’t ${label.toLowerCase()}.`);
      return false;
    }
    announceAgentsChanged();
    return true;
  };

  const handlePauseResume = async () => {
    const nextStatus = agent.status === "paused" ? "active" : "paused";
    if (await run(nextStatus === "paused" ? "Pause" : "Resume", () => updateAgent(agent.id, { status: nextStatus }))) {
      toast.success(nextStatus === "paused" ? `${agent.name} is paused.` : `${agent.name} is back.`);
    }
  };

  const handleDuplicate = async () => {
    const res = await duplicateAgent(agent.id);
    if (res.kind !== "ok") {
      toast.error(res.kind === "failed" ? res.message : "Couldn’t duplicate.");
      return;
    }
    announceAgentsChanged();
    if (res.value.conversationId) router.push(`/chat/${encodeURIComponent(res.value.conversationId)}`);
  };

  const handleRetire = async () => {
    if (await run("Retire", () => retireAgent(agent.id))) {
      toast.success(`${agent.name} is retired.`);
      router.push("/agents");
    }
  };

  const asking = state === "waiting";
  const blocked = state === "blocked";
  const workNotice = asking || blocked || agent.needsYou > 0 ? null : threadWorkNotice(agent, state);
  const profileOpen = activePanelTab === "profile";

  const greeting = useGreetingShown(agent.id);
  const faceStill = profileOpen || greeting;

  return (
    <div
      className="agent-thread-bar @container/bar relative isolate flex shrink-0 justify-center px-4 py-2.5"
      style={{ "--bar-tone": `var(--agent-${agent.avatar.tone})` } as React.CSSProperties}
    >
      <div className="flex w-full max-w-3xl items-center gap-3">
        <button
          ref={faceRef}
          type="button"
          onClick={() => onTogglePanel?.("profile")}
          data-face-trigger
          className="flex min-w-0 flex-1 items-center gap-3 rounded-control py-0.5 pr-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label={`${agent.name}. ${workNotice ?? sentence}. Open settings`}
          aria-expanded={profileOpen}
        >
          <AgentPresence avatar={agent.avatar} state={state} size={32} spread={0.4} gaze still={faceStill} />
          <span className="min-w-[7rem] flex-1">
            <span className="block truncate font-sans text-ui font-medium leading-5 text-foreground">
              {agent.name}
            </span>
            {asking || blocked ? (
              <span
                className={cn(
                  "block truncate text-caption font-medium",
                  asking ? "text-status-needs-you-ink" : "text-destructive-ink",
                )}
                aria-live="polite"
              >
                {sentence}
              </span>
            ) : workNotice ? (
              <span
                className="block truncate text-caption font-medium text-[hsl(var(--attention))]"
                aria-live="polite"
                data-work-notice="cloud"
              >
                {workNotice}
              </span>
            ) : (
              <AgentStatusLine text={sentence} state={state} className="text-caption text-muted-foreground" />
            )}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-1">
          {computerFeatureOn ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={`${agent.name}’s desktop`}
                  aria-pressed={machineOpen}
                  onClick={() => onTogglePanel?.(activePanelTab === "machine" ? "machine" : "computer")}
                  className={cn(
                    "h-8 gap-1.5 rounded-full border border-transparent px-2.5 text-caption text-muted-foreground hover:bg-accent hover:text-foreground",
                    machineOpen && "border-hairline bg-surface-2 text-foreground",
                  )}
                >
                  {computerAwake ? (
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-success" />
                  ) : null}
                  <Monitor className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="hidden @[28rem]/bar:inline">Desktop</span>
                </Button>
              </TooltipTrigger>
              <TooltipContent>{machineOpen ? "Hide desktop" : "Open desktop"}</TooltipContent>
            </Tooltip>
          ) : null}

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={`${agent.name} settings`}
                aria-pressed={profileOpen}
                onClick={() => onTogglePanel?.("profile")}
                className={cn("text-muted-foreground hover:text-foreground", profileOpen && "bg-selected text-foreground")}
              >
                <Settings className="size-4" aria-hidden="true" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Settings</TooltipContent>
          </Tooltip>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={`More for ${agent.name}`}
                className="text-muted-foreground hover:text-foreground"
              >
                <MoreHorizontal className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-44">
              <DropdownMenuItem onSelect={() => setStudio(true)}>
                <Shapes className="size-4" aria-hidden="true" /> Appearance
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handlePauseResume()}>
                {agent.status === "paused" ? <Play className="size-4" aria-hidden="true" /> : <Pause className="size-4" aria-hidden="true" />}
                {agent.status === "paused" ? "Resume" : "Pause"}
              </DropdownMenuItem>
              <DropdownMenuItem
                onSelect={() =>
                  void run("Pin", () => updateAgent(agent.id, { pinned: !agent.pinnedAt }))
                }
              >
                {agent.pinnedAt ? "Unpin" : "Pin"}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void handleDuplicate()}>Duplicate</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                className="text-destructive focus:text-destructive"
                onSelect={() => setConfirmRetire(true)}
              >
                Retire
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>

      <AgentFaceStudio agent={agent} open={studio} onOpenChange={setStudio} />

      <ConfirmDialog
        open={confirmRetire}
        onOpenChange={setConfirmRetire}
        title={`Retire ${agent.name}?`}
        description={`Its routines stop, and its computer and saved logins are deleted. This conversation stays in your history.`}
        confirmLabel="Retire"
        onConfirm={() => {
          setConfirmRetire(false);
          void handleRetire();
        }}
      />
    </div>
  );
}

function GREETING_RISE(step: number): React.CSSProperties {
  return {
    ...staggerDelay(step, "base", TIMING_TOKENS.delay.greeting),
    animationDuration: "var(--dur-slow)",
    animationTimingFunction: "var(--ease-out-expo)",
    animationFillMode: "both",
  };
}

const greetingsShown = new Map<string, number>();
const greetingListeners = new Set<() => void>();
function noteGreeting(agentId: string, delta: 1 | -1) {
  const n = (greetingsShown.get(agentId) ?? 0) + delta;
  if (n > 0) greetingsShown.set(agentId, n);
  else greetingsShown.delete(agentId);
  for (const listener of greetingListeners) listener();
}
function subscribeGreetings(listener: () => void) {
  greetingListeners.add(listener);
  return () => {
    greetingListeners.delete(listener);
  };
}
function useGreetingShown(agentId: string) {
  return React.useSyncExternalStore(
    subscribeGreetings,
    () => greetingsShown.has(agentId),
    () => false,
  );
}

export function AgentGreeting({
  agent,
  onSelectSuggestion: _onSelectSuggestion,
}: {
  agent: ClientAgent;
  onSelectSuggestion?: (text: string) => void;
}) {
  const paused = agent.status === "paused";
  React.useEffect(() => {
    noteGreeting(agent.id, 1);
    return () => noteGreeting(agent.id, -1);
  }, [agent.id]);
  return (
    <div className="flex flex-col items-center text-center" data-face-trigger>
      <span className="motion-safe:animate-agent-arrive">
        <AgentPresence avatar={agent.avatar} state={paused ? "sleeping" : "idle"} size={88} spread={0.6} name={agent.name} gaze />
      </span>
      <h1
        className="mt-7 text-balance font-serif text-display font-normal leading-[1.02] tracking-[-0.032em] text-foreground [font-optical-sizing:auto] motion-safe:animate-rise-in"
        style={GREETING_RISE(1)}
      >
        {`Hi, I’m ${agent.name}.`}
      </h1>
      <p className="mt-3.5 max-w-md text-pretty text-body-lg text-muted-foreground motion-safe:animate-rise-in" style={GREETING_RISE(2)}>
        {paused
          ? "I’m paused. Resume me from the menu above when you need me."
          : "Tell me what to take care of. I’ll set myself up and start."}
      </p>
    </div>
  );
}
