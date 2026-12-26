"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  ArrowRight,
  ArrowUpRight,
  Monitor,
  Plus,
  Search,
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
} from "@/lib/agents/specialist-presets";
import { cn } from "@/lib/utils";
import { AgentPresence } from "./agent-presence";
import { OrbitCrew } from "./orbit-stage";
import { OrbitMissionComposer, type MissionAssignee } from "./orbit-mission-composer";
import { OrbitActiveMissions } from "./orbit-active-missions";
import {
  OrbitLiveDesktopBar,
  OrbitLiveDesktopOverlayHost,
  useLiveDesktopLauncher,
} from "./orbit-live-desktop-launcher";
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
 * Orbit — Minimalist Editorial Workspace & Live Sandbox Desktop Control.
 *
 * Hierarchy:
 *   1. Clean Inter Display header + quiet nav links + Launch live desktop + New agent
 *   2. Serene Mission Composer (matches Alevr's main Chat composer)
 *   3. Compact Live Sandbox Desktop bar (one-click interactive Linux desktop)
 *   4. Active Missions hairline rows (when live runs exist)
 *   5. Your Agents hairline list (search + minimal filter tabs)
 *   6. Quick-start hairline starter chips (single horizontal wrap row)
 *   7. Machines hairline list
 */

const TITLE_FINISH =
  "[&_h1]:font-sans [&_h1]:font-medium [&_h1]:tracking-[-0.03em] [&_h1]:[font-optical-sizing:auto]";

const STARTER_CHIPS: readonly { id: string; label: string; presetId: string }[] = [
  { id: "deep-research", label: "Deep research", presetId: "research-analyst" },
  { id: "code-pr", label: "Code & PR", presetId: "software-engineer" },
  { id: "competitive-brief", label: "Competitive brief", presetId: "ops-monitor" },
  { id: "live-browser-task", label: "Live browser task", presetId: "content-deck-builder" },
];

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

  const composerSection = React.useRef<HTMLElement>(null);
  const composerFieldRef = React.useRef<HTMLTextAreaElement | null>(null);

  const desktop = useLiveDesktopLauncher({
    agents: ordered ?? [],
    canHire,
    onChanged: refresh,
  });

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
    if (agent.executionTarget !== "mac") return { kind: "cloud", name: "Cloud sandbox" };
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
  if (ordered.length === 0) return canHire || !hiring ? <FirstAgent onCreated={refresh} /> : <AgentsUpgrade gate={hiring} />;

  const attention = ordered.filter(needsYou);
  const asked = new Set(attention.map((agent) => agent.id));

  const visible = filterRoster(ordered, query, filter);
  const filters: { value: RosterFilter; label: string; count: number }[] = [
    { value: "all", label: "All", count: ordered.length },
    { value: "working", label: "Active", count: ordered.filter(agentIsWorking).length },
    { value: "attention", label: "Needs you", count: attention.length },
    { value: "paused", label: "Paused", count: ordered.filter((a) => a.status === "paused").length },
  ];

  return (
    <AppPage measure="wide" className="orbit-workspace">
      {/* 1. Clean Inter Display header + quiet text links + Launch live desktop + New agent */}
      <AppPageHeader
        heading={BRAND.orbit.label}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <nav aria-label="Orbit workspace" data-jicon-articulate="within" className="orbit-workspace-nav m-0">
              <Link href="/activity">Activity</Link>
              <Link href="/automations">Automations</Link>
              <Link href="/connections">Connections</Link>
            </nav>
            <Button
              type="button"
              size="sm"
              data-icon-host=""
              loading={desktop.launching || (!desktop.selectedAgent && desktop.creatingNew)}
              onClick={() => void desktop.openDesktop()}
              className="rounded-full px-3.5"
            >
              <Monitor className="size-3.5" aria-hidden="true" />
              <span>Launch live desktop</span>
            </Button>
            {canHire ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-icon-host=""
                onClick={focusNewAgent}
                className="rounded-full px-3 text-muted-foreground hover:text-foreground"
              >
                <Plus className="size-3.5" aria-hidden="true" />
                <span>New agent</span>
              </Button>
            ) : null}
          </div>
        }
        className={cn(TITLE_FINISH, "orbit-heading")}
      />

      <div className="orbit-stack @container/orbit flex flex-col gap-7">
        {/* 2. Serene Mission Composer */}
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

        {/* 3. Compact Live Sandbox Desktop Bar */}
        <OrbitLiveDesktopBar launcher={desktop} canHire={canHire} />

        {/* 4. Active Missions Hairline Rows */}
        <OrbitActiveMissions
          agents={ordered}
          onChanged={refresh}
          onOpenDesktop={(agent) => void desktop.openDesktop(agent)}
        />

        {/* 5. Your Agents Hairline List */}
        <section aria-labelledby="orbit-crew" className="orbit-roster min-w-0">
          <div className="orbit-section-heading flex-wrap">
            <div className="flex flex-wrap items-center gap-3">
              <h2 id="orbit-crew">Your agents</h2>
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
            </div>
            <SearchField
              value={query}
              onValueChange={setQuery}
              label="Search agents"
              className="w-[13.5rem] max-w-full"
            />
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
              onOpenDesktop={(agent) => void desktop.openDesktop(agent)}
              onChanged={refresh}
            />
          ) : (
            <div className="orbit-no-results">
              <Search className="size-4 text-muted-foreground" aria-hidden="true" />
              <p className="text-caption text-muted-foreground">No agents match this view.</p>
              <Button
                type="button"
                variant="link"
                size="sm"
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

        {/* 6. Understated Quick-Start Starter Chips */}
        {canHire ? <StarterChipsRow team={ordered} onCreated={refresh} /> : null}

        {/* 7. Machines Hairline List */}
        <OrbitComputers
          agents={ordered}
          hosts={hosts}
          onRetry={retryHosts}
          onOpenDesktop={(agent) => void desktop.openDesktop(agent)}
          onChanged={refresh}
        />
      </div>

      <OrbitLiveDesktopOverlayHost launcher={desktop} />
    </AppPage>
  );
}

