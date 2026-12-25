/**
 * External Cloud / MicroVM Sandbox Runtime Adapters:
 * - `FirecrackerRuntimeDriver` (KVM hardware-virtualized microVMs via Firecracker control plane)
 * - `E2BSandboxDriver` (E2B isolated cloud microVMs)
 * - `ModalSandboxDriver` (Modal isolated container/gVisor sandboxes)
 *
 * All three follow a strict fail-closed contract:
 * - Unconfigured credentials or unreachable control plane -> `health() = { ok: false, externalPrerequisite }`.
 * - Every command passes `evaluateSandboxCommand`, every path passes `validateSandboxPath`,
 *   and every output passes `redactSandboxOutput` BEFORE crossing back into Juno.
 * - Injectable `fetchImpl` lets contract & security tests run 100% locally without live cloud accounts.
 */

import {
  SANDBOX_HOME_ROOT,
  SANDBOX_WORK_ROOT,
  evaluateSandboxCommand,
  normalizeEgressPolicy,
  redactSandboxOutput,
  validateSandboxPath,
} from "../policy";
import { toOrbitSandboxBadgeState } from "../stream-types";
import {
  DEFAULT_SANDBOX_QUOTAS,
  SandboxError,
  type SandboxDriverKind,
  type SandboxEgressPolicy,
  type SandboxExecRequest,
  type SandboxExecResult,
  type SandboxFileDelta,
  type SandboxFileEntry,
  type SandboxHandle,
  type SandboxHealth,
  type SandboxProvisionOptions,
  type SandboxReapReport,
  type SandboxRuntime,
  type SandboxSnapshotRecord,
  type SandboxTelemetry,
} from "../types";

export interface HttpSandboxAdapterConfig {
  driver: Extract<SandboxDriverKind, "firecracker" | "e2b" | "modal">;
  apiBaseUrl: string;
  apiToken: string;
  externalPrerequisite: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

abstract class BaseHttpSandboxDriver implements SandboxRuntime {
  readonly driver: Extract<SandboxDriverKind, "firecracker" | "e2b" | "modal">;
  readonly requiresExternalInfra = true;

  protected readonly apiBaseUrl: string;
  protected readonly apiToken: string;
  protected readonly externalPrerequisite: string;
  protected readonly timeoutMs: number;
  protected readonly fetchImpl: typeof fetch;
  protected readonly policies = new Map<string, SandboxEgressPolicy>();

