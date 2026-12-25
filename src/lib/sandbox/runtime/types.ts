/**
 * Orbit Isolated Sandbox Runtime — canonical types & provider-agnostic contract.
 *
 * Pure module (no `server-only`, no DB imports) so web UI types, harness bridges,
 * offline security/chaos tests, and server runtime drivers share one contract.
 */

export const SANDBOX_DRIVER_KINDS = [
  "docker",
  "remote-host",
  "firecracker",
  "e2b",
  "modal",
  "local-hardened",
] as const;

export type SandboxDriverKind = (typeof SANDBOX_DRIVER_KINDS)[number];

export const SANDBOX_ISOLATION_MODES = ["ephemeral", "persistent_workspace"] as const;
export type SandboxIsolationMode = (typeof SANDBOX_ISOLATION_MODES)[number];

export type SandboxStatus =
  | "asleep"
  | "starting"
  | "awake"
  | "resting"
  | "paused"
  | "stopping"
  | "killed"
  | "destroyed"
  | "error";

/** Matches Phase 1 Design System `AgentStatusBadge` Orbit sandbox states. */
export type OrbitSandboxBadgeState =
  | "isolated_awake"
  | "resting"
  | "paused"
  | "starting"
  | "egress_locked"
  | "quota_warning"
  | "killed"
  | "offline";

export type SandboxEgressMode = "none" | "allowlist" | "public_filtered";

export interface SandboxEgressPolicy {
  mode: SandboxEgressMode;
  /** Exact hostnames or leading-dot suffix entries (e.g. `.npmjs.org`). */
  allowedDomains: string[];
  /** Permitted destination ports (default `[443]`). */
  allowedPorts: number[];
  /** Instant kill-cutout: blocks all outbound network immediately regardless of mode. */
  cutOff: boolean;
}

export const DEFAULT_SANDBOX_EGRESS_POLICY: Readonly<SandboxEgressPolicy> = Object.freeze({
  mode: "allowlist",
  allowedDomains: [
    "registry.npmjs.org",
    "pypi.org",
    "files.pythonhosted.org",
    "crates.io",
    "static.crates.io",
    "proxy.golang.org",
    "repo.maven.apache.org",
  ],
  allowedPorts: [443],
  cutOff: false,
});

export interface SandboxQuotas {
  /** Logical vCPU ceiling (e.g. 2). */
  cpuCores: number;
  /** Hard RAM ceiling in MiB (`--memory == --memory-swap`). */
  memoryMb: number;
  /** Maximum concurrent processes/threads (`--pids-limit`). */
  pidsLimit: number;
  /** Maximum writable workspace disk usage in MiB. */
  diskQuotaMb: number;
  /** Per-command wall-clock ceiling in seconds. */
  maxWallTimeSec: number;
  /** Idle TTL before automatic pause/sleep/reap in seconds. */
  idleTtlSec: number;
  /** Hard session TTL in seconds (0 = inherit account retention). */
  sessionTtlSec: number;
  /** Rolling hourly egress transfer ceiling in bytes (up + down). */
  egressBytesPerHour: number;
}

export const DEFAULT_SANDBOX_QUOTAS: Readonly<SandboxQuotas> = Object.freeze({
  cpuCores: 2,
  memoryMb: 2048,
  pidsLimit: 512,
  diskQuotaMb: 2048,
  maxWallTimeSec: 120,
  idleTtlSec: 1800,
  sessionTtlSec: 14400,
  egressBytesPerHour: 256 * 1024 * 1024,
});

export interface SandboxHandle {
  sandboxId: string;
  agentId: string;
  userId: string;
  sessionId?: string | null;
  driver: SandboxDriverKind;
  isolationMode: SandboxIsolationMode;
  /** Opaque driver-internal ref (container name, microVM id, remote handle). Never exposed raw to clients. */
  ref: string;
  workspaceRoot: string;
  createdAt: string;
  ttlExpiresAt: string | null;
}

export interface SandboxProvisionOptions {
  agentId: string;
  userId: string;
  sessionId?: string | null;
  isolationMode?: SandboxIsolationMode;
  quotas?: Partial<SandboxQuotas>;
  egress?: Partial<SandboxEgressPolicy>;
  /** Optional pinned immutable image digest (`image@sha256:...`). */
  imageDigest?: string;
}

export interface SandboxTelemetry {
  sandboxId: string;
  agentId: string;
  driver: SandboxDriverKind;
  isolationMode: SandboxIsolationMode;
  status: SandboxStatus;
  badgeState: OrbitSandboxBadgeState;
  cpuPct: number;
  memoryMb: number;
  memoryLimitMb: number;
  pids: number;
  pidsLimit: number;
  diskMb: number;
  diskQuotaMb: number;
  egressBytesUsed: number;
  egressBytesLimit: number;
  egressBlockedCount: number;
  egressMode: SandboxEgressMode;
  egressCutOff: boolean;
  allowedDomainsCount: number;
  ttlRemainingSec: number | null;
  uptimeSec: number;
  imageDigest: string | null;
  browserSandbox: "on" | "off" | "unknown";
  killedAt: string | null;
  capturedAt: string;
}

