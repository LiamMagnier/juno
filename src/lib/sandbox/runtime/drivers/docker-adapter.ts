/**
 * Hardened Docker Sandbox Driver — adapts `src/lib/computer/docker.ts` (`DockerProvider`)
 * to the unified `SandboxRuntime` interface while preserving every `pipe-v4` broker,
 * seccomp, uid-split, no-DNS, read-only-root, and zero-env-secret invariant.
 *
 * Strictly zero eager `server-only` imports at module top level so pure specs
 * (`buildHardenedDockerSandboxSpec`) and offline test suites run cleanly without
 * `--conditions=react-server`. Live `DockerProvider` is lazy-loaded inside async methods.
 *
 * External infra prerequisite: Linux host with Docker daemon + `juno-computer:1` image
 * (`label juno.security=pipe-v4`) + root broker (`deploy/agent-computers/docker-broker.py`)
 * + `firewall.sh` + `egress-proxy.py`. Fails closed cleanly when Docker is absent.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { ComputerHandle, ComputerProvider } from "@/lib/computer/types";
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
  type SandboxQuotas,
  type SandboxReapReport,
  type SandboxRuntime,
  type SandboxSnapshotRecord,
  type SandboxStatus,
  type SandboxTelemetry,
} from "../types";

/** Mirrors `COMPUTER_IMAGE_SECURITY_LABEL` in `src/lib/computer/docker.ts` (pipe-v4). */
export const SANDBOX_DOCKER_SECURITY_LABEL = "pipe-v4";
/** Mirrors `COMPUTER_DNS_SENTINEL` in `src/lib/computer/docker.ts` (RFC 5737). */
export const SANDBOX_DOCKER_DNS_SENTINEL = "192.0.2.53";
const SANDBOX_STATE_TMPFS = "/run/juno-state:rw,nosuid,nodev,noexec,size=64k,uid=1001,gid=1001,mode=0755";

export interface HardenedDockerSandboxSpec {
  argv: string[];
  securityLabel: string;
  dnsSentinel: string;
  immutableDigest: boolean;
  quotas: SandboxQuotas;
  egress: SandboxEgressPolicy;
}

/**
 * Pure hardened Docker container spec builder (verifiable offline with zero Docker daemon
 * and zero `server-only` dependency). Mirrors `buildDockerCreateArgv` in `src/lib/computer/docker.ts`:
 * `--cap-drop ALL`, `--security-opt no-new-privileges`, `--read-only`,
 * `--memory == --memory-swap`, `--cpus`, `--pids-limit`, `--dns 192.0.2.53`, zero secret `-e`.
 */
