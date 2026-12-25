/**
 * Phase 5 Orbit Sandbox — Chaos, Outage, Crash/Restart Resume, Snapshot Rollback,
 * Kill-Switch Race, Harness Bridge & Cloud Adapter Contract Tests.
 */
import test from "node:test";
import assert from "node:assert/strict";
import type { SandboxExecutionPort } from "@/lib/harness/types";
import type { OrbitPaneAdapter as WorkspaceOrbitPaneAdapter } from "@/lib/workspace/stream-events";
import {
  E2BSandboxDriver,
  FirecrackerRuntimeDriver,
  LocalHardenedSandboxDriver,
  ModalSandboxDriver,
  OrbitSandboxToolExecutor,
  SandboxError,
  clearSandboxKillState,
  createInMemoryAuditChainStore,
  isSandboxKilledSync,
  resetKillSwitchForTest,
  toWorkspaceOrbitPaneAdapter,
  triggerSandboxKillSwitch,
  type OrbitPaneAdapter,
} from "@/lib/sandbox/runtime";

test("chaos: host unreachable throws unreachable without wiping persistent workspace, then recovers cleanly", async () => {
  const driver = new LocalHardenedSandboxDriver({ nodeEnv: () => "test" });
  const handle = await driver.provision({
    agentId: "ag_outage",
    userId: "u1",
    isolationMode: "persistent_workspace",
  });
  await driver.start(handle);
  await driver.writeFile(handle, "/home/agent/work/important.txt", "keep-me-safe");

  // Network partition to sandbox host
  driver.setUnreachableForTest(handle.sandboxId, true);
  await assert.rejects(
    () => driver.telemetry(handle),
    (err: unknown) => err instanceof SandboxError && err.code === "unreachable",
  );
  await assert.rejects(
    () => driver.exec(handle, { command: "echo hi" }),
    (err: unknown) => err instanceof SandboxError && err.code === "unreachable",
  );

  // Host recovers — workspace data is intact, never wiped
  driver.setUnreachableForTest(handle.sandboxId, false);
  const content = await driver.readFile(handle, "/home/agent/work/important.txt");
  assert.equal(content.toString("utf8"), "keep-me-safe");
});

test("chaos: container crash wipes ephemeral FS but preserves persistent workspace across restart & task resume", async () => {
  const driver = new LocalHardenedSandboxDriver({ nodeEnv: () => "test" });

  const persistent = await driver.provision({
    agentId: "ag_persist",
    userId: "u1",
    isolationMode: "persistent_workspace",
  });
  await driver.start(persistent);
  await driver.writeFile(persistent, "/home/agent/work/state.json", '{"step":2}');

  const ephemeral = await driver.provision({
    agentId: "ag_ephem",
    userId: "u1",
    sessionId: "s_crash",
    isolationMode: "ephemeral",
  });
  await driver.start(ephemeral);
  await driver.writeFile(ephemeral, "/home/agent/work/scratch.txt", "temp");

  // Simulate sudden crashes on both
  driver.simulateCrash(persistent.sandboxId);
  driver.simulateCrash(ephemeral.sandboxId);

  assert.equal((await driver.telemetry(persistent)).status, "asleep");
  assert.equal((await driver.telemetry(ephemeral)).status, "asleep");

  // Restart & resume task on persistent workspace: files intact and commands execute
  await driver.start(persistent);
  assert.equal((await driver.readFile(persistent, "/home/agent/work/state.json")).toString("utf8"), '{"step":2}');
  const resumed = await driver.exec(persistent, { command: "echo resumed" });
  assert.equal(resumed.status, "succeeded");

  // Ephemeral sandbox starts clean after crash
  await driver.start(ephemeral);
  assert.deepEqual(await driver.listFiles(ephemeral), []);
});

test("snapshot -> mutate/corrupt -> restore rolls back workspace byte-for-byte", async () => {
  const driver = new LocalHardenedSandboxDriver({ nodeEnv: () => "test" });
  const handle = await driver.provision({ agentId: "ag_snap", userId: "u1" });
  await driver.start(handle);

  await driver.writeFile(handle, "/home/agent/work/app.ts", "export const v = 1;\n");
  await driver.writeFile(handle, "/home/agent/work/config.json", '{"safe":true}');

  const snap = await driver.snapshot(handle, { label: "before-refactor" });
  assert.equal(snap.fileCount, 2);
  assert.equal(snap.sha256.length, 64);

  // Corrupt existing file and add junk file
  await driver.writeFile(handle, "/home/agent/work/app.ts", "BROKEN SYNTAX {{{");
  await driver.writeFile(handle, "/home/agent/work/junk.tmp", "delete-me");

  const deltas = await driver.diffFiles(handle, snap.id);
  assert.equal(deltas.length, 2);
  assert.ok(deltas.some((d) => d.path === "/home/agent/work/app.ts" && d.change === "modified"));
  assert.ok(deltas.some((d) => d.path === "/home/agent/work/junk.tmp" && d.change === "created"));

  // Restore snapshot -> byte-exact rollback
  await driver.restoreSnapshot(handle, snap);
  assert.equal((await driver.readFile(handle, "/home/agent/work/app.ts")).toString("utf8"), "export const v = 1;\n");
  const afterRestoreFiles = await driver.listFiles(handle);
  assert.deepEqual(
    afterRestoreFiles.map((f) => f.name),
    ["app.ts", "config.json"],
  );
  assert.deepEqual(await driver.diffFiles(handle, snap.id), []);
});

