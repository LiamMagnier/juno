"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  CalendarClock,
  Code2,
  Plus,
  Presentation,
  Search,
  Telescope,
  Workflow,
} from "@/components/ui/icons";
import { LoadError } from "@/components/ui/load-error";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { AppPage, AppPageHeader, AppPageHeaderSkeleton } from "@/components/app/app-page";
import { SearchField } from "@/components/ui/search-field";
import { useApp, useOptionalApp } from "@/components/app/app-provider";
import { ComposerShell, ComposerPrimaryAction, composerFieldClass } from "@/components/ui/composer-shell";
import type { Plan } from "@prisma/client";
import { EmptyState } from "@/components/ui/empty-state";
import type { AgentState } from "@/lib/agents/domain";
import type { ClientAgent } from "@/lib/agents/types";
import { agentHiringGate, type AgentHiringGate } from "@/lib/agents/plan-gate";
import {
  AGENT_JOB_EXAMPLES as EXAMPLES,
  agentNeedsYou as needsYou,
  newAgentInput,
  nextAgentFace as nextFace,
  nextAgentName as nextName,
  sortRosterAgents,
} from "@/lib/agents/new-agent";
import {
  ORBIT_SPECIALIST_PRESETS,
  specialistPresetInput,
  type OrbitSpecialistPreset,
  type SpecialistPresetIcon,
} from "@/lib/agents/specialist-presets";
import { cn } from "@/lib/utils";
import { AgentPresence } from "./agent-presence";
import { OrbitCrew } from "./orbit-stage";
import { OrbitMissionComposer, type MissionAssignee } from "./orbit-mission-composer";
import { OrbitActiveMissions } from "./orbit-active-missions";
import { formatAgo, localStateSentence } from "./agent-bits";
import { announceAgentsChanged, hireAgent, pressKey } from "./agents-transport";
import { useAgents } from "./use-agents";
import { AGENT_NOUN, BRAND, FEATURE_NAMES } from "@/lib/brand/names";
import { staggerDelay } from "@/lib/motion";
import { touchReturnBreaksLine } from "@/lib/touch-keyboard";
import { agentIsWorking, filterRoster, type RosterFilter } from "@/lib/agents/roster-view";
import { useWorkHosts } from "./use-work-hosts";
import { OrbitComputers, RunsOnChip, runsOnInput, type RunsOn } from "./orbit-computers";

/*
 * Orbit — Calm, Premium Autonomous Agent Mission Control.
 *
 * Hierarchy:
 *   1. Editorial Newsreader header + live pulse counts + quiet workspace nav
 *   2. Universal Mission Composer ("What should Orbit work on?")
 *   3. Active Missions / Live Runs strip (inline HITL Approve/Deny + Pause/Stop)
 *   4. Refined Agent Roster Cards (search, filters, sandbox posture, quick assign)
 *   5. Quick-Start Specialist Templates (1-click launch)
 *   6. Computers & Sandbox Infrastructure strip
 */

const TITLE_FINISH = "[&_h1]:[font-optical-sizing:auto]";

function agentHref(agent: ClientAgent): string {
  return agent.conversationId
    ? `/chat/${encodeURIComponent(agent.conversationId)}`
    : `/agents/${encodeURIComponent(agent.id)}`;
}

