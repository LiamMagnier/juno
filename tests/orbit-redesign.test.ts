import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import Module, { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { TooltipProvider } from "@/components/ui/tooltip";
import { createAgentSchema } from "@/lib/agents/domain";
import { AGENT_TEMPLATES } from "@/lib/agents/templates";
import { deriveMissionTitle, matchSpecialistForMission } from "@/lib/agents/mission-router";
import { ORBIT_SPECIALIST_PRESETS, specialistPresetInput } from "@/lib/agents/specialist-presets";
import type { ClientAgent, ClientAgentDetail } from "@/lib/agents/types";
import { OrbitInlineMissionCard } from "@/components/agents/orbit-inline-mission-card";
import { OrbitMachinePane } from "@/components/agents/orbit-machine-pane";
import { AgentsHome } from "@/components/agents/agents-home";
import {
  liveDesktopStatusInfo,
  personalSandboxDesktopInput,
  pickLiveDesktopAgent,
} from "@/components/agents/orbit-live-desktop-launcher";
import {
  BuiltinDesktopSurface,
  ComputerPoster,
} from "@/components/agents/agent-computer";
import { ORBIT_EXPANDED_KEY, sortOrbitAgents } from "@/components/app/sidebar-lists";
import { AgentProfile, normalizeAgentPanelTab } from "@/components/agents/agent-panel";
import { AgentThreadHeader } from "@/components/agents/agent-thread-header";

(globalThis as { React?: typeof React }).React = React;

const ROOT = path.resolve(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const stripComments = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

function mockAgent(id: string, patch: Partial<ClientAgent> = {}): ClientAgent {
  return {
    id,
    name: id,
    role: "",
    avatar: { shape: "orb", tone: "teal", eyes: "soft", mark: "none" },
    style: "direct",
    instructions: "",
    model: null,
    reasoningEffort: null,
    approvalMode: "balanced",
    connectorIds: [],
    projectId: null,
    conversationId: `conv_${id}`,
    status: "active",
    proactive: true,
    notify: "results",
    pinnedAt: null,
    template: null,
    lastReflectedAt: null,
    sortOrder: 0,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    state: "idle",
    stateSentence: "Ready",
    task: null,
    needsYou: 0,
    nextRoutine: null,
    newIdeas: 0,
    computer: { enabled: true, status: "awake" },
    executionTarget: "cloud",
    computerPolicy: "ask",
    ...patch,
  } as ClientAgent;
}

const ROUTER = {
  push() {},
  replace() {},
  prefetch() {},
  refresh() {},
  back() {},
  forward() {},
};

const renderWithProviders = (el: React.ReactElement) =>
  renderToStaticMarkup(
    React.createElement(
      AppRouterContext.Provider,
      { value: ROUTER as never },
      React.createElement(TooltipProvider, null, el),
    ),
  );

// ---------------------------------------------------------------------------
// 1. Mission router & title derivation
// ---------------------------------------------------------------------------

test("matchSpecialistForMission routes bilingual prompts to the best active specialist or falls back cleanly", () => {
  const roster = [
    mockAgent("scout", { name: "Scout", role: "Research analyst and competitive briefings", template: "researcher" }),
    mockAgent("orion", { name: "Orion", role: "Software engineer and debugging", status: "active" }),
    mockAgent("paused-writer", { name: "Quill", role: "Editorial writer", status: "paused" }),
  ];

  const named = matchSpecialistForMission("Ask Orion to review the release notes", roster);
  assert.equal(named.kind, "existing");
  assert.equal(named.agent?.id, "orion");

  const researchFr = matchSpecialistForMission("Fais une analyse concurrentielle et un rapport avec sources", roster);
  assert.equal(researchFr.kind, "existing");
  assert.equal(researchFr.agent?.id, "scout");

  const code = matchSpecialistForMission("Fix the TypeScript bug in the API route and run tests", roster);
  assert.equal(code.kind, "existing");
  assert.equal(code.agent?.id, "orion");

  const paused = matchSpecialistForMission("Draft a newsletter post with Quill", roster);
  assert.equal(paused.kind, "new");
  assert.equal(paused.agent, null);

  assert.equal(matchSpecialistForMission("Research AI agents", []).kind, "new");
});

test("deriveMissionTitle trims cleanly to <= 80 chars", () => {
  assert.equal(deriveMissionTitle("   Research AI pricing. Also compare SLAs.  "), "Research AI pricing");
  const long = "Build a comprehensive real-time telemetry and audit dashboard for every autonomous Orbit agent across cloud and Mac hosts";
  const title = deriveMissionTitle(long);
  assert.ok(title.length <= 80, `title too long: ${title.length}`);
  assert.ok(title.endsWith("…"));
  assert.equal(deriveMissionTitle("   "), "Autonomous mission");
});

// ---------------------------------------------------------------------------
// 2. Specialist presets & Live Sandbox Desktop provisioning schema safety
// ---------------------------------------------------------------------------

test("all 4 Orbit specialist presets validate against createAgentSchema while AGENT_TEMPLATES stays untouched", () => {
  assert.equal(ORBIT_SPECIALIST_PRESETS.length, 4);
  assert.deepEqual(
    AGENT_TEMPLATES.map((t) => t.id),
    ["chief-of-staff", "researcher", "deal-finder", "trip-planner", "writer", "monitor", "custom"],
  );
  for (const preset of ORBIT_SPECIALIST_PRESETS) {
    const body = specialistPresetInput(preset, {
      name: preset.defaultName,
      creationKey: "11111111-1111-4111-8111-111111111111",
    });
    const parsed = createAgentSchema.parse(body);
    assert.equal(parsed.name, preset.defaultName);
    assert.ok(parsed.starterMessage && parsed.starterMessage.length > 10);
    assert.equal(parsed.executionTarget, "cloud");
  }
});

test("Live Sandbox Desktop launcher selects best cloud desktop and generates schema-valid personal desktop input", () => {
  const macOnly = mockAgent("mac1", { name: "MacBot", executionTarget: "mac", computer: null });
  const asleep = mockAgent("c1", { name: "Sandbox Desktop", computer: { enabled: true, status: "asleep" } });
  const awake = mockAgent("c2", { name: "Scout", computer: { enabled: true, status: "awake" } });

  assert.equal(pickLiveDesktopAgent([macOnly]), null);
  assert.equal(pickLiveDesktopAgent([macOnly, asleep])?.id, "c1");
  assert.equal(pickLiveDesktopAgent([macOnly, asleep, awake])?.id, "c2");
  assert.equal(pickLiveDesktopAgent([macOnly, asleep, awake], "c1")?.id, "c1");

  assert.equal(liveDesktopStatusInfo(null).tone, "empty");
  assert.equal(liveDesktopStatusInfo(awake).tone, "live");
  assert.equal(liveDesktopStatusInfo(asleep).tone, "ready");

  const first = personalSandboxDesktopInput([], "22222222-2222-4222-8222-222222222222");
  assert.equal(createAgentSchema.parse(first).name, "Sandbox Desktop");
  assert.equal(first.executionTarget, "cloud");

  const second = personalSandboxDesktopInput([asleep], "33333333-3333-4333-8333-333333333333");
  assert.equal(createAgentSchema.parse(second).name, "Sandbox Desktop 2");
});

// ---------------------------------------------------------------------------
// 3. Cross-worker locked contracts: OrbitInlineMissionCard & 3-tab OrbitMachinePane
// ---------------------------------------------------------------------------

test("OrbitInlineMissionCard renders all locked statuses cleanly with Orbit link and controls", () => {
  const runningHtml = renderWithProviders(
    React.createElement(OrbitInlineMissionCard, {
      sessionId: "sess_1",
      title: "Compare competitor pricing",
      status: "running",
      where: "Cloud sandbox",
      orbitUrl: "/work/sess_1",
      agentName: "Scout",
      activeStep: "Reading pricing tables",
      sandboxPosture: "Isolated · Active",
      onPause: () => {},
      onStop: () => {},
    }),
  );
  assert.match(runningHtml, /data-orbit-inline-mission="sess_1"/);
  assert.match(runningHtml, /Compare competitor pricing/);
  assert.match(runningHtml, /Reading pricing tables/);
  assert.match(runningHtml, /Isolated · Active/);
  assert.match(runningHtml, /href="\/work\/sess_1"/);
  assert.match(runningHtml, /Open in Orbit/);
  assert.match(runningHtml, /Pause Compare competitor pricing/);
  assert.match(runningHtml, /Stop Compare competitor pricing/);

  const approvalHtml = renderWithProviders(
    React.createElement(OrbitInlineMissionCard, {
      sessionId: "sess_2",
      title: "Send weekly digest",
      status: "waiting_approval",
      orbitUrl: "/work/sess_2",
      onStop: () => {},
    }),
  );
  assert.match(approvalHtml, /Needs approval/);
  assert.match(approvalHtml, /Review/);
});

test("OrbitMachinePane renders 3 clean tabs (Desktop | Activity | Files), hides inactive tabs with zero white void, and has zero telemetry pill strip or lg: classes", () => {
  const agent = mockAgent("scout", { name: "Scout", role: "Research" });
  const html = renderWithProviders(
    React.createElement(OrbitMachinePane, {
      agent,
      initialTab: "live",
      onClose: () => {},
      onExpandFullscreen: () => {},
    }),
  );
  assert.match(html, /data-orbit-machine-pane="scout"/);
  assert.match(html, />Desktop</);
  assert.match(html, />Activity</);
  assert.match(html, />Files</);
  assert.match(html, /Open full-screen view/);
  assert.match(html, /aria-label="Computer options"/);

  // Old 4-tab + 3-sub-tab maze and telemetry pill strip are completely gone
  assert.doesNotMatch(html, /Audit &amp; Machine/);
  assert.doesNotMatch(html, /Activity &amp; Files/);
  assert.doesNotMatch(html, /Steps &amp; Diffs/);
  assert.doesNotMatch(html, /Sandbox telemetry connecting/);

  // Every TabsContent hides inactive panels so flex-1 never creates a 350px white void
  const paneSrc = stripComments(read("src/components/agents/orbit-machine-pane.tsx"));
  const contentTags = paneSrc.match(/<TabsContent\b[\s\S]*?>/g) ?? [];
  assert.equal(contentTags.length, 3);
  for (const tag of contentTags) {
    assert.match(tag, /data-\[state=inactive\]:hidden/, "inactive TabsContent must be display:none");
  }

  // Guardrail: zero viewport `lg:` breakpoints in OrbitMachinePane or AgentComputerOverlay.
  for (const rel of [
    "src/components/agents/orbit-machine-pane.tsx",
    "src/components/agents/agent-computer.tsx",
  ]) {
    const code = stripComments(read(rel));
    assert.ok(!/\b(?:max-)?lg:/.test(code), `${rel} must not use viewport lg: classes`);
  }
  assert.equal(normalizeAgentPanelTab("machine"), "machine");
  assert.equal(normalizeAgentPanelTab("computer"), "computer");
  assert.equal(normalizeAgentPanelTab("profile"), "profile");
  assert.equal(normalizeAgentPanelTab("legacy-goals"), "profile");
  assert.equal(normalizeAgentPanelTab(null), null);
});

// ---------------------------------------------------------------------------
// 4. Gemini Agent / ChatGPT Dots Orbit Home, AgentPanel & ThreadHeader
// ---------------------------------------------------------------------------

test("AgentsHome renders serene centered editorial canvas, central composer, 4 prompt pills, and clean hairline roster without clutter", () => {
  const agents = [
    mockAgent("scout", {
      name: "Scout",
      role: "Research",
      state: "working",
      task: {
        sessionId: "s1",
        title: "Market brief",
        status: "running",
        needsAttention: false,
        lastActivityAt: "2026-12-26T10:00:00.000Z",
        conversationId: "conv_scout",
      },
    }),
    mockAgent("orion", { name: "Orion", role: "Engineering", state: "idle" }),
  ];
  const AgentsHomeTyped = AgentsHome as (
    props: NonNullable<Parameters<typeof AgentsHome>[0]>,
  ) => React.ReactElement;
  const html = renderWithProviders(
    React.createElement(AgentsHomeTyped, { initialAgents: agents, plan: "PRO" }),
  );

  // Centered editorial measure & quiet header controls
  assert.match(html, /max-w-\[44rem\]/);
  assert.match(html, />Desktop</);
  assert.match(html, />New agent</);

  // Serene central composer + 4 quiet prompt pills
  assert.match(html, /What should Orbit handle\?/);
  assert.match(html, /Weekly competitor brief/);
  assert.match(html, /Triage my inbox/);
  assert.match(html, /Monitor a website/);
  assert.match(html, /Research &amp; summarize/);

  // Hairline roster rows
  assert.match(html, /data-agent-row="scout"/);
  assert.match(html, /data-agent-row="orion"/);

  // No filter rail when <= 3 agents, no search bar when <= 5 agents, no cluttered bars
  assert.doesNotMatch(html, /aria-label="Filter agents"/);
  assert.doesNotMatch(html, /Search agents/);
  assert.doesNotMatch(html, /data-orbit-live-desktop-bar/);
  assert.doesNotMatch(html, /orbit-pulse-bar/);
  assert.doesNotMatch(html, /Quick-start specialists/);
});

test("AgentsHome reveals filters when > 3 agents and search when > 5 agents", () => {
  const six = Array.from({ length: 6 }, (_, i) => mockAgent(`a${i}`, { name: `Agent ${i}` }));
  const AgentsHomeTyped = AgentsHome as (
    props: NonNullable<Parameters<typeof AgentsHome>[0]>,
  ) => React.ReactElement;
  const html = renderWithProviders(
    React.createElement(AgentsHomeTyped, { initialAgents: six, plan: "PRO" }),
  );
  assert.match(html, /aria-label="Filter agents"/);
  assert.match(html, /Search agents/);
});

test("AgentProfile puts Name, What it does, and Schedule up front and tucks advanced controls inside collapsed disclosure", () => {
  const agent = mockAgent("scout", { name: "Scout", instructions: "Summarize weekly AI news." });
  const detail = {
    agent,
    goals: [],
    ideas: [],
    notes: [],
    routines: [],
    tasks: [],
    computer: null,
    computerConfigured: false,
    computerAccess: { ok: false, reason: "server_off", message: "Computers aren’t available on this server.", upgradePlan: null },
  } as unknown as ClientAgentDetail;
  const html = renderWithProviders(
    React.createElement(AgentProfile, { detail, onChanged: () => {} }),
  );
  assert.match(html, />Name</);
  assert.match(html, />What it does</);
  assert.match(html, />Schedule</);
  assert.match(html, /<details\b[^>]*>[\s\S]*Advanced settings/);
  // Collapsed by default (no `open` attribute on <details>)
  assert.doesNotMatch(html, /<details\b[^>]*\bopen\b/);
});

test("AgentThreadHeader stays clean with Desktop, Settings, and overflow menu", () => {
  const agent = mockAgent("scout", { name: "Scout", role: "Research" });
  const html = renderWithProviders(
    React.createElement(AgentThreadHeader, {
      agent,
      state: "idle",
      taskTitle: null,
      activePanelTab: null,
      onTogglePanel: () => {},
    }),
  );
  assert.match(html, /Scout/);
  assert.match(html, />Desktop</);
  assert.match(html, /aria-label="Scout settings"/);
  assert.match(html, /aria-label="More for Scout"/);
});

// ---------------------------------------------------------------------------
// 5. Auto-detect local Docker broker
// ---------------------------------------------------------------------------

test("computer provider auto-detects local Linux Docker broker when unset, and honors off/none/disabled kill switches", () => {
  const mod = Module as unknown as {
    _load: (request: string, parent: unknown, isMain: boolean) => unknown;
  };
  const origLoad = mod._load;
  mod._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === "server-only") return {};
    return origLoad.call(this, request, parent, isMain);
  };
  try {
    const req = createRequire(import.meta.url);
    const { resolveComputerProvider } = req("../src/lib/computer/provider") as typeof import("@/lib/computer/provider");

    // Hard kill switches always return null even when a Linux broker exists
    for (const offMode of ["off", "none", "disabled", "OFF", " None "]) {
      const p = resolveComputerProvider({
        mode: offMode,
        platform: "linux",
        checkExists: () => true,
      });
      assert.equal(p, null, `mode=${offMode} must disable computers`);
    }

    // Auto-detects on Linux when broker socket exists
    const viaSocket = resolveComputerProvider({
      mode: "",
      platform: "linux",
      checkExists: (p) => p === "/run/juno-computers/broker.sock",
    });
    assert.equal(viaSocket?.name, "docker");

    // Auto-detects on Linux when setup-vm.sh sudo broker + policy exist
    const viaSudoBroker = resolveComputerProvider({
      mode: "",
      platform: "linux",
      checkExists: (p) =>
        p === "/usr/local/sbin/juno-computer-docker-broker" || p === "/etc/juno/computer-broker.json",
    });
    assert.equal(viaSudoBroker?.name, "docker");

    // Falls back to lightweight built-in sandbox provider when unset and no Linux Docker broker exists
    assert.equal(
      resolveComputerProvider({ mode: "", platform: "win32", checkExists: () => false })?.name,
      "builtin",
    );
    assert.equal(
      resolveComputerProvider({ mode: "", platform: "linux", checkExists: () => false })?.name,
      "builtin",
    );
    // Explicit builtin mode always returns builtin
    assert.equal(
      resolveComputerProvider({ mode: "builtin", platform: "linux", checkExists: () => true })?.name,
      "builtin",
    );
  } finally {
    mod._load = origLoad;
  }
});

