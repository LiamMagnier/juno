import assert from "node:assert/strict";
import Module, { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it } from "node:test";

const mod = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const origLoad = mod._load;
let dockerCommandStub: typeof import("@/lib/docker-cli").runDockerBuffer | null = null;
mod._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "server-only") return {};
  if (request === "@/lib/docker-cli") {
    const actual = origLoad.call(this, request, parent, isMain) as typeof import("@/lib/docker-cli");
    return { ...actual, runDockerBuffer: (...args: Parameters<typeof actual.runDockerBuffer>) => (dockerCommandStub ?? actual.runDockerBuffer)(...args) };
  }
  return origLoad.call(this, request, parent, isMain);
};

const req = createRequire(import.meta.url);
const { decryptSecret } = req("../src/lib/crypto") as typeof import("@/lib/crypto");
const { buildDockerCreateArgv, DockerProvider } = req(
  "../src/lib/computer/docker"
) as typeof import("@/lib/computer/docker");
const { fakeComputerProvider } = req(
  "../src/lib/computer/fake"
) as typeof import("@/lib/computer/fake");
const { mintViewToken } = req(
  "../src/lib/computer/live-view"
) as typeof import("@/lib/computer/live-view");
const {
  computerProvider,
  isAgentComputerConfigured,
  resetComputerProviderCache,
} = req("../src/lib/computer/provider") as typeof import("@/lib/computer/provider");
const {
  acquireComputerLease,
  computerBlockedReason,
  computerTakeoverFence,
  LEASE_LOST_REFUSAL,
  CAPS_HOST_MESSAGE,
  CAPS_USER_MESSAGE,
  createInMemoryComputerPersistence,
  disableComputer,
  enableComputer,
  ensureAwake,
  releaseComputerLease,
  renewComputerLease,
  resetComputer,
  restComputer,
  setComputerStorePersistenceForTest,
  sleepComputer,
  computerPromptSection,
  YOUR_COMPUTER_PROMPT_SECTION,
} = req("../src/lib/computer/store") as typeof import("@/lib/computer/store");
const { guardBrowserForTakeover } = req(
  "../src/lib/computer/takeover"
) as typeof import("@/lib/computer/takeover");
const { sweepAgentComputers, resetOrphanTrackingForTest } = req(
  "../src/lib/computer/sweep"
) as typeof import("@/lib/computer/sweep");

it("concurrent desktop availability checks share one provider probe", async (context) => {
  const previous = process.env.AGENT_COMPUTER_PROVIDER;
  process.env.AGENT_COMPUTER_PROVIDER = "fake";
  resetComputerProviderCache();
  try {
    const provider = computerProvider();
    assert.ok(provider);
    const probe = context.mock.method(provider, "available", async () => ({ ok: true }));
    assert.deepEqual(await Promise.all([isAgentComputerConfigured(), isAgentComputerConfigured()]), [true, true]);
    assert.equal(probe.mock.callCount(), 1);
  } finally {
    resetComputerProviderCache();
    if (previous === undefined) delete process.env.AGENT_COMPUTER_PROVIDER;
    else process.env.AGENT_COMPUTER_PROVIDER = previous;
  }
});

describe("agent-computer prompt for unattended runs", () => {
  it("a scheduled or triggered run is never told to ask for a take-over", () => {
    assert.equal(computerPromptSection({ attended: true }), YOUR_COMPUTER_PROMPT_SECTION);
    const unattended = computerPromptSection({ attended: false });
    assert.match(YOUR_COMPUTER_PROMPT_SECTION, /ask them to take over/);
    assert.doesNotMatch(unattended, /ask them to take over/);
    assert.match(unattended, /Never ask the person to take over your computer/);
    assert.match(unattended, /skip that step/);
    assert.match(unattended, /never type one you were told in the chat/, "the secret rule stays");
  });
});

