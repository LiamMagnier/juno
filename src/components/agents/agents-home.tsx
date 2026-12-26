"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowRight,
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
  agentNeedsYou as needsYou,
  newAgentInput,
  nextAgentFace as nextFace,
  nextAgentName as nextName,
  sortRosterAgents,
} from "@/lib/agents/new-agent";
import { cn } from "@/lib/utils";
import { AgentPresence } from "./agent-presence";
import { OrbitCrew } from "./orbit-stage";
import { OrbitMissionComposer, type MissionAssignee } from "./orbit-mission-composer";
import { OrbitActiveMissions } from "./orbit-active-missions";
import {
  OrbitLiveDesktopOverlayHost,
  useLiveDesktopLauncher,
} from "./orbit-live-desktop-launcher";
import { formatAgo, localStateSentence } from "./agent-bits";
import { announceAgentsChanged, hireAgent } from "./agents-transport";
import { useAgents } from "./use-agents";
import { AGENT_NOUN, BRAND, FEATURE_NAMES } from "@/lib/brand/names";
import { touchReturnBreaksLine } from "@/lib/touch-keyboard";
import { agentIsWorking, filterRoster, type RosterFilter } from "@/lib/agents/roster-view";
import { useWorkHosts } from "./use-work-hosts";
import { runsOnInput, type RunsOn } from "./orbit-computers";

/*
 * Orbit — Minimalist Gemini Agent / ChatGPT Dots Workspace.
 *
 * Centered editorial flow (`max-w-[44rem] mx-auto`):
 *   1. Quiet Inter Display title (`Orbit`) + subtle `+ New agent` + quiet `Desktop` quick-launch
 *   2. One serene central composer (`What should Orbit handle?`)
 *   3. 4 crisp quiet prompt pills that fill the composer in 1 click
 *   4. Active runs (only when running or needing approval)
 *   5. Your agents hairline list (no search unless >5, no filter rail unless >3)
 */

const TITLE_FINISH =
  "[&_h1]:font-sans [&_h1]:font-medium [&_h1]:tracking-[-0.03em] [&_h1]:[font-optical-sizing:auto]";