export function AgentsHome({
  initialAgents,
  focusComposer = false,
  plan,
}: {
  initialAgents?: ClientAgent[];
  focusComposer?: boolean;
  plan?: Plan;
} = {}) {
  const { agents: fetched, error, settled, refresh } = useAgents({ enabled: initialAgents === undefined });
  const agents = initialAgents ?? fetched;
  const ready = initialAgents !== undefined || settled;
  const ordered = React.useMemo(() => (agents ? sortRosterAgents(agents) : null), [agents]);
  const appPlan = useOptionalApp()?.quota.plan;
  const knownPlan = plan ?? appPlan ?? null;
  const hiring = knownPlan ? agentHiringGate(knownPlan) : null;
  const canHire = hiring?.allowed !== false;
  const { state: hosts, retry: retryHosts } = useWorkHosts(true);

  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<RosterFilter>("all");
  const [assignee, setAssignee] = React.useState<MissionAssignee>("auto");
  const [missionStats, setMissionStats] = React.useState<{ running: number; needsYou: number } | null>(null);

  const composerSection = React.useRef<HTMLElement>(null);
  const composerFieldRef = React.useRef<HTMLTextAreaElement | null>(null);

  const focusNewAgent = () => {
    setAssignee("new");
    composerSection.current?.scrollIntoView({ behavior: "instant", block: "center" });
    composerFieldRef.current?.focus({ preventScroll: true });
  };

  const handleAssignToAgent = (agent: ClientAgent) => {
    setAssignee(agent.id);
    composerSection.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    window.setTimeout(() => composerFieldRef.current?.focus({ preventScroll: true }), 80);
  };

  const machineOf = (agent: ClientAgent): { kind: "cloud" | "mac"; name: string } => {
    if (agent.executionTarget !== "mac") return { kind: "cloud", name: "Cloud computer" };
    const macs = hosts.kind === "ok" ? hosts.hosts : [];
    const named = macs.find((host) => host.id === agent.preferredHostId);
    return { kind: "mac", name: named?.displayName ?? "Any of your Macs" };
  };

  if (error && !agents) {
    return (
      <AppPage measure="wide">
        <LoadError title={`Couldn’t load your ${AGENT_NOUN.plural}`} description={error} onRetry={refresh} />
      </AppPage>
    );
  }
  if (!ready || ordered === null) return <AgentsHomeSkeleton />;
  if (ordered.length === 0) return canHire || !hiring ? <FirstAgent /> : <AgentsUpgrade gate={hiring} />;

  const attention = ordered.filter(needsYou);
  const asked = new Set(attention.map((agent) => agent.id));
  const workingCount = Math.max(ordered.filter(agentIsWorking).length, missionStats?.running ?? 0);
  const needsYouCount = Math.max(attention.length, missionStats?.needsYou ?? 0);
  const readyCount = ordered.filter((a) => a.status === "active" && !agentIsWorking(a) && !needsYou(a)).length;

  const visible = filterRoster(ordered, query, filter);
  const filters: { value: RosterFilter; label: string; count: number }[] = [
    { value: "all", label: "All agents", count: ordered.length },
    { value: "working", label: "Working", count: ordered.filter(agentIsWorking).length },
    { value: "attention", label: "Needs you", count: attention.length },
    { value: "paused", label: "Paused", count: ordered.filter((a) => a.status === "paused").length },
  ];

  return (
    <AppPage measure="wide" className="orbit-workspace">
      {/* 1. Editorial calm header + live pulse + workspace nav */}
      <AppPageHeader
        heading={BRAND.orbit.label}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <nav aria-label="Orbit workspace" data-jicon-articulate="within" className="orbit-workspace-nav m-0">
              <Link href="/activity"><Workflow className="size-3.5" aria-hidden="true" />Activity</Link>
              <Link href="/automations"><CalendarClock className="size-3.5" aria-hidden="true" />Automations</Link>
              <Link href="/connections">Connections<ArrowRight className="size-3.5" aria-hidden="true" /></Link>
            </nav>
            {canHire ? (
              <Button type="button" size="sm" data-icon-host="" onClick={focusNewAgent} className="rounded-full px-3.5">
                <Plus className="size-4" aria-hidden="true" />
                New agent
              </Button>
            ) : null}
          </div>
        }
        className={cn(TITLE_FINISH, "orbit-heading")}
      />

      {/* Quiet live pulse summary */}
      <div className="orbit-pulse-bar mb-5 flex flex-wrap items-center gap-x-4 gap-y-1 text-caption text-muted-foreground" aria-live="polite">
        <span className="inline-flex items-center gap-1.5">
          <span className={cn("size-2 rounded-full", workingCount > 0 ? "bg-presence" : "bg-muted-foreground/35")} aria-hidden="true" />
          <span className="font-mono tabular-nums text-foreground">{workingCount}</span> running
        </span>
        {needsYouCount > 0 ? (
          <span className="inline-flex items-center gap-1.5 text-status-needs-you-ink">
            <span className="size-2 rounded-full bg-status-needs-you-ink" aria-hidden="true" />
            <span className="font-mono font-medium tabular-nums">{needsYouCount}</span> needs you
          </span>
        ) : null}
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-success" aria-hidden="true" />
          <span className="font-mono tabular-nums text-foreground">{readyCount}</span> ready
        </span>
      </div>

      <div className="orbit-stack @container/orbit flex flex-col gap-8">
        {/* 2. Universal Mission Composer */}
        <section ref={composerSection} aria-label={`New ${AGENT_NOUN.singular} or mission`} className="orbit-start min-w-0">
          {canHire || !hiring ? (
            <OrbitMissionComposer
              team={ordered}
              hosts={hosts}
              assignee={assignee}
              onAssigneeChange={setAssignee}
              autoFocus={focusComposer}
              fieldRef={composerFieldRef}
              onLaunched={refresh}
            />
          ) : (
            <AgentsUpgrade gate={hiring} kept />
          )}
        </section>

        {/* 3. Active Missions / Live Runs Strip */}
        <OrbitActiveMissions
          agents={ordered}
          onChanged={refresh}
          onStatsChange={setMissionStats}
        />

        {/* 4. Refined Agent Roster Cards */}
        <section aria-labelledby="orbit-crew" className="orbit-roster min-w-0">
          <div className="orbit-section-heading">
            <h2 id="orbit-crew">Your agents</h2>
            <SearchField
              value={query}
              onValueChange={setQuery}
              label="Search agents"
              className="w-[14.5rem] max-w-[54%]"
            />
          </div>
          <div className="orbit-filters workspace-filter-rail" role="group" aria-label="Filter agents">
            {filters.map(({ value, label, count }) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                onClick={() => setFilter(value)}
              >
                {label}
                <span>{count}</span>
              </button>
            ))}
          </div>
          <p className="sr-only" role="status">
            {visible.length} {visible.length === 1 ? "agent" : "agents"} shown
          </p>
          {visible.length ? (
            <OrbitCrew
              agents={visible}
              asked={asked}
              hrefOf={agentHref}
              machineOf={machineOf}
              onAssignTask={canHire ? handleAssignToAgent : undefined}
              onChanged={refresh}
            />
          ) : (
            <div className="orbit-no-results">
              <Search className="size-5 text-muted-foreground" aria-hidden="true" />
              <p>No agents match this view.</p>
              <Button
                type="button"
                variant="link"
                onClick={() => {
                  setQuery("");
                  setFilter("all");
                }}
              >
                Show all agents
              </Button>
            </div>
          )}
        </section>

        {/* 5. Quick-Start Specialist Templates */}
        {canHire ? <SpecialistTemplatesSection team={ordered} onCreated={refresh} /> : null}

        {/* 6. Computers & Sandbox Infrastructure */}
        <OrbitComputers agents={ordered} hosts={hosts} onRetry={retryHosts} onChanged={refresh} />
      </div>
    </AppPage>
  );
}