// ---------------------------------------------------------------------------
// 5b. Sidebar Orbit expansion & strict separation from Recent chats
// ---------------------------------------------------------------------------

test("sidebar Orbit expands inline with accessible rotating chevron, zero + rotation, and excludes agent threads from Recent", () => {
  assert.equal(ORBIT_EXPANDED_KEY, "juno:sidebar:orbit:expanded");

  const sorted = sortOrbitAgents([
    { name: "Zoe", state: "idle", pinnedAt: null, updatedAt: "2026-12-01T00:00:00.000Z" },
    { name: "Alice", state: "idle", pinnedAt: null, updatedAt: "2026-12-01T00:00:00.000Z" },
    { name: "Pinny", state: "idle", pinnedAt: "2026-12-02T00:00:00.000Z", updatedAt: "2026-12-01T00:00:00.000Z" },
    { name: "Worker", state: "working", pinnedAt: null, updatedAt: "2026-12-01T00:00:00.000Z" },
    { name: "Waiter", state: "waiting", pinnedAt: null, updatedAt: "2026-12-01T00:00:00.000Z" },
    { name: "Blocker", state: "blocked", pinnedAt: null, updatedAt: "2026-12-03T00:00:00.000Z" },
  ]);
  assert.deepEqual(
    sorted.map((a) => a.name),
    ["Blocker", "Waiter", "Worker", "Pinny", "Alice", "Zoe"],
  );

  const sidebar = read("src/components/app/app-sidebar.tsx");
  assert.match(sidebar, /href="\/agents"/);
  assert.match(sidebar, /aria-expanded=\{orbitExpanded\}/);
  assert.match(sidebar, /Collapse Orbit agents/);
  assert.match(sidebar, /Show all Orbit agents/);
  assert.match(sidebar, /orbitExpanded && "rotate-90"/);
  assert.match(sidebar, /ORBIT_EXPANDED_KEY/);
  assert.match(sidebar, /Start your first agent/);
  assert.match(sidebar, /<Plus className="size-4" motion="none" \/>/);
  assert.match(sidebar, /agentConversationIds = React\.useMemo/);
  assert.match(sidebar, /!agentConversationIds\.has\(c\.id\)/);

  const queries = read("src/lib/queries.ts");
  assert.match(queries, /includeAgents\?: boolean/);
  assert.match(queries, /\.\.\.\(opts\.includeAgents \? \{\} : \{ agentId: null \}\)/);

  const recents = read("src/app/api/recents/route.ts");
  assert.match(recents, /agentId: null/);
});

test("BuiltinDesktopSurface renders live JPEG frame, safe URL preview, and interactive command bar", () => {
  assert.ok(ComputerPoster);
  const html = renderWithProviders(
    React.createElement(BuiltinDesktopSurface, {
      agentId: "scout",
      agentName: "Scout",
    }),
  );
  assert.match(html, /data-builtin-desktop="scout"/);
  assert.match(html, /\/api\/agents\/scout\/computer\/poster\?live=1&amp;v=/);
  assert.match(html, /Open URL preview/);
  assert.match(html, /Run command in \/home\/agent\/work/);
});

// ---------------------------------------------------------------------------
// 6. CSS & styling invariants
// ---------------------------------------------------------------------------

test("agents.css obeys zero backdrop-filter, zero ease-in-out loops, and zero universal sibling selectors", () => {
  const css = read("src/components/agents/agents.css");
  assert.doesNotMatch(css, /backdrop-filter/);
  assert.doesNotMatch(css, /\*\s*[+~]|(?<!\()\s+[+~]\s+/);
  for (const m of css.matchAll(/animation: [\w-]+ [^;]*infinite/g)) {
    assert.doesNotMatch(m[0], /\bease-in-out\b|var\(--ease-in-out/, m[0]);
  }
});
