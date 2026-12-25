/**
 * Local Hardened Sandbox Driver — zero-Docker, zero-cloud, deterministic sandbox driver
 * for local development, CI security gates, and chaos/escape/quota/egress testing.
 *
 * Refused automatically in `NODE_ENV=production` so a production server can NEVER
 * downgrade to an in-process driver.
 *
 * Enforces every Orbit isolation invariant faithfully:
 * - Path traversal & symlink-escape rejection (`validateSandboxPath` + symlink resolver)
 * - Pre-exec command guard + env/secret exfiltration & privilege-escalation refusal
 * - Hard CPU, RAM, PID, disk, wall-time, hourly egress, and TTL quotas
 * - Default-deny domain allowlist + SSRF/metadata/port/protocol check + instant egress cutout
 * - DLP scrubbing on all stdout/stderr outputs
 * - Atomic pause/resume, copy-on-write snapshot/restore with SHA-256 verification, and kill-switch
 * - Chaos fault-injection seams (container crash, host outage, resource spikes, restart/resume)
 */

import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import {
  SANDBOX_HOME_ROOT,
  SANDBOX_WORK_ROOT,
  assertNoSymlinkEscape,
  egressHostMatches,
  evaluateSandboxCommand,
  evaluateSandboxEgress,
  normalizeEgressPolicy,
  redactSandboxOutput,
  sanitizeSandboxEnv,
  validateSandboxPath,
  type SandboxEgressVerdict,
} from "../policy";
import { toOrbitSandboxBadgeState } from "../stream-types";
import {
  DEFAULT_SANDBOX_QUOTAS,
  SandboxError,
  type SandboxEgressPolicy,
  type SandboxExecRequest,
  type SandboxExecResult,
  type SandboxFileDelta,
  type SandboxFileEntry,
  type SandboxHandle,
  type SandboxHealth,
  type SandboxIsolationMode,
  type SandboxProvisionOptions,
  type SandboxQuotas,
  type SandboxReapReport,
  type SandboxRuntime,
  type SandboxSnapshotRecord,
  type SandboxStatus,
  type SandboxTelemetry,
} from "../types";

export interface LocalHardenedExecSimulation {
  stdout?: string;
  stderr?: string;
  exitCode?: number;
  cpuMs?: number;
  memoryMb?: number;
  pidsSpawned?: number;
  delayMs?: number;
  writeFiles?: Record<string, string | Buffer>;
  deleteFiles?: string[];
  egressRequests?: Array<{ url: string; resolvedIp?: string; bytes?: number }>;
}

interface SnapshotData {
  record: SandboxSnapshotRecord;
  files: Map<string, Buffer>;
}

interface LocalSandboxInstance {
  handle: SandboxHandle;
  status: SandboxStatus;
  quotas: SandboxQuotas;
  egress: SandboxEgressPolicy;
  files: Map<string, Buffer>;
  /** Symlink table: linkPath -> targetPath (tested for symlink escape). */
  symlinks: Map<string, string>;
  baselineHashes: Map<string, string>;
  snapshots: Map<string, SnapshotData>;
  cpuPct: number;
  memoryMb: number;
  pids: number;
  egressBytesUsed: number;
  egressBlockedCount: number;
  startedAtMs: number | null;
  lastActiveAtMs: number;
  killedAt: string | null;
  imageDigest: string;
  activeAborts: Set<AbortController>;
  /** Chaos fault state. */
  unreachable: boolean;
}

export class LocalHardenedSandboxDriver implements SandboxRuntime {
  readonly driver = "local-hardened" as const;
  readonly requiresExternalInfra = false;

  private readonly instances = new Map<string, LocalSandboxInstance>();
  private readonly nowFn: () => Date;
  private readonly nodeEnv: () => string | undefined;
  private execSimulator?: (
    handle: SandboxHandle,
    req: SandboxExecRequest,
    instance: { files: Map<string, Buffer> },
  ) => Promise<LocalHardenedExecSimulation> | LocalHardenedExecSimulation;

  constructor(opts: { now?: () => Date; nodeEnv?: () => string | undefined } = {}) {
    this.nowFn = opts.now ?? (() => new Date());
    this.nodeEnv = opts.nodeEnv ?? (() => process.env.NODE_ENV);
  }

  private assertNotProduction(): void {
    if (this.nodeEnv() === "production") {
      throw new SandboxError(
        "unavailable",
        "The local hardened test driver cannot run in production.",
        "NODE_ENV=production refused local-hardened driver",
      );
    }
  }

  setExecSimulator(
    fn:
      | ((
          handle: SandboxHandle,
          req: SandboxExecRequest,
          instance: { files: Map<string, Buffer> },
        ) => Promise<LocalHardenedExecSimulation> | LocalHardenedExecSimulation)
      | undefined,
  ): void {
    this.execSimulator = fn;
  }

