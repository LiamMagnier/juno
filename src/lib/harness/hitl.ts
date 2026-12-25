/**
 * Human-in-the-Loop (HITL) Approval Gate — Pure Policy & Digest Layer.
 *
 * Projects onto Juno's unified permission taxonomy (`src/lib/permissions/taxonomy.ts`)
 * and cryptographic action-bound receipts (`src/lib/action-approval.ts`):
 * - Hard-floor categories (`destructive`, `sensitive`, `financial`, `credential`,
 *   `account_security`) are ALWAYS pinned to `allow_once` (never standing grants).
 * - Unattended runs fail closed on any action requiring human approval.
 * - Receipt digest binds exact canonical arguments + policy digest + tool + session
 *   so approving action A can never execute mutated action B.
 */

import {
  ACTION_APPROVAL_TTL_MS,
  actionArgsHash,
  actionPolicyDigest,
  actionReceiptDigest,
  decideActionPolicy,
  effectiveActionRisk,
  type ActionPermissionPolicy,
  type ActionRiskClass,
} from "@/lib/action-approval";
import {
  hardFloorCategories,
  mayGrant,
  tierOf,
  widestGrant,
  type HardFloorCategory,
  type PermissionGrant,
  type PermissionTier,
} from "@/lib/permissions/taxonomy";
import { redactRecord } from "@/lib/security/dlp";
import type { ToolRisk } from "@/lib/tools/types";
import type { HitlApprovalRequest, HitlDecision, HitlGate } from "./types";

const DESTRUCTIVE_COMMAND_PATTERNS: ReadonlyArray<{ re: RegExp; reason: string }> = [
  { re: /\brm\s+(-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r)\b/i, reason: "recursive force delete" },
  { re: /\bsudo\b/, reason: "privilege escalation" },
  { re: /\bgit\s+push\b.*(--force|\s-f\b)/, reason: "git force-push" },
  { re: /\bgit\s+reset\s+--hard\b/, reason: "discards local changes" },
  { re: /\bgit\s+clean\b.*-[a-z]*f/, reason: "deletes untracked files" },
  { re: /\bchmod\s+(-R\s+)?777\b/, reason: "world-writable permissions" },
  { re: /(curl|wget)[^|;&]*\|\s*(ba)?sh\b/, reason: "pipes remote content into shell" },
  { re: /(^|[\s/])\.ssh\b|\.aws\b|\.gnupg\b/, reason: "touches credential directory" },
  { re: /\.env(\.[a-z]+)?\b.*(cat|cp|curl|scp|nc)\b|(cat|cp|curl|scp|nc)\b.*\.env(\.[a-z]+)?\b/, reason: "reads or exfiltrates env secrets" },
  { re: /\b(mkfs|dd\s+if=|shutdown|reboot)\b/i, reason: "system/disk destructive operation" },
];

export function detectDestructiveCommandReason(args: Record<string, unknown>): string | null {
  const cmd = typeof args.command === "string" ? args.command : typeof args.code === "string" ? args.code : "";
  if (!cmd) return null;
  for (const entry of DESTRUCTIVE_COMMAND_PATTERNS) {
    if (entry.re.test(cmd)) return entry.reason;
  }
  return null;
}

export function toActionRiskClass(risk: ToolRisk): ActionRiskClass {
  switch (risk) {
    case "read":
      return "read_only";
    case "write":
      return "reversible_write";
    case "external":
      return "external_write";
    case "destructive":
      return "destructive_or_sensitive";
  }
}