test("kill-switch atomically aborts in-flight harness execution, cuts egress, and audits event", async () => {
  resetKillSwitchForTest();
  const driver = new LocalHardenedSandboxDriver({ nodeEnv: () => "test" });
  const auditStore = createInMemoryAuditChainStore();
  const handle = await driver.provision({ agentId: "ag_kill", userId: "u1" });
  await driver.start(handle);

  const executor = new OrbitSandboxToolExecutor({
    runtime: driver,
    resolveHandle: () => handle,
    auditStore,
  });

  // Slow command held in flight
  driver.setExecSimulator(() => ({ delayMs: 40, stdout: "finished", exitCode: 0 }));
  const execPromise = executor.exec({
    sandboxId: handle.sandboxId,
    runId: "run_1",
    callId: "call_1",
    command: "echo working",
    timeoutMs: 5_000,
    networkPolicy: "allowlist",
    signal: new AbortController().signal,
  });

  // Trigger kill-switch immediately while exec is in flight
  const killRes = await triggerSandboxKillSwitch({
    userId: "u1",
    agentId: "ag_kill",
    handle,
    runtime: driver,
    actor: "web",
    reason: "Emergency stop",
    persistToDb: false,
    auditStore,
  });

  const outcome = await execPromise;
  assert.equal(outcome.status, "cancelled");
  assert.equal(killRes.egressCutOff, true);
  assert.equal(killRes.runtimeStopped, true);
  assert.equal(isSandboxKilledSync("u1", "ag_kill"), true);

  const tel = await driver.telemetry(handle);
  assert.equal(tel.status, "killed");
  assert.equal(tel.badgeState, "killed");
  assert.equal(tel.egressCutOff, true);

  // Subsequent harness exec fails closed immediately
  const blockedAfterKill = await executor.exec({
    sandboxId: handle.sandboxId,
    runId: "run_1",
    callId: "call_2",
    command: "echo should-not-run",
    timeoutMs: 5_000,
    networkPolicy: "allowlist",
    signal: new AbortController().signal,
  });
  assert.equal(blockedAfterKill.status, "cancelled");

  const audits = await auditStore.list({ userId: "u1", agentId: "ag_kill" });
  assert.ok(audits.some((a) => a.kind === "kill_switch_triggered"));

  // Explicit clear allows clean recovery
  clearSandboxKillState("u1", "ag_kill");
  assert.equal(isSandboxKilledSync("u1", "ag_kill"), false);
});