function StarterChipsRow({
  team,
  onCreated,
}: {
  team: readonly ClientAgent[];
  onCreated?: () => void;
}) {
  const router = useRouter();
  const [launchingId, setLaunchingId] = React.useState<string | null>(null);

  const launchPreset = async (preset: OrbitSpecialistPreset, chipId: string) => {
    if (launchingId) return;
    setLaunchingId(chipId);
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
    <section aria-labelledby="orbit-starters" className="min-w-0">
      <div className="orbit-section-heading">
        <h2 id="orbit-starters">Start from a template</h2>
        <Link
          href="/agents/new?form=1"
          className="inline-flex shrink-0 items-center gap-1 text-caption text-muted-foreground transition-colors duration-fast hover:text-foreground"
        >
          Custom
          <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {STARTER_CHIPS.map((chip) => {
          const preset = ORBIT_SPECIALIST_PRESETS.find((p) => p.id === chip.presetId) ?? ORBIT_SPECIALIST_PRESETS[0];
          const busy = launchingId === chip.id;
          return (
            <button
              key={chip.id}
              type="button"
              disabled={launchingId !== null}
              onClick={() => void launchPreset(preset, chip.id)}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-hairline bg-surface-1 px-3.5 text-caption text-foreground transition-colors duration-fast hover:bg-accent disabled:opacity-50 coarse:min-h-10"
            >
              <span>{busy ? "Starting…" : chip.label}</span>
              <ArrowUpRight className="size-3 text-muted-foreground" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </section>
  );
}

function attentionLead(agent: ClientAgent): string {
  const status = agent.task?.status;
  if (status === "host_offline") return "is waiting for your Mac";
  if (agent.state === "blocked") return status === "budget_exceeded" ? "ran out of usage" : "is blocked";
  return status === "waiting_approval" ? "needs your approval" : "asked";
}

/** Kept exported for callers and tests that render an individual Needs-you attention row. */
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
 * would be, never a field whose agent would then have every task refused.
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

function FirstAgent({ onCreated }: { onCreated: () => void }) {
  const { user } = useApp();
  const firstName = user.name?.trim().split(/\s+/)[0];
  const desktop = useLiveDesktopLauncher({
    agents: [],
    canHire: true,
    onChanged: onCreated,
  });

  return (
    <div className="orbit-workspace orbit-first @container/page flex min-h-0 flex-1 flex-col items-center overflow-y-auto px-4 pb-12 pt-16 sm:justify-center sm:pb-[10vh] sm:pt-12">
      <div className="flex w-full max-w-2xl shrink-0 flex-col items-center">
        <HeroComposer
          team={[]}
          heading={
            <h1 className="chat-home__title text-balance text-center font-sans font-medium tracking-[-0.03em] text-foreground max-sm:text-[1.875rem] max-sm:leading-[2.15rem]">
              {`What should Orbit take on${firstName ? `, ${firstName}` : ""}?`}
            </h1>
          }
        />
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-icon-host=""
            loading={desktop.creatingNew || desktop.launching}
            onClick={() => void desktop.openDesktop()}
            className="h-8 gap-1.5 rounded-full border-hairline bg-surface-1 px-3.5 text-caption font-medium text-foreground hover:bg-accent"
          >
            <Monitor className="size-3.5" aria-hidden="true" />
            <span>Launch live sandbox desktop</span>
          </Button>
        </div>
        <div className="@container/orbit mt-8 w-full">
          <StarterChipsRow team={[]} onCreated={onCreated} />
        </div>
      </div>
      <OrbitLiveDesktopOverlayHost launcher={desktop} />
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
        <AgentPresence avatar={face} state={focused && !value ? "idle" : state} size={48} spread={0.5} name={name} gaze />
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
          className="rounded-composer border border-hairline bg-surface-1 shadow-elev-1"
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
        <AppPageHeaderSkeleton headingWidth="w-28" lede={false} actions />
        <Skeleton className="mb-6 h-28 w-full rounded-composer" />
        <Skeleton className="mb-7 h-14 w-full rounded-2xl" />
        <div className="overflow-hidden rounded-2xl border border-hairline bg-surface-1">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 border-b border-hairline px-4 py-3 last:border-b-0">
              <Skeleton className="size-7 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3 w-48" />
              </div>
              <Skeleton className="h-3.5 w-16" />
            </div>
          ))}
        </div>
      </div>
    </AppPage>
  );
}