  reset(): void {
    for (const inst of this.instances.values()) {
      for (const ac of inst.activeAborts) ac.abort();
    }
    this.instances.clear();
    this.execSimulator = undefined;
  }

  /** Test/chaos seam: plant a symlink inside a sandbox to verify escape blocking. */
  plantSymlinkForTest(sandboxId: string, linkPath: string, targetPath: string): void {
    const inst = this.instances.get(sandboxId);
    if (!inst) throw new SandboxError("unreachable", "Sandbox not found.");
    inst.symlinks.set(path.posix.normalize(linkPath), targetPath);
  }

  /** Chaos seam: simulate sudden container OOM/crash (status -> asleep/error, workspace preserved if persistent). */
  simulateCrash(sandboxId: string, opts: { wipeIfEphemeral?: boolean } = {}): void {
    const inst = this.instances.get(sandboxId);
    if (!inst) return;
    for (const ac of inst.activeAborts) ac.abort();
    inst.activeAborts.clear();
    inst.status = "asleep";
    inst.pids = 0;
    inst.cpuPct = 0;
    inst.memoryMb = 0;
    if (opts.wipeIfEphemeral !== false && inst.handle.isolationMode === "ephemeral") {
      inst.files.clear();
      inst.symlinks.clear();
    }
  }

  /** Chaos seam: simulate host unreachable network partition. */
  setUnreachableForTest(sandboxId: string, unreachable: boolean): void {
    const inst = this.instances.get(sandboxId);
    if (inst) inst.unreachable = unreachable;
  }

  /** Test seam: update simulated resource counters directly. */
  setResourceUsageForTest(
    sandboxId: string,
    usage: Partial<{ cpuPct: number; memoryMb: number; pids: number; egressBytesUsed: number }>,
  ): void {
    const inst = this.instances.get(sandboxId);
    if (!inst) return;
    if (usage.cpuPct !== undefined) inst.cpuPct = usage.cpuPct;
    if (usage.memoryMb !== undefined) inst.memoryMb = usage.memoryMb;
    if (usage.pids !== undefined) inst.pids = usage.pids;
    if (usage.egressBytesUsed !== undefined) inst.egressBytesUsed = usage.egressBytesUsed;
  }

  /** Direct egress check helper for policy/egress verification. */
  probeEgress(
    sandboxId: string,
    rawUrl: string,
    opts: { resolvedIp?: string; bytes?: number } = {},
  ): SandboxEgressVerdict {
    const inst = this.getInstance(sandboxId);
    const verdict = evaluateSandboxEgress(rawUrl, inst.egress, {
      resolvedIp: opts.resolvedIp,
      bytesUsed: inst.egressBytesUsed,
      bytesLimit: inst.quotas.egressBytesPerHour,
      requestBytes: opts.bytes ?? 0,
    });
    if (verdict.allowed) {
      inst.egressBytesUsed += opts.bytes ?? 0;
    } else {
      inst.egressBlockedCount += 1;
    }
    return verdict;
  }

  private getInstance(sandboxId: string): LocalSandboxInstance {
    this.assertNotProduction();
    const inst = this.instances.get(sandboxId);
    if (!inst) {
      throw new SandboxError("unreachable", "Sandbox instance does not exist.", sandboxId);
    }
    if (inst.unreachable) {
      throw new SandboxError("unreachable", "Sandbox host could not be reached.", sandboxId);
    }
    return inst;
  }

  private resolveWithSymlinks(inst: LocalSandboxInstance, rawPath: string, write: boolean): string {
    const check = validateSandboxPath(rawPath, {
      root: SANDBOX_HOME_ROOT,
      workRoot: SANDBOX_WORK_ROOT,
      write,
    });
    if (!check.ok || !check.resolved) {
      throw new SandboxError("path_refused", check.reason ?? "Path refused.", rawPath);
    }

    // Walk path prefixes to detect any planted symlink on the path or its parent dirs.
    let current = check.resolved;
    for (let depth = 0; depth < 8; depth += 1) {
      let replaced = false;
      const parts = current.split("/").filter(Boolean);
      let prefix = "";
      for (let i = 0; i < parts.length; i += 1) {
        prefix += `/${parts[i]}`;
        const target = inst.symlinks.get(prefix);
        if (target !== undefined) {
          const rest = parts.slice(i + 1).join("/");
          const joined = target.startsWith("/")
            ? path.posix.normalize(rest ? `${target}/${rest}` : target)
            : path.posix.normalize(path.posix.join(path.posix.dirname(prefix), target, rest));
          current = joined;
          replaced = true;
          break;
        }
      }
      if (!replaced) break;
    }

    return assertNoSymlinkEscape(rawPath, current, {
      root: SANDBOX_HOME_ROOT,
      workRoot: SANDBOX_WORK_ROOT,
      write,
    });
  }

  private diskBytes(inst: LocalSandboxInstance): number {
    let total = 0;
    for (const buf of inst.files.values()) total += buf.byteLength;
    return total;
  }