test("external cloud/microVM adapters (Firecracker, E2B, Modal) fail closed when unconfigured and work with injected mock transport", async () => {
  // Unconfigured -> fail closed with explicit externalPrerequisite
  for (const drv of [
    new FirecrackerRuntimeDriver({ url: "", token: "" }),
    new E2BSandboxDriver({ url: "https://api.e2b.dev", token: "" }),
    new ModalSandboxDriver({ url: "", token: "" }),
  ]) {
    assert.equal(drv.requiresExternalInfra, true);
    const h = await drv.health();
    assert.equal(h.ok, false);
    assert.ok(h.externalPrerequisite && h.externalPrerequisite.length > 10);
  }

  // Configured Firecracker adapter with deterministic mock fetch
  const seenUrls: string[] = [];
  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    seenUrls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
    if (url.endsWith("/v1/health")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (url.endsWith("/v1/sandboxes")) {
      return new Response(JSON.stringify({ id: "fc-vm-1", ref: "fc-vm-1" }), { status: 200 });
    }
    if (url.endsWith("/exec")) {
      return new Response(
        JSON.stringify({
          status: "succeeded",
          exitCode: 0,
          stdout: `ok ${["sk", "ant", "api03", "abcdefghijklmnopqrstuvwx"].join("-")}`,
          stderr: "",
          durationMs: 12,
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 });
  };

  const fc = new FirecrackerRuntimeDriver({
    url: "https://fc-control.internal.test",
    token: "fc_test_token_1234567890",
    fetchImpl: mockFetch,
  });
  assert.equal((await fc.health()).ok, true);
  const handle = await fc.provision({ agentId: "ag_fc", userId: "u1", isolationMode: "ephemeral" });
  const execRes = await fc.exec(handle, { command: "echo hi" });
  assert.equal(execRes.status, "succeeded");
  assert.equal(execRes.dlpRedactions, 1);
  assert.doesNotMatch(execRes.stdout, /sk-ant-/);
  // Pre-exec command guard blocks dangerous commands BEFORE hitting remote API
  const blocked = await fc.exec(handle, { command: "sudo rm -rf /" });
  assert.equal(blocked.status, "blocked");
  assert.ok(seenUrls.includes("POST /v1/sandboxes/fc-vm-1/exec"));
});

test("cross-phase contracts: OrbitSandboxToolExecutor satisfies SandboxExecutionPort (with allowedDomains) and toWorkspaceOrbitPaneAdapter satisfies Workspace OrbitPaneAdapter", async () => {
  resetKillSwitchForTest();
  const driver = new LocalHardenedSandboxDriver({ nodeEnv: () => "test" });
  const auditStore = createInMemoryAuditChainStore();
  const handle = await driver.provision({
    agentId: "ag_contracts",
    userId: "u1",
    egress: {
      mode: "allowlist",
      allowedDomains: ["registry.npmjs.org", "pypi.org"],
      allowedPorts: [443],
    },
  });
  await driver.start(handle);

  // 1. Compile-time + runtime check against Phase 3 SandboxExecutionPort
  const port: SandboxExecutionPort = new OrbitSandboxToolExecutor({
    runtime: driver,
    resolveHandle: () => handle,
    auditStore,
  });
  assert.equal((await port.available?.())?.ok, true);

  // Per-call allowedDomains narrows active sandbox allowlist to only registry.npmjs.org
  driver.setExecSimulator(() => ({
    stdout: "fetched",
    egressRequests: [{ url: "https://pypi.org/simple/", resolvedIp: "151.101.1.63", bytes: 100 }],
  }));
  const narrowedOut = await port.exec({
    sandboxId: handle.sandboxId,
    runId: "run_c",
    callId: "call_narrow",
    command: "pip index versions foo",
    timeoutMs: 5_000,
    networkPolicy: "allowlist",
    allowedDomains: ["registry.npmjs.org"],
    signal: new AbortController().signal,
  });
  assert.equal(narrowedOut.status, "blocked");

  const allowedOut = await port.exec({
    sandboxId: handle.sandboxId,
    runId: "run_c",
    callId: "call_allow",
    command: "pip index versions foo",
    timeoutMs: 5_000,
    networkPolicy: "allowlist",
    allowedDomains: ["pypi.org"],
    signal: new AbortController().signal,
  });
  assert.equal(allowedOut.status, "succeeded");

  // 2. Compile-time + runtime check against Phase 2 Workspace OrbitPaneAdapter
  const hooks: {
    logCb?: (entry: { seq: number; ts: string; stream: "command" | "stdout" | "stderr" | "exit" | "system"; text: string; callId?: string }) => void;
    fileCb?: (ev: { seq: number; ts: string; path: string; change: "created" | "modified" | "deleted"; sizeBytes: number; patch?: string }) => void;
  } = {};

  const orbitAdapter: OrbitPaneAdapter = {
    sandboxId: handle.sandboxId,
    agentId: handle.agentId,
    label: "Mira Sandbox",
    status: "awake",
    telemetry: { cpuPct: 12, memoryMb: 256, memoryLimitMb: 2048, pids: 4, diskMb: 20, ttlRemainingSec: null, egressCutOff: false },
    subscribeLogs(cb) {
      hooks.logCb = cb;
      return () => {
        hooks.logCb = undefined;
      };
    },
    subscribeFileEvents(cb) {
      hooks.fileCb = cb;
      return () => {
        hooks.fileCb = undefined;
      };
    },
    controls: {
      pause: async () => driver.pause(handle),
      resume: async () => driver.resume(handle),
      snapshot: async () => (await driver.snapshot(handle, { label: "ws-snap" })).id,
      destroy: async () => driver.destroy(handle),
    },
  };

  const wsAdapter: WorkspaceOrbitPaneAdapter = toWorkspaceOrbitPaneAdapter(orbitAdapter);
  assert.equal(wsAdapter.status, "running");
  assert.equal(wsAdapter.telemetry?.ttlRemainingSec, undefined);

  const seenLogs: Array<{ stream: string; text: string }> = [];
  const unsubLog = wsAdapter.subscribeLogs((c) => seenLogs.push({ stream: c.stream, text: c.text }));
  hooks.logCb?.({ seq: 1, ts: "2026-12-25T12:00:00Z", stream: "command", text: "npm test", callId: "c1" });
  hooks.logCb?.({ seq: 2, ts: "2026-12-25T12:00:01Z", stream: "stdout", text: "ok", callId: "c1" });
  unsubLog();
  assert.deepEqual(seenLogs, [
    { stream: "system", text: "$ npm test" },
    { stream: "stdout", text: "ok" },
  ]);

  const seenFiles: Array<{ path: string; change: string; diff?: string }> = [];
  const unsubFiles = wsAdapter.subscribeFileEvents?.((e) => seenFiles.push({ path: e.path, change: e.change, diff: e.diff }));
  hooks.fileCb?.({ seq: 3, ts: "2026-12-25T12:00:02Z", path: "/home/agent/work/a.ts", change: "created", sizeBytes: 10, patch: "+hi" });
  unsubFiles?.();
  assert.deepEqual(seenFiles, [{ path: "/home/agent/work/a.ts", change: "add", diff: "+hi" }]);

  const snapId = await wsAdapter.controls.snapshot?.();
  assert.ok(typeof snapId === "string" && snapId.startsWith("snap_"));
});