export function buildHardenedDockerSandboxSpec(opts: {
  agentId: string;
  userId: string;
  quotas?: Partial<SandboxQuotas>;
  egress?: Partial<SandboxEgressPolicy>;
  image?: string;
  network?: string;
  seccompProfile?: string | null;
  platform?: NodeJS.Platform;
  nodeEnv?: string;
  namespace?: string;
}): HardenedDockerSandboxSpec {
  const quotas: SandboxQuotas = { ...DEFAULT_SANDBOX_QUOTAS, ...opts.quotas };
  const egress = normalizeEgressPolicy(opts.egress);
  const platform = opts.platform ?? process.platform;
  const nodeEnv = opts.nodeEnv ?? process.env.NODE_ENV ?? "development";
  const image = (opts.image ?? process.env.COMPUTER_DOCKER_IMAGE ?? process.env.AGENT_COMPUTER_IMAGE ?? "").trim() || "juno-computer:1";
  const network = (opts.network ?? process.env.AGENT_COMPUTER_NETWORK ?? process.env.COMPUTER_DOCKER_NETWORK ?? "").trim() || "juno-computers";
  const name = `juno-agent-${opts.agentId}`;

  const argv: string[] = [
    "create",
    "--name",
    name,
    "--hostname",
    "computer",
    "--network",
    network,
    "--dns",
    SANDBOX_DOCKER_DNS_SENTINEL,
    "--memory",
    `${quotas.memoryMb}m`,
    "--memory-swap",
    `${quotas.memoryMb}m`,
    "--cpus",
    String(quotas.cpuCores),
    "--pids-limit",
    String(Math.max(64, Math.min(2048, quotas.pidsLimit))),
    "--shm-size",
    "1g",
    "--cap-drop",
    "ALL",
    "--security-opt",
    "no-new-privileges",
    ...(opts.seccompProfile ? ["--security-opt", `seccomp=${opts.seccompProfile}`] : []),
    "--read-only",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,size=1g,mode=1777",
    "--tmpfs",
    "/run:rw,nosuid,nodev,size=64m",
    "--tmpfs",
    "/run/juno:rw,nosuid,nodev,noexec,size=1m,uid=1001,gid=1001,mode=0700",
    "--tmpfs",
    SANDBOX_STATE_TMPFS,
    "--tmpfs",
    "/var/tmp:rw,nosuid,nodev,size=256m",
    "--mount",
    `type=volume,source=${name},target=/home/agent`,
    "--mount",
    `type=volume,source=${name}-browser,target=/home/browser`,
    "--label",
    "app=juno",
    "--label",
    `juno.agent=${opts.agentId}`,
    "--label",
    `juno.user=${opts.userId}`,
    ...(opts.namespace ? ["--label", `juno.ns=${opts.namespace}`] : []),
    "--restart",
    "no",
    "--stop-timeout",
    "20",
  ];

  if (platform === "darwin" && nodeEnv !== "production") {
    argv.push("-p", "127.0.0.1::9222", "-p", "127.0.0.1::5900");
  }

  argv.push(image);

  return {
    argv,
    securityLabel: SANDBOX_DOCKER_SECURITY_LABEL,
    dnsSentinel: SANDBOX_DOCKER_DNS_SENTINEL,
    immutableDigest: /@sha256:[0-9a-f]{64}$/.test(image),
    quotas,
    egress,
  };
}

function toComputerHandle(handle: SandboxHandle): ComputerHandle {
  const name = handle.ref.startsWith("juno-agent-") ? handle.ref : `juno-agent-${handle.agentId}`;
  return { name, volume: name };
}

export class DockerSandboxDriver implements SandboxRuntime {
  readonly driver: SandboxDriverKind = "docker";
  readonly requiresExternalInfra = true;

  private readonly providerFactory: () => Promise<ComputerProvider>;
  private readonly egressPolicies = new Map<string, SandboxEgressPolicy>();
  private readonly quotasBySandbox = new Map<string, SandboxQuotas>();
  private readonly killedAt = new Map<string, string>();

  constructor(provider?: ComputerProvider) {
    this.providerFactory = provider
      ? async () => provider
      : async () => {
          const mod = await import("@/lib/computer/docker");
          return mod.dockerComputerProvider;
        };
  }

  async health(): Promise<SandboxHealth> {
    try {
      const provider = await this.providerFactory();
      const avail = await provider.available();
      return {
        ok: avail.ok,
        driver: this.driver,
        isolated: avail.ok,
        ...(avail.reason ? { reason: avail.reason } : {}),
        externalPrerequisite:
          "Requires Linux host with Docker daemon, juno-computer:1 (label juno.security=pipe-v4), root docker-broker.py, firewall.sh, and egress-proxy.py.",
      };
    } catch (error) {
      return {
        ok: false,
        driver: this.driver,
        isolated: false,
        reason: error instanceof Error ? error.message : "Docker daemon unavailable.",
        externalPrerequisite: "Docker daemon and juno-computer:1 image are not available on this host.",
      };
    }
  }

