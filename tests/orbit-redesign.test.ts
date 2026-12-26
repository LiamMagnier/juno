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
import {
  liveDesktopStatusInfo,
  personalSandboxDesktopInput,
  pickLiveDesktopAgent,
} from "@/components/agents/orbit-live-desktop-launcher";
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
// 4. Anti-Slop Orbit Home SSR & Live Desktop Bar
// ---------------------------------------------------------------------------

test("AgentsHome renders serene composer, Live Sandbox Desktop bar, hairline roster rows, and starter chips without AI-slop pulse bar", () => {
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

  // Header + Live Desktop launcher
  assert.match(html, /Launch live desktop/);
  assert.match(html, /New agent/);
  assert.match(html, /data-orbit-live-desktop-bar=""/);
  assert.match(html, /Live sandbox desktop/);
  assert.match(html, /Open desktop/);
  assert.match(html, /Terminal/);
  assert.match(html, /Files/);
  assert.match(html, /New sandbox/);

  // Serene composer
  assert.match(html, /What should Orbit work on\?/);

  // Hairline roster rows (no chunky multi-badge card grid)
  assert.match(html, /data-agent-row="scout"/);
  assert.match(html, /data-agent-row="orion"/);
  assert.match(html, /Cloud sandbox · Live/);
  assert.match(html, /Assign/);

  // Starter chips row (no 4-col specialist card grid)
  assert.match(html, /Deep research/);
  assert.match(html, /Code &amp; PR/);
  assert.match(html, /Competitive brief/);
  assert.match(html, /Live browser task/);

  // Anti-slop invariants: pulse bar & old specialist card grid are gone
  assert.doesNotMatch(html, /orbit-pulse-bar/);
  assert.doesNotMatch(html, /Quick-start specialists/);
});

test("agents.css obeys zero backdrop-filter, zero ease-in-out loops, and zero universal sibling selectors", () => {
  const css = read("src/components/agents/agents.css");
  assert.doesNotMatch(css, /backdrop-filter/);
  assert.doesNotMatch(css, /\*\s*[+~]|(?<!\()\s+[+~]\s+/);
  for (const m of css.matchAll(/animation: [\w-]+ [^;]*infinite/g)) {
    assert.doesNotMatch(m[0], /\bease-in-out\b|var\(--ease-in-out/, m[0]);
  }
});