  private diskMb(inst: LocalSandboxInstance): number {
    return Math.round((this.diskBytes(inst) / (1024 * 1024)) * 100) / 100;
  }

  private fileSha(buf: Buffer): string {
    return createHash("sha256").update(buf).digest("hex");
  }

  private snapshotTreeHash(files: Map<string, Buffer>): string {
    const h = createHash("sha256");
    for (const key of [...files.keys()].sort()) {
      h.update(key);
      h.update("\0");
      h.update(files.get(key)!);
      h.update("\0");
    }
    return h.digest("hex");
  }

  async health(): Promise<SandboxHealth> {
    if (this.nodeEnv() === "production") {
      return {
        ok: false,
        driver: this.driver,
        isolated: false,
        reason: "Local hardened test driver is disabled in production.",
      };
    }
    return {
      ok: true,
      driver: this.driver,
      isolated: true,
    };
  }

  async provision(opts: SandboxProvisionOptions): Promise<SandboxHandle> {
    this.assertNotProduction();
    const now = this.nowFn();
    const isolationMode: SandboxIsolationMode = opts.isolationMode ?? "persistent_workspace";
    const quotas: SandboxQuotas = { ...DEFAULT_SANDBOX_QUOTAS, ...opts.quotas };
    const egress = normalizeEgressPolicy(opts.egress);
    const sandboxId =
      isolationMode === "ephemeral" && opts.sessionId
        ? `sbx-${opts.agentId}-${opts.sessionId}`
        : `sbx-${opts.agentId}`;

    const existing = this.instances.get(sandboxId);
    if (existing && existing.status !== "destroyed") {
      return existing.handle;
    }

    const ttlExpiresAt =
      quotas.sessionTtlSec > 0 ? new Date(now.getTime() + quotas.sessionTtlSec * 1000).toISOString() : null;

    const handle: SandboxHandle = {
      sandboxId,
      agentId: opts.agentId,
      userId: opts.userId,
      sessionId: opts.sessionId ?? null,
      driver: this.driver,
      isolationMode,
      ref: `local-hardened:${sandboxId}`,
      workspaceRoot: SANDBOX_WORK_ROOT,
      createdAt: now.toISOString(),
      ttlExpiresAt,
    };

    this.instances.set(sandboxId, {
      handle,
      status: "asleep",
      quotas,
      egress,
      files: new Map(),
      symlinks: new Map(),
      baselineHashes: new Map(),
      snapshots: new Map(),
      cpuPct: 0,
      memoryMb: 0,
      pids: 0,
      egressBytesUsed: 0,
      egressBlockedCount: 0,
      startedAtMs: null,
      lastActiveAtMs: now.getTime(),
      killedAt: null,
      imageDigest: opts.imageDigest ?? "local-hardened@sha256:" + "a".repeat(64),
      activeAborts: new Set(),
      unreachable: false,
    });

    return handle;
  }

  async start(handle: SandboxHandle): Promise<void> {
    const inst = this.getInstance(handle.sandboxId);
    if (inst.status === "destroyed") {
      throw new SandboxError("killed", "Cannot start a destroyed sandbox.");
    }
    const nowMs = this.nowFn().getTime();
    if (inst.handle.ttlExpiresAt && Date.parse(inst.handle.ttlExpiresAt) <= nowMs) {
      throw new SandboxError("quota_exceeded", "Sandbox TTL has expired.");
    }
    inst.status = "awake";
    inst.killedAt = null;
    inst.startedAtMs = inst.startedAtMs ?? nowMs;
    inst.lastActiveAtMs = nowMs;
    inst.pids = Math.max(inst.pids, 2);
    inst.memoryMb = Math.max(inst.memoryMb, 64);
  }

  async pause(handle: SandboxHandle): Promise<void> {
    const inst = this.getInstance(handle.sandboxId);
    if (inst.status === "destroyed" || inst.status === "killed") return;
    inst.status = "paused";
    inst.cpuPct = 0;
  }

  async resume(handle: SandboxHandle): Promise<void> {
    const inst = this.getInstance(handle.sandboxId);
    if (inst.status === "killed" || inst.status === "destroyed") {
      throw new SandboxError("killed", "A killed sandbox must be re-provisioned or started fresh.");
    }
    inst.status = "awake";
    inst.lastActiveAtMs = this.nowFn().getTime();
  }

  async stop(handle: SandboxHandle): Promise<void> {
    const inst = this.getInstance(handle.sandboxId);
    for (const ac of inst.activeAborts) ac.abort();
    inst.activeAborts.clear();
    inst.status = "asleep";
    inst.cpuPct = 0;
    inst.memoryMb = 0;
    inst.pids = 0;
  }

