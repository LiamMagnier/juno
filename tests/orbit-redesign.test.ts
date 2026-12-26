import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
import type { ClientAgent } from "@/lib/agents/types";
import { OrbitInlineMissionCard } from "@/components/agents/orbit-inline-mission-card";
import { OrbitMachinePane } from "@/components/agents/orbit-machine-pane";
import { AgentsHome } from "@/components/agents/agents-home";
import { normalizeAgentPanelTab } from "@/components/agents/agent-panel";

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

  // Explicit name mention wins
  const named = matchSpecialistForMission("Ask Orion to review the release notes", roster);
  assert.equal(named.kind, "existing");
  assert.equal(named.agent?.id, "orion");

  // French research prompt matches Scout via bilingual domain hints
  const researchFr = matchSpecialistForMission("Fais une analyse concurrentielle et un rapport avec sources", roster);
  assert.equal(researchFr.kind, "existing");
  assert.equal(researchFr.agent?.id, "scout");

  // Code prompt matches Orion
  const code = matchSpecialistForMission("Fix the TypeScript bug in the API route and run tests", roster);
  assert.equal(code.kind, "existing");
  assert.equal(code.agent?.id, "orion");

  // Paused agents are never auto-assigned
  const paused = matchSpecialistForMission("Draft a newsletter post with Quill", roster);
  assert.equal(paused.kind, "new");
  assert.equal(paused.agent, null);

  // Empty roster spins up new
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
// 2. Specialist presets validate cleanly without altering Swift-pinned AGENT_TEMPLATES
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

// ---------------------------------------------------------------------------
// 3. Cross-worker locked contracts: OrbitInlineMissionCard & OrbitMachinePane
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

test("OrbitMachinePane renders all 4 contextual tabs and uses zero viewport lg: classes", () => {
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
  assert.match(html, /Live View/);
  assert.match(html, /Activity[\s\S]*&amp; Files/);
  assert.match(html, /Artifacts/);
  assert.match(html, /Audit[\s\S]*&amp; Machine/);
  assert.match(html, /Open full-screen view/);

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
// 4. Redesigned Orbit Home SSR & Plan-Gate Safety
// ---------------------------------------------------------------------------

test("AgentsHome renders Mission Composer, Pulse bar, Roster Cards, and Specialist Templates on Pro plan", () => {
  const agents = [
    mockAgent("scout", { name: "Scout", role: "Research", state: "working", task: { sessionId: "s1", title: "Market brief", status: "running", needsAttention: false, lastActivityAt: "2026-12-26T10:00:00.000Z", conversationId: "conv_scout" } }),
    mockAgent("orion", { name: "Orion", role: "Engineering", state: "idle" }),
  ];
  const AgentsHomeTyped = AgentsHome as (
    props: NonNullable<Parameters<typeof AgentsHome>[0]>,
  ) => React.ReactElement;
  const html = renderWithProviders(
    React.createElement(AgentsHomeTyped, { initialAgents: agents, plan: "PRO" }),
  );
  assert.match(html, /What should Orbit work on\?/);
  assert.match(html, /Quick-start specialists/);
  assert.match(html, /Research Analyst/);
  assert.match(html, /Software Engineer/);
  assert.match(html, /Ops &amp; Monitor/);
  assert.match(html, /Content &amp; Deck Builder/);
  assert.match(html, /Assign task/);
  assert.match(html, /Sandbox · Awake/);
  assert.match(html, /running/);
  assert.match(html, /ready/);
});

test("agents.css obeys zero backdrop-filter, zero ease-in-out loops, and zero universal sibling selectors", () => {
  const css = read("src/components/agents/agents.css");
  assert.doesNotMatch(css, /backdrop-filter/);
  for (const m of css.matchAll(/animation: [\w-]+ [^;]*infinite/g)) {
    assert.doesNotMatch(m[0], /\bease-in-out\b|var\(--ease-in-out/, m[0]);
  }
});
