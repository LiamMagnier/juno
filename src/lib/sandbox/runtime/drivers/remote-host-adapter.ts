/**
 * Remote Computer-Host Sandbox Driver — adapts `RemoteComputerProvider`
 * (`src/lib/computer/remote.ts`) + additive telemetry and egress-policy endpoints
 * exposed by `deploy/computer-host/juno-computer-host.py`.
 *
 * Strictly zero eager `server-only` imports so offline tests run without
 * `--conditions=react-server`.
 *
 * External infra prerequisite: dedicated Linux VM running `deploy/computer-host/`
 * configured via `COMPUTER_HOST_URL` (HTTPS) + `COMPUTER_HOST_TOKEN`.
 */

import { DockerSandboxDriver } from "./docker-adapter";
import { normalizeEgressPolicy } from "../policy";
import { toOrbitSandboxBadgeState } from "../stream-types";
import {
  DEFAULT_SANDBOX_QUOTAS,
  type SandboxDriverKind,
  type SandboxEgressPolicy,
  type SandboxHandle,
  type SandboxHealth,
  type SandboxTelemetry,
} from "../types";

const REMOTE_TOKEN_FORMAT = /^(?:[0-9a-f]{64}|[A-Za-z0-9_-]{43,512})$/;
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "[::1]", "localhost"]);

function parseRemoteHostConfig(input: { url: string; token: string; nodeEnv?: string }):
  | { ok: true; origin: string; token: string }
  | { ok: false; reason: string } {
  const nodeEnv = input.nodeEnv ?? process.env.NODE_ENV;
  let parsed: URL;
  try {
    parsed = new URL(input.url.trim());
  } catch {
    return { ok: false, reason: "COMPUTER_HOST_URL is not a valid URL." };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== "/" && parsed.pathname !== "")) {
    return { ok: false, reason: "COMPUTER_HOST_URL must be an origin without path, query, or credentials." };
  }
  if (parsed.protocol === "http:") {
    if (nodeEnv === "production") return { ok: false, reason: "COMPUTER_HOST_URL must be https in production." };
    if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
      return { ok: false, reason: "COMPUTER_HOST_URL may be http only for loopback outside production." };
    }
  } else if (parsed.protocol !== "https:") {
    return { ok: false, reason: "COMPUTER_HOST_URL must be https." };
  }
  if (!REMOTE_TOKEN_FORMAT.test(input.token)) {
    return { ok: false, reason: "COMPUTER_HOST_TOKEN is not in the expected generator format." };
  }
  return { ok: true, origin: parsed.origin, token: input.token };
}

export class RemoteHostSandboxDriver extends DockerSandboxDriver {
  override readonly driver: SandboxDriverKind = "remote-host";
  private readonly hostOrigin: string | null;
  private readonly hostToken: string | null;
  private readonly fetchImpl: typeof fetch;

  constructor(opts: {
    url?: string;
    token?: string;
    fetchImpl?: typeof fetch;
  } = {}) {
    const cfg = parseRemoteHostConfig({
      url: opts.url ?? process.env.COMPUTER_HOST_URL ?? "",
      token: opts.token ?? process.env.COMPUTER_HOST_TOKEN ?? "",
    });
    super();
    this.hostOrigin = cfg.ok ? cfg.origin : null;
    this.hostToken = cfg.ok ? cfg.token : null;
    this.fetchImpl = opts.fetchImpl ?? fetch;
  }

