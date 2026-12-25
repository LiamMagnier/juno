/**
 * Protocol & Workspace Stream Bridge.
 *
 * Projects `HarnessEvent` onto:
 * 1. Canonical Agent Protocol v1.1 (`src/lib/agent-protocol/protocol.generated.ts`)
 *    so web, Mac, and iOS fold the exact same transcript via `foldAgentEvents`
 *    with ZERO drift from `contracts/agent/juno-agent-protocol-v1.json`.
 * 2. Additive `ClientActivityEvent` projections (`HarnessActivityProjection`)
 *    matching `workspace-lead`'s #12 contract (`plan`, `patch`, `verification`).
 */

import {
  AGENT_PROTOCOL,
  type AgentBudgetLimit,
  type AgentEvent,
  type AgentEventBody,
  type AgentFileChangeKind,
  type AgentPlanStepStatus,
  type AgentRisk,
  type AgentRunEndReason,
  type AgentToolKind,
  type AgentToolResultStatus,
} from "@/lib/agent-protocol/protocol.generated";
import { scanAndRedact } from "@/lib/security/dlp";
import type { ToolRisk } from "@/lib/tools/types";
import type {
  BudgetAxis,
  HarnessActivityProjection,
  HarnessEvent,
  HarnessPlanStepStatus,
  HarnessRunEndReason,
  ToolExecutionOutcome,
} from "./types";

function mapRisk(risk: ToolRisk): AgentRisk {
  switch (risk) {
    case "read":
      return "read";
    case "write":
      return "write";
    case "external":
      return "critical";
    case "destructive":
      return "destructive";
  }
}

function mapToolKind(toolName: string): AgentToolKind {
  switch (toolName) {
    case "read_file":
    case "read_document":
      return "read";
    case "edit_file":
    case "write_file":
    case "edit_files":
      return "edit";
    case "bash":
    case "run_code":
    case "code_interpreter":
      return "execute";
    case "grep":
    case "glob":
    case "search_chats":
      return "search";
    case "web_search":
    case "web_fetch":
    case "search_news":
      return "fetch";
    case "update_plan":
      return "think";
    default:
      return "other";
  }
}

function mapToolResultStatus(outcome: ToolExecutionOutcome): AgentToolResultStatus {
  switch (outcome.status) {
    case "succeeded":
      return "ok";
    case "denied":
    case "expired":
      return "denied";
    case "cancelled":
      return "not_executed";
    case "outcome_unknown":
      return "unknown";
    default:
      return "error";
  }
}

function mapPlanStepStatus(status: HarnessPlanStepStatus): AgentPlanStepStatus {
  return status;
}

function mapEndReason(reason: HarnessRunEndReason): AgentRunEndReason {
  switch (reason) {
    case "done_checked":
      return "done_checked";
    case "done_unchecked":
      return "done_unchecked";
    case "checks_failing":
      return "checks_failing";
    case "budget":
      return "budget";
    case "step_limit":
      return "step_limit";
    case "cancelled":
      return "stopped";
    case "blocked":
      return "blocked";
    case "error":
      return "error";
  }
}

function mapBudgetLimit(axis?: BudgetAxis): AgentBudgetLimit {
  switch (axis) {
    case "tokens":
      return "tokens";
    case "cost":
      return "cost";
    case "time":
      return "minutes";
    case "iterations":
    case "tool_calls":
      return "turns";
    default:
      return "unknown";
  }
}

function mapFileChangeKind(change: "created" | "modified" | "deleted" | "moved"): AgentFileChangeKind {
  return change;
}

export interface HarnessProtocolProjectorOptions {
  sessionId: string;
  runId: string;
  target?: "local" | "remote" | "cloud";
  workspaceName?: string;
}

/**
 * Stateful projector converting `HarnessEvent` → canonical v1.1 `AgentEvent[]`
 * compatible with `foldAgentEvents` (`src/lib/agent-protocol/fold.ts`) and Swift.
 */
export class HarnessProtocolProjector {
  private seq = 0;
  private itemSeq = 0;
  private openTurnId: string | undefined;
  private modelId: string | undefined;