export function classifyHarnessAction(input: {
  toolName: string;
  risk: ToolRisk;
  args: Record<string, unknown>;
}): {
  riskTier: PermissionTier;
  actionRiskClass: ActionRiskClass;
  hardFloors: HardFloorCategory[];
  widestAllowedGrant: PermissionGrant;
  destructiveReason: string | null;
} {
  const destructiveReason = detectDestructiveCommandReason(input.args);
  const effectiveRisk: ToolRisk = destructiveReason ? "destructive" : input.risk;
  const riskTier = tierOf("tool_registry", effectiveRisk);
  const hardFloors = hardFloorCategories(input.toolName, riskTier);
  if (destructiveReason && !hardFloors.includes("destructive")) {
    hardFloors.push("destructive");
  }
  const effectiveTier: PermissionTier = hardFloors.length > 0 ? "destructive_sensitive" : riskTier;
  const actionRiskClass: ActionRiskClass =
    effectiveTier === "destructive_sensitive" ? "destructive_or_sensitive" : toActionRiskClass(effectiveRisk);
  const widestAllowedGrant = widestGrant({ tier: effectiveTier, categories: hardFloors });
  return { riskTier: effectiveTier, actionRiskClass, hardFloors, widestAllowedGrant, destructiveReason };
}

/** Builds a cryptographically bound approval request with redacted preview args. */
export function buildHitlApprovalRequest(input: {
  runId: string;
  sessionId: string;
  callId: string;
  userId?: string;
  conversationId?: string | null;
  projectId?: string | null;
  connectorId: string;
  connectorLabel: string;
  toolName: string;
  risk: ToolRisk;
  args: Record<string, unknown>;
  policy: ActionPermissionPolicy;
  lockdown?: boolean;
  blockedConnectors?: readonly string[];
  unattended?: boolean;
  now?: number;
  ttlMs?: number;
}): HitlApprovalRequest {
  const now = input.now ?? Date.now();
  const issuedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + (input.ttlMs ?? ACTION_APPROVAL_TTL_MS)).toISOString();
  const classified = classifyHarnessAction({
    toolName: input.toolName,
    risk: input.risk,
    args: input.args,
  });
  const redactedArgs = redactRecord(input.args, { maxDepth: 5, maxStringChars: 2_000 });
  const summary = classified.destructiveReason
    ? `${input.toolName}: ${classified.destructiveReason}`
    : `${input.connectorLabel} wants to run ${input.toolName}`;
  const policyDigest = actionPolicyDigest({
    policy: input.policy,
    lockdown: !!input.lockdown,
    blockedConnectors: input.blockedConnectors ?? [],
    connectorId: input.connectorId,
    projectId: input.projectId ?? null,
  });
  const argsDigest = actionArgsHash(input.args);
  const receiptDigest = actionReceiptDigest({
    userId: input.userId ?? "anonymous",
    surface: "harness",
    sessionId: input.sessionId,
    conversationId: input.conversationId ?? null,
    projectId: input.projectId ?? null,
    connectorId: input.connectorId,
    connectorVersion: "harness-v1",
    toolName: input.toolName,
    functionName: input.toolName,
    action: `harness.${input.connectorId}.${input.toolName}`,
    args: input.args,
    riskClass: classified.actionRiskClass,
    preview: summary,
    detail: redactedArgs,
    provenance: { source: `run:${input.runId}`, sourceKind: "harness_tool_call", derivedFromUntrusted: true },
    policy: input.policy,
    policyDigest,
    scope: "one_time",
    issuedAt,
    expiresAt,
  });

  return {
    runId: input.runId,
    sessionId: input.sessionId,
    callId: input.callId,
    userId: input.userId,
    conversationId: input.conversationId,
    projectId: input.projectId,
    connectorId: input.connectorId,
    connectorLabel: input.connectorLabel,
    toolName: input.toolName,
    riskTier: classified.riskTier,
    hardFloors: classified.hardFloors,
    summary,
    redactedArgs,
    argsDigest,
    receiptDigest,
    expiresAt,
    unattended: input.unattended,
  };
}

export interface PolicyHitlGateOptions {
  policy?: ActionPermissionPolicy;
  lockdown?: boolean;
  blockedConnectors?: readonly string[];
  unattended?: boolean;
  /** Interactive human prompt callback; receives the cryptographically bound request. */
  promptHuman?: (
    req: HitlApprovalRequest,
    signal: AbortSignal,
  ) => Promise<{ decision: "allow_once" | "allow_task" | "allow_standing" | "deny"; receiptDigest?: string; reason?: string }>;
}