  override async health(): Promise<SandboxHealth> {
    if (!this.hostOrigin || !this.hostToken) {
      return {
        ok: false,
        driver: this.driver,
        isolated: false,
        reason: "COMPUTER_HOST_URL and COMPUTER_HOST_TOKEN are not configured.",
        externalPrerequisite: "Dedicated Linux VM running deploy/computer-host/juno-computer-host.py behind HTTPS.",
      };
    }
    try {
      const res = await this.fetchImpl(new URL("/v1/available", this.hostOrigin), {
        headers: { Authorization: `Bearer ${this.hostToken}` },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) {
        return { ok: false, driver: this.driver, isolated: false, reason: `Computer host answered HTTP ${res.status}.` };
      }
      const data = (await res.json()) as { ok?: boolean; reason?: string };
      return {
        ok: data.ok === true,
        driver: this.driver,
        isolated: data.ok === true,
        ...(data.reason ? { reason: data.reason } : {}),
      };
    } catch {
      return {
        ok: false,
        driver: this.driver,
        isolated: false,
        reason: "Remote computer host could not be reached.",
        externalPrerequisite: "Dedicated Linux VM running deploy/computer-host/juno-computer-host.py.",
      };
    }
  }

  override async telemetry(handle: SandboxHandle): Promise<SandboxTelemetry> {
    if (this.hostOrigin && this.hostToken) {
      try {
        const res = await this.fetchImpl(
          new URL(`/v1/computers/${encodeURIComponent(handle.ref)}/telemetry`, this.hostOrigin),
          {
            headers: { Authorization: `Bearer ${this.hostToken}` },
            signal: AbortSignal.timeout(8_000),
          },
        );
        if (res.ok) {
          const raw = (await res.json()) as Partial<SandboxTelemetry>;
          const status = raw.status ?? "awake";
          const memoryLimitMb = raw.memoryLimitMb ?? DEFAULT_SANDBOX_QUOTAS.memoryMb;
          const diskQuotaMb = raw.diskQuotaMb ?? DEFAULT_SANDBOX_QUOTAS.diskQuotaMb;
          const pidsLimit = raw.pidsLimit ?? DEFAULT_SANDBOX_QUOTAS.pidsLimit;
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
              memoryLimitMb,
              diskMb: raw.diskMb,
              diskQuotaMb,
              pids: raw.pids,
              pidsLimit,
            }),
            cpuPct: raw.cpuPct ?? 0,
            memoryMb: raw.memoryMb ?? 0,
            memoryLimitMb,
            pids: raw.pids ?? 0,
            pidsLimit,
            diskMb: raw.diskMb ?? 0,
            diskQuotaMb,
            egressBytesUsed: raw.egressBytesUsed ?? 0,
            egressBytesLimit: raw.egressBytesLimit ?? DEFAULT_SANDBOX_QUOTAS.egressBytesPerHour,
            egressBlockedCount: raw.egressBlockedCount ?? 0,
            egressMode: raw.egressMode ?? "allowlist",
            egressCutOff: raw.egressCutOff === true,
            allowedDomainsCount: raw.allowedDomainsCount ?? 0,
            ttlRemainingSec: handle.ttlExpiresAt
              ? Math.max(0, Math.floor((Date.parse(handle.ttlExpiresAt) - Date.now()) / 1000))
              : null,
            uptimeSec: raw.uptimeSec ?? 0,
            imageDigest: raw.imageDigest ?? null,
            browserSandbox: raw.browserSandbox ?? "unknown",
            killedAt: raw.killedAt ?? null,
            capturedAt: new Date().toISOString(),
          };
        }
      } catch {
        // Fall through to base adapter telemetry
      }
    }
    return super.telemetry(handle);
  }

  override async setEgressPolicy(
    handle: SandboxHandle,
    policy: Partial<SandboxEgressPolicy>,
  ): Promise<SandboxEgressPolicy> {
    const normalized = normalizeEgressPolicy(policy);
    if (this.hostOrigin && this.hostToken) {
      await this.fetchImpl(
        new URL(`/v1/computers/${encodeURIComponent(handle.ref)}/egress-policy`, this.hostOrigin),
        {
          method: "PUT",
          headers: {
            Authorization: `Bearer ${this.hostToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(normalized),
          signal: AbortSignal.timeout(10_000),
        },
      ).catch(() => undefined);
    }
    return super.setEgressPolicy(handle, normalized);
  }
}