  constructor(private readonly options: HarnessProtocolProjectorOptions) {}

  private wrap(body: AgentEventBody, at: string, turnId: string | null | undefined = this.openTurnId): AgentEvent {
    this.seq += 1;
    return {
      v: AGENT_PROTOCOL.v,
      id: `${this.options.runId}:${this.seq}`,
      sessionId: this.options.sessionId,
      seq: this.seq,
      at,
      ...(turnId ? { turnId } : {}),
      ...body,
    } as AgentEvent;
  }

  private nextItemId(prefix: string): string {
    this.itemSeq += 1;
    return `${this.options.runId}:${prefix}:${this.itemSeq}`;
  }

  project(event: HarnessEvent): AgentEvent[] {
    switch (event.type) {
      case "run.started":
        this.modelId = event.modelId;
        return [
          this.wrap(
            {
              type: "session.created",
              target: this.options.target ?? "cloud",
              ...(this.options.workspaceName ? { workspaceName: this.options.workspaceName } : {}),
              model: event.modelId,
            },
            event.ts,
            null,
          ),
        ];

      case "route.selected":
        this.modelId = event.route.modelId;
        return [
          this.wrap(
            {
              type: "session.configured",
              model: event.route.modelId,
              ...(event.route.effort ? { effort: event.route.effort } : {}),
            },
            event.ts,
          ),
        ];

      case "plan.updated":
        return [
          this.wrap(
            {
              type: "plan.updated",
              objective: event.plan.objective,
              steps: event.plan.steps.map((s) => ({
                id: s.id,
                text: s.title,
                status: mapPlanStepStatus(s.status),
              })),
            },
            event.ts,
          ),
        ];

      case "plan.proposed":
        return [
          this.wrap(
            {
              type: "plan.proposed",
              planId: event.planId,
              text: scanAndRedact(event.text).sanitizedText,
            },
            event.ts,
          ),
        ];

      case "plan.resolved":
        return [
          this.wrap(
            {
              type: "plan.resolved",
              planId: event.planId,
              decision: event.decision,
            },
            event.ts,
          ),
        ];

      case "context.compacted":
        return [
          this.wrap(
            {
              type: "item.compaction",
              itemId: this.nextItemId("compact"),
              source: event.source,
              beforeMessages: event.beforeMessages,
              afterMessages: event.afterMessages,
            },
            event.ts,
          ),
        ];

      case "model.turn_started":
        this.openTurnId = event.turnId;
        return [
          this.wrap(
            {
              type: "turn.started",
              origin: event.origin === "gate" ? "gate" : "user",
            },
            event.ts,
            event.turnId,
          ),
        ];

      case "model.text_delta":
        return [
          this.wrap(
            {
              type: "item.assistant_text.delta",
              itemId: event.itemId,
              text: event.text,
            },
            event.ts,
          ),
        ];

      case "model.text":
        return [
          this.wrap(
            {
              type: "item.assistant_text",
              itemId: event.itemId,
              text: event.text,
            },
            event.ts,
          ),
        ];

      case "model.thinking_delta":
        return [
          this.wrap(
            {
              type: "item.thinking.delta",
              itemId: event.itemId,
              text: event.text,
            },
            event.ts,
          ),
        ];

      case "model.thinking":
        return [
          this.wrap(
            {
              type: "item.thinking",
              itemId: event.itemId,
              summary: event.summary,
            },
            event.ts,
          ),
        ];

      case "model.retry":
        return [
          this.wrap(
            {
              type: "item.notice",
              itemId: this.nextItemId("retry"),
              source: "runtime",
              text:
                event.fromModelId !== event.toModelId
                  ? `Rerouting from ${event.fromModelId} to ${event.toModelId} (${event.reason})`
                  : `Retrying ${event.fromModelId} (attempt ${event.attempt}/${event.maxAttempts})`,
            },
            event.ts,
          ),
        ];

      case "tool.queued":
        return [
          this.wrap(
            {
              type: "item.tool_call",
              itemId: event.callId,
              toolName: event.toolName,
              toolKind: mapToolKind(event.toolName),
              title: event.title,
              ...(event.inputSummary ? { inputSummary: scanAndRedact(event.inputSummary).sanitizedText.slice(0, 300) } : {}),
              risk: mapRisk(event.risk),
            },
            event.ts,
          ),
        ];

      case "tool.awaiting_approval":
        return [
          this.wrap(
            {
              type: "approval.requested",
              approvalId: event.request.callId,
              itemId: event.request.callId,
              action: event.request.toolName,
              summary: scanAndRedact(event.request.summary).sanitizedText,
              risk:
                event.request.riskTier === "destructive_sensitive"
                  ? "destructive"
                  : event.request.riskTier === "external_action"
                    ? "critical"
                    : event.request.riskTier === "reversible_write"
                      ? "write"
                      : "read",
              digest: event.request.receiptDigest,
              expiresAt: event.request.expiresAt,
            },
            event.ts,
          ),
        ];

      case "tool.approval_resolved":
        return [
          this.wrap(
            {
              type: "approval.resolved",
              approvalId: event.callId,
              decision: event.decision,
              by: event.by === "policy" ? "mode" : event.by,
              ...(event.feedback ? { feedback: scanAndRedact(event.feedback).sanitizedText.slice(0, 300) } : {}),
            },
            event.ts,
          ),
        ];

      case "tool.progress":
        return [
          this.wrap(
            {
              type: "item.tool_output",
              itemId: event.callId,
              channel: event.stream,
              text: scanAndRedact(event.text).sanitizedText,
            },
            event.ts,
          ),
        ];

      case "tool.retrying":
        return [
          this.wrap(
            {
              type: "item.notice",
              itemId: this.nextItemId("tool_retry"),
              source: "runtime",
              text: `Retrying ${event.toolName} (${event.attempt}/${event.maxAttempts}) after ${event.errorCode}`,
            },
            event.ts,
          ),
        ];

      case "tool.finished":
        return [
          this.wrap(
            {
              type: "item.tool_result",
              itemId: event.outcome.callId,
              status: mapToolResultStatus(event.outcome),
              summary: scanAndRedact(event.outcome.body.split("\n")[0] ?? "").sanitizedText.slice(0, 240),
              ...(event.outcome.durationMs !== undefined ? { durationMs: Math.round(event.outcome.durationMs) } : {}),
              output: scanAndRedact(event.outcome.body).sanitizedText.slice(0, 4_000),
            },
            event.ts,
          ),
        ];

      case "file.changed":
        return [
          this.wrap(
            {
              type: "item.file_change",
              itemId: this.nextItemId("file"),
              path: event.file.path,
              change: mapFileChangeKind(event.file.change),
              linesAdded: event.file.linesAdded ?? 0,
              linesRemoved: event.file.linesRemoved ?? 0,
              ...(event.file.patch ? { patch: scanAndRedact(event.file.patch).sanitizedText.slice(0, 16_000) } : {}),
              ...(event.file.checkpointId ? { checkpointId: event.file.checkpointId } : {}),
              toolItemId: event.callId,
            },
            event.ts,
          ),
        ];

      case "verify.result": {
        const out: AgentEvent[] = [
          this.wrap(
            {
              type: "verify.result",
              command: event.result.command,
              passed: event.result.passed,
              exitCode: event.result.exitCode ?? (event.result.passed ? 0 : 1),
              revision: event.result.revision,
              check: event.result.checkId,
              kind: event.result.kind,
              durationMs: Math.round(event.result.durationMs),
              ...(event.result.redactedExcerpt ? { excerpt: event.result.redactedExcerpt.slice(0, 1_500) } : {}),
            },
            event.ts,
          ),
        ];
        if (event.result.kind === "test") {
          out.push(
            this.wrap(
              {
                type: "item.test_run",
                itemId: this.nextItemId("test"),
                command: event.result.command,
                passed: event.result.passed,
                ...(event.result.testsRun !== undefined ? { testsRun: event.result.testsRun } : {}),
                ...(event.result.failures !== undefined ? { failures: event.result.failures } : {}),
                durationMs: Math.round(event.result.durationMs),
              },
              event.ts,
            ),
          );
        }
        return out;
      }

      case "review.findings":
        return [
          this.wrap(
            {
              type: "review.findings",
              round: event.round,
              overall: event.overall,
              findings: event.findings.map((f) => ({
                priority: f.priority,
                title: f.title,
                ...(f.confidence !== undefined ? { confidence: f.confidence } : {}),
                ...(f.path ? { path: f.path } : {}),
                ...(f.line !== undefined ? { line: f.line } : {}),
                ...(f.body ? { body: f.body } : {}),
              })),
              summary: event.summary,
              revision: event.revision,
            },
            event.ts,
          ),
        ];

      case "budget.reached":
        return [
          this.wrap(
            {
              type: "budget.reached",
              scope: "run",
              limit: mapBudgetLimit(event.snapshot.breachedAxis),
              usage: {
                tokens: event.snapshot.used.tokens,
                costMicroUsd: event.snapshot.used.costMicroUsd,
                turns: event.snapshot.used.iterations,
                minutes: Math.round((event.snapshot.used.activeMs / 60_000) * 100) / 100,
              },
            },
            event.ts,
          ),
        ];

      case "run.continued":
        return [
          this.wrap(
            {
              type: "run.continued",
              reason: event.reason,
              detail: scanAndRedact(event.detail).sanitizedText.slice(0, 300),
              ...(event.revision !== undefined ? { revision: event.revision } : {}),
            },
            event.ts,
          ),
        ];

      case "run.outcome": {
        const events: AgentEvent[] = [];
        if (event.usage.inputTokens > 0 || event.usage.outputTokens > 0) {
          events.push(
            this.wrap(
              {
                type: "usage.updated",
                usage: {
                  inputTokens: Math.max(0, event.usage.inputTokens - event.usage.cacheReadTokens - event.usage.cacheWriteTokens),
                  outputTokens: event.usage.outputTokens,
                  ...(event.usage.cacheReadTokens > 0 ? { cacheReadTokens: event.usage.cacheReadTokens } : {}),
                  ...(event.usage.cacheWriteTokens > 0 ? { cacheWriteTokens: event.usage.cacheWriteTokens } : {}),
                  ...(event.usage.reasoningTokens > 0 ? { reasoningTokens: event.usage.reasoningTokens } : {}),
                  costMicroUsd: event.usage.costMicroUsd,
                },
                ...(this.modelId ? { model: this.modelId } : {}),
                scope: "turn",
              },
              event.ts,
            ),
          );
        }
        events.push(
          this.wrap(
            {
              type: "run.outcome",
              endReason: mapEndReason(event.endReason),
              summary: scanAndRedact(event.summary).sanitizedText,
              checks: event.checks.map((c) => ({
                label: `${c.kind}: ${c.command}`,
                passed: c.passed,
                detail: `${Math.round(c.durationMs)}ms`,
              })),
              filesChanged: event.filesChanged,
              durationMs: Math.round(event.durationMs),
            },
            event.ts,
          ),
        );
        if (event.endReason === "cancelled") {
          events.push(this.wrap({ type: "turn.interrupted", reason: event.summary }, event.ts));
        } else if (event.endReason === "error") {
          events.push(
            this.wrap(
              { type: "turn.failed", error: { code: "internal", message: scanAndRedact(event.summary).sanitizedText, retryable: false } },
              event.ts,
            ),
          );
        } else {
          events.push(
            this.wrap(
              {
                type: "turn.completed",
                stopReason:
                  event.endReason === "budget"
                    ? "budget"
                    : event.endReason === "step_limit"
                      ? "max_steps"
                      : event.endReason === "blocked"
                        ? "blocked"
                        : "end_turn",
                durationMs: Math.round(event.durationMs),
                filesChanged: event.filesChanged,
                summary: scanAndRedact(event.summary).sanitizedText,
              },
              event.ts,
            ),
          );
        }
        this.openTurnId = undefined;
        return events;
      }

      case "run.error":
        return [
          this.wrap(
            {
              type: "session.error",
              error: {
                code: "internal",
                message: scanAndRedact(event.message).sanitizedText,
                retryable: event.retryable,
              },
            },
            event.ts,
          ),
        ];

      case "tool.started":
      case "verify.started":
      case "budget.warning":
        return [];
    }
  }
}