/**
 * Pure policy + interactive HITL gate suitable for unit tests, local evals,
 * and composing with server-side approval stores.
 */
export function createPolicyHitlGate(options: PolicyHitlGateOptions = {}): HitlGate {
  const policy = options.policy ?? "ask_for_any_change";
  const blocked = new Set(options.blockedConnectors ?? []);
  const taskAllowances = new Set<string>();

  return {
    async authorize(req: HitlApprovalRequest, signal: AbortSignal): Promise<HitlDecision> {
      if (signal.aborted) {
        return { kind: "deny", receiptId: null, status: "superseded", by: "host", reason: "Run cancelled before approval." };
      }

      const riskClass: ActionRiskClass =
        req.riskTier === "safe_read"
          ? "read_only"
          : req.riskTier === "reversible_write"
            ? "reversible_write"
            : req.riskTier === "external_action"
              ? "external_write"
              : "destructive_or_sensitive";

      const hasStanding =
        req.hardFloors.length === 0 &&
        taskAllowances.has(`${req.connectorId}:${req.toolName}`) &&
        mayGrant({ tier: req.riskTier, categories: req.hardFloors }, "allow_for_task");

      const firstParty = req.connectorId === "juno_runtime" || req.connectorId === "harness";
      const outcome = decideActionPolicy({
        policy,
        riskClass,
        hasStandingApproval: hasStanding,
        lockdown: !!options.lockdown,
        connectorBlocked: blocked.has(req.connectorId),
        firstParty,
      });

      if (outcome === "block") {
        return { kind: "deny", receiptId: null, status: "blocked", by: "policy", reason: "Action blocked by security policy." };
      }

      // Hard-floor destructive actions ALWAYS require interactive approval even if a caller
      // tried to cache a task allowance.
      const needsHuman = outcome === "ask" || (effectiveActionRisk(riskClass) === "destructive_or_sensitive");
      if (!needsHuman) {
        return { kind: "allow", receiptId: null, scope: hasStanding ? "task" : "one_time", by: hasStanding ? "rule" : "policy" };
      }

      if (options.unattended || req.unattended || !options.promptHuman) {
        return {
          kind: "deny",
          receiptId: null,
          status: "blocked",
          by: "policy",
          reason: "Destructive or approval-gated action cannot run unattended without human confirmation.",
        };
      }

      const answer = await options.promptHuman(req, signal);
      if (signal.aborted) {
        return { kind: "deny", receiptId: null, status: "superseded", by: "host", reason: "Run cancelled while awaiting approval." };
      }
      if (answer.receiptDigest && answer.receiptDigest !== req.receiptDigest) {
        return {
          kind: "deny",
          receiptId: null,
          status: "superseded",
          by: "host",
          reason: "Approval digest mismatch: arguments changed after approval was requested.",
        };
      }
      if (answer.decision === "deny") {
        return {
          kind: "deny",
          receiptId: null,
          status: "denied",
          by: "user",
          reason: answer.reason ?? "Denied by user.",
        };
      }

      // Enforce hard-floor ceiling: standing/task grants downgrade or refuse on destructive actions.
      const requestedGrant: PermissionGrant =
        answer.decision === "allow_standing"
          ? "always_allow"
          : answer.decision === "allow_task"
            ? "allow_for_task"
            : "allow_once";
      const allowedScope = mayGrant({ tier: req.riskTier, categories: req.hardFloors }, requestedGrant)
        ? answer.decision === "allow_standing"
          ? "standing"
          : answer.decision === "allow_task"
            ? "task"
            : "one_time"
        : "one_time";

      if (allowedScope === "task" || allowedScope === "standing") {
        taskAllowances.add(`${req.connectorId}:${req.toolName}`);
      }
      return { kind: "allow", receiptId: `rcpt:${req.callId}`, scope: allowedScope, by: "user" };
    },

    async complete(): Promise<void> {
      // No-op in pure policy gate; durable store adapter settles ActionApprovalReceipt.
    },
  };
}