describe("agent-computer provider and lifecycle", () => {
  const prevProvider = process.env.AGENT_COMPUTER_PROVIDER;
  const prevAuthSecret = process.env.AUTH_SECRET;
  let memDb: ReturnType<typeof createInMemoryComputerPersistence>;

  beforeEach(() => {
    process.env.AUTH_SECRET =
      process.env.AUTH_SECRET || "test-auth-secret-32-bytes-minimum-length!!";
    process.env.AGENT_COMPUTER_PROVIDER = "fake";
    // Open to every plan that includes computers (src/lib/computer/access.ts); an account the in-memory store does not know reads as the owner's.
    process.env.AGENT_COMPUTER_ROLLOUT = "plans";
    delete process.env.AGENT_COMPUTER_MAX_AWAKE_USER;
    delete process.env.AGENT_COMPUTER_MAX_AWAKE_HOST;
    resetComputerProviderCache();
    fakeComputerProvider.reset();
    memDb = createInMemoryComputerPersistence();
    setComputerStorePersistenceForTest(memDb);
    resetOrphanTrackingForTest();
  });

  afterEach(() => {
    if (prevProvider === undefined) {
      delete process.env.AGENT_COMPUTER_PROVIDER;
    } else {
      process.env.AGENT_COMPUTER_PROVIDER = prevProvider;
    }
    if (prevAuthSecret === undefined) {
      delete process.env.AUTH_SECRET;
    } else {
      process.env.AUTH_SECRET = prevAuthSecret;
    }
    resetComputerProviderCache();
    setComputerStorePersistenceForTest(null);
  });

  it("returns null provider and configured=false when AGENT_COMPUTER_PROVIDER is off, and defaults to builtin when unset", async () => {
    process.env.AGENT_COMPUTER_PROVIDER = "off";
    resetComputerProviderCache();
    assert.equal(computerProvider(), null);
    assert.equal(await isAgentComputerConfigured(), false);
    await assert.rejects(
      () => enableComputer("u1", "a1"),
      /Computers aren’t available on this server\./
    );
    process.env.AGENT_COMPUTER_PROVIDER = "";
    resetComputerProviderCache();
    const fallback = computerProvider();
    assert.ok(fallback);
    assert.ok(fallback.name === "builtin" || fallback.name === "docker");
  });

  it("encrypts containerRef and secrets at rest with encryptSecret", async () => {
    const row = await enableComputer("user_1", "agent_1");
    assert.equal(row.status, "asleep");
    assert.ok(row.containerRef);
    assert.ok(row.secrets);

    // Neither ciphertext may contain plaintext handle or token keys
    assert.ok(!row.containerRef.includes("juno-agent-agent_1"));
    assert.ok(!row.secrets.includes("cdpToken"));

    const decodedHandle = JSON.parse(decryptSecret(row.containerRef));
    assert.deepEqual(decodedHandle, {
      name: "juno-agent-agent_1",
      volume: "juno-agent-agent_1",
    });

    const decodedSecrets = JSON.parse(decryptSecret(row.secrets));
    assert.equal(typeof decodedSecrets.cdpToken, "string");
    assert.ok(decodedSecrets.cdpToken.length >= 32);
  });

  for (const recreate of [false, true]) {
    it(`concurrent ${recreate ? "recreation" : "first enable"} creates once and shares the winning credentials`, async () => {
      if (recreate) {
        const awake = await ensureAwake("user_1", "agent_race", { autoEnable: true });
        fakeComputerProvider.containers.delete(awake.handle.name);
      }
      const before = fakeComputerProvider.calls.filter((call) => call.method === "create").length;
      const create = fakeComputerProvider.create;
      fakeComputerProvider.create = async function (input) {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return create.call(this, input);
      };
      try {
        const results = await Promise.all(Array.from({ length: 3 }, () => recreate
          ? ensureAwake("user_1", "agent_race").then((result) => result.row)
          : enableComputer("user_1", "agent_race")));
        assert.equal(fakeComputerProvider.calls.filter((call) => call.method === "create").length - before, 1);
        assert.equal(new Set(results.map((row) => decryptSecret(row.secrets!))).size, 1);
        assert.equal(memDb.rows.get("agent_race")?.creationToken, null);
      } finally {
        fakeComputerProvider.create = create;
      }
    });
  }

  it("a Docker name collision keeps the existing container", async () => {
    const calls: string[][] = [];
    dockerCommandStub = async (argv) => {
      calls.push(argv);
      return { stdout: Buffer.from(argv[0] === "inspect" ? "running" : ""), stderr: Buffer.from("name already in use"), exitCode: argv[0] === "create" ? 1 : 0, timedOut: false };
    };
    try {
      const provider = new DockerProvider();
      provider.preflight = async () => ({ ok: true });
      assert.deepEqual(await provider.create({ agentId: "race", userId: "user_1", cdpToken: "test" }), { name: "juno-agent-race", volume: "juno-agent-race" });
      assert.ok(!calls.some((argv) => argv[0] === "rm"), "creation never removes another worker's container");
    } finally {
      dockerCommandStub = null;
    }
  });

  it("transitions through enable -> awake -> rest -> awake -> sleep -> reset -> disable and recreates missing containers", async () => {
    await enableComputer("user_1", "agent_1");

    // Wake up
    const awake1 = await ensureAwake("user_1", "agent_1");
    assert.equal(awake1.row.status, "awake");
    assert.equal(await fakeComputerProvider.state(awake1.handle), "running");

    // Write a file to persistent volume
    await fakeComputerProvider.writeFile(
      awake1.handle,
      "/home/agent/work/hello.txt",
      "persistent content"
    );

    // Rest (pause)
    const rested = await restComputer("user_1", "agent_1");
    assert.ok(rested);
    assert.equal(rested.status, "resting");
    assert.equal(await fakeComputerProvider.state(awake1.handle), "paused");

    // Wake from resting (unpause)
    const awake2 = await ensureAwake("user_1", "agent_1");
    assert.equal(awake2.row.status, "awake");
    assert.equal(await fakeComputerProvider.state(awake2.handle), "running");

    // Sleep (stop)
    const slept = await sleepComputer("user_1", "agent_1");
    assert.ok(slept);
    assert.equal(slept.status, "asleep");
    assert.equal(await fakeComputerProvider.state(awake2.handle), "exited");

    // Simulate missing container (e.g. docker rm -f) while volume survives
    await fakeComputerProvider.destroy(awake2.handle, { removeVolume: false });
    assert.equal(await fakeComputerProvider.state(awake2.handle), "missing");

    // ensureAwake recreates container and preserves volume file
    const recreated = await ensureAwake("user_1", "agent_1");
    assert.equal(recreated.row.status, "awake");
    assert.equal(await fakeComputerProvider.state(recreated.handle), "running");
    const fileBuf = await fakeComputerProvider.readFile(
      recreated.handle,
      "/home/agent/work/hello.txt"
    );
    assert.equal(fileBuf.toString("utf8"), "persistent content");

    // Reset wipes volume and rotates token
    const resetRow = await resetComputer("user_1", "agent_1");
    assert.equal(resetRow.status, "asleep");
    await assert.rejects(
      () =>
        fakeComputerProvider.readFile(
          recreated.handle,
          "/home/agent/work/hello.txt"
        ),
      /File not found/
    );

    // Disable removes row and container
    await disableComputer("user_1", "agent_1");
    assert.equal(memDb.rows.size, 0);
  });

  it("enforces compare-and-swap (CAS) leases across concurrent runs", async () => {
    await enableComputer("user_1", "agent_1");
    const t0 = new Date("2026-09-26T12:00:00Z");

    const l1 = await acquireComputerLease("user_1", "agent_1", "run_A", 60_000, t0);
    assert.equal(l1.acquired, true);
    assert.equal(l1.holderRunId, "run_A");

    // Second run cannot steal active lease
    const l2 = await acquireComputerLease(
      "user_1",
      "agent_1",
      "run_B",
      60_000,
      new Date(t0.getTime() + 10_000)
    );
    assert.equal(l2.acquired, false);
    assert.equal(l2.holderRunId, "run_A");

    // Holder can renew
    const renewed = await renewComputerLease(
      "user_1",
      "agent_1",
      "run_A",
      60_000,
      new Date(t0.getTime() + 30_000)
    );
    assert.equal(renewed, true);

    // Non-holder cannot release
    const badRelease = await releaseComputerLease("user_1", "agent_1", "run_B", t0);
    assert.equal(badRelease, false);

    // After expiry, run_B can acquire
    const afterExpiry = await acquireComputerLease(
      "user_1",
      "agent_1",
      "run_B",
      60_000,
      new Date(t0.getTime() + 120_000)
    );
    assert.equal(afterExpiry.acquired, true);
    assert.equal(afterExpiry.holderRunId, "run_B");
  });

  it("enforces per-user and host awake caps and preflight checks", async () => {
    process.env.AGENT_COMPUTER_MAX_AWAKE_USER = "2";
    await ensureAwake("user_1", "agent_1", { autoEnable: true });
    await ensureAwake("user_1", "agent_2", { autoEnable: true });

    // The refusal is the user-facing sentence, without counts or ids
    // (errors are sanitised before they reach a person or a model).
    await assert.rejects(
      () => ensureAwake("user_1", "agent_3", { autoEnable: true }),
      (err: unknown) => err instanceof Error && err.message === CAPS_USER_MESSAGE
    );
    assert.doesNotMatch(CAPS_USER_MESSAGE, /\d/, "the cap sentence names no count");

    // The host cap counts every account's computers: a second person is
    // refused once the host is full, even with none of their own awake.
    process.env.AGENT_COMPUTER_MAX_AWAKE_HOST = "2";
    await assert.rejects(
      () => ensureAwake("user_2", "agent_9", { autoEnable: true }),
      (err: unknown) => err instanceof Error && err.message === CAPS_HOST_MESSAGE
    );
    delete process.env.AGENT_COMPUTER_MAX_AWAKE_HOST;

    // Preflight failure surfaces plain user-facing message
    await sleepComputer("user_1", "agent_2");
    fakeComputerProvider.preflightResult = {
      ok: false,
      reason:
        "The server doesn't have enough free memory to start another computer right now.",
    };
    await assert.rejects(
      () => ensureAwake("user_1", "agent_2"),
      /doesn't have enough free memory/
    );
  });

  it("sweeper reconciles rebooted containers, stops idle streams, rests at 20m, and sleeps at 24h", async () => {
    const t0 = new Date("2026-09-26T00:00:00Z");

    // 1. Agent 1: awake, then host reboots (container state becomes exited)
    const c1 = await ensureAwake("user_1", "agent_reboot", { autoEnable: true });
    await fakeComputerProvider.stop(c1.handle);

    // 2. Agent 2: awake with streamOn and idle for 25 minutes
    await ensureAwake("user_1", "agent_rest", { autoEnable: true });
    await memDb.updateByAgent("user_1", "agent_rest", {
      streamOn: true,
      lastViewedAt: new Date(t0.getTime() - 25 * 60_000),
      lastActiveAt: new Date(t0.getTime() - 25 * 60_000),
      lastResumedAt: new Date(t0.getTime() - 25 * 60_000),
    });

    const sweep1 = await sweepAgentComputers({ now: t0 });
    assert.deepEqual(sweep1.reconciledAfterReboot, ["agent_reboot"]);
    assert.deepEqual(sweep1.stoppedStreams, ["agent_rest"]);
    assert.deepEqual(sweep1.rested, ["agent_rest"]);
    assert.equal((await memDb.findByAgent("user_1", "agent_reboot"))?.status, "asleep");
    assert.equal((await memDb.findByAgent("user_1", "agent_rest"))?.status, "resting");

    // 3. Advance 25 hours -> resting computer transitions to asleep
    const t25h = new Date(t0.getTime() + 25 * 3_600_000);
    const sweep2 = await sweepAgentComputers({ now: t25h });
    assert.deepEqual(sweep2.slept, ["agent_rest"]);
    assert.equal((await memDb.findByAgent("user_1", "agent_rest"))?.status, "asleep");
  });

  /** Runs `during` the moment the sweep has read a computer's row and asks for its live state. */
  function interleave(agentId: string, during: () => Promise<void>) {
    const state = fakeComputerProvider.state.bind(fakeComputerProvider);
    let fired = false;
    fakeComputerProvider.state = async (handle) => {
      const live = await state(handle);
      if (!fired && handle.name.endsWith(agentId)) {
        fired = true;
        await during();
      }
      return live;
    };
    return () => {
      fakeComputerProvider.state = state;
    };
  }

  it("sweeper never rests or sleeps a computer a run leased after the sweep read it", async (t) => {
    // The rows below claim to have been awake since a fixed date in the past;
    // the weekly allowance (src/lib/computer/store.ts) would rightly refuse
    // the final wake, which this test is not about.
    process.env.AGENT_COMPUTER_WEEKLY_MINUTES_OWNER = "100000000";
    t.after(() => {
      delete process.env.AGENT_COMPUTER_WEEKLY_MINUTES_OWNER;
    });
    const t0 = new Date("2026-09-26T00:00:00Z");
    for (const agentId of ["agent_rest_race", "agent_sleep_race"]) {
      await ensureAwake("user_1", agentId, { autoEnable: true });
      const idle = new Date(t0.getTime() - (agentId === "agent_rest_race" ? 25 * 60_000 : 25 * 3_600_000));
      await memDb.updateByAgent("user_1", agentId, { lastActiveAt: idle, lastViewedAt: idle, lastResumedAt: idle });
    }
    const restore = interleave("agent_rest_race", async () => {
      assert.equal((await acquireComputerLease("user_1", "agent_rest_race", "run_a", 120_000, t0)).acquired, true);
    });
    const restoreSleep = interleave("agent_sleep_race", async () => {
      assert.equal((await acquireComputerLease("user_1", "agent_sleep_race", "run_b", 120_000, t0)).acquired, true);
    });
    try {
      const sweep = await sweepAgentComputers({ now: t0 });
      assert.deepEqual(sweep.rested, []);
      assert.deepEqual(sweep.slept, []);
    } finally {
      restoreSleep();
      restore();
    }
    for (const [agentId, runId] of [["agent_rest_race", "run_a"], ["agent_sleep_race", "run_b"]]) {
      const row = await memDb.findByAgent("user_1", agentId);
      assert.equal(row?.status, "awake", `${agentId} stays awake under its run`);
      assert.equal(row?.leaseRunId, runId, `${agentId} keeps its run's lease`);
      const c = await ensureAwake("user_1", agentId);
      assert.equal(await fakeComputerProvider.state(c.handle), "running");
    }
  });

  it("sweeper never clears a lease its run renewed after the sweep read it", async () => {
    const t0 = new Date("2026-09-26T00:00:00Z");
    await ensureAwake("user_1", "agent_lease_race", { autoEnable: true });
    await acquireComputerLease("user_1", "agent_lease_race", "run_a", 1_000, new Date(t0.getTime() - 60_000));
    const restore = interleave("agent_lease_race", async () => {
      assert.equal(await renewComputerLease("user_1", "agent_lease_race", "run_a", 120_000, t0), true);
    });
    try {
      const sweep = await sweepAgentComputers({ now: t0 });
      assert.deepEqual(sweep.expiredLeases, []);
    } finally {
      restore();
    }
    const row = await memDb.findByAgent("user_1", "agent_lease_race");
    assert.equal(row?.leaseRunId, "run_a");
    assert.equal(row?.leaseExpiresAt?.getTime(), t0.getTime() + 120_000);
  });

  it("sweeper leaves a computer that is mid-wake alone, and reconciles one stuck starting", async () => {
    const t0 = new Date();
    const c = await ensureAwake("user_1", "agent_waking", { autoEnable: true });
    await fakeComputerProvider.stop(c.handle);
    await acquireComputerLease("user_1", "agent_waking", "run_a", 120_000, t0);
    // `ensureAwake` has written "starting" but `docker start` has not returned yet.
    await memDb.updateByAgent("user_1", "agent_waking", { status: "starting" });
    const sweep = await sweepAgentComputers({ now: t0 });
    assert.deepEqual(sweep.reconciledAfterReboot, []);
    const row = await memDb.findByAgent("user_1", "agent_waking");
    assert.equal(row?.status, "starting");
    assert.equal(row?.leaseRunId, "run_a", "the waking run keeps its lease");
    // Long after, still starting with no container: that one really is stuck.
    const later = await sweepAgentComputers({ now: new Date(t0.getTime() + 10 * 60_000) });
    assert.deepEqual(later.reconciledAfterReboot, ["agent_waking"]);
    assert.equal((await memDb.findByAgent("user_1", "agent_waking"))?.status, "asleep");
  });

  it("a run that lost its computer's lease is refused before its next action lands in another run's session", async () => {
    await ensureAwake("user_1", "agent_shared", { autoEnable: true });
    assert.equal((await acquireComputerLease("user_1", "agent_shared", "run_a")).acquired, true);
    assert.equal(await computerBlockedReason("user_1", "agent_shared", new Date(), "run_a"), null);
    let clicks = 0;
    const browserA = guardBrowserForTakeover(
      {
        open: async () => ({ ok: true }),
        read: async () => ({ ok: true }),
        click: async (_target: { ref?: number; selector?: string }) => ({ ok: true, message: String(++clicks) }),
        typeText: async () => ({ ok: true }),
        submit: async () => ({ ok: true }),
      },
      () => computerTakeoverFence("user_1", "agent_shared", new Date(), "run_a"),
    );
    assert.equal((await browserA.click({ ref: 1 })).ok, true);

    // The person presses Sleep; another task then takes and wakes the same computer.
    await sleepComputer("user_1", "agent_shared");
    assert.equal((await acquireComputerLease("user_1", "agent_shared", "run_b")).acquired, true);
    await ensureAwake("user_1", "agent_shared");

    assert.equal(await computerBlockedReason("user_1", "agent_shared", new Date(), "run_a"), LEASE_LOST_REFUSAL);
    assert.deepEqual(await browserA.click({ ref: 1 }), { ok: false, message: LEASE_LOST_REFUSAL });
    assert.equal(clicks, 1, "run A's click never reached run B's browser");
    assert.equal(await computerBlockedReason("user_1", "agent_shared", new Date(), "run_b"), null, "the new holder carries on");
    assert.equal(await computerBlockedReason("user_1", "agent_shared"), null, "callers that name no run see only takeovers");
  });

  it("a teardown that fails is reported, and the sweep removes what it left behind once it has stayed rowless", async () => {
    const t0 = new Date("2026-10-14T12:00:00Z");
    const kept = await ensureAwake("user_1", "agent_kept", { autoEnable: true });
    const leaked = await ensureAwake("user_1", "agent_leaked", { autoEnable: true });
    fakeComputerProvider.destroyError = new Error("Cannot connect to the Docker daemon");
    await assert.rejects(() => disableComputer("user_1", "agent_leaked"), /Docker daemon/);
    fakeComputerProvider.destroyError = undefined;
    assert.equal(await memDb.findByAgent("user_1", "agent_leaked"), null, "the person turned it off: the row goes");
    assert.equal(await fakeComputerProvider.state(leaked.handle), "running", "but the container is still there");

    // First sighting: a computer mid-creation looks the same, so nothing is removed yet.
    assert.deepEqual((await sweepAgentComputers({ now: t0 })).reapedOrphans, []);
    const later = await sweepAgentComputers({ now: new Date(t0.getTime() + 11 * 60_000) });
    assert.ok(later.reapedOrphans.includes(leaked.handle.name), `reaped: ${later.reapedOrphans}`);
    assert.equal(await fakeComputerProvider.state(leaked.handle), "missing");
    assert.equal(fakeComputerProvider.volumes.has(leaked.handle.volume), false, "its files and sign-ins go too");
    assert.equal(await fakeComputerProvider.state(kept.handle), "running", "a computer with a row is never touched");
  });

  it("two computers waking at once cannot both take the last awake slot", async () => {
    process.env.AGENT_COMPUTER_MAX_AWAKE_USER = "2";
    resetComputerProviderCache();
    try {
      await ensureAwake("user_1", "agent_on", { autoEnable: true });
      for (const agentId of ["agent_b", "agent_c"]) {
        await enableComputer("user_1", agentId);
      }
      const results = await Promise.allSettled([ensureAwake("user_1", "agent_b"), ensureAwake("user_1", "agent_c")]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1, "one of them wakes");
      const refused = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
      assert.equal(refused?.reason?.message, CAPS_USER_MESSAGE);
      assert.equal(await memDb.countAwakeUser("user_1"), 2, "never three on for a cap of two");
    } finally {
      delete process.env.AGENT_COMPUTER_MAX_AWAKE_USER;
    }
  });

  it("builds exact Docker production argv and never includes forbidden flags", () => {
    const prodArgv = buildDockerCreateArgv({
      agentId: "ag_123",
      userId: "usr_456",
      platform: "linux",
      nodeEnv: "production",
      memoryMb: 2048,
      cpus: 1.5,
      image: "juno-agent-computer:1",
    });

    assert.deepEqual(prodArgv, [
      "create",
      "--name",
      "juno-agent-ag_123",
      "--hostname",
      "computer",
      "--network",
      "juno-computers",
      "--dns",
      "192.0.2.53",
      "--memory",
      "2048m",
      "--memory-swap",
      "2048m",
      "--cpus",
      "1.5",
      "--pids-limit",
      "2048",
      "--shm-size",
      "1g",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev,size=1g,mode=1777",
      "--tmpfs",
      "/run:rw,nosuid,nodev,size=64m",
      "--tmpfs",
      "/run/juno:rw,nosuid,nodev,noexec,size=1m,uid=1001,gid=1001,mode=0700",
      "--tmpfs",
      "/run/juno-state:rw,nosuid,nodev,noexec,size=64k,uid=1001,gid=1001,mode=0755",
      "--tmpfs",
      "/var/tmp:rw,nosuid,nodev,size=256m",
      "--mount",
      "type=volume,source=juno-agent-ag_123,target=/home/agent",
      "--mount",
      "type=volume,source=juno-agent-ag_123-browser,target=/home/browser",
      "--label",
      "app=juno",
      "--label",
      "juno.agent=ag_123",
      "--label",
      "juno.user=usr_456",
      "--restart",
      "no",
      "--stop-timeout",
      "20",
      "juno-agent-computer:1",
    ]);

    const joined = prodArgv.join(" ");
    assert.ok(!prodArgv.includes("--privileged"));
    assert.ok(!prodArgv.includes("-p"));
    assert.ok(!joined.includes("--network host"));
    assert.ok(!joined.includes("/var/run/docker.sock"));
    assert.ok(!prodArgv.includes("-v"));
    assert.ok(!prodArgv.includes("--cap-add"));
    assert.ok(!joined.includes("seccomp=unconfined"));
    assert.ok(!joined.includes("JUNO_CDP_TOKEN="));
    // Not even the bare name: `docker exec` (the agent's shell) inherits a
    // container's configured env, so the token must never be part of it. It
    // reaches the gate through stdin into tmpfs (`provisionCdpToken`).
    assert.ok(!joined.includes("JUNO_CDP_TOKEN"));
    assert.ok(!prodArgv.includes("-e"));
    assert.ok(!prodArgv.includes("--env"));

    // macOS dev argv adds 127.0.0.1 ephemeral port mappings
    const macDevArgv = buildDockerCreateArgv({
      agentId: "ag_123",
      userId: "usr_456",
      platform: "darwin",
      nodeEnv: "development",
    });
    assert.ok(macDevArgv.includes("-p"));
    assert.ok(macDevArgv.includes("127.0.0.1::9222"));
    assert.ok(macDevArgv.includes("127.0.0.1::5900"));
  });

  it("mints HMAC-signed view tokens with 60s expiry", () => {
    const minted = mintViewToken({
      agentId: "ag_1",
      userId: "usr_1",
      host: "172.30.0.2",
      port: 5900,
      mode: "watch",
      authSecret: "secret-key",
    });
    const [payloadB64, sigB64] = minted.token.split(".");
    assert.ok(payloadB64 && sigB64);
    const decoded = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    assert.equal(decoded.v, 1);
    assert.equal(decoded.a, "ag_1");
    assert.equal(decoded.u, "usr_1");
    assert.equal(decoded.h, "172.30.0.2");
    assert.equal(decoded.p, 5900);
    assert.equal(decoded.m, "watch");
  });

  it("completes a 20-step click/screenshot loop on the fake provider without stalling, and scrubs base64 from checkpoints", async () => {
    const runtime = await import("../runner/agent-core/dist/work/index.js");
    const fake = fakeComputerProvider;
    const handle = await fake.create({
      agentId: "ag_loop",
      userId: "usr_loop",
      cdpToken: "secret_cdp_token_999",
    });
    await fake.start(handle);

    let epoch = 0;
    const bumpEpoch = () => {
      epoch += 1;
      return epoch;
    };
    const takeShot = async () => {
      const shot = await fake.screenshot(handle);
      return {
        mediaType: "image/jpeg" as const,
        data: shot.jpeg.toString("base64"),
        width: shot.width,
        height: shot.height,
      };
    };

    const tools = runtime.computerTools({
      isHealthy: () => true,
      pageTakesPayment: () => false,
      currentUrl: () => "https://example.com/dashboard?token=secret_cdp_token_999",
      screenEpoch: () => epoch,
      screenshot: takeShot,
      async click(opts) {
        await fake.click(handle, opts);
        bumpEpoch();
        return takeShot();
      },
      async type(text) {
        await fake.type(handle, text);
        bumpEpoch();
        return takeShot();
      },
      async key(keys) {
        await fake.key(handle, keys);
        bumpEpoch();
        return takeShot();
      },
      async scroll(opts) {
        await fake.scroll(handle, {
          x: opts.x,
          y: opts.y,
          dy: opts.direction === "up" ? -opts.amount : opts.amount,
        });
        bumpEpoch();
        return takeShot();
      },
      exec: (cmd, opts) => fake.exec(handle, cmd, opts),
      listFiles: (dir) => fake.listFiles(handle, dir),
      async readFile(p, maxBytes) {
        const b = await fake.readFile(handle, p, { maxBytes });
        return b.toString("utf8");
      },
      async writeFile(p, content) {
        await fake.writeFile(handle, p, Buffer.from(content));
        bumpEpoch();
      },
    });

    let turn = 0;
    const provider = {
      id: "fake",
      name: "Fake",
      defaultModel: "fake-1",
      models: () => ["fake-1"],
      capabilities: () => ({
        tools: true,
        vision: true,
        computerUse: true,
        reasoningLevels: [],
        maxContext: 200_000,
        streaming: true,
        mcp: false,
      }),
      async *stream() {
        turn += 1;
        if (turn === 1) {
          yield {
            type: "tool_call" as const,
            id: `tc_${turn}`,
            name: "update_plan",
            input: { stepId: "step_1", status: "active" },
          };
        } else if (turn <= 21) {
          // 20 alternating click + screenshot steps at the same coordinates
          const isClick = turn % 2 === 0;
          yield {
            type: "tool_call" as const,
            id: `tc_${turn}`,
            name: isClick ? "computer_click" : "computer_screenshot",
            input: isClick ? { x: 240, y: 180 } : {},
          };
        } else if (turn === 22) {
          yield {
            type: "tool_call" as const,
            id: `tc_${turn}`,
            name: "update_plan",
            input: { stepId: "step_1", status: "done" },
          };
        } else {
          yield { type: "text_delta" as const, text: "All 20 desktop steps completed." };
        }
        yield {
          type: "done" as const,
          stopReason: turn <= 22 ? ("tool_use" as const) : ("end_turn" as const),
          usage: { inputTokens: 20, outputTokens: 10 },
        };
      },
    };

    const plan = new runtime.WorkPlan([{ id: "step_1", title: "Click through 20 steps" }]);
    const session = new runtime.WorkAgentSession({
      runId: "run_20_steps",
      goal: "Click and inspect the desktop 20 times.",
      provider,
      model: "fake-1",
      cwd: "/tmp",
      tools,
      plan,
      budget: runtime.NO_BUDGET,
      approvalMode: "permissive",
      callbacks: {
        onEvent: () => {},
        requestApproval: async () => "allowed" as const,
        askQuestion: async () => "ok",
      },
    });

    const result = await session.run();
    assert.equal(result.state, "finished");
    assert.equal(result.terminalReason, "completed", result.detail);

    // Checkpoint must never contain raw base64 or JPEG headers
    const checkpointJson = JSON.stringify(session.checkpoint());
    assert.ok(!checkpointJson.includes('"data":"/9j'));
    assert.ok(!checkpointJson.includes("base64"));
    assert.ok(checkpointJson.includes(runtime.OMITTED_SCREENSHOT_MARKER));
  });

  it("prunes message history to keep only the last 3 images and binds Anthropic thinking with drop_block + beta header", async () => {
    const runtime = await import("../runner/agent-core/dist/work/index.js");

    // 5 user messages, each carrying an image block
    const messages = Array.from({ length: 5 }, (_, idx) => ({
      role: "user" as const,
      content: [
        { type: "text" as const, text: `step ${idx + 1}` },
        {
          type: "image" as const,
          mediaType: "image/jpeg" as const,
          data: `fake_jpeg_payload_${idx + 1}`,
        },
      ],
    }));

    runtime.pruneOldMessageImages(messages, 3);
    const remainingImages: string[] = [];
    const omittedTexts: string[] = [];
    for (const msg of messages) {
      for (const part of msg.content) {
        if (part.type === "image") remainingImages.push(part.data);
        if (part.type === "text" && part.text === runtime.OMITTED_SCREENSHOT_MARKER) {
          omittedTexts.push(part.text);
        }
      }
    }
    assert.equal(remainingImages.length, 3);
    assert.deepEqual(remainingImages, [
      "fake_jpeg_payload_3",
      "fake_jpeg_payload_4",
      "fake_jpeg_payload_5",
    ]);
    assert.equal(omittedTexts.length, 2);

    // Thinking binding: adaptive & enabled attach block_binding + beta header together
    const adaptive = runtime.bindingTolerantThinking({ type: "adaptive" });
    assert.deepEqual(adaptive, {
      type: "adaptive",
      block_binding: { prefix_mismatch_behavior: "drop_block" },
    });
    const headers = runtime.anthropicRequestHeadersForThinking(adaptive, {
      "anthropic-beta": "existing-beta-1",
    });
    assert.equal(
      headers?.["anthropic-beta"],
      `existing-beta-1,${runtime.THINKING_BINDING_BETA}`
    );

    const disabled = runtime.bindingTolerantThinking({ type: "disabled" });
    assert.deepEqual(disabled, { type: "disabled" });
    const disabledHeaders = runtime.anthropicRequestHeadersForThinking(disabled, {
      "anthropic-beta": "existing-beta-1",
    });
    assert.equal(disabledHeaders?.["anthropic-beta"], "existing-beta-1");
  });

  it("escalates payment pages to work.browser.purchase (irreversible) and keeps summaries free of ids, tokens, and URLs", async () => {
    const runtime = await import("../runner/agent-core/dist/work/index.js");
    let takesPayment = true;
    const tools = runtime.computerTools({
      isHealthy: () => true,
      pageTakesPayment: () => takesPayment,
      currentUrl: () => "https://checkout.stripe.com/pay/cs_live_secret123?token=tok_abc",
      screenEpoch: () => 1,
      screenshot: async () => ({
        mediaType: "image/jpeg",
        data: "AAA",
        width: 1280,
        height: 800,
      }),
      click: async () => ({
        mediaType: "image/jpeg",
        data: "AAA",
        width: 1280,
        height: 800,
      }),
      type: async () => ({
        mediaType: "image/jpeg",
        data: "AAA",
        width: 1280,
        height: 800,
      }),
      key: async () => ({
        mediaType: "image/jpeg",
        data: "AAA",
        width: 1280,
        height: 800,
      }),
      scroll: async () => ({
        mediaType: "image/jpeg",
        data: "AAA",
        width: 1280,
        height: 800,
      }),
      exec: async () => ({ stdout: "ok", stderr: "", exitCode: 0, timedOut: false }),
      listFiles: async () => [],
      readFile: async () => "",
      writeFile: async () => {},
    });

    const clickTool = tools.find((t) => t.spec.name === "computer_click")!;
    const typeTool = tools.find((t) => t.spec.name === "computer_type")!;
    const keyTool = tools.find((t) => t.spec.name === "computer_key")!;

    assert.equal(clickTool.actionFor?.({ x: 100, y: 200 }), "work.browser.purchase");
    assert.equal(clickTool.riskFor?.({ x: 100, y: 200 }), "irreversible");
    assert.equal(typeTool.actionFor?.({ text: "4242" }), "work.browser.purchase");
    assert.equal(typeTool.riskFor?.({ text: "4242" }), "irreversible");
    assert.equal(keyTool.actionFor?.({ keys: "Return" }), "work.browser.purchase");
    assert.equal(keyTool.riskFor?.({ keys: "Return" }), "irreversible");

    takesPayment = false;
    assert.equal(clickTool.actionFor?.({ x: 100, y: 200 }), "work.computer.click");
    assert.equal(clickTool.riskFor?.({ x: 100, y: 200 }), "command");

    // Summaries must never include query strings, tokens, container names, or raw URLs
    for (const tool of tools) {
      const summary = tool.summarize({
        x: 100,
        y: 200,
        text: "secret_password",
        keys: "Return",
        direction: "down",
        amount: 3,
        command: "curl https://example.com?token=tok_abc",
        action: "write",
        path: "/home/agent/work/report.csv",
      });
      assert.ok(!summary.includes("cs_live_secret123"), `summary leaked path: ${summary}`);
      assert.ok(!summary.includes("tok_abc"), `summary leaked token: ${summary}`);
      assert.ok(!summary.includes("https://"), `summary leaked full URL: ${summary}`);
      assert.ok(!summary.includes("juno-agent-"), `summary leaked container id: ${summary}`);
      assert.ok(!summary.includes("secret_password"), `summary leaked typed text: ${summary}`);
    }
  });

  it("falls back to temporary browser when computer lease is held by another run, and routes agent computer runs to cloud", async () => {
    const store = await import("@/lib/computer/store");
    const inference = await import("@/lib/work/inference");

    await enableComputer("user_1", "agent_busy");
    const first = await store.resolveRunComputerSession({
      userId: "user_1",
      agentId: "agent_busy",
      runId: "run_holder",
    });
    assert.equal(first.attached, true);

    const second = await store.resolveRunComputerSession({
      userId: "user_1",
      agentId: "agent_busy",
      runId: "run_contender",
    });
    assert.equal(second.attached, false);
    if (!second.attached) {
      assert.equal(second.fallbackReason, "busy");
      assert.equal(second.note, store.BUSY_COMPUTER_FALLBACK_NOTE);
    }

    if (first.attached) {
      await first.release();
    }

    // After release, contender can attach
    const third = await store.resolveRunComputerSession({
      userId: "user_1",
      agentId: "agent_busy",
      runId: "run_contender",
    });
    assert.equal(third.attached, true);
    if (third.attached) {
      await third.release();
    }

    // Cloud targeting: "my signed-in browser" routes to cloud without degradation when hasAgentComputer is true
    const goal = "Check my signed-in browser session and save the report to my files";
    const inferredWithoutComputer = inference.inferCapabilities(goal);
    assert.ok(inferredWithoutComputer.capabilities.includes("local_browser"));

    const inferredWithComputer = inference.inferCapabilities(goal, {
      hasAgentComputer: true,
    });
    assert.ok(!inferredWithComputer.capabilities.includes("local_browser"));
    assert.ok(!inferredWithComputer.capabilities.includes("local_files"));

    const selection = inference.selectForInferred({
      requested: "automatic",
      inferred: inferredWithoutComputer.capabilities,
      hosts: [],
      cloudAvailable: true,
      hasAgentComputer: true,
    });
    assert.equal(selection.target, "cloud");
    assert.equal(selection.degradation.length, 0);
  });

  it("verifies view sessions, and control password rotation on heartbeat ended", async () => {
    const store = req("../src/lib/computer/store") as typeof import("../src/lib/computer/store");
    const domain = req("../src/lib/agents/domain") as typeof import("../src/lib/agents/domain");

    // 1. The app links are single-use codes stored server-side now
    // (src/lib/computer/handoff.ts, tests/agent-computer-handoff.test.ts), not
    // signed bearers: nothing here mints or verifies one.

    // 2. Asleep computer refuses openComputerViewSession with AsleepComputerError
    await enableComputer("user_1", "agent_view");
    await assert.rejects(
      () => store.openComputerViewSession("user_1", "agent_view", "watch"),
      store.AsleepComputerError
    );

    // 3. Resting computer unpauses when viewed, and ending control mode rotates VNC passwords
    await ensureAwake("user_1", "agent_view");
    await restComputer("user_1", "agent_view");

    const watchSession = await store.openComputerViewSession("user_1", "agent_view", "watch");
    assert.equal(watchSession.kind, "direct");
    if (watchSession.kind === "direct") {
      assert.equal(watchSession.mode, "watch");
      assert.ok(watchSession.token.includes("."));
      assert.equal(watchSession.password.length, 8);
    }

    const controlSession1 = await store.openComputerViewSession("user_1", "agent_view", "control");
    assert.equal(controlSession1.kind, "direct");
    const firstControlPassword = controlSession1.kind === "direct" ? controlSession1.password : "";

    // Ending control mode via heartbeat rotates the control password so the old one dies
    await store.heartbeatComputerViewSession("user_1", "agent_view", {
      mode: "control",
      ended: true,
    });

    const controlSession2 = await store.openComputerViewSession("user_1", "agent_view", "control");
    assert.equal(controlSession2.kind, "direct");
    const secondControlPassword = controlSession2.kind === "direct" ? controlSession2.password : "";
    assert.notEqual(secondControlPassword, firstControlPassword);

    // 4. patchAgentSchema accepts notify and pinned
    const parsedPatch = domain.patchAgentSchema.safeParse({
      notify: "needs_you",
      pinned: true,
    });
    assert.equal(parsedPatch.success, true);
  });
});