  async provision(opts: SandboxProvisionOptions): Promise<SandboxHandle> {
    const provider = await this.providerFactory();
    const quotas: SandboxQuotas = { ...DEFAULT_SANDBOX_QUOTAS, ...opts.quotas };
    const egress = normalizeEgressPolicy(opts.egress);
    const cdpToken = randomBytes(32).toString("hex");
    const created = await provider.create({
      agentId: opts.agentId,
      userId: opts.userId,
      cdpToken,
    });
    const now = new Date();
    const handle: SandboxHandle = {
      sandboxId: `sbx-${opts.agentId}`,
      agentId: opts.agentId,
      userId: opts.userId,
      sessionId: opts.sessionId ?? null,
      driver: this.driver,
      isolationMode: opts.isolationMode ?? "persistent_workspace",
      ref: created.name,
      workspaceRoot: SANDBOX_WORK_ROOT,
      createdAt: now.toISOString(),
      ttlExpiresAt:
        quotas.sessionTtlSec > 0 ? new Date(now.getTime() + quotas.sessionTtlSec * 1000).toISOString() : null,
    };
    this.quotasBySandbox.set(handle.sandboxId, quotas);
    this.egressPolicies.set(handle.sandboxId, egress);
    return handle;
  }

  async start(handle: SandboxHandle): Promise<void> {
    const provider = await this.providerFactory();
    this.killedAt.delete(handle.sandboxId);
    await provider.start(toComputerHandle(handle));
  }

  async pause(handle: SandboxHandle): Promise<void> {
    const provider = await this.providerFactory();
    await provider.freezeAgent(toComputerHandle(handle));
    await provider.pause(toComputerHandle(handle));
  }

  async resume(handle: SandboxHandle): Promise<void> {
    const provider = await this.providerFactory();
    await provider.unpause(toComputerHandle(handle));
    await provider.thawAgent(toComputerHandle(handle));
  }

  async stop(handle: SandboxHandle): Promise<void> {
    const provider = await this.providerFactory();
    await provider.stop(toComputerHandle(handle));
  }

  async destroy(handle: SandboxHandle, opts?: { removeWorkspace?: boolean }): Promise<void> {
    const provider = await this.providerFactory();
    await provider.destroy(toComputerHandle(handle), {
      removeVolume: opts?.removeWorkspace ?? handle.isolationMode === "ephemeral",
    });
  }

  async killSwitch(handle: SandboxHandle, opts?: { destroyEphemeral?: boolean; reason?: string }): Promise<void> {
    const provider = await this.providerFactory();
    const ch = toComputerHandle(handle);
    this.egressPolicies.set(handle.sandboxId, {
      ...(this.egressPolicies.get(handle.sandboxId) ?? normalizeEgressPolicy()),
      cutOff: true,
    });
    this.killedAt.set(handle.sandboxId, new Date().toISOString());
    await provider.freezeAgent(ch).catch(() => undefined);
    await provider.stopVnc(ch).catch(() => undefined);
    if (opts?.destroyEphemeral && handle.isolationMode === "ephemeral") {
      await provider.destroy(ch, { removeVolume: true });
    } else {
      await provider.stop(ch);
    }
  }

  async exec(handle: SandboxHandle, req: SandboxExecRequest): Promise<SandboxExecResult> {
    if (this.killedAt.has(handle.sandboxId)) {
      return {
        status: "killed",
        exitCode: null,
        stdout: "",
        stderr: "Sandbox was terminated by the kill-switch.",
        timedOut: false,
        durationMs: 0,
        dlpRedactions: 0,
        dlpTypes: [],
        egressBlocked: 0,
        modifiedFiles: [],
      };
    }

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
      const pathCheck = validateSandboxPath(req.cwd, { root: SANDBOX_HOME_ROOT });
      if (!pathCheck.ok) {
        throw new SandboxError("path_refused", pathCheck.reason ?? "Working directory refused.", req.cwd);
      }
    }

    const provider = await this.providerFactory();
    const quotas = this.quotasBySandbox.get(handle.sandboxId) ?? DEFAULT_SANDBOX_QUOTAS;
    const timeoutSeconds = Math.max(
      1,
      Math.min(quotas.maxWallTimeSec, Math.ceil((req.timeoutMs ?? quotas.maxWallTimeSec * 1000) / 1000)),
    );
    const wrappedCommand =
      language === "python"
        ? `python3 -c ${JSON.stringify(source)}`
        : language === "javascript"
          ? `node -e ${JSON.stringify(source)}`
          : source;

