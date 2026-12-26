import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import Module, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import sharp from "sharp";

const mod = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const origLoad = mod._load;
mod._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === "server-only") return {};
  return origLoad.call(this, request, parent, isMain);
};

const req = createRequire(import.meta.url);
const {
  AGENT_FROZEN_EXIT,
  BuiltinComputerProvider,
  escapeXml,
} = req("../src/lib/computer/builtin") as typeof import("@/lib/computer/builtin");
const { resolveComputerProvider } = req(
  "../src/lib/computer/provider"
) as typeof import("@/lib/computer/provider");
const { COMPUTER_PATH_REFUSED } = req(
  "../src/lib/computer/errors"
) as typeof import("@/lib/computer/errors");

describe("BuiltinComputerProvider", () => {
  let tmpRoot: string;
  let provider: InstanceType<typeof BuiltinComputerProvider>;

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "alevr-builtin-test-"));
    provider = new BuiltinComputerProvider({ rootDir: tmpRoot });
  });

  afterEach(async () => {
    await fs.rm(tmpRoot, { recursive: true, force: true });
  });

  it("lifecycle: create -> start -> pause -> unpause -> stop -> destroy removes workspace", async () => {
    assert.equal((await provider.available()).ok, true);
    assert.equal((await provider.preflight()).ok, true);

    const handle = await provider.create({
      agentId: "agent_life",
      userId: "user_1",
      cdpToken: "secret_token",
    });
    assert.equal(await provider.state(handle), "exited");
    assert.equal(await provider.isVncRunning(handle), false);
    assert.equal(await provider.isOutdated(handle), false);
    assert.equal(await provider.browserSandbox(handle), "unknown");

    await provider.start(handle);
    assert.equal(await provider.state(handle), "running");

    await provider.writeFile(handle, "/home/agent/work/note.txt", "hello world");
    await provider.pause(handle);
    assert.equal(await provider.state(handle), "paused");

    await provider.unpause(handle);
    assert.equal(await provider.state(handle), "running");

    const buf = await provider.readFile(handle, "/home/agent/work/note.txt");
    assert.equal(buf.toString("utf8"), "hello world");

    await provider.stop(handle);
    assert.equal(await provider.state(handle), "exited");

    await provider.destroy(handle, { removeVolume: true });
    assert.equal(await provider.state(handle), "missing");
  });

  it("isolates per-agent workspaces and rejects traversal and symlink escapes", async () => {
    const h1 = await provider.create({ agentId: "a1", userId: "u1", cdpToken: "t1" });
    const h2 = await provider.create({ agentId: "a2", userId: "u2", cdpToken: "t2" });
    await provider.start(h1);
    await provider.start(h2);

    await provider.writeFile(h1, "/home/agent/work/secret.txt", "only-a1");
    const filesA2 = await provider.listFiles(h2, "/home/agent/work");
    assert.equal(filesA2.some((f) => f.name === "secret.txt"), false);

    for (const badPath of [
      "/etc/passwd",
      "/home/agent/../other/secret.txt",
      "../../outside.txt",
      "/home/agent/work//double.txt",
      "/home/agent/work/null\0.txt",
      "/home/agent/work/line\nbreak.txt",
    ]) {
      await assert.rejects(
        () => provider.readFile(h1, badPath),
        (err: unknown) => err instanceof Error && err.message === COMPUTER_PATH_REFUSED,
        `readFile must refuse ${JSON.stringify(badPath)}`
      );
      await assert.rejects(
        () => provider.writeFile(h1, badPath, "nope"),
        (err: unknown) => err instanceof Error && err.message === COMPUTER_PATH_REFUSED,
        `writeFile must refuse ${JSON.stringify(badPath)}`
      );
    }

    const list = await provider.listFiles(h1, "/home/agent/work");
    const secret = list.find((e) => e.name === "secret.txt");
    assert.ok(secret);
    assert.equal(secret.type, "file");
    assert.equal(secret.size, 7);

    const info = await provider.fileInfo(h1, "/home/agent/work/secret.txt");
    assert.deepEqual(info, {
      type: "file",
      size: 7,
      path: "/home/agent/work/secret.txt",
    });

    assert.equal(await provider.fileInfo(h1, "/home/agent/work/missing.txt"), null);
    assert.ok((await provider.diskUsageMb(h1)) >= 0);
  });

  it("exec runs in workspace with stripped secret-free env and streams chunks", async () => {
    const sentinel = "SUPER_SECRET_HOST_VALUE_98765";
    const prevSecret = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = sentinel;
    try {
      const handle = await provider.create({ agentId: "exec_1", userId: "u1", cdpToken: "t1" });
      await provider.start(handle);

      const streamed: string[] = [];
      const cmd =
        process.platform === "win32"
          ? "echo hello-sandbox & echo %AUTH_SECRET%"
          : "echo hello-sandbox; printf '%s' \"$AUTH_SECRET\"";
      const res = await provider.exec(handle, cmd, {
        onOutput(chunk) {
          streamed.push(chunk.text);
          throw new Error("watcher error must be swallowed");
        },
      });
      assert.equal(res.exitCode, 0);
      assert.equal(res.timedOut, false);
      assert.match(res.stdout, /hello-sandbox/);
      assert.equal(res.stdout.includes(sentinel), false, "host AUTH_SECRET must never leak");
      assert.equal(res.stderr.includes(sentinel), false, "host AUTH_SECRET must never leak in stderr");
      assert.ok(streamed.join("").includes("hello-sandbox"), "onOutput must receive live output");

      // Virtual shell blocks host filesystem escapes and secret env inspection.
      const envRes = await provider.exec(handle, "env");
      assert.equal(envRes.exitCode, 0);
      assert.equal(envRes.stdout.includes(sentinel), false, "env must never expose host secrets");
      assert.match(envRes.stdout, /HOME=\/home\/agent/);

      const escapeRead = await provider.exec(handle, "cat /etc/passwd");
      assert.equal(escapeRead.exitCode, 1);
      assert.match(escapeRead.stderr, new RegExp(COMPUTER_PATH_REFUSED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

      const escapeWrite = await provider.exec(handle, "echo pwned > ../../outside.txt");
      assert.equal(escapeWrite.exitCode, 1);
      assert.match(escapeWrite.stderr, new RegExp(COMPUTER_PATH_REFUSED.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

      const pipeRes = await provider.exec(handle, "echo one > notes.txt && echo two >> notes.txt && cat notes.txt | grep two");
      assert.equal(pipeRes.exitCode, 0);
      assert.equal(pipeRes.stdout.trim(), "two");
    } finally {
      if (prevSecret === undefined) delete process.env.AUTH_SECRET;
      else process.env.AUTH_SECRET = prevSecret;
    }
  });

  it("freeze/thaw blocks agent exec and agent writes while allowing person uploads", async () => {
    const handle = await provider.create({ agentId: "freeze_1", userId: "u1", cdpToken: "t1" });
    await provider.start(handle);

    await provider.freezeAgent(handle);
    assert.equal(provider.isFrozen(handle), true);

    const execRes = await provider.exec(handle, "echo should-not-run");
    assert.equal(execRes.exitCode, AGENT_FROZEN_EXIT);

    await assert.rejects(
      () => provider.writeFile(handle, "/home/agent/work/agent.txt", "blocked", { by: "agent" }),
      /did not respond/
    );

    // Person upload still succeeds while frozen.
    await provider.writeFile(handle, "/home/agent/work/inbox/from-person.txt", "allowed", {
      by: "person",
    });
    assert.equal(
      (await provider.readFile(handle, "/home/agent/work/inbox/from-person.txt")).toString("utf8"),
      "allowed"
    );

    await provider.thawAgent(handle);
    assert.equal(provider.isFrozen(handle), false);

    await provider.writeFile(handle, "/home/agent/work/agent.txt", "ok-now", { by: "agent" });
    const after = await provider.exec(handle, "echo resumed");
    assert.equal(after.exitCode, 0);
    assert.match(after.stdout, /resumed/);
  });

  it("renders XML-safe 1280x800 JPEG screenshots even with hostile XML characters in filenames and terminal output", async () => {
    assert.equal(escapeXml(`<tag attr="1" alt='2'>&ok\x00`), "&lt;tag attr=&quot;1&quot; alt=&apos;2&apos;&gt;&amp;ok");

    const handle = await provider.create({ agentId: "shot_1", userId: "u1", cdpToken: "t1" });
    await provider.start(handle);
    await provider.writeFile(handle, "/home/agent/work/a&b'c.txt", "data");
    await provider.click(handle, { x: 420, y: 260, button: "left" });
    await provider.exec(handle, process.platform === "win32" ? "echo hello^&world" : "echo '<script>alert(1)</script>&\"'");

    const shot = await provider.screenshot(handle);
    assert.equal(shot.width, 1280);
    assert.equal(shot.height, 800);
    assert.ok(shot.jpeg.byteLength > 1000);
    assert.equal(shot.jpeg[0], 0xff);
    assert.equal(shot.jpeg[1], 0xd8);
    assert.match(shot.sha256, /^[0-9a-f]{64}$/);

    const meta = await sharp(shot.jpeg).metadata();
    assert.equal(meta.format, "jpeg");
    assert.equal(meta.width, 1280);
    assert.equal(meta.height, 800);
  });

  it("provider resolution supports explicit builtin, auto-fallback when unset, and off/none/disabled kill switches", () => {
    assert.equal(resolveComputerProvider({ mode: "builtin", platform: "linux", checkExists: () => true })?.name, "builtin");
    assert.equal(resolveComputerProvider({ mode: "", platform: "win32", checkExists: () => false })?.name, "builtin");
    assert.equal(resolveComputerProvider({ mode: "", platform: "linux", checkExists: () => false })?.name, "builtin");
    assert.equal(
      resolveComputerProvider({
        mode: "",
        platform: "linux",
        checkExists: (p) => p === "/run/juno-computers/broker.sock",
      })?.name,
      "docker"
    );
    for (const off of ["off", "none", "disabled"]) {
      assert.equal(resolveComputerProvider({ mode: off, platform: "linux", checkExists: () => true }), null);
    }
  });
});
