/**
 * Automated Verifier / Critic Engine.
 *
 * Runs deterministic checks (`typecheck`, `lint`, `test`, `build`, `custom`)
 * strictly through `SandboxExecutionPort` (NEVER unsandboxed on the host) and
 * optionally invokes a structured diff critic before declaring task completion.
 *
 * Guarantees:
 * - Never declares `passed` if any required check failed or timed out.
 * - Never declares `passed` if a critic emitted a `p0` or `p1` blocking finding.
 * - Redacts all captured output excerpts through `scanAndRedact` before returning
 *   or streaming so test output containing secrets never leaks.
 * - Synthesizes a concrete, bounded `repairPrompt` telling the agent exactly
 *   which checks/findings failed so the harness can execute bounded self-repair.
 */

import { scanAndRedact } from "@/lib/security/dlp";
import type { HarnessTracer } from "./trace";
import {
  systemHarnessClock,
  type CriticFinding,
  type HarnessClock,
  type HarnessEvent,
  type PinnedConstraint,
  type SandboxExecutionPort,
  type VerificationCheckSpec,
  type VerificationOutcome,
  type VerificationResult,
} from "./types";

const MAX_EXCERPT_CHARS = 2_000;

export interface DiffCriticPort {
  review(input: {
    changedFiles: readonly string[];
    diff: string;
    constraints: readonly PinnedConstraint[];
    signal: AbortSignal;
  }): Promise<{
    overall: "correct" | "incorrect";
    findings: readonly CriticFinding[];
    summary: string;
  }>;
}

export interface VerifierCriticInput {
  runId: string;
  sandboxId: string;
  revision: number;
  round: number;
  changedFiles: readonly string[];
  diff?: string;
  checks: readonly VerificationCheckSpec[];
  constraints: readonly PinnedConstraint[];
  signal: AbortSignal;
  tracer?: HarnessTracer;
  onEvent?: (event: HarnessEvent) => void;
}

export interface VerifierCritic {
  verify(input: VerifierCriticInput): Promise<VerificationOutcome>;
}

export interface VerifierCriticOptions {
  sandbox: SandboxExecutionPort;
  critic?: DiffCriticPort;
  clock?: HarnessClock;
}

function parseTestCounts(output: string): { testsRun?: number; failures?: number; skipped?: number } {
  const passMatch = output.match(/\b(?:pass|passed)\s*[:=]?\s*(\d+)/i);
  const failMatch = output.match(/\b(?:fail|failed|failures)\s*[:=]?\s*(\d+)/i);
  const skipMatch = output.match(/\b(?:skip|skipped)\s*[:=]?\s*(\d+)/i);
  const passed = passMatch ? Number(passMatch[1]) : undefined;
  const failures = failMatch ? Number(failMatch[1]) : undefined;
  const skipped = skipMatch ? Number(skipMatch[1]) : undefined;
  if (passed === undefined && failures === undefined) return {};
  return {
    testsRun: (passed ?? 0) + (failures ?? 0) + (skipped ?? 0),
    ...(failures !== undefined ? { failures } : {}),
    ...(skipped !== undefined ? { skipped } : {}),
  };
}

function redactExcerpt(stdout: string, stderr: string): string {
  const combined = [stderr.trim(), stdout.trim()].filter(Boolean).join("\n");
  if (!combined) return "";
  const scrubbed = scanAndRedact(combined).sanitizedText;
  if (scrubbed.length <= MAX_EXCERPT_CHARS) return scrubbed;
  return `…${scrubbed.slice(-MAX_EXCERPT_CHARS)}`;
}

function buildRepairPrompt(
  failedChecks: readonly VerificationResult[],
  blockingFindings: readonly CriticFinding[],
): string {
  const lines: string[] = [
    "Automated verification failed before completion. Fix every issue below and verify again:",
  ];
  for (const check of failedChecks) {
    lines.push(
      `- [${check.kind}] \`${check.command}\` failed (exit ${check.exitCode ?? "unknown"}):\n  ${check.redactedExcerpt.replace(/\n/g, "\n  ").slice(0, 600)}`,
    );
  }
  for (const finding of blockingFindings) {
    const loc = finding.path ? ` (${finding.path}${finding.line ? `:${finding.line}` : ""})` : "";
    lines.push(`- [review:${finding.priority}] ${finding.title}${loc}${finding.body ? `: ${finding.body.slice(0, 240)}` : ""}`);
  }
  return lines.join("\n");
}

