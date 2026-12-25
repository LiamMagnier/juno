/**
 * Sandbox runtime driver registry & resolution.
 *
 * Reads `ORBIT_SANDBOX_DRIVER` first, falling back to existing `COMPUTER_PROVIDER`
 * / `AGENT_COMPUTER_PROVIDER` so current deployments keep working unchanged.
 * Refuses `local-hardened` in `NODE_ENV=production`.
 */

import { DockerSandboxDriver } from "./drivers/docker-adapter";
import { RemoteHostSandboxDriver } from "./drivers/remote-host-adapter";
import { E2BSandboxDriver, FirecrackerRuntimeDriver, ModalSandboxDriver } from "./drivers/cloud-adapters";
import { LocalHardenedSandboxDriver } from "./drivers/local-hardened-driver";
import { SANDBOX_WORK_ROOT } from "./policy";
import type {
  SandboxDriverKind,
  SandboxHandle,
  SandboxIsolationMode,
  SandboxRuntime,
} from "./types";

let testOverrideRuntime: SandboxRuntime | null = null;
const singletonLocalHardened = new LocalHardenedSandboxDriver();

export function setSandboxRuntimeForTest(runtime: SandboxRuntime | null): void {
  testOverrideRuntime = runtime;
}

export function getLocalHardenedDriverForTest(): LocalHardenedSandboxDriver {
  return singletonLocalHardened;
}

export function resolveSandboxDriverKind(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SandboxDriverKind | null {
  const raw = (
    env.ORBIT_SANDBOX_DRIVER ??
    env.COMPUTER_PROVIDER ??
    env.AGENT_COMPUTER_PROVIDER ??
    ""
  )
    .trim()
    .toLowerCase();

  switch (raw) {
    case "docker":
      return "docker";
    case "remote":
    case "remote-host":
      return "remote-host";
    case "firecracker":
      return "firecracker";
    case "e2b":
      return "e2b";
    case "modal":
      return "modal";
    case "local-hardened":
    case "fake":
      return env.NODE_ENV === "production" ? null : "local-hardened";
    default:
      return null;
  }
}

export function resolveSandboxRuntime(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SandboxRuntime | null {
  if (testOverrideRuntime) return testOverrideRuntime;
  const kind = resolveSandboxDriverKind(env);
  if (!kind) return null;
  switch (kind) {
    case "docker":
      return new DockerSandboxDriver();
    case "remote-host":
      return new RemoteHostSandboxDriver();
    case "firecracker":
      return new FirecrackerRuntimeDriver();
    case "e2b":
      return new E2BSandboxDriver();
    case "modal":
      return new ModalSandboxDriver();
    case "local-hardened":
      return singletonLocalHardened;
  }
}

export function buildSandboxHandleForAgent(input: {
  userId: string;
  agentId: string;
  driver: SandboxDriverKind;
  isolationMode?: SandboxIsolationMode;
  sessionId?: string | null;
  createdAt?: Date | string;
  ttlExpiresAt?: Date | string | null;
}): SandboxHandle {
  const isolationMode = input.isolationMode ?? "persistent_workspace";
  const sandboxId =
    isolationMode === "ephemeral" && input.sessionId
      ? `sbx-${input.agentId}-${input.sessionId}`
      : `sbx-${input.agentId}`;
  const createdAt =
    input.createdAt instanceof Date
      ? input.createdAt.toISOString()
      : (input.createdAt ?? new Date().toISOString());
  const ttlExpiresAt =
    input.ttlExpiresAt instanceof Date
      ? input.ttlExpiresAt.toISOString()
      : (input.ttlExpiresAt ?? null);
  return {
    sandboxId,
    agentId: input.agentId,
    userId: input.userId,
    sessionId: input.sessionId ?? null,
    driver: input.driver,
    isolationMode,
    ref: input.driver === "local-hardened" ? `local-hardened:${sandboxId}` : `juno-agent-${input.agentId}`,
    workspaceRoot: SANDBOX_WORK_ROOT,
    createdAt,
    ttlExpiresAt,
  };
}
