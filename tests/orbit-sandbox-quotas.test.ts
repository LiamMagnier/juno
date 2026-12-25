/**
 * Phase 5 Orbit Sandbox — Resource Quotas (CPU / RAM / PID / Disk / Wall-Time) & TTL Reaper Tests.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  LocalHardenedSandboxDriver,
  SandboxError,
  createInMemoryAuditChainStore,
  createInMemorySnapshotStore,
  reapExpiredSandboxes,
} from "@/lib/sandbox/runtime";

test("enforces CPU, RAM, PID (fork-bomb), wall-time, and disk quotas deterministically", async () => {
  const clockMs = Date.parse("2026-12-25T12:00:00.000Z");
  const driver = new LocalHardenedSandboxDriver({
    now: () => new Date(clockMs),
    nodeEnv: () => "test",
  });

  const handle = await driver.provision({
    agentId: "ag_quota",
    userId: "u1",
    quotas: {
      cpuCores: 1,
      memoryMb: 512,
      pidsLimit: 32,
      diskQuotaMb: 1,
      maxWallTimeSec: 10,
      idleTtlSec: 300,
      sessionTtlSec: 3600,
    },
  });
  await driver.start(handle);

  // 1. PID quota (fork bomb)
  driver.setExecSimulator(() => ({ pidsSpawned: 64, stdout: "", exitCode: 0 }));
  const pidRes = await driver.exec(handle, { command: "python3 spawn.py" });
  assert.equal(pidRes.status, "quota_exceeded");
  assert.equal(pidRes.quotaBreached, "pids");
  assert.equal(pidRes.exitCode, 137);

  // 2. RAM quota (OOM)
  driver.setExecSimulator(() => ({ memoryMb: 768, pidsSpawned: 1, stdout: "", exitCode: 0 }));
  const memRes = await driver.exec(handle, { command: "python3 alloc.py" });
  assert.equal(memRes.status, "quota_exceeded");
  assert.equal(memRes.quotaBreached, "memory");

  // 3. CPU ceiling (cpuCores * maxWallTimeSec * 1000 = 10_000 ms)
  driver.setExecSimulator(() => ({ cpuMs: 25_000, memoryMb: 128, pidsSpawned: 1 }));
  const cpuRes = await driver.exec(handle, { command: "python3 spin.py" });
  assert.equal(cpuRes.status, "quota_exceeded");
  assert.equal(cpuRes.quotaBreached, "cpu");

  // 4. Wall-time timeout
  driver.setExecSimulator(() => ({ delayMs: 20_000, cpuMs: 100, memoryMb: 64, pidsSpawned: 1 }));
  const timeRes = await driver.exec(handle, { command: "sleep 20", timeoutMs: 5_000 });
  assert.equal(timeRes.status, "timed_out");
  assert.equal(timeRes.timedOut, true);
  assert.equal(timeRes.quotaBreached, "wall_time");

  // 5. Disk quota via exec write and direct writeFile
  driver.setExecSimulator(() => ({
    stdout: "writing",
    writeFiles: { "/home/agent/work/huge.bin": Buffer.alloc(2 * 1024 * 1024, 1) },
  }));
  const diskRes = await driver.exec(handle, { command: "dd if=/dev/zero of=huge.bin" });
  assert.equal(diskRes.status, "quota_exceeded");
  assert.equal(diskRes.quotaBreached, "disk");

  await assert.rejects(
    () => driver.writeFile(handle, "/home/agent/work/big.bin", Buffer.alloc(2 * 1024 * 1024, 2)),
    (err: unknown) => err instanceof SandboxError && err.code === "quota_exceeded",
  );

  // 6. Telemetry raises quota_warning badge when approaching ceiling (>=85%)
  driver.setResourceUsageForTest(handle.sandboxId, { memoryMb: 460, cpuPct: 90 });
  const tel = await driver.telemetry(handle);
  assert.equal(tel.badgeState, "quota_warning");
  assert.equal(tel.memoryMb, 460);
  assert.equal(tel.memoryLimitMb, 512);
});

test("TTL reaper auto-pauses idle sandboxes, destroys expired ephemeral workspaces, prunes snapshots, and records audit", async () => {
  let clockMs = Date.parse("2026-12-25T12:00:00.000Z");
  const driver = new LocalHardenedSandboxDriver({
    now: () => new Date(clockMs),
    nodeEnv: () => "test",
  });
  const snapshotStore = createInMemorySnapshotStore();
  const auditStore = createInMemoryAuditChainStore();

  const ephemeral = await driver.provision({
    agentId: "ag_eph",
    userId: "u1",
    sessionId: "sess_1",
    isolationMode: "ephemeral",
    quotas: { idleTtlSec: 120, sessionTtlSec: 600 },
  });
  await driver.start(ephemeral);
  await driver.writeFile(ephemeral, "/home/agent/work/temp.txt", "ephemeral work");

  const snap = await driver.snapshot(ephemeral, { label: "short-lived", ttlSec: 300 });
  await snapshotStore.create(snap);

  // Advance 3 minutes -> past idleTtlSec (120s), before sessionTtlSec (600s)
  clockMs += 180_000;
  const idleReport = await driver.reapExpired(new Date(clockMs));
  assert.ok(idleReport.idlePaused.includes(ephemeral.sandboxId));
  assert.equal((await driver.telemetry(ephemeral)).status, "paused");

  // Advance another 8 minutes (total 11 min > 600s sessionTtlSec & > 300s snapshot TTL)
  clockMs += 480_000;
  let markedExpired = false;
  const fullReport = await reapExpiredSandboxes({
    now: new Date(clockMs),
    runtime: driver,
    snapshotStore,
    auditStore,
    listExpiredRows: async () => [
      {
        userId: "u1",
        agentId: "ag_eph",
        driver: "local-hardened",
        isolationMode: "ephemeral",
        status: "paused",
        ttlExpiresAt: new Date(Date.parse("2026-12-25T12:10:00.000Z")),
      },
    ],
    markExpiredRow: async () => {
      markedExpired = true;
    },
  });

  assert.equal(markedExpired, true);
  assert.ok(fullReport.expiredTtl.length >= 1);
  assert.ok(fullReport.prunedSnapshots >= 1);
  assert.equal((await driver.telemetry(ephemeral)).status, "destroyed");
  // Ephemeral files are wiped on TTL destroy
  assert.deepEqual(await driver.listFiles(ephemeral), []);

  const audits = await auditStore.list({ userId: "u1", agentId: "ag_eph" });
  assert.ok(audits.some((a) => a.kind === "ttl_expired"));
});
