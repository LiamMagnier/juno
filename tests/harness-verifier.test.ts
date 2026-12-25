import test from "node:test";
import assert from "node:assert/strict";
import { createVerifierCritic, type SandboxExecutionPort } from "@/lib/harness";

test("VerifierCritic fails closed on failing required checks, scrubs secrets from excerpts, and synthesizes repairPrompt", async () => {
  let passTests = false;
  const commandsRun: string[] = [];
  const sandbox: SandboxExecutionPort = {
    async exec(req) {
      commandsRun.push(req.command ?? "");
      if (req.command === "npm run lint") {
        return { status: "succeeded", exitCode: 0, stdout: "0 warnings", stderr: "", durationMs: 30 };
      }
      return {
        status: passTests ? "succeeded" : "failed",
        exitCode: passTests ? 0 : 1,
        stdout: passTests ? "passed: 12 failed: 0" : "passed: 10 failed: 2",
        stderr: passTests ? "" : `Error connecting with ${["sk", "ant", "api03", "SECRET12345678901234567890"].join("-")}`,
        durationMs: 85,
      };
    },
  };

  const verifier = createVerifierCritic({ sandbox });
  const first = await verifier.verify({
    runId: "r-ver",
    sandboxId: "sbx-1",
    revision: 1,
    round: 1,
    changedFiles: ["src/a.ts"],
    checks: [
      { id: "lint", kind: "lint", command: "npm run lint", timeoutMs: 5_000, required: true },
      { id: "test", kind: "test", command: "npm test", timeoutMs: 5_000, required: true },
    ],
    constraints: [],
    signal: new AbortController().signal,
  });

  assert.equal(first.verdict, "failed");
  assert.ok(first.repairPrompt?.includes("npm test"));
  assert.equal(first.results[1].redactedExcerpt.includes("sk-ant-"), false, "secret scrubbed from verification excerpt");
  assert.ok(first.results[1].redactedExcerpt.includes("[REDACTED_ANTHROPIC_KEY]"));

  passTests = true;
  const second = await verifier.verify({
    runId: "r-ver",
    sandboxId: "sbx-1",
    revision: 2,
    round: 2,
    changedFiles: ["src/a.ts"],
    checks: [
      { id: "lint", kind: "lint", command: "npm run lint", timeoutMs: 5_000, required: true },
      { id: "test", kind: "test", command: "npm test", timeoutMs: 5_000, required: true },
    ],
    constraints: [],
    signal: new AbortController().signal,
  });

  assert.equal(second.verdict, "passed");
  assert.equal(second.results.every((r) => r.passed), true);
  assert.equal(commandsRun.length, 4);
});

test("VerifierCritic blocks completion when diff critic reports a p0/p1 finding", async () => {
  const sandbox: SandboxExecutionPort = {
    async exec() {
      return { status: "succeeded", exitCode: 0, stdout: "ok", stderr: "", durationMs: 10 };
    },
  };
  const verifier = createVerifierCritic({
    sandbox,
    critic: {
      async review() {
        return {
          overall: "incorrect",
          summary: "Missing ownership filter on query",
          findings: [{ priority: "p0", title: "Unscoped Prisma read", path: "src/app/api/x/route.ts", line: 42 }],
        };
      },
    },
  });

  const out = await verifier.verify({
    runId: "r-critic",
    sandboxId: "sbx-2",
    revision: 1,
    round: 1,
    changedFiles: ["src/app/api/x/route.ts"],
    diff: "+ prisma.conversation.findMany({})",
    checks: [{ id: "tc", kind: "typecheck", command: "npm run typecheck", timeoutMs: 5_000, required: true }],
    constraints: [],
    signal: new AbortController().signal,
  });

  assert.equal(out.verdict, "failed");
  assert.equal(out.findings.length, 1);
  assert.ok(out.repairPrompt?.includes("Unscoped Prisma read"));
});