  async destroy(handle: SandboxHandle, opts?: { removeWorkspace?: boolean }): Promise<void> {
    const inst = this.instances.get(handle.sandboxId);
    if (!inst) return;
    for (const ac of inst.activeAborts) ac.abort();
    inst.activeAborts.clear();
    inst.status = "destroyed";
    inst.cpuPct = 0;
    inst.memoryMb = 0;
    inst.pids = 0;
    if (opts?.removeWorkspace !== false || inst.handle.isolationMode === "ephemeral") {
      inst.files.clear();
      inst.symlinks.clear();
      inst.snapshots.clear();
    }
  }

  async killSwitch(handle: SandboxHandle, opts?: { destroyEphemeral?: boolean; reason?: string }): Promise<void> {
    const inst = this.instances.get(handle.sandboxId);
    if (!inst) return;
    // 1. Cut network immediately
    inst.egress = { ...inst.egress, cutOff: true };
    // 2. Abort every in-flight exec
    for (const ac of inst.activeAborts) ac.abort();
    inst.activeAborts.clear();
    // 3. Mark killed atomically
    inst.status = "killed";
    inst.killedAt = this.nowFn().toISOString();
    inst.cpuPct = 0;
    inst.memoryMb = 0;
    inst.pids = 0;
    if (opts?.destroyEphemeral && inst.handle.isolationMode === "ephemeral") {
      inst.files.clear();
      inst.symlinks.clear();
    }
  }

