import "server-only";
import { existsSync } from "node:fs";
import { env } from "@/lib/env";
import { builtinComputerProvider } from "./builtin";
import { dockerComputerProvider } from "./docker";
import { fakeComputerProvider } from "./fake";
import { remoteComputerProvider } from "./remote";
import type { ComputerProvider } from "./types";

const DEFAULT_BROKER_SOCKET = "/run/juno-computers/broker.sock";
const SUDO_BROKER_BIN = "/usr/local/sbin/juno-computer-docker-broker";
const SUDO_BROKER_POLICY = "/etc/juno/computer-broker.json";
const DISABLED_MODES = new Set(["off", "none", "disabled"]);

let availabilityCache: {
  providerName: string;
  ok: boolean;
  expiresAt: number;
} | null = null;

let availabilityRequest: { provider: ComputerProvider; result: Promise<boolean> } | null = null;

export function resetComputerProviderCache(): void {
  availabilityCache = null;
  availabilityRequest = null;
}

/**
 * Resolves the configured broker socket path (when running with a socket-based
 * Docker broker), defaulting to `/run/juno-computers/broker.sock`.
 */
export function localDockerBrokerSocket(processEnv: NodeJS.ProcessEnv = process.env): string {
  const configured = (processEnv.AGENT_COMPUTER_BROKER_SOCKET ?? processEnv.COMPUTER_BROKER_SOCKET ?? "").trim();
  return configured || DEFAULT_BROKER_SOCKET;
}

/**
 * Auto-detects a locally provisioned Linux Docker computer broker when
 * `COMPUTER_PROVIDER` is unset: accepts either the broker Unix socket
 * (`/run/juno-computers/broker.sock`) or the root-owned narrow sudo broker
 * installed by `deploy/agent-computers/setup-vm.sh`.
 */
export function hasLocalDockerBroker(
  platform: NodeJS.Platform = process.platform,
  checkExists: (path: string) => boolean = existsSync,
  processEnv: NodeJS.ProcessEnv = process.env,
): boolean {
  if (platform !== "linux") return false;
  if (checkExists(localDockerBrokerSocket(processEnv))) return true;
  return checkExists(SUDO_BROKER_BIN) && checkExists(SUDO_BROKER_POLICY);
}

export function resolveComputerProvider(opts?: {
  mode?: string;
  nodeEnv?: string;
  platform?: NodeJS.Platform;
  checkExists?: (path: string) => boolean;
  processEnv?: NodeJS.ProcessEnv;
}): ComputerProvider | null {
  const mode = (opts?.mode ?? env.agentComputer.provider).trim().toLowerCase();
  if (DISABLED_MODES.has(mode)) {
    return null;
  }
  if (mode === "builtin") {
    return builtinComputerProvider;
  }
  if (mode === "docker") {
    return dockerComputerProvider;
  }
  if (mode === "remote") {
    // A separate computer host (deploy/computer-host/). Null, logged once,
    // when its URL is not https (or loopback http outside production) or its
    // token is not in the generator's format.
    return remoteComputerProvider();
  }
  if (mode === "fake") {
    if ((opts?.nodeEnv ?? process.env.NODE_ENV) === "production") {
      return null;
    }
    return fakeComputerProvider;
  }
  if (mode === "") {
    if (hasLocalDockerBroker(opts?.platform, opts?.checkExists, opts?.processEnv)) {
      return dockerComputerProvider;
    }
    return builtinComputerProvider;
  }
  return null;
}

export function computerProvider(): ComputerProvider | null {
  return resolveComputerProvider();
}

export async function isAgentComputerConfigured(): Promise<boolean> {
  const provider = computerProvider();
  if (!provider) {
    resetComputerProviderCache();
    return false;
  }

  const now = Date.now();
  if (
    availabilityCache &&
    availabilityCache.providerName === provider.name &&
    availabilityCache.expiresAt > now
  ) {
    return availabilityCache.ok;
  }

  if (availabilityRequest?.provider === provider) return availabilityRequest.result;

  const result = Promise.resolve().then(() => provider.available()).then(
    (response) => response.ok,
    () => false,
  ).then((ok) => {
    if (availabilityRequest?.result === result) {
      availabilityCache = { providerName: provider.name, ok, expiresAt: Date.now() + 60_000 };
      availabilityRequest = null;
    }
    return ok;
  });
  availabilityRequest = { provider, result };
  return result;
}
