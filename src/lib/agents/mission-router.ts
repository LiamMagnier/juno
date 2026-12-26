/**
 * Pure mission-routing & title helpers for Orbit's Universal Mission Composer.
 *
 * Kept React-free and stateless (zero module-level mutable collections) so
 * both the client composer and offline unit tests exercise the exact same
 * specialist selection and title derivation rules.
 */

import type { ClientAgent } from "@/lib/agents/types";
import type { AgentRoutineCadence } from "@/lib/agents/domain";

export type MissionScheduleChoice = "once" | Extract<AgentRoutineCadence, "daily" | "weekdays" | "weekly">;

export interface MissionRouteDecision {
  kind: "existing" | "new";
  agent: ClientAgent | null;
  confidence: number;
  reason: string;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "our",
  "about", "please", "could", "would", "should", "make", "create", "build",
  "find", "check", "help", "need", "want", "every", "les", "des", "une", "pour",
  "avec", "dans", "sur", "par", "que", "qui", "moi", "mon", "mes", "fais",
  "faire", "cree", "crée", "lance", "agent", "tache", "tâche", "mission",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 3 && !STOP_WORDS.has(word));
}

const DOMAIN_HINTS: ReadonlyArray<{ keywords: readonly string[]; roles: readonly string[] }> = [
  {
    keywords: ["research", "recherche", "analyse", "analysis", "compare", "comparatif", "report", "rapport", "sources", "market", "marche", "competitor", "concurrent", "brief", "benchmark"],
    roles: ["research", "analyst", "briefing", "scout", "veille"],
  },
  {
    keywords: ["code", "repo", "github", "bug", "test", "deploy", "api", "app", "site", "website", "dashboard", "refactor", "typescript", "python", "script", "fix", "feature", "build", "debug"],
    roles: ["engineer", "developer", "code", "software", "dev", "builder"],
  },
  {
    keywords: ["monitor", "watch", "alert", "surveille", "veille", "price", "prix", "uptime", "status", "feed", "changes", "changements", "ops", "incident"],
    roles: ["monitor", "ops", "sentry", "watch", "deal", "price"],
  },
  {
    keywords: ["write", "draft", "deck", "slides", "presentation", "email", "mail", "newsletter", "post", "article", "blog", "copy", "doc", "document", "redige", "rediger", "ecris"],
    roles: ["writer", "content", "deck", "draft", "editorial", "quill", "chief", "inbox"],
  },
  {
    keywords: ["inbox", "calendar", "agenda", "meeting", "reunion", "schedule", "follow", "triage", "reply", "repondre"],
    roles: ["chief", "inbox", "calendar", "staff", "assistant", "atlas"],
  },
];

/**
 * Picks the best active agent from the user's roster for a free-form mission,
 * or recommends spinning up a fresh specialist when no active agent fits cleanly.
 */
export function matchSpecialistForMission(
  prompt: string,
  agents: readonly ClientAgent[],
): MissionRouteDecision {
  const active = agents.filter((agent) => agent.status === "active");
  if (active.length === 0) {
    return { kind: "new", agent: null, confidence: 0, reason: "No active agent on roster yet." };
  }

  const promptTokens = new Set(tokenize(prompt));
  if (promptTokens.size === 0) {
    return { kind: "new", agent: null, confidence: 0, reason: "Prompt too short to match a specialist." };
  }

  // Active domain families mentioned in the prompt.
  const matchedRoleHints = new Set<string>();
  for (const domain of DOMAIN_HINTS) {
    if (domain.keywords.some((kw) => promptTokens.has(kw))) {
      for (const roleHint of domain.roles) matchedRoleHints.add(roleHint);
    }
  }

  let bestAgent: ClientAgent | null = null;
  let bestScore = 0;
  let bestReason = "";

  for (const agent of active) {
    const nameTokens = tokenize(agent.name);
    const roleTokens = tokenize(`${agent.role} ${agent.template ?? ""}`);
    const briefTokens = tokenize(agent.instructions);

    let score = 0;
    const reasons: string[] = [];

    // Explicit name mention is an immediate strong signal.
    if (nameTokens.some((tok) => promptTokens.has(tok))) {
      score += 10;
      reasons.push(`mentioned ${agent.name}`);
    }

    // Direct token overlap with role/template.
    let roleOverlap = 0;
    for (const tok of roleTokens) {
      if (promptTokens.has(tok)) roleOverlap += 1;
    }
    if (roleOverlap > 0) {
      score += roleOverlap * 3;
      reasons.push("matches role");
    }

    // Domain family alignment (FR/EN keywords -> role keywords).
    let domainOverlap = 0;
    for (const tok of roleTokens) {
      if (matchedRoleHints.has(tok)) domainOverlap += 1;
    }
    if (domainOverlap > 0) {
      score += domainOverlap * 2.5;
      reasons.push("specialist domain fit");
    }

    // Brief overlap (capped so long briefs don't dominate blindly).
    let briefOverlap = 0;
    for (const tok of briefTokens) {
      if (promptTokens.has(tok)) briefOverlap += 1;
    }
    if (briefOverlap > 0) {
      score += Math.min(4, briefOverlap);
    }

    // Slight tie-breaker for idle/ready agents over busy ones.
    if (score > 0 && agent.state === "idle") score += 0.5;

    if (score > bestScore) {
      bestScore = score;
      bestAgent = agent;
      bestReason = reasons[0] ?? "matches brief";
    }
  }

  if (bestAgent && bestScore >= 2.5) {
    return {
      kind: "existing",
      agent: bestAgent,
      confidence: Math.min(1, Number((bestScore / 10).toFixed(2))),
      reason: bestReason,
    };
  }

  return {
    kind: "new",
    agent: null,
    confidence: 0,
    reason: "Will spin up a dedicated specialist for this mission.",
  };
}

/**
 * Derives a clean, <= 80-char task title from a user's natural-language mission
 * prompt (matching `startAgentTaskSchema`'s 80-char title ceiling).
 */
export function deriveMissionTitle(rawPrompt: string): string {
  const normalized = rawPrompt.replace(/\s+/g, " ").trim();
  if (!normalized) return "Autonomous mission";
  const firstSentence = normalized.split(/(?<=[.!?])\s+/)[0] ?? normalized;
  const cleaned = firstSentence.replace(/[.!?]+$/, "").trim();
  if (cleaned.length <= 76) return cleaned;
  const cut = cleaned.slice(0, 75);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim()}…`;
}

export const SCHEDULE_CHOICE_LABELS: Record<MissionScheduleChoice, { label: string; detail: string }> = {
  once: { label: "Run once", detail: "Starts immediately as a single autonomous mission." },
  daily: { label: "Every day", detail: "Runs now and repeats daily at 9:00 AM." },
  weekdays: { label: "Weekdays", detail: "Runs now and repeats Mon–Fri at 9:00 AM." },
  weekly: { label: "Weekly", detail: "Runs now and repeats every Monday at 9:00 AM." },
};
