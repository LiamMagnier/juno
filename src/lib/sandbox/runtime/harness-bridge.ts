/**
 * Phase 3 <-> Phase 5 Integration Contract (`harness-lead` -> `orbit-lead`).
 *
 * Implements `OrbitSandboxToolExecutor implements SandboxExecutionPort` importing the
 * canonical `SandboxExecutionPort` directly from `@/lib/harness/types`:
 * - Routes shell/code/verification commands strictly inside the agent's isolated `SandboxRuntime`
 * - Forwards `req.allowedDomains` for per-call egress narrowing (never widening)
 * - Enforces kill-switch fail-closed latch (`isSandboxKilledSync` + `subscribeKillSwitch`)
 * - Applies command safety guard, DLP output redaction, and modified-file delta reporting
 * - Emits hash-chained audit records for blocked commands, quota breaches, and DLP redactions
 */

import type {
  SandboxExecRequest as HarnessSandboxExecRequest,
  SandboxExecResult as HarnessSandboxExecResult,
  SandboxExecutionPort,
} from "@/lib/harness/types";
import {
  appendChainedAudit,
  getSandboxAuditChainStore,
  type SandboxAuditChainStore,
} from "./audit-chain";
import { isSandboxKilledSync, subscribeKillSwitch } from "./kill-switch";
import type { SandboxHandle, SandboxRuntime } from "./types";

export type { HarnessSandboxExecRequest, HarnessSandboxExecResult, SandboxExecutionPort };

export interface OrbitSandboxToolExecutorOptions {
  runtime: SandboxRuntime;
  resolveHandle: (sandboxId: string) => Promise<SandboxHandle | null> | SandboxHandle | null;
  auditStore?: SandboxAuditChainStore;
}

export class OrbitSandboxToolExecutor implements SandboxExecutionPort {
  private readonly runtime: SandboxRuntime;
  private readonly resolveHandle: OrbitSandboxToolExecutorOptions["resolveHandle"];
  private readonly auditStore: SandboxAuditChainStore;

  constructor(opts: OrbitSandboxToolExecutorOptions) {
    this.runtime = opts.runtime;
    this.resolveHandle = opts.resolveHandle;
    this.auditStore = opts.auditStore ?? getSandboxAuditChainStore();
  }

  async available(): Promise<{ ok: boolean; reason?: string }> {
    const h = await this.runtime.health();
    return h.ok ? { ok: true } : { ok: false, reason: h.reason };
  }

  async exec(req: HarnessSandboxExecRequest): Promise<HarnessSandboxExecResult> {
    const handle = await this.resolveHandle(req.sandboxId);
    if (!handle) {
      return {
        status: "outcome_unknown",
        exitCode: null,
        stdout: "",
        stderr: `Sandbox "${req.sandboxId}" could not be resolved.`,
        durationMs: 0,
      };
    }

    if (isSandboxKilledSync(handle.userId, handle.agentId)) {
      return {
        status: "cancelled",
        exitCode: null,
        stdout: "",
        stderr: "Sandbox was terminated by kill-switch.",
        durationMs: 0,
      };
    }

    // Combine the caller's AbortSignal with the live kill-switch listener so a kill-switch
    // mid-execution immediately aborts the command without waiting on DB polling.
    const combined = new AbortController();
    const onCallerAbort = () => combined.abort();
    if (req.signal.aborted) {
      combined.abort();
    } else {
      req.signal.addEventListener("abort", onCallerAbort, { once: true });
    }
    const unsubKill = subscribeKillSwitch((ev) => {
      if (ev.userId === handle.userId && ev.agentId === handle.agentId) {
        combined.abort();
      }
    });

    try {
      const result = await this.runtime.exec(handle, {
        command: req.command,
        language: req.language ?? "bash",
        code: req.code,
        cwd: req.cwd,
        timeoutMs: req.timeoutMs,
        networkPolicy: req.networkPolicy,
        allowedDomains: req.allowedDomains,
        signal: combined.signal,
        onOutput: req.onOutput,
      });

      if (result.status === "blocked") {
        await appendChainedAudit(this.auditStore, {
          userId: handle.userId,
          agentId: handle.agentId,
          kind: result.egressBlocked > 0 ? "egress_blocked" : "command_blocked",
          actor: "runner",
          detail: {
            runId: req.runId,
            rule: result.blockedRule ?? "policy",
            reason: result.blockedReason ?? "blocked",
          },
        }).catch(() => undefined);
      } else if (result.status === "quota_exceeded") {
        await appendChainedAudit(this.auditStore, {
          userId: handle.userId,
          agentId: handle.agentId,
          kind: "quota_exceeded",
          actor: "runner",
          detail: {
            runId: req.runId,
            quotaAxis: result.quotaBreached ?? "unknown",
          },
        }).catch(() => undefined);
      }

      if (result.dlpRedactions > 0) {
        await appendChainedAudit(this.auditStore, {
          userId: handle.userId,
          agentId: handle.agentId,
          kind: "dlp_redacted",
          actor: "runner",
          detail: {
            runId: req.runId,
            redactedCount: result.dlpRedactions,
          },
        }).catch(() => undefined);
      }

      const mappedStatus: HarnessSandboxExecResult["status"] =
        result.status === "killed"
          ? "cancelled"
          : result.status === "quota_exceeded"
            ? "failed"
            : result.status;

      return {
        status: mappedStatus,
        exitCode: result.exitCode,
        stdout: result.stdout,
        stderr: result.stderr,
        durationMs: result.durationMs,
        modifiedFiles: result.modifiedFiles.map((d) => ({
          path: d.path,
          change: d.change,
          ...(d.patch ? { patch: d.patch } : {}),
        })),
      };
    } finally {
      req.signal.removeEventListener("abort", onCallerAbort);
      unsubKill();
    }
  }
}

export { isSandboxKilled, isSandboxKilledSync } from "./kill-switch";
