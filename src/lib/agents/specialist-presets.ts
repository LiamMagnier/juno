/**
 * Curated Quick-Start Specialist Presets for Orbit Home.
 *
 * Intentionally kept SEPARATE from `AGENT_TEMPLATES` (`src/lib/agents/templates.ts`),
 * which is contract-pinned byte-for-byte against Swift `NativeAgentModels.swift`
 * (`tests/agents-contract.test.ts`). Every preset below produces a payload that
 * validates cleanly against `createAgentSchema`.
 */

import type { AgentAvatar } from "@/lib/agents/avatar";
import type { AgentStyle, CreateAgentInput } from "@/lib/agents/domain";
import type { WorkPermissionPolicy } from "@/lib/work/domain";

export type SpecialistPresetIcon = "research" | "engineer" | "ops" | "content";

export interface OrbitSpecialistPreset {
  id: string;
  title: string;
  subtitle: string;
  icon: SpecialistPresetIcon;
  /** Closest native template id for `/agents/new?form=1&template=...` handoff. */
  customizeTemplateId: string;
  defaultName: string;
  role: string;
  style: AgentStyle;
  approvalMode: WorkPermissionPolicy;
  avatar: AgentAvatar;
  instructions: string;
  firstGoal: string;
  starterPrompt: string;
  postureLabel: string;
}

export const ORBIT_SPECIALIST_PRESETS: readonly OrbitSpecialistPreset[] = [
  {
    id: "research-analyst",
    title: "Research Analyst",
    subtitle: "Synthesizes primary sources, compares markets, and ships cited briefings.",
    icon: "research",
    customizeTemplateId: "researcher",
    defaultName: "Scout",
    role: "Deep research & competitive briefings",
    style: "direct",
    approvalMode: "balanced",
    avatar: { shape: "halo", tone: "teal", eyes: "round", mark: "none" },
    instructions: [
      "You are an autonomous research analyst. Gather primary sources, cross-verify claims, and lead every deliverable with a clear executive answer.",
      "Deliver structured reports with inline citations and flag uncertainty or conflicting numbers directly.",
      "Always ask before sending external messages or publishing anything.",
    ].join("\n\n"),
    firstGoal: "Produce concise, verified research briefs on demand",
    starterPrompt: "Research the latest AI autonomous agent products (ChatGPT, Claude, Gemini, Grok) and build a concise comparison brief with sources.",
    postureLabel: "Web · Docs",
  },
  {
    id: "software-engineer",
    title: "Software Engineer",
    subtitle: "Builds apps, writes tests, and runs commands in an isolated Linux sandbox.",
    icon: "engineer",
    customizeTemplateId: "custom",
    defaultName: "Orion",
    role: "Full-stack engineering & debugging",
    style: "direct",
    approvalMode: "balanced",
    avatar: { shape: "tile", tone: "juniper", eyes: "wide", mark: "none" },
    instructions: [
      "You are an autonomous software engineer working inside an isolated sandbox.",
      "Inspect existing code before editing, write clean minimal changes, run typechecks and tests, and summarize diffs clearly.",
      "Never push to remotes, deploy to production, or delete irreversible resources without explicit approval.",
    ].join("\n\n"),
    firstGoal: "Ship clean, tested code changes and prototypes inside a hardened sandbox",
    starterPrompt: "Inspect my current project workspace, identify the highest-impact technical improvements, and propose a concrete engineering plan.",
    postureLabel: "Sandbox · Shell",
  },
  {
    id: "ops-monitor",
    title: "Ops & Monitor",
    subtitle: "Watches pages, feeds, and KPIs on a schedule and alerts only on real deltas.",
    icon: "ops",
    customizeTemplateId: "monitor",
    defaultName: "Sentry",
    role: "Continuous monitoring & anomaly alerts",
    style: "direct",
    approvalMode: "conservative",
    avatar: { shape: "spark", tone: "coral", eyes: "wide", mark: "visor" },
    instructions: [
      "You monitor websites, changelogs, metrics, and feeds for meaningful changes.",
      "Suppress noise: report only material deltas with what changed, why it matters, and direct source links.",
      "Stay read-only unless explicitly approved to take remediation actions.",
    ].join("\n\n"),
    firstGoal: "Track key sources and surface actionable changes immediately",
    starterPrompt: "Set up a recurring monitoring checklist for my key competitors and dependencies, reporting only material releases or pricing changes.",
    postureLabel: "Scheduled · Quiet",
  },
  {
    id: "content-deck-builder",
    title: "Content & Deck Builder",
    subtitle: "Drafts polished memos, launch posts, and executive decks in your voice.",
    icon: "content",
    customizeTemplateId: "writer",
    defaultName: "Quill",
    role: "Editorial writing & executive decks",
    style: "warm",
    approvalMode: "balanced",
    avatar: { shape: "bloom", tone: "violet", eyes: "soft", mark: "none" },
    instructions: [
      "You craft crisp executive memos, product narratives, launch posts, and presentation decks.",
      "Lead with structure and clarity, adapt to the user's voice, and package final outputs as clean documents or slide decks.",
      "Produce drafts only — never publish or send externally without explicit approval.",
    ].join("\n\n"),
    firstGoal: "Turn rough ideas into publication-ready documents and decks",
    starterPrompt: "Draft an executive product launch memo and 6-slide deck outline with clear positioning, customer value, and next milestones.",
    postureLabel: "Deliverables · Drafts",
  },
];

/** Builds a schema-valid `POST /api/agents` body for a quick-start specialist preset. */
export function specialistPresetInput(
  preset: OrbitSpecialistPreset,
  opts: {
    name: string;
    creationKey: string;
    starterMessage?: string;
    executionTarget?: CreateAgentInput["executionTarget"];
    preferredHostId?: string | null;
    model?: string | null;
    connectorIds?: string[];
  },
): CreateAgentInput & { creationKey: string; starterMessage: string } {
  const machine =
    opts.executionTarget === "mac"
      ? { executionTarget: "mac" as const, preferredHostId: opts.preferredHostId ?? null }
      : { executionTarget: "cloud" as const };

  return {
    name: opts.name,
    role: preset.role,
    avatar: preset.avatar,
    style: preset.style,
    instructions: preset.instructions,
    approvalMode: preset.approvalMode,
    connectorIds: opts.connectorIds ?? [],
    proactive: true,
    notify: "results",
    template: preset.customizeTemplateId,
    firstGoal: preset.firstGoal,
    ...(opts.model ? { model: opts.model } : {}),
    ...machine,
    creationKey: opts.creationKey,
    starterMessage: opts.starterMessage?.trim() || preset.starterPrompt,
  };
}