  constructor(config: HttpSandboxAdapterConfig) {
    this.driver = config.driver;
    this.apiBaseUrl = config.apiBaseUrl.trim().replace(/\/+$/, "");
    this.apiToken = config.apiToken.trim();
    this.externalPrerequisite = config.externalPrerequisite;
    this.timeoutMs = config.timeoutMs ?? 20_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  protected isConfigured(): boolean {
    if (!this.apiBaseUrl || !this.apiToken) return false;
    try {
      const url = new URL(this.apiBaseUrl);
      if (process.env.NODE_ENV === "production" && url.protocol !== "https:") return false;
      return url.protocol === "https:" || url.protocol === "http:";
    } catch {
      return false;
    }
  }

  protected async callJson<T>(
    method: "GET" | "POST" | "PUT" | "DELETE",
    subpath: string,
    body?: unknown,
  ): Promise<T> {
    if (!this.isConfigured()) {
      throw new SandboxError("unavailable", `${this.driver} sandbox driver is not configured.`, this.externalPrerequisite);
    }
    const url = `${this.apiBaseUrl}${subpath}`;
    const res = await this.fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.apiToken}`,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      throw new SandboxError("unreachable", `${this.driver} sandbox provider returned HTTP ${res.status}.`, subpath);
    }
    return (await res.json()) as T;
  }

  async health(): Promise<SandboxHealth> {
    if (!this.isConfigured()) {
      return {
        ok: false,
        driver: this.driver,
        isolated: false,
        reason: `${this.driver} endpoint or credentials are not configured.`,
        externalPrerequisite: this.externalPrerequisite,
      };
    }
    try {
      const data = await this.callJson<{ ok?: boolean; reason?: string }>("GET", "/v1/health");
      return {
        ok: data.ok !== false,
        driver: this.driver,
        isolated: data.ok !== false,
        ...(data.reason ? { reason: data.reason } : {}),
        externalPrerequisite: this.externalPrerequisite,
      };
    } catch (err) {
      return {
        ok: false,
        driver: this.driver,
        isolated: false,
        reason: err instanceof Error ? err.message : `${this.driver} control plane unreachable.`,
        externalPrerequisite: this.externalPrerequisite,
      };
    }
  }

  async provision(opts: SandboxProvisionOptions): Promise<SandboxHandle> {
    const quotas = { ...DEFAULT_SANDBOX_QUOTAS, ...opts.quotas };
    const egress = normalizeEgressPolicy(opts.egress);
    const created = await this.callJson<{ id: string; ref?: string; createdAt?: string; ttlExpiresAt?: string | null }>(
      "POST",
      "/v1/sandboxes",
      {
        agentId: opts.agentId,
        sessionId: opts.sessionId ?? null,
        isolationMode: opts.isolationMode ?? "ephemeral",
        quotas,
        egress,
        imageDigest: opts.imageDigest ?? null,
      },
    );
    const handle: SandboxHandle = {
      sandboxId: created.id,
      agentId: opts.agentId,
      userId: opts.userId,
      sessionId: opts.sessionId ?? null,
      driver: this.driver,
      isolationMode: opts.isolationMode ?? "ephemeral",
      ref: created.ref ?? created.id,
      workspaceRoot: SANDBOX_WORK_ROOT,
      createdAt: created.createdAt ?? new Date().toISOString(),
      ttlExpiresAt: created.ttlExpiresAt ?? null,
    };
    this.policies.set(handle.sandboxId, egress);
    return handle;
  }

  async start(handle: SandboxHandle): Promise<void> {
    await this.callJson("POST", `/v1/sandboxes/${encodeURIComponent(handle.ref)}/start`);
  }

  async pause(handle: SandboxHandle): Promise<void> {
    await this.callJson("POST", `/v1/sandboxes/${encodeURIComponent(handle.ref)}/pause`);
  }

  async resume(handle: SandboxHandle): Promise<void> {
    await this.callJson("POST", `/v1/sandboxes/${encodeURIComponent(handle.ref)}/resume`);
  }

  async stop(handle: SandboxHandle): Promise<void> {
    await this.callJson("POST", `/v1/sandboxes/${encodeURIComponent(handle.ref)}/stop`);
  }

  async destroy(handle: SandboxHandle, opts?: { removeWorkspace?: boolean }): Promise<void> {
    await this.callJson(
      "DELETE",
      `/v1/sandboxes/${encodeURIComponent(handle.ref)}?removeWorkspace=${opts?.removeWorkspace === false ? "0" : "1"}`,
    );
  }

  async killSwitch(handle: SandboxHandle, opts?: { destroyEphemeral?: boolean; reason?: string }): Promise<void> {
    await this.callJson("POST", `/v1/sandboxes/${encodeURIComponent(handle.ref)}/kill`, {
      destroyEphemeral: opts?.destroyEphemeral === true,
      reason: opts?.reason ?? "kill_switch",
    });
  }

  async exec(handle: SandboxHandle, req: SandboxExecRequest): Promise<SandboxExecResult> {
    const language = req.language ?? "bash";
    const source = req.code ?? req.command ?? "";
    const verdict = evaluateSandboxCommand({ language, code: source });
    if (!verdict.allowed) {
      return {
        status: "blocked",
        exitCode: 126,
        stdout: "",
        stderr: verdict.reason ?? "Blocked by sandbox command policy.",
        timedOut: false,
        durationMs: 0,
        blockedRule: verdict.rule,
        blockedReason: verdict.reason,
        dlpRedactions: 0,
        dlpTypes: [],
        egressBlocked: 0,
        modifiedFiles: [],
      };
    }
    if (req.cwd) {
      const cwdCheck = validateSandboxPath(req.cwd, { root: SANDBOX_HOME_ROOT });
      if (!cwdCheck.ok) {
        throw new SandboxError("path_refused", cwdCheck.reason ?? "Invalid cwd.", req.cwd);
      }
    }
    const res = await this.callJson<{
      status?: SandboxExecResult["status"];
      exitCode?: number | null;
      stdout?: string;
      stderr?: string;
      timedOut?: boolean;
      durationMs?: number;
      modifiedFiles?: SandboxFileDelta[];
    }>("POST", `/v1/sandboxes/${encodeURIComponent(handle.ref)}/exec`, {
      language,
      code: source,
      cwd: req.cwd ?? SANDBOX_WORK_ROOT,
      timeoutMs: req.timeoutMs ?? DEFAULT_SANDBOX_QUOTAS.maxWallTimeSec * 1000,
      networkPolicy: req.networkPolicy ?? "allowlist",
    });

    const cleanOut = redactSandboxOutput(res.stdout ?? "");
    const cleanErr = redactSandboxOutput(res.stderr ?? "");
    if (req.onOutput) {
      if (cleanOut.text) req.onOutput({ stream: "stdout", text: cleanOut.text });
      if (cleanErr.text) req.onOutput({ stream: "stderr", text: cleanErr.text });
    }
    return {
      status: res.status ?? (res.exitCode === 0 ? "succeeded" : "failed"),
      exitCode: res.exitCode ?? 0,
      stdout: cleanOut.text,
      stderr: cleanErr.text,
      timedOut: res.timedOut === true,
      durationMs: res.durationMs ?? 0,
      dlpRedactions: cleanOut.redactedCount + cleanErr.redactedCount,
      dlpTypes: Array.from(new Set([...cleanOut.detectedTypes, ...cleanErr.detectedTypes])),
      egressBlocked: 0,
      modifiedFiles: res.modifiedFiles ?? [],
    };
  }

  async listFiles(handle: SandboxHandle, dir = SANDBOX_WORK_ROOT): Promise<SandboxFileEntry[]> {
    const check = validateSandboxPath(dir, { root: SANDBOX_HOME_ROOT });
    if (!check.ok || !check.resolved) {
      throw new SandboxError("path_refused", check.reason ?? "Path refused.", dir);
    }
    const res = await this.callJson<{ entries?: SandboxFileEntry[] }>(
      "GET",
      `/v1/sandboxes/${encodeURIComponent(handle.ref)}/files?path=${encodeURIComponent(check.resolved)}`,
    );
    return res.entries ?? [];
  }

  async readFile(handle: SandboxHandle, filePath: string, opts?: { maxBytes?: number }): Promise<Buffer> {
    const check = validateSandboxPath(filePath, { root: SANDBOX_HOME_ROOT });
    if (!check.ok || !check.resolved) {
      throw new SandboxError("path_refused", check.reason ?? "Path refused.", filePath);
    }
    const res = await this.callJson<{ contentBase64: string }>(
      "GET",
      `/v1/sandboxes/${encodeURIComponent(handle.ref)}/files/content?path=${encodeURIComponent(check.resolved)}&maxBytes=${opts?.maxBytes ?? 5 * 1024 * 1024}`,
    );
    return Buffer.from(res.contentBase64 ?? "", "base64");
  }

  async writeFile(
    handle: SandboxHandle,
    filePath: string,
    content: Buffer | string,
    opts?: { by?: "agent" | "person" },
  ): Promise<void> {
    const check = validateSandboxPath(filePath, { root: SANDBOX_HOME_ROOT, workRoot: SANDBOX_WORK_ROOT, write: true });
    if (!check.ok || !check.resolved) {
      throw new SandboxError("path_refused", check.reason ?? "Write path refused.", filePath);
    }
    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
    await this.callJson("PUT", `/v1/sandboxes/${encodeURIComponent(handle.ref)}/files/content`, {
      path: check.resolved,
      by: opts?.by ?? "agent",
      contentBase64: buf.toString("base64"),
    });
  }

  async diffFiles(handle: SandboxHandle, sinceSnapshotId?: string): Promise<SandboxFileDelta[]> {
    const query = sinceSnapshotId ? `?since=${encodeURIComponent(sinceSnapshotId)}` : "";
    const res = await this.callJson<{ deltas?: SandboxFileDelta[] }>(
      "GET",
      `/v1/sandboxes/${encodeURIComponent(handle.ref)}/diff${query}`,
    );
    return res.deltas ?? [];
  }

  async snapshot(handle: SandboxHandle, opts?: { label?: string; ttlSec?: number }): Promise<SandboxSnapshotRecord> {
    return this.callJson<SandboxSnapshotRecord>("POST", `/v1/sandboxes/${encodeURIComponent(handle.ref)}/snapshots`, {
      label: opts?.label,
      ttlSec: opts?.ttlSec,
    });
  }

  async restoreSnapshot(handle: SandboxHandle, snapshot: SandboxSnapshotRecord): Promise<void> {
    await this.callJson(
      "POST",
      `/v1/sandboxes/${encodeURIComponent(handle.ref)}/snapshots/${encodeURIComponent(snapshot.id)}/restore`,
    );
  }

  async deleteSnapshot(handle: SandboxHandle, snapshot: SandboxSnapshotRecord): Promise<void> {
    await this.callJson(
      "DELETE",
      `/v1/sandboxes/${encodeURIComponent(handle.ref)}/snapshots/${encodeURIComponent(snapshot.id)}`,
    );
  }

  async telemetry(handle: SandboxHandle): Promise<SandboxTelemetry> {
    const raw = await this.callJson<Partial<SandboxTelemetry>>(
      "GET",
      `/v1/sandboxes/${encodeURIComponent(handle.ref)}/telemetry`,
    );
    const status = raw.status ?? "awake";
    return {
      sandboxId: handle.sandboxId,
      agentId: handle.agentId,
      driver: this.driver,
      isolationMode: handle.isolationMode,
      status,
      badgeState: toOrbitSandboxBadgeState({
        status,
        egressCutOff: raw.egressCutOff,
        cpuPct: raw.cpuPct,
        memoryMb: raw.memoryMb,
        memoryLimitMb: raw.memoryLimitMb ?? DEFAULT_SANDBOX_QUOTAS.memoryMb,
        diskMb: raw.diskMb,
        diskQuotaMb: raw.diskQuotaMb ?? DEFAULT_SANDBOX_QUOTAS.diskQuotaMb,
        pids: raw.pids,
        pidsLimit: raw.pidsLimit ?? DEFAULT_SANDBOX_QUOTAS.pidsLimit,
      }),
      cpuPct: raw.cpuPct ?? 0,
      memoryMb: raw.memoryMb ?? 0,
      memoryLimitMb: raw.memoryLimitMb ?? DEFAULT_SANDBOX_QUOTAS.memoryMb,
      pids: raw.pids ?? 0,
      pidsLimit: raw.pidsLimit ?? DEFAULT_SANDBOX_QUOTAS.pidsLimit,
      diskMb: raw.diskMb ?? 0,
      diskQuotaMb: raw.diskQuotaMb ?? DEFAULT_SANDBOX_QUOTAS.diskQuotaMb,
      egressBytesUsed: raw.egressBytesUsed ?? 0,
      egressBytesLimit: raw.egressBytesLimit ?? DEFAULT_SANDBOX_QUOTAS.egressBytesPerHour,
      egressBlockedCount: raw.egressBlockedCount ?? 0,
      egressMode: raw.egressMode ?? "allowlist",
      egressCutOff: raw.egressCutOff === true,
      allowedDomainsCount: raw.allowedDomainsCount ?? 0,
      ttlRemainingSec: raw.ttlRemainingSec ?? null,
      uptimeSec: raw.uptimeSec ?? 0,
      imageDigest: raw.imageDigest ?? null,
      browserSandbox: raw.browserSandbox ?? "unknown",
      killedAt: raw.killedAt ?? null,
      capturedAt: new Date().toISOString(),
    };
  }

  async setEgressPolicy(
    handle: SandboxHandle,
    policy: Partial<SandboxEgressPolicy>,
  ): Promise<SandboxEgressPolicy> {
    const normalized = normalizeEgressPolicy({ ...(this.policies.get(handle.sandboxId) ?? {}), ...policy });
    await this.callJson("PUT", `/v1/sandboxes/${encodeURIComponent(handle.ref)}/egress-policy`, normalized);
    this.policies.set(handle.sandboxId, normalized);
    return normalized;
  }

  async reapExpired(): Promise<SandboxReapReport> {
    return { expiredTtl: [], idlePaused: [], quotaStopped: [], reapedOrphans: [], prunedSnapshots: 0, errors: [] };
  }
}

export class FirecrackerRuntimeDriver extends BaseHttpSandboxDriver {
  constructor(opts: { url?: string; token?: string; fetchImpl?: typeof fetch } = {}) {
    super({
      driver: "firecracker",
      apiBaseUrl: opts.url ?? process.env.ORBIT_FIRECRACKER_API_URL ?? "",
      apiToken: opts.token ?? process.env.ORBIT_FIRECRACKER_API_TOKEN ?? "",
      externalPrerequisite:
        "Requires Linux bare-metal/nested-KVM host with Firecracker v1.x control daemon (ORBIT_FIRECRACKER_API_URL + ORBIT_FIRECRACKER_API_TOKEN).",
      fetchImpl: opts.fetchImpl,
    });
  }
}

export class E2BSandboxDriver extends BaseHttpSandboxDriver {
  constructor(opts: { url?: string; token?: string; fetchImpl?: typeof fetch } = {}) {
    super({
      driver: "e2b",
      apiBaseUrl: opts.url ?? process.env.ORBIT_E2B_API_URL ?? "https://api.e2b.dev",
      apiToken: opts.token ?? process.env.E2B_API_KEY ?? "",
      externalPrerequisite: "Requires E2B account and E2B_API_KEY configured in server environment.",
      fetchImpl: opts.fetchImpl,
    });
  }
}

export class ModalSandboxDriver extends BaseHttpSandboxDriver {
  constructor(opts: { url?: string; token?: string; fetchImpl?: typeof fetch } = {}) {
    super({
      driver: "modal",
      apiBaseUrl: opts.url ?? process.env.ORBIT_MODAL_API_URL ?? "",
      apiToken: opts.token ?? process.env.MODAL_TOKEN_SECRET ?? "",
      externalPrerequisite:
        "Requires Modal sandbox control endpoint and credentials (ORBIT_MODAL_API_URL + MODAL_TOKEN_SECRET).",
      fetchImpl: opts.fetchImpl,
    });
  }
}