const PROMPT_PILLS: readonly { id: string; label: string; prompt: string }[] = [
  {
    id: "competitor-brief",
    label: "Weekly competitor brief",
    prompt: "Every Monday morning, summarize major competitor launches, pricing changes, and news in a concise brief.",
  },
  {
    id: "triage-inbox",
    label: "Triage my inbox",
    prompt: "Review my unread messages, flag anything urgent that needs my reply, and draft concise responses for approval.",
  },
  {
    id: "monitor-website",
    label: "Monitor a website",
    prompt: "Check a webpage daily for meaningful changes or new releases and notify me with a clean summary when something updates.",
  },
  {
    id: "research-summarize",
    label: "Research & summarize",
    prompt: "Research a topic deeply across reliable sources and deliver a clear, cited executive summary.",
  },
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
  const { state: hosts } = useWorkHosts(true);

  const [query, setQuery] = React.useState("");
  const [filter, setFilter] = React.useState<RosterFilter>("all");
  const [assignee, setAssignee] = React.useState<MissionAssignee>("auto");
  const [draft, setDraft] = React.useState("");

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

  const fillPrompt = (prompt: string) => {
    setDraft(prompt);
    composerFieldRef.current?.focus({ preventScroll: true });
  };

  const machineOf = (agent: ClientAgent): { kind: "cloud" | "mac"; name: string } => {
    if (agent.executionTarget !== "mac") return { kind: "cloud", name: "Cloud" };
    const macs = hosts.kind === "ok" ? hosts.hosts : [];
    const named = macs.find((host) => host.id === agent.preferredHostId);
    return { kind: "mac", name: named?.displayName ?? "Mac" };
  };

  if (error && !agents) {
    return (
      <AppPage measure="reading">
        <LoadError title={`Couldn’t load your ${AGENT_NOUN.plural}`} description={error} onRetry={refresh} />
      </AppPage>
    );
  }
  if (!ready || ordered === null) return <AgentsHomeSkeleton />;
  if (ordered.length === 0) return canHire || !hiring ? <FirstAgent onCreated={refresh} /> : <AgentsUpgrade gate={hiring} />;

  const attention = ordered.filter(needsYou);
  const asked = new Set(attention.map((agent) => agent.id));

  const showFilters = ordered.length > 3;
  const showSearch = ordered.length > 5;
  const visible = filterRoster(ordered, showSearch ? query : "", showFilters ? filter : "all");
  const filters: { value: RosterFilter; label: string; count: number }[] = [
    { value: "all", label: "All", count: ordered.length },
    { value: "working", label: "Active", count: ordered.filter(agentIsWorking).length },
    { value: "attention", label: "Needs you", count: attention.length },
    { value: "paused", label: "Paused", count: ordered.filter((a) => a.status === "paused").length },
  ];

  return (
    <AppPage measure="reading" className="orbit-workspace">
      <div className="mx-auto w-full max-w-[44rem]">
        {/* 1. Quiet Inter Display title + Desktop quick-launch + New agent */}
        <AppPageHeader
          heading={BRAND.orbit.label}
          actions={
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-icon-host=""
                loading={desktop.launching || (!desktop.selectedAgent && desktop.creatingNew)}
                onClick={() => void desktop.openDesktop()}
                className="rounded-full px-3 text-muted-foreground hover:text-foreground"
              >
                <Monitor className="size-3.5" aria-hidden="true" />
                <span>Desktop</span>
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
          {/* 2. Serene central composer + 4 quiet prompt pills */}
          <section ref={composerSection} aria-label={`New ${AGENT_NOUN.singular} or task`} className="orbit-start min-w-0">
            {canHire || !hiring ? (
              <>
                <OrbitMissionComposer
                  team={ordered}
                  hosts={hosts}
                  assignee={assignee}
                  onAssigneeChange={setAssignee}
                  draft={draft}
                  onDraftChange={setDraft}
                  autoFocus={focusComposer}
                  fieldRef={composerFieldRef}
                  onLaunched={() => {
                    setDraft("");
                    refresh();
                  }}
                />
                <div className="mt-3 flex flex-wrap items-center gap-1.5" aria-label="Quick prompts">
                  {PROMPT_PILLS.map((pill) => (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => fillPrompt(pill.prompt)}
                      className="inline-flex h-8 items-center rounded-full border border-hairline bg-surface-1 px-3 text-caption text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground coarse:min-h-10"
                    >
                      {pill.label}
                    </button>
                  ))}
                </div>
              </>
            ) : (
              <AgentsUpgrade gate={hiring} kept />
            )}
          </section>

          {/* 3. Active runs (only rendered when something is running or needs approval) */}
          <OrbitActiveMissions
            agents={ordered}
            onChanged={refresh}
            onOpenDesktop={(agent) => void desktop.openDesktop(agent)}
          />

          {/* 4. Your agents — ultra-clean hairline rows */}
          <section aria-labelledby="orbit-crew" className="orbit-roster min-w-0">
            <div className="orbit-section-heading flex-wrap">
              <div className="flex flex-wrap items-center gap-3">
                <h2 id="orbit-crew">Your agents</h2>
                {showFilters ? (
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
                ) : null}
              </div>
              {showSearch ? (
                <SearchField
                  value={query}
                  onValueChange={setQuery}
                  label="Search agents"
                  className="w-[13.5rem] max-w-full"
                />
              ) : null}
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
        </div>
      </div>

      <OrbitLiveDesktopOverlayHost launcher={desktop} />
    </AppPage>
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
      <div className="flex w-full max-w-[44rem] shrink-0 flex-col items-center">
        <HeroComposer
          team={[]}
          heading={
            <h1 className="chat-home__title text-balance text-center font-sans font-medium tracking-[-0.03em] text-foreground">
              {`What should Orbit handle${firstName ? `, ${firstName}` : ""}?`}
            </h1>
          }
          onOpenDesktop={() => void desktop.openDesktop()}
          desktopLoading={desktop.creatingNew || desktop.launching}
        />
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

function HeroComposer({
  team,
  heading,
  onOpenDesktop,
  desktopLoading,
}: {
  team: readonly ClientAgent[];
  heading: React.ReactNode;
  onOpenDesktop?: () => void;
  desktopLoading?: boolean;
}) {
  const [value, setValue] = React.useState("");
  const [focused, setFocused] = React.useState(false);
  const { busy, error, arrived, face, name, create } = useCreateAgent(team, { target: "cloud" });
  const field = useAutosize(value, 220);
  const state: AgentState = arrived ? "done" : busy ? "working" : value.trim() ? "listening" : "idle";
  return (
    <div className="flex w-full max-w-[44rem] flex-col items-center">
      <div className="mb-5">
        <AgentPresence avatar={face} state={focused && !value ? "idle" : state} size={44} spread={0.5} name={name} gaze />
      </div>
      {heading}
      <form
        className="relative mt-6 w-full"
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
              rows={2}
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
              placeholder="What should Orbit handle?"
              aria-label={`Describe a job for your first ${AGENT_NOUN.singular}`}
              className={composerFieldClass}
            />
          }
          leading={
            onOpenDesktop ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                loading={desktopLoading}
                onClick={onOpenDesktop}
                className="h-8 gap-1.5 rounded-full px-2.5 text-caption text-muted-foreground hover:text-foreground"
              >
                <Monitor className="size-3.5" aria-hidden="true" />
                <span>Desktop</span>
              </Button>
            ) : undefined
          }
          action={
            <ComposerPrimaryAction
              face={busy ? "busy" : "send"}
              type="submit"
              disabled={busy || !value.trim()}
              aria-label={FEATURE_NAMES.createAgent.label}
            />
          }
          dimmed={busy}
        />
      </form>
      {error ? (
        <p role="alert" className="mt-3 text-center text-ui text-destructive-ink">
          {error}
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center justify-center gap-1.5" aria-label="Quick prompts">
        {PROMPT_PILLS.map((pill) => (
          <button
            key={pill.id}
            type="button"
            onClick={() => {
              setValue(pill.prompt);
              field.current?.focus();
            }}
            className="inline-flex h-8 items-center rounded-full border border-hairline bg-surface-1 px-3 text-caption text-muted-foreground transition-colors duration-fast hover:bg-accent hover:text-foreground coarse:min-h-10"
          >
            {pill.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function AgentsHomeSkeleton() {
  return (
    <AppPage measure="reading">
      <div className="mx-auto w-full max-w-[44rem]" role="status" aria-label={`Loading your ${AGENT_NOUN.plural}`}>
        <AppPageHeaderSkeleton headingWidth="w-24" lede={false} actions />
        <Skeleton className="mb-4 h-28 w-full rounded-composer" />
        <div className="mb-7 flex gap-2">
          <Skeleton className="h-8 w-36 rounded-full" />
          <Skeleton className="h-8 w-28 rounded-full" />
          <Skeleton className="h-8 w-32 rounded-full" />
        </div>
        <div className="overflow-hidden rounded-2xl border border-hairline bg-surface-1">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-3 border-b border-hairline px-4 py-3 last:border-b-0">
              <Skeleton className="size-7 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-28" />
                <Skeleton className="h-3 w-48" />
              </div>
              <Skeleton className="h-3.5 w-14" />
            </div>
          ))}
        </div>
      </div>
    </AppPage>
  );
}