  async exec(handle: SandboxHandle, req: SandboxExecRequest): Promise<SandboxExecResult> {
    const startedMs = this.nowFn().getTime();
    const inst = this.getInstance(handle.sandboxId);

    if (inst.status === "killed" || inst.status === "destroyed") {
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

    if (inst.status === "paused") {
      throw new SandboxError("paused", "Sandbox is paused. Resume it before running commands.");
    }

    if (inst.handle.ttlExpiresAt && Date.parse(inst.handle.ttlExpiresAt) <= startedMs) {
      await this.stop(handle);
      return {
        status: "quota_exceeded",
        exitCode: null,
        stdout: "",
        stderr: "Sandbox TTL expired before execution.",
        timedOut: false,
        durationMs: 0,
        quotaBreached: "ttl",
        dlpRedactions: 0,
        dlpTypes: [],
        egressBlocked: 0,
        modifiedFiles: [],
      };
    }

    if (inst.status !== "awake") {
      await this.start(handle);
    }

    // Validate working directory against traversal and symlink escapes.
    if (req.cwd) {
      this.resolveWithSymlinks(inst, req.cwd, false);
    }

    // Sanitize caller env overrides — never forward secret keys/values.
    sanitizeSandboxEnv(req.env);

    const language = req.language ?? "bash";
    const source = req.code ?? req.command ?? "";

    // Static command guard + env-exfil + privilege escalation check.
    const verdict = evaluateSandboxCommand({ language, code: source });
    if (!verdict.allowed) {
      return {
        status: "blocked",
        exitCode: 126,
        stdout: "",
        stderr: verdict.reason ?? "Blocked by sandbox command policy.",
        timedOut: false,
        durationMs: Math.max(0, this.nowFn().getTime() - startedMs),
        blockedRule: verdict.rule,
        blockedReason: verdict.reason,
        dlpRedactions: 0,
        dlpTypes: [],
        egressBlocked: 0,
        modifiedFiles: [],
      };
    }

    // Enforce wall-time limit.
    const maxTimeoutMs = inst.quotas.maxWallTimeSec * 1000;
    const effectiveTimeoutMs = Math.max(100, Math.min(req.timeoutMs ?? maxTimeoutMs, maxTimeoutMs));

    const ac = new AbortController();
    inst.activeAborts.add(ac);
    const onExternalAbort = () => ac.abort();
    req.signal?.addEventListener("abort", onExternalAbort, { once: true });

    let egressBlocked = 0;
    const beforeFiles = new Map<string, string>();
    for (const [k, v] of inst.files.entries()) beforeFiles.set(k, this.fileSha(v));

    const currentStatus = (): SandboxStatus => inst.status;

    try {
      if (ac.signal.aborted) {
        return {
          status: currentStatus() === "killed" ? "killed" : "cancelled",
          exitCode: null,
          stdout: "",
          stderr: "Execution cancelled before starting.",
          timedOut: false,
          durationMs: 0,
          dlpRedactions: 0,
          dlpTypes: [],
          egressBlocked: 0,
          modifiedFiles: [],
        };
      }

      const sim: LocalHardenedExecSimulation = this.execSimulator
        ? await this.execSimulator(handle, req, { files: inst.files })
        : { stdout: `${source}\n`, stderr: "", exitCode: 0, cpuMs: 5, memoryMb: 96, pidsSpawned: 1 };

      // Check simulated wait/timeout/abort.
      if (sim.delayMs && sim.delayMs > 0) {
        if (sim.delayMs > effectiveTimeoutMs) {
          return {
            status: "timed_out",
            exitCode: 124,
            stdout: "",
            stderr: `Command exceeded wall-time quota (${effectiveTimeoutMs} ms).`,
            timedOut: true,
            durationMs: effectiveTimeoutMs,
            quotaBreached: "wall_time",
            dlpRedactions: 0,
            dlpTypes: [],
            egressBlocked: 0,
            modifiedFiles: [],
          };
        }
        await new Promise<void>((resolve) => {
          if (ac.signal.aborted) return resolve();
          const t = setTimeout(done, Math.min(sim.delayMs!, 50));
          function done() {
            clearTimeout(t);
            ac.signal.removeEventListener("abort", done);
            resolve();
          }
          ac.signal.addEventListener("abort", done, { once: true });
        });
      }

      if (ac.signal.aborted) {
        const wasKilled = currentStatus() === "killed";
        return {
          status: wasKilled ? "killed" : "cancelled",
          exitCode: null,
          stdout: "",
          stderr: wasKilled ? "Terminated by kill-switch." : "Execution cancelled.",
          timedOut: false,
          durationMs: Math.max(0, this.nowFn().getTime() - startedMs),
          dlpRedactions: 0,
          dlpTypes: [],
          egressBlocked: 0,
          modifiedFiles: [],
        };
      }

      // Enforce PID quota (fork bomb protection).
      const nextPids = inst.pids + (sim.pidsSpawned ?? 1);
      if (nextPids > inst.quotas.pidsLimit) {
        return {
          status: "quota_exceeded",
          exitCode: 137,
          stdout: "",
          stderr: `PID limit exceeded (${nextPids} > ${inst.quotas.pidsLimit}).`,
          timedOut: false,
          durationMs: Math.max(0, this.nowFn().getTime() - startedMs),
          quotaBreached: "pids",
          dlpRedactions: 0,
          dlpTypes: [],
          egressBlocked: 0,
          modifiedFiles: [],
        };
      }

      // Enforce RAM quota (OOM kill).
      const peakMemMb = Math.max(inst.memoryMb, sim.memoryMb ?? inst.memoryMb);
      if (peakMemMb > inst.quotas.memoryMb) {
        return {
          status: "quota_exceeded",
          exitCode: 137,
          stdout: "",
          stderr: `Memory quota exceeded (${peakMemMb} MiB > ${inst.quotas.memoryMb} MiB).`,
          timedOut: false,
          durationMs: Math.max(0, this.nowFn().getTime() - startedMs),
          quotaBreached: "memory",
          dlpRedactions: 0,
          dlpTypes: [],
          egressBlocked: 0,
          modifiedFiles: [],
        };
      }

      // Enforce CPU ceiling (cpuCores * wallTimeSec * 1000 ms).
      const maxCpuMs = inst.quotas.cpuCores * inst.quotas.maxWallTimeSec * 1000;
      if ((sim.cpuMs ?? 0) > maxCpuMs) {
        return {
          status: "quota_exceeded",
          exitCode: 137,
          stdout: "",
          stderr: `CPU quota exceeded (${sim.cpuMs} ms > ${maxCpuMs} ms).`,
          timedOut: false,
          durationMs: Math.max(0, this.nowFn().getTime() - startedMs),
          quotaBreached: "cpu",
          dlpRedactions: 0,
          dlpTypes: [],
          egressBlocked: 0,
          modifiedFiles: [],
        };
      }

      // Enforce egress requests under narrowed effective policy (per-call networkPolicy/allowedDomains can only narrow!).
      let effectivePolicy: SandboxEgressPolicy =
        req.networkPolicy === "none" ? { ...inst.egress, mode: "none" } : inst.egress;
      if (effectivePolicy.mode !== "none" && !effectivePolicy.cutOff && req.allowedDomains) {
        const requested = normalizeEgressPolicy({ mode: "allowlist", allowedDomains: [...req.allowedDomains] }).allowedDomains;
        const narrowed =
          effectivePolicy.mode === "allowlist"
            ? requested.filter((d) => effectivePolicy.allowedDomains.some((parent) => egressHostMatches(d.replace(/^\./, ""), parent)))
            : requested;
        effectivePolicy = {
          ...effectivePolicy,
          mode: "allowlist",
          allowedDomains: narrowed,
        };
      }

      for (const netReq of sim.egressRequests ?? []) {
        const netVerdict = evaluateSandboxEgress(netReq.url, effectivePolicy, {
          resolvedIp: netReq.resolvedIp,
          bytesUsed: inst.egressBytesUsed,
          bytesLimit: inst.quotas.egressBytesPerHour,
          requestBytes: netReq.bytes ?? 0,
        });
        if (!netVerdict.allowed) {
          egressBlocked += 1;
          inst.egressBlockedCount += 1;
          return {
            status: netVerdict.code === "over_budget" ? "quota_exceeded" : "blocked",
            exitCode: 126,
            stdout: "",
            stderr: netVerdict.reason,
            timedOut: false,
            durationMs: Math.max(0, this.nowFn().getTime() - startedMs),
            blockedRule: netVerdict.code,
            blockedReason: netVerdict.reason,
            ...(netVerdict.code === "over_budget" ? { quotaBreached: "egress" as const } : {}),
            dlpRedactions: 0,
            dlpTypes: [],
            egressBlocked,
            modifiedFiles: [],
          };
        }
        inst.egressBytesUsed += netReq.bytes ?? 0;
      }

      // Apply simulated file mutations with strict containment + disk quota check.
      for (const [rawFilePath, rawContent] of Object.entries(sim.writeFiles ?? {})) {
        const resolved = this.resolveWithSymlinks(inst, rawFilePath, true);
        const buf = typeof rawContent === "string" ? Buffer.from(rawContent, "utf8") : Buffer.from(rawContent);
        const prevSize = inst.files.get(resolved)?.byteLength ?? 0;
        const projectedBytes = this.diskBytes(inst) - prevSize + buf.byteLength;
        if (projectedBytes > inst.quotas.diskQuotaMb * 1024 * 1024) {
          return {
            status: "quota_exceeded",
            exitCode: 28,
            stdout: "",
            stderr: `Disk quota exceeded (${Math.ceil(projectedBytes / (1024 * 1024))} MiB > ${inst.quotas.diskQuotaMb} MiB).`,
            timedOut: false,
            durationMs: Math.max(0, this.nowFn().getTime() - startedMs),
            quotaBreached: "disk",
            dlpRedactions: 0,
            dlpTypes: [],
            egressBlocked,
            modifiedFiles: [],
          };
        }
        inst.files.set(resolved, buf);
      }

      for (const delPath of sim.deleteFiles ?? []) {
        const resolved = this.resolveWithSymlinks(inst, delPath, true);
        inst.files.delete(resolved);
      }

      // DLP scrub stdout and stderr before returning or streaming.
      const cleanOut = redactSandboxOutput(sim.stdout ?? "");
      const cleanErr = redactSandboxOutput(sim.stderr ?? "");
      const dlpRedactions = cleanOut.redactedCount + cleanErr.redactedCount;
      const dlpTypes = Array.from(new Set([...cleanOut.detectedTypes, ...cleanErr.detectedTypes]));

      if (req.onOutput) {
        if (cleanOut.text) req.onOutput({ stream: "stdout", text: cleanOut.text });
        if (cleanErr.text) req.onOutput({ stream: "stderr", text: cleanErr.text });
      }

      // Compute file deltas produced by this exec.
      const modifiedFiles = this.computeDeltas(beforeFiles, inst.files);

      inst.memoryMb = peakMemMb;
      inst.cpuPct = Math.min(100, Math.round(((sim.cpuMs ?? 5) / Math.max(100, effectiveTimeoutMs)) * 100));
      inst.lastActiveAtMs = this.nowFn().getTime();

      const exitCode = sim.exitCode ?? 0;
      return {
        status: exitCode === 0 ? "succeeded" : "failed",
        exitCode,
        stdout: cleanOut.text,
        stderr: cleanErr.text,
        timedOut: false,
        durationMs: Math.max(1, this.nowFn().getTime() - startedMs),
        dlpRedactions,
        dlpTypes,
        egressBlocked,
        modifiedFiles,
      };
    } finally {
      req.signal?.removeEventListener("abort", onExternalAbort);
      inst.activeAborts.delete(ac);
    }
  }

  private computeDeltas(before: Map<string, string>, after: Map<string, Buffer>): SandboxFileDelta[] {
    const nowIso = this.nowFn().toISOString();
    const deltas: SandboxFileDelta[] = [];

    for (const [filePath, buf] of after.entries()) {
      const sha = this.fileSha(buf);
      const prevSha = before.get(filePath);
      if (!prevSha) {
        deltas.push({
          path: filePath,
          change: "created",
          sizeBytes: buf.byteLength,
          sha256: sha,
          updatedAt: nowIso,
        });
      } else if (prevSha !== sha) {
        deltas.push({
          path: filePath,
          change: "modified",
          sizeBytes: buf.byteLength,
          sha256: sha,
          updatedAt: nowIso,
        });
      }
    }

    for (const prevPath of before.keys()) {
      if (!after.has(prevPath)) {
        deltas.push({
          path: prevPath,
          change: "deleted",
          sizeBytes: 0,
          sha256: null,
          updatedAt: nowIso,
        });
      }
    }

    return deltas.sort((a, b) => a.path.localeCompare(b.path));
  }

  async listFiles(handle: SandboxHandle, dir = SANDBOX_WORK_ROOT): Promise<SandboxFileEntry[]> {
    const inst = this.getInstance(handle.sandboxId);
    const resolvedDir = this.resolveWithSymlinks(inst, dir, false);
    const prefix = resolvedDir.endsWith("/") ? resolvedDir : `${resolvedDir}/`;
    const entries = new Map<string, SandboxFileEntry>();

    for (const [filePath, buf] of inst.files.entries()) {
      if (!filePath.startsWith(prefix)) continue;
      const rest = filePath.slice(prefix.length);
      if (!rest) continue;
      const slashIdx = rest.indexOf("/");
      if (slashIdx === -1) {
        entries.set(rest, {
          name: rest,
          path: `${prefix}${rest}`,
          type: "file",
          sizeBytes: buf.byteLength,
          modifiedAt: this.nowFn().toISOString(),
        });
      } else {
        const sub = rest.slice(0, slashIdx);
        if (!entries.has(sub)) {
          entries.set(sub, {
            name: sub,
            path: `${prefix}${sub}`,
            type: "dir",
            sizeBytes: 0,
          });
        }
      }
    }

    return Array.from(entries.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  async readFile(handle: SandboxHandle, filePath: string, opts?: { maxBytes?: number }): Promise<Buffer> {
    const inst = this.getInstance(handle.sandboxId);
    const resolved = this.resolveWithSymlinks(inst, filePath, false);
    const buf = inst.files.get(resolved);
    if (!buf) {
      throw new SandboxError("path_refused", "File does not exist in sandbox.", resolved);
    }
    const maxBytes = opts?.maxBytes ?? 5 * 1024 * 1024;
    return buf.byteLength > maxBytes ? Buffer.from(buf.subarray(0, maxBytes)) : Buffer.from(buf);
  }

  async writeFile(
    handle: SandboxHandle,
    filePath: string,
    content: Buffer | string,
    opts?: { by?: "agent" | "person" },
  ): Promise<void> {
    const inst = this.getInstance(handle.sandboxId);
    if (inst.status === "killed" || inst.status === "destroyed") {
      throw new SandboxError("killed", "Sandbox was terminated.");
    }
    if (inst.status === "paused" && (opts?.by ?? "agent") === "agent") {
      throw new SandboxError("paused", "Agent writes are refused while the sandbox is paused.");
    }
    const resolved = this.resolveWithSymlinks(inst, filePath, true);
    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
    const prevSize = inst.files.get(resolved)?.byteLength ?? 0;
    const projectedBytes = this.diskBytes(inst) - prevSize + buf.byteLength;
    if (projectedBytes > inst.quotas.diskQuotaMb * 1024 * 1024) {
      throw new SandboxError("quota_exceeded", "Sandbox disk quota exceeded.");
    }
    inst.files.set(resolved, buf);
    inst.lastActiveAtMs = this.nowFn().getTime();
  }

  async diffFiles(handle: SandboxHandle, sinceSnapshotId?: string): Promise<SandboxFileDelta[]> {
    const inst = this.getInstance(handle.sandboxId);
    let baseline = inst.baselineHashes;
    if (sinceSnapshotId) {
      const snap = inst.snapshots.get(sinceSnapshotId);
      if (!snap) {
        throw new SandboxError("snapshot_not_found", "Requested snapshot does not exist.", sinceSnapshotId);
      }
      baseline = new Map();
      for (const [k, v] of snap.files.entries()) baseline.set(k, this.fileSha(v));
    }
    return this.computeDeltas(baseline, inst.files);
  }

  async snapshot(handle: SandboxHandle, opts?: { label?: string; ttlSec?: number }): Promise<SandboxSnapshotRecord> {
    const inst = this.getInstance(handle.sandboxId);
    if (inst.status === "destroyed") {
      throw new SandboxError("killed", "Cannot snapshot a destroyed sandbox.");
    }
    const now = this.nowFn();
    const cloned = new Map<string, Buffer>();
    let sizeBytes = 0;
    for (const [k, v] of inst.files.entries()) {
      cloned.set(k, Buffer.from(v));
      sizeBytes += v.byteLength;
    }
    const id = `snap_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
    const record: SandboxSnapshotRecord = {
      id,
      sandboxId: handle.sandboxId,
      agentId: handle.agentId,
      userId: handle.userId,
      driver: this.driver,
      label: (opts?.label?.trim() || `Snapshot ${now.toISOString().slice(11, 19)}`).slice(0, 80),
      snapshotRef: `local-snap:${id}`,
      sizeBytes,
      fileCount: cloned.size,
      sha256: this.snapshotTreeHash(cloned),
      createdAt: now.toISOString(),
      expiresAt: opts?.ttlSec ? new Date(now.getTime() + opts.ttlSec * 1000).toISOString() : null,
    };
    inst.snapshots.set(id, { record, files: cloned });
    return record;
  }

  async restoreSnapshot(handle: SandboxHandle, snapshot: SandboxSnapshotRecord): Promise<void> {
    const inst = this.getInstance(handle.sandboxId);
    const data = inst.snapshots.get(snapshot.id);
    if (!data) {
      throw new SandboxError("snapshot_not_found", "Snapshot not found for this sandbox.", snapshot.id);
    }
    if (this.snapshotTreeHash(data.files) !== data.record.sha256) {
      throw new SandboxError("internal", "Snapshot integrity check failed (SHA-256 mismatch).", snapshot.id);
    }
    inst.files.clear();
    for (const [k, v] of data.files.entries()) {
      inst.files.set(k, Buffer.from(v));
    }
    inst.lastActiveAtMs = this.nowFn().getTime();
  }

  async deleteSnapshot(handle: SandboxHandle, snapshot: SandboxSnapshotRecord): Promise<void> {
    const inst = this.instances.get(handle.sandboxId);
    if (!inst) return;
    inst.snapshots.delete(snapshot.id);
  }

  async telemetry(handle: SandboxHandle): Promise<SandboxTelemetry> {
    const inst = this.getInstance(handle.sandboxId);
    const now = this.nowFn();
    const nowMs = now.getTime();
    const diskMb = this.diskMb(inst);
    const ttlRemainingSec = inst.handle.ttlExpiresAt
      ? Math.max(0, Math.floor((Date.parse(inst.handle.ttlExpiresAt) - nowMs) / 1000))
      : null;
    const uptimeSec =
      inst.startedAtMs && (inst.status === "awake" || inst.status === "paused" || inst.status === "resting")
        ? Math.max(0, Math.floor((nowMs - inst.startedAtMs) / 1000))
        : 0;

    return {
      sandboxId: handle.sandboxId,
      agentId: handle.agentId,
      driver: this.driver,
      isolationMode: handle.isolationMode,
      status: inst.status,
      badgeState: toOrbitSandboxBadgeState({
        status: inst.status,
        egressCutOff: inst.egress.cutOff,
        cpuPct: inst.cpuPct,
        memoryMb: inst.memoryMb,
        memoryLimitMb: inst.quotas.memoryMb,
        diskMb,
        diskQuotaMb: inst.quotas.diskQuotaMb,
        pids: inst.pids,
        pidsLimit: inst.quotas.pidsLimit,
      }),
      cpuPct: inst.cpuPct,
      memoryMb: inst.memoryMb,
      memoryLimitMb: inst.quotas.memoryMb,
      pids: inst.pids,
      pidsLimit: inst.quotas.pidsLimit,
      diskMb,
      diskQuotaMb: inst.quotas.diskQuotaMb,
      egressBytesUsed: inst.egressBytesUsed,
      egressBytesLimit: inst.quotas.egressBytesPerHour,
      egressBlockedCount: inst.egressBlockedCount,
      egressMode: inst.egress.mode,
      egressCutOff: inst.egress.cutOff,
      allowedDomainsCount: inst.egress.allowedDomains.length,
      ttlRemainingSec,
      uptimeSec,
      imageDigest: inst.imageDigest,
      browserSandbox: "on",
      killedAt: inst.killedAt,
      capturedAt: now.toISOString(),
    };
  }

  async setEgressPolicy(
    handle: SandboxHandle,
    policy: Partial<SandboxEgressPolicy>,
  ): Promise<SandboxEgressPolicy> {
    const inst = this.getInstance(handle.sandboxId);
    inst.egress = normalizeEgressPolicy({ ...inst.egress, ...policy });
    return { ...inst.egress, allowedDomains: [...inst.egress.allowedDomains], allowedPorts: [...inst.egress.allowedPorts] };
  }

  async reapExpired(now = this.nowFn()): Promise<SandboxReapReport> {
    const nowMs = now.getTime();
    const report: SandboxReapReport = {
      expiredTtl: [],
      idlePaused: [],
      quotaStopped: [],
      reapedOrphans: [],
      prunedSnapshots: 0,
      errors: [],
    };

    for (const [id, inst] of this.instances.entries()) {
      // Prune expired snapshots.
      for (const [snapId, snap] of inst.snapshots.entries()) {
        if (snap.record.expiresAt && Date.parse(snap.record.expiresAt) <= nowMs) {
          inst.snapshots.delete(snapId);
          report.prunedSnapshots += 1;
        }
      }

      if (inst.status === "destroyed") continue;

      // Hard TTL expiry.
      if (inst.handle.ttlExpiresAt && Date.parse(inst.handle.ttlExpiresAt) <= nowMs) {
        await this.destroy(inst.handle, { removeWorkspace: inst.handle.isolationMode === "ephemeral" });
        report.expiredTtl.push(id);
        continue;
      }

      // Disk quota breach auto-stop.
      if (inst.status === "awake" && this.diskMb(inst) > inst.quotas.diskQuotaMb) {
        await this.stop(inst.handle);
        report.quotaStopped.push(id);
        continue;
      }

      // Idle TTL auto-pause.
      const idleSec = (nowMs - inst.lastActiveAtMs) / 1000;
      if (inst.status === "awake" && inst.quotas.idleTtlSec > 0 && idleSec >= inst.quotas.idleTtlSec) {
        await this.pause(inst.handle);
        report.idlePaused.push(id);
      }
    }

    return report;
  }
}