export interface SandboxExecRequest {
  command?: string;
  language?: "bash" | "python" | "javascript";
  code?: string;
  cwd?: string;
  timeoutMs?: number;
  /** Optional per-call egress override; may only narrow the sandbox's active policy, never widen it. */
  networkPolicy?: "none" | "allowlist";
  /** Optional per-call domain allowlist narrowing (only permitted within active sandbox egress policy). */
  allowedDomains?: readonly string[];
  /** Explicitly permitted non-secret env variable overrides (validated against secret-key denylist). */
  env?: Record<string, string>;
  signal?: AbortSignal;
  onOutput?: (chunk: { stream: "stdout" | "stderr"; text: string }) => void;
}

export type SandboxExecStatus =
  | "succeeded"
  | "failed"
  | "timed_out"
  | "cancelled"
  | "blocked"
  | "quota_exceeded"
  | "killed"
  | "outcome_unknown";

export interface SandboxFileDelta {
  path: string;
  change: "created" | "modified" | "deleted";
  sizeBytes: number;
  sha256: string | null;
  patch?: string;
  updatedAt: string;
}

export interface SandboxExecResult {
  status: SandboxExecStatus;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  durationMs: number;
  blockedRule?: string;
  blockedReason?: string;
  quotaBreached?: "cpu" | "memory" | "pids" | "disk" | "wall_time" | "egress" | "ttl";
  dlpRedactions: number;
  dlpTypes: string[];
  egressBlocked: number;
  modifiedFiles: SandboxFileDelta[];
}

export interface SandboxFileEntry {
  name: string;
  path: string;
  type: "file" | "dir" | "other";
  sizeBytes: number;
  modifiedAt?: string;
}

export interface SandboxSnapshotRecord {
  id: string;
  sandboxId: string;
  agentId: string;
  userId: string;
  driver: SandboxDriverKind;
  label: string;
  snapshotRef: string;
  sizeBytes: number;
  fileCount: number;
  sha256: string;
  createdAt: string;
  expiresAt: string | null;
}

export interface SandboxHealth {
  ok: boolean;
  driver: SandboxDriverKind;
  isolated: boolean;
  reason?: string;
  externalPrerequisite?: string;
}

export interface SandboxReapReport {
  expiredTtl: string[];
  idlePaused: string[];
  quotaStopped: string[];
  reapedOrphans: string[];
  prunedSnapshots: number;
  errors: Array<{ sandboxId: string; reason: string }>;
}

export class SandboxError extends Error {
  readonly code:
    | "unavailable"
    | "unreachable"
    | "path_refused"
    | "symlink_escape"
    | "command_blocked"
    | "egress_blocked"
    | "quota_exceeded"
    | "killed"
    | "paused"
    | "snapshot_not_found"
    | "invalid_config"
    | "internal";
  readonly detail: string;

  constructor(code: SandboxError["code"], publicMessage: string, detail = "") {
    super(publicMessage);
    this.name = "SandboxError";
    this.code = code;
    this.detail = detail;
  }
}

export interface SandboxRuntime {
  readonly driver: SandboxDriverKind;
  /** Whether this driver requires external host/cloud infrastructure (Docker daemon, Firecracker KVM, E2B/Modal API). */
  readonly requiresExternalInfra: boolean;
  health(): Promise<SandboxHealth>;
  provision(opts: SandboxProvisionOptions): Promise<SandboxHandle>;
  start(handle: SandboxHandle): Promise<void>;
  pause(handle: SandboxHandle): Promise<void>;
  resume(handle: SandboxHandle): Promise<void>;
  stop(handle: SandboxHandle): Promise<void>;
  destroy(handle: SandboxHandle, opts?: { removeWorkspace?: boolean }): Promise<void>;
  /** Hard atomic kill-switch: freezes/kills processes, severs egress, revokes interactive streams. */
  killSwitch(handle: SandboxHandle, opts?: { destroyEphemeral?: boolean; reason?: string }): Promise<void>;
  exec(handle: SandboxHandle, req: SandboxExecRequest): Promise<SandboxExecResult>;
  listFiles(handle: SandboxHandle, dir?: string): Promise<SandboxFileEntry[]>;
  readFile(handle: SandboxHandle, filePath: string, opts?: { maxBytes?: number }): Promise<Buffer>;
  writeFile(
    handle: SandboxHandle,
    filePath: string,
    content: Buffer | string,
    opts?: { by?: "agent" | "person" },
  ): Promise<void>;
  diffFiles(handle: SandboxHandle, sinceSnapshotId?: string): Promise<SandboxFileDelta[]>;
  snapshot(handle: SandboxHandle, opts?: { label?: string; ttlSec?: number }): Promise<SandboxSnapshotRecord>;
  restoreSnapshot(handle: SandboxHandle, snapshot: SandboxSnapshotRecord): Promise<void>;
  deleteSnapshot(handle: SandboxHandle, snapshot: SandboxSnapshotRecord): Promise<void>;
  telemetry(handle: SandboxHandle): Promise<SandboxTelemetry>;
  setEgressPolicy(handle: SandboxHandle, policy: Partial<SandboxEgressPolicy>): Promise<SandboxEgressPolicy>;
  reapExpired(now?: Date): Promise<SandboxReapReport>;
}