export function createVerifierCritic(options: VerifierCriticOptions): VerifierCritic {
  const clock = options.clock ?? systemHarnessClock;

  return {
    async verify(input: VerifierCriticInput): Promise<VerificationOutcome> {
      const ts = () => new Date(clock.now()).toISOString();
      const results: VerificationResult[] = [];
      const findings: CriticFinding[] = [];

      if (input.checks.length === 0 && !options.critic) {
        return {
          verdict: "unchecked",
          results: [],
          findings: [],
          summary: "No verification checks configured.",
        };
      }

      for (let i = 0; i < input.checks.length; i++) {
        if (input.signal.aborted) {
          throw new DOMException("Verification cancelled.", "AbortError");
        }
        const check = input.checks[i];
        const span = input.tracer?.startSpan("verify", "verify.check", {
          checkId: check.id,
          checkKind: check.kind,
          revision: input.revision,
        });
        input.onEvent?.({
          type: "verify.started",
          runId: input.runId,
          check,
          revision: input.revision,
          ts: ts(),
        });

        const execRes = await options.sandbox.exec({
          sandboxId: input.sandboxId,
          runId: input.runId,
          callId: `verify:${input.runId}:${input.round}:${check.id}`,
          command: check.command,
          timeoutMs: check.timeoutMs,
          networkPolicy: check.networkPolicy ?? "none",
          signal: input.signal,
        });

        const passed = execRes.status === "succeeded" && execRes.exitCode === 0;
        const redactedExcerpt = redactExcerpt(execRes.stdout, execRes.stderr);
        const counts = check.kind === "test" ? parseTestCounts(`${execRes.stdout}\n${execRes.stderr}`) : {};

        const result: VerificationResult = {
          checkId: check.id,
          kind: check.kind,
          command: check.command,
          passed,
          exitCode: execRes.exitCode,
          durationMs: execRes.durationMs,
          revision: input.revision,
          redactedExcerpt,
          ...counts,
        };
        results.push(result);
        span?.end({
          ok: passed,
          errorCode: passed ? undefined : execRes.status,
          attrs: { exitCode: execRes.exitCode, checkKind: check.kind },
        });
        input.onEvent?.({
          type: "verify.result",
          runId: input.runId,
          result,
          ts: ts(),
        });
      }

      // Optional diff critic runs when a diff is present and signal isn't aborted
      let reviewSummary = "";
      if (options.critic && input.diff && input.diff.trim().length > 0 && !input.signal.aborted) {
        const reviewSpan = input.tracer?.startSpan("verify", "verify.critic", {
          revision: input.revision,
          filesChanged: input.changedFiles.length,
        });
        const review = await options.critic.review({
          changedFiles: input.changedFiles,
          diff: scanAndRedact(input.diff).sanitizedText,
          constraints: input.constraints,
          signal: input.signal,
        });
        const safeFindings: CriticFinding[] = review.findings.map((f) => ({
          ...f,
          title: scanAndRedact(f.title).sanitizedText,
          ...(f.body ? { body: scanAndRedact(f.body).sanitizedText.slice(0, 600) } : {}),
        }));
        findings.push(...safeFindings);
        reviewSummary = scanAndRedact(review.summary).sanitizedText;
        reviewSpan?.end({
          ok: review.overall === "correct",
          attrs: { verdict: review.overall, findingsCount: safeFindings.length },
        });
        input.onEvent?.({
          type: "review.findings",
          round: input.round,
          overall: review.overall,
          findings: safeFindings,
          summary: reviewSummary,
          revision: input.revision,
          ts: ts(),
        });
      }

      const requiredById = new Map(input.checks.map((c) => [c.id, c.required]));
      const failedRequired = results.filter((r) => !r.passed && requiredById.get(r.checkId) !== false);
      const blockingFindings = findings.filter((f) => f.priority === "p0" || f.priority === "p1");
      const allPassed = failedRequired.length === 0 && blockingFindings.length === 0;

      if (allPassed) {
        const passedCount = results.filter((r) => r.passed).length;
        return {
          verdict: "passed",
          results,
          findings,
          summary:
            passedCount > 0
              ? `Verified: ${passedCount}/${results.length} check(s) passed${reviewSummary ? ` · ${reviewSummary}` : ""}.`
              : reviewSummary || "Diff review passed.",
        };
      }

      const reasons: string[] = [];
      if (failedRequired.length > 0) {
        reasons.push(`${failedRequired.length} required check(s) failed (${failedRequired.map((r) => r.kind).join(", ")})`);
      }
      if (blockingFindings.length > 0) {
        reasons.push(`${blockingFindings.length} blocking review finding(s)`);
      }

      return {
        verdict: "failed",
        results,
        findings,
        summary: `Verification failed: ${reasons.join("; ")}.`,
        repairPrompt: buildRepairPrompt(failedRequired, blockingFindings),
      };
    },
  };
}