/**
 * Projects `HarnessEvent` onto `workspace-lead`'s additive `ClientActivityEvent`
 * extensions (`plan`, `patch`, `verification`) for the unified Chat+Code pane.
 */
export function projectHarnessActivityEvent(
  event: HarnessEvent,
  sessionId?: string,
): HarnessActivityProjection | null {
  switch (event.type) {
    case "plan.updated":
      return {
        kind: "context",
        title: "Updated execution plan",
        detail: `${event.plan.steps.filter((s) => s.status === "completed").length}/${event.plan.steps.length} steps complete`,
        plan: {
          planId: event.plan.planId,
          title: event.plan.objective,
          steps: event.plan.steps.map((s) => ({ id: s.id, text: s.title, status: s.status })),
          ...(event.plan.awaitingApproval !== undefined ? { awaitingApproval: event.plan.awaitingApproval } : {}),
        },
      };

    case "file.changed":
      return {
        kind: "tool",
        title: `${event.file.change === "created" ? "Created" : event.file.change === "deleted" ? "Deleted" : "Edited"} ${event.file.path}`,
        detail: `+${event.file.linesAdded ?? 0} -${event.file.linesRemoved ?? 0}`,
        patch: {
          callId: event.callId,
          ...(sessionId ? { sessionId } : {}),
          files: [
            {
              path: event.file.path,
              change: event.file.change,
              diff: scanAndRedact(event.file.patch ?? "").sanitizedText,
              additions: event.file.linesAdded ?? 0,
              deletions: event.file.linesRemoved ?? 0,
              ...(event.file.checkpointId ? { checkpointId: event.file.checkpointId } : {}),
            },
          ],
        },
      };

    case "verify.started": {
      const kind = event.check.kind === "custom" ? "test" : event.check.kind;
      return {
        kind: "tool",
        title: `Running ${kind} check`,
        detail: event.check.command,
        verification: {
          runId: event.runId,
          kind,
          status: "running",
          summary: `Running ${event.check.command}`,
        },
      };
    }

    case "verify.result": {
      const kind = event.result.kind === "custom" ? "test" : event.result.kind;
      const passedCount =
        event.result.testsRun !== undefined && event.result.failures !== undefined
          ? Math.max(0, event.result.testsRun - event.result.failures - (event.result.skipped ?? 0))
          : undefined;
      return {
        kind: event.result.passed ? "tool" : "warning",
        title: event.result.passed ? `${kind} check passed` : `${kind} check failed`,
        detail: `${event.result.command} (${Math.round(event.result.durationMs)}ms)`,
        verification: {
          runId: event.runId,
          kind,
          status: event.result.passed ? "passed" : "failed",
          summary: event.result.passed
            ? `${event.result.command} passed`
            : `${event.result.command} failed (exit ${event.result.exitCode ?? "unknown"})`,
          ...(passedCount !== undefined ? { passed: passedCount } : {}),
          ...(event.result.failures !== undefined ? { failed: event.result.failures } : {}),
          ...(event.result.skipped !== undefined ? { skipped: event.result.skipped } : {}),
          durationMs: Math.round(event.result.durationMs),
          ...(event.result.redactedExcerpt ? { output: event.result.redactedExcerpt } : {}),
        },
      };
    }

    case "budget.warning":
      return {
        kind: "warning",
        title: "Budget threshold approaching",
        detail: event.warning.detail,
      };

    case "budget.reached":
      return {
        kind: "warning",
        title: "Run budget reached",
        detail: event.snapshot.reason,
      };

    case "run.outcome":
      return {
        kind: "done",
        title: event.endReason === "done_checked" ? "Verified and completed" : "Run finished",
        detail: scanAndRedact(event.summary).sanitizedText,
      };

    default:
      return null;
  }
}