const PRESET_ICON: Record<SpecialistPresetIcon, React.ComponentType<{ className?: string }>> = {
  research: Telescope,
  engineer: Code2,
  ops: Activity,
  content: Presentation,
};

function SpecialistTemplatesSection({
  team,
  onCreated,
}: {
  team: readonly ClientAgent[];
  onCreated?: () => void;
}) {
  const router = useRouter();
  const [launchingId, setLaunchingId] = React.useState<string | null>(null);

  const launchPreset = async (preset: OrbitSpecialistPreset) => {
    if (launchingId) return;
    setLaunchingId(preset.id);
    const taken = new Set(team.map((a) => a.name.toLowerCase()));
    const name = taken.has(preset.defaultName.toLowerCase())
      ? nextName(team, preset.id.length * 13)
      : preset.defaultName;

    const input = specialistPresetInput(preset, {
      name,
      creationKey: pressKey(),
    });
    const outcome = await hireAgent(input);
    if (outcome.kind !== "ok") {
      setLaunchingId(null);
      toast.error(outcome.message);
      return;
    }
    announceAgentsChanged();
    onCreated?.();
    const target = outcome.value.conversationId
      ? `/chat/${encodeURIComponent(outcome.value.conversationId)}?agent=machine`
      : `/agents/${encodeURIComponent(outcome.value.id)}?tab=machine`;
    router.push(target);
  };

  return (
    <section aria-labelledby="orbit-templates" className="min-w-0">
      <div className="orbit-section-heading">
        <div>
          <h2 id="orbit-templates">Quick-start specialists</h2>
          <p className="mt-0.5 text-caption text-muted-foreground">
            One-click autonomous agents pre-tuned with briefs and safety guardrails.
          </p>
        </div>
        <Link
          href="/agents/new?form=1"
          className="inline-flex shrink-0 items-center gap-1 text-caption text-muted-foreground transition-colors duration-fast hover:text-foreground"
        >
          Custom form
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>

      <ul className="grid grid-cols-1 gap-3 @[32rem]/orbit:grid-cols-2 @[54rem]/orbit:grid-cols-4">
        {ORBIT_SPECIALIST_PRESETS.map((preset) => {
          const Icon = PRESET_ICON[preset.icon];
          const busy = launchingId === preset.id;
          return (
            <li key={preset.id} className="min-w-0">
              <div className="orbit-card flex h-full flex-col justify-between gap-3 rounded-card border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] p-4">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="grid size-8 place-items-center rounded-control border border-[hsl(var(--border-hairline))] bg-background text-foreground">
                      <Icon className="size-4" />
                    </span>
                    <span className="font-mono text-micro text-muted-foreground">{preset.postureLabel}</span>
                  </div>
                  <h3 className="mt-3 text-ui font-medium text-foreground">{preset.title}</h3>
                  <p className="mt-1 line-clamp-2 text-caption leading-5 text-muted-foreground">
                    {preset.subtitle}
                  </p>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-[hsl(var(--border-hairline))] pt-2.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 rounded-full px-3 text-caption"
                    loading={busy}
                    disabled={launchingId !== null}
                    onClick={() => void launchPreset(preset)}
                  >
                    Launch
                  </Button>
                  <Link
                    href={`/agents/new?form=1&template=${encodeURIComponent(preset.customizeTemplateId)}`}
                    className="text-caption text-muted-foreground transition-colors duration-fast hover:text-foreground"
                  >
                    Customize
                  </Link>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function attentionLead(agent: ClientAgent): string {
  const status = agent.task?.status;
  if (status === "host_offline") return "is waiting for your Mac";
  if (agent.state === "blocked") return status === "budget_exceeded" ? "ran out of usage" : "is blocked";
  return status === "waiting_approval" ? "needs your approval" : "asked";
}

/** Kept exported for callers and tests that render an individual Needs-you attention card. */
export function Attention({ agent }: { agent: ClientAgent }) {
  const blocked = agent.state === "blocked";
  const sentence = localStateSentence(agent, agent.state);
  const where = agent.task?.title?.trim() || null;
  const when = agent.task ? formatAgo(agent.task.lastActivityAt) : null;
  const href = agent.task?.conversationId ? `/chat/${encodeURIComponent(agent.task.conversationId)}` : agentHref(agent);
  const generic = !sentence || /^waiting on you\.?$/i.test(sentence.trim()) || (where !== null && sentence.includes(where));
  return (
    <Link
      href={href}
      className={cn(
        "orbit-attention-card orbit-row flex items-center gap-3 px-3.5 py-2.5",
        "focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
      )}
    >
      <span className="w-full min-w-0 flex-1">
        <span className="block text-ui leading-5 text-muted-foreground">
          <span className="font-medium text-foreground">{agent.name}</span>{" "}
          <span className={blocked ? "font-medium text-destructive-ink" : undefined}>{attentionLead(agent)}</span>
          {when ? <span className="whitespace-nowrap">{` · ${when}`}</span> : null}
        </span>
        <span className="line-clamp-2 text-pretty text-ui font-medium leading-5 text-foreground">{where ?? sentence}</span>
        {where && !generic ? <span className="mt-0.5 block text-pretty text-ui leading-5 text-muted-foreground">{sentence}</span> : null}
      </span>
      <span className="inline-flex shrink-0 items-center gap-1.5 text-ui font-medium text-foreground">
        <span className="sr-only @[28rem]/page:not-sr-only">{blocked ? "See what’s needed" : "Answer"}</span>
        <ArrowRight className="orbit-row__go size-4" aria-hidden="true" />
      </span>
    </Link>
  );
}

/**
 * A plan without agents (Free, Lite): one calm card where the hire field
 * would be, never a field whose agent would then have every task refused
 * (src/lib/agents/plan-gate.ts). With agents already kept, hired before a
 * downgrade, it says they stay: they are listed above and readable.
 */
export function AgentsUpgrade({ gate, kept = false }: { gate: AgentHiringGate; kept?: boolean }) {
  const action = (
    <Button asChild>
      <Link href="/upgrade">See plans</Link>
    </Button>
  );
  if (kept) {
    return (
      <EmptyState
        size="panel"
        title={`New ${AGENT_NOUN.plural} are included from ${gate.neededPlanName}`}
        description={`You’re on ${gate.planName}. Your ${AGENT_NOUN.plural} are kept with everything they did, and starting new work needs ${gate.neededPlanName}.`}
        action={action}
      />
    );
  }
  return (
    <AppPage measure="reading">
      <EmptyState
        title={`${AGENT_NOUN.pluralLabel} are included from ${gate.neededPlanName}`}
        description={`You’re on ${gate.planName}. An ${AGENT_NOUN.singular} carries one kind of work forward: it remembers what it learned, works on a schedule if you want, and asks before sending, paying or deleting anything.`}
        action={action}
      />
    </AppPage>
  );
}

function FirstAgent() {
  const { user } = useApp();
  const firstName = user.name?.trim().split(/\s+/)[0];
  return (
    <div className="orbit-workspace orbit-first @container/page flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pb-12 pt-16 sm:justify-center sm:pb-[10vh] sm:pt-12">
      <div className="flex w-full max-w-3xl shrink-0 flex-col items-center">
        <HeroComposer
          team={[]}
          heading={
            <h1 className="chat-home__title text-balance text-center font-sans font-medium text-foreground max-sm:text-[1.875rem] max-sm:leading-[2.15rem]">
              {`What should Orbit take on${firstName ? `, ${firstName}` : ""}?`}
            </h1>
          }
        />
        <div className="@container/orbit mt-10 w-full">
          <SpecialistTemplatesSection team={[]} />
        </div>
      </div>
    </div>
  );
}

function hashSalt(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) % 997;
}

function useCreateAgent(team: readonly ClientAgent[], runsOn: RunsOn = { target: "cloud" }) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [arrived, setArrived] = React.useState(false);
  const userId = useOptionalApp()?.user.id ?? "";
  const salt = React.useMemo(() => hashSalt(userId), [userId]);
  const face = React.useMemo(() => nextFace(team, salt), [team, salt]);
  const name = React.useMemo(() => nextName(team, salt), [team, salt]);
  const request = React.useRef<{ key: string; text: string } | null>(null);
  const create = async (raw: string) => {
    const text = raw.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    if (!request.current || request.current.text !== text) request.current = { key: crypto.randomUUID(), text };
    try {
      const outcome = await hireAgent(newAgentInput({ text, name, avatar: face, creationKey: request.current.key, ...runsOnInput(runsOn) }));
      if (outcome.kind !== "ok") {
        setError(outcome.message);
        setBusy(false);
        return;
      }
      announceAgentsChanged();
      const href = outcome.value.conversationId
        ? `/chat/${encodeURIComponent(outcome.value.conversationId)}?agent=machine`
        : agentHref(outcome.value);
      setArrived(true);
      router.push(href);
    } catch {
      setError(`Couldn’t create that ${AGENT_NOUN.singular}. Your words are still here; try again.`);
      setBusy(false);
    }
  };
  return { busy, error, arrived, face, name, create };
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

function HeroComposer({ team, heading }: { team: readonly ClientAgent[]; heading: React.ReactNode }) {
  const [value, setValue] = React.useState("");
  const [focused, setFocused] = React.useState(false);
  const [runsOn, setRunsOn] = React.useState<RunsOn>({ target: "cloud" });
  const { state: hosts } = useWorkHosts(true);
  const { busy, error, arrived, face, name, create } = useCreateAgent(team, runsOn);
  const field = useAutosize(value, 220);
  const state: AgentState = arrived ? "done" : busy ? "working" : value.trim() ? "listening" : "idle";
  return (
    <div className="flex w-full max-w-2xl flex-col items-center">
      <div className="mb-5">
        <AgentPresence avatar={face} state={focused && !value ? "idle" : state} size={56} spread={0.6} name={name} gaze />
      </div>
      {heading}
      <form
        className="relative mt-7 w-full"
        onSubmit={(event) => {
          event.preventDefault();
          void create(value);
        }}
      >
        <ComposerShell
          field={
            <textarea
              ref={field}
              value={value}
              rows={1}
              autoFocus
              disabled={busy}
              maxLength={6000}
              onFocus={() => setFocused(true)}
              onBlur={() => setFocused(false)}
              onChange={(event) => setValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !touchReturnBreaksLine(event)) {
                  event.preventDefault();
                  void create(value);
                }
              }}
              placeholder={EXAMPLES[0]}
              aria-label={`Describe a job for your first ${AGENT_NOUN.singular}`}
              className={composerFieldClass}
            />
          }
          leading={<RunsOnChip value={runsOn} onChange={setRunsOn} hosts={hosts} disabled={busy} />}
          action={<ComposerPrimaryAction face={busy ? "busy" : "send"} type="submit" disabled={busy || !value.trim()} aria-label={FEATURE_NAMES.createAgent.label} />}
          dimmed={busy}
        />
      </form>
      {error ? (
        <p role="alert" className="mt-3 text-center text-ui text-destructive-ink">
          {error}
        </p>
      ) : (
        <p aria-live="polite" className="mt-3 text-center text-caption text-muted-foreground">
          {busy ? `Setting up ${name}…` : `${name} sets itself up from this, and asks before sending, paying or deleting.`}
        </p>
      )}
      {!value && !busy ? (
        <ul aria-label="Example jobs" className="mt-5 flex w-full flex-col">
          {EXAMPLES.slice(1).map((example, index) => (
            <li key={example} className="[animation-fill-mode:backwards] motion-safe:animate-rise-in" style={staggerDelay(index, "tight", 120)}>
              <button
                type="button"
                onClick={() => {
                  setValue(example);
                  field.current?.focus();
                }}
                className="group flex min-h-10 w-full items-center gap-3 rounded-md px-5 py-2 text-start text-ui text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground hover:duration-0 coarse:min-h-11"
              >
                <span className="min-w-0 flex-1">{example}</span>
                <ArrowUpRight className="size-4 shrink-0 opacity-60 transition-opacity duration-fast group-hover:opacity-100" aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function AgentsHomeSkeleton() {
  return (
    <AppPage measure="wide">
      <div role="status" aria-label={`Loading your ${AGENT_NOUN.plural}`}>
        <AppPageHeaderSkeleton headingWidth="w-32" />
        <Skeleton className="mb-8 h-28 w-full rounded-composer" />
        <div className="grid grid-cols-1 gap-3 @[44rem]/page:grid-cols-2 @[68rem]/page:grid-cols-3">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex flex-col gap-3 rounded-card border border-[hsl(var(--border-hairline))] bg-[hsl(var(--surface-2))] p-4">
              <div className="flex items-center gap-3">
                <Skeleton className="size-11 rounded-full" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-24" />
                  <Skeleton className="h-3 w-36" />
                </div>
              </div>
              <Skeleton className="h-4 w-4/5" />
            </div>
          ))}
        </div>
      </div>
    </AppPage>
  );
}