    const result = await provider.exec(toComputerHandle(handle), wrappedCommand, {
      timeoutSeconds,
      cwd: req.cwd,
      onOutput: req.onOutput
        ? (chunk) => {
            const scrubbed = redactSandboxOutput(chunk.text);
            req.onOutput?.({ stream: chunk.stream, text: scrubbed.text });
          }
        : undefined,
    });

    const cleanOut = redactSandboxOutput(result.stdout);
    const cleanErr = redactSandboxOutput(result.stderr);
    return {
      status: result.timedOut ? "timed_out" : result.exitCode === 0 ? "succeeded" : "failed",
      exitCode: result.exitCode,
      stdout: cleanOut.text,
      stderr: cleanErr.text,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
      ...(result.timedOut ? { quotaBreached: "wall_time" as const } : {}),
      dlpRedactions: cleanOut.redactedCount + cleanErr.redactedCount,
      dlpTypes: Array.from(new Set([...cleanOut.detectedTypes, ...cleanErr.detectedTypes])),
      egressBlocked: 0,
      modifiedFiles: [],
    };
  }

  async listFiles(handle: SandboxHandle, dir = SANDBOX_WORK_ROOT): Promise<SandboxFileEntry[]> {
    const check = validateSandboxPath(dir, { root: SANDBOX_HOME_ROOT });
    if (!check.ok || !check.resolved) {
      throw new SandboxError("path_refused", check.reason ?? "Path refused.", dir);
    }
    const provider = await this.providerFactory();
    const entries = await provider.listFiles(toComputerHandle(handle), check.resolved);
    return entries.map((e) => ({
      name: e.name,
      path: e.path,
      type: e.type,
      sizeBytes: e.size,
      modifiedAt: e.modifiedAt,
    }));
  }

  async readFile(handle: SandboxHandle, filePath: string, opts?: { maxBytes?: number }): Promise<Buffer> {
    const check = validateSandboxPath(filePath, { root: SANDBOX_HOME_ROOT });
    if (!check.ok || !check.resolved) {
      throw new SandboxError("path_refused", check.reason ?? "Path refused.", filePath);
    }
    const provider = await this.providerFactory();
    return provider.readFile(toComputerHandle(handle), check.resolved, opts);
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
    const provider = await this.providerFactory();
    await provider.writeFile(toComputerHandle(handle), check.resolved, content, opts);
  }

  async diffFiles(handle: SandboxHandle): Promise<SandboxFileDelta[]> {
    const entries = await this.listFiles(handle, SANDBOX_WORK_ROOT).catch(() => []);
    const nowIso = new Date().toISOString();
    return entries
      .filter((e) => e.type === "file")
      .map((e) => ({
        path: e.path,
        change: "modified" as const,
        sizeBytes: e.sizeBytes,
        sha256: null,
        updatedAt: e.modifiedAt ?? nowIso,
      }));
  }

  async snapshot(handle: SandboxHandle, opts?: { label?: string; ttlSec?: number }): Promise<SandboxSnapshotRecord> {
    const provider = await this.providerFactory();
    const entries = await provider.listFiles(toComputerHandle(handle), SANDBOX_WORK_ROOT).catch(() => []);
    const now = new Date();
    const id = `snap_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const manifestHash = createHash("sha256")
      .update(JSON.stringify(entries.map((e) => [e.path, e.size, e.modifiedAt])))
      .digest("hex");
    const sizeBytes = entries.reduce((sum, e) => sum + e.size, 0);
    return {
      id,
      sandboxId: handle.sandboxId,
      agentId: handle.agentId,
      userId: handle.userId,
      driver: this.driver,
      label: (opts?.label?.trim() || `Snapshot ${now.toISOString().slice(11, 19)}`).slice(0, 80),
      snapshotRef: `docker-vol:${handle.ref}:${id}`,
      sizeBytes,
      fileCount: entries.filter((e) => e.type === "file").length,
      sha256: manifestHash,
      createdAt: now.toISOString(),
      expiresAt: opts?.ttlSec ? new Date(now.getTime() + opts.ttlSec * 1000).toISOString() : null,
    };
  }

  async restoreSnapshot(handle: SandboxHandle, snapshot: SandboxSnapshotRecord): Promise<void> {
    if (!snapshot.snapshotRef.startsWith(`docker-vol:${handle.ref}:`)) {
      throw new SandboxError("snapshot_not_found", "Snapshot does not belong to this Docker sandbox.");
    }
    throw new SandboxError(
      "unavailable",
      "Docker volume snapshot restore requires the Linux computer-host snapshot agent.",
      snapshot.snapshotRef,
    );
  }

  async deleteSnapshot(): Promise<void> {
    // Metadata cleanup is handled by AgentSandboxSnapshot store.
  }

  async telemetry(handle: SandboxHandle): Promise<SandboxTelemetry> {
    const provider = await this.providerFactory();
    const ch = toComputerHandle(handle);
    const quotas = this.quotasBySandbox.get(handle.sandboxId) ?? DEFAULT_SANDBOX_QUOTAS;
    const egress = this.egressPolicies.get(handle.sandboxId) ?? normalizeEgressPolicy();
    const liveState = await provider.state(ch).catch(() => "missing" as const);
    const status: SandboxStatus = this.killedAt.has(handle.sandboxId)
      ? "killed"
      : liveState === "running"
        ? "awake"
        : liveState === "paused"
          ? "paused"
          : "asleep";
    const diskMb = status === "awake" ? await provider.diskUsageMb(ch).catch(() => 0) : 0;
    const browserSandbox = status === "awake" ? await provider.browserSandbox(ch).catch(() => "unknown" as const) : "unknown";
    const img = await provider.imageInfo().catch(() => ({ id: "", label: "", createdAt: "" }));
    const now = new Date();

    return {
      sandboxId: handle.sandboxId,
      agentId: handle.agentId,
      driver: this.driver,
      isolationMode: handle.isolationMode,
      status,
      badgeState: toOrbitSandboxBadgeState({
        status,
        egressCutOff: egress.cutOff,
        diskMb,
        diskQuotaMb: quotas.diskQuotaMb,
      }),
      cpuPct: 0,
      memoryMb: 0,
      memoryLimitMb: quotas.memoryMb,
      pids: 0,
      pidsLimit: quotas.pidsLimit,
      diskMb,
      diskQuotaMb: quotas.diskQuotaMb,
      egressBytesUsed: 0,
      egressBytesLimit: quotas.egressBytesPerHour,
      egressBlockedCount: 0,
      egressMode: egress.mode,
      egressCutOff: egress.cutOff,
      allowedDomainsCount: egress.allowedDomains.length,
      ttlRemainingSec: handle.ttlExpiresAt
        ? Math.max(0, Math.floor((Date.parse(handle.ttlExpiresAt) - now.getTime()) / 1000))
        : null,
      uptimeSec: 0,
      imageDigest: img.id || null,
      browserSandbox,
      killedAt: this.killedAt.get(handle.sandboxId) ?? null,
      capturedAt: now.toISOString(),
    };
  }

  async setEgressPolicy(
    handle: SandboxHandle,
    policy: Partial<SandboxEgressPolicy>,
  ): Promise<SandboxEgressPolicy> {
    const next = normalizeEgressPolicy({ ...(this.egressPolicies.get(handle.sandboxId) ?? {}), ...policy });
    this.egressPolicies.set(handle.sandboxId, next);
    return next;
  }

  async reapExpired(): Promise<SandboxReapReport> {
    return { expiredTtl: [], idlePaused: [], quotaStopped: [], reapedOrphans: [], prunedSnapshots: 0, errors: [] };
  }
}
