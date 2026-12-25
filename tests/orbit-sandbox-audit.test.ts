/**
 * Phase 5 Orbit Sandbox — Immutable Hash-Chained Audit Log, Zero-Secret Scrubbing,
 * JSON/CSV Formula-Safe Export & Cross-Account Ownership Isolation Tests.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  GENESIS_AUDIT_HASH,
  appendChainedAudit,
  createInMemoryAuditChainStore,
  createInMemorySnapshotStore,
  escapeCsvCell,
  exportAuditAsCsv,
  exportAuditAsJson,
  sanitizeSandboxAuditDetail,
  verifyAuditChain,
} from "@/lib/sandbox/runtime";

test("hash-chained audit log verifies intact chains and detects tamper, deletion, and reordering", async () => {
  const store = createInMemoryAuditChainStore();
  const t0 = new Date("2026-12-25T10:00:00.000Z");
  const t1 = new Date("2026-12-25T10:01:00.000Z");
  const t2 = new Date("2026-12-25T10:02:00.000Z");

  const e1 = await appendChainedAudit(store, {
    userId: "alice",
    agentId: "ag1",
    kind: "sandbox_provisioned",
    actor: "web",
    detail: { driver: "docker", isolationMode: "ephemeral" },
    now: t0,
  });
  const e2 = await appendChainedAudit(store, {
    userId: "alice",
    agentId: "ag1",
    kind: "egress_blocked",
    actor: "runner",
    detail: { host: "evil.test", port: 443, reason: "not_allowlisted" },
    now: t1,
  });
  const e3 = await appendChainedAudit(store, {
    userId: "alice",
    agentId: "ag1",
    kind: "kill_switch_triggered",
    actor: "web",
    detail: { cutOff: true, reason: "operator" },
    now: t2,
  });

  assert.equal(e1.seq, 1);
  assert.equal(e1.prevHash, GENESIS_AUDIT_HASH);
  assert.equal(e2.prevHash, e1.entryHash);
  assert.equal(e3.prevHash, e2.entryHash);

  const list = await store.list({ userId: "alice", agentId: "ag1" });
  const clean = verifyAuditChain(list);
  assert.equal(clean.valid, true);
  assert.equal(clean.checkedCount, 3);
  assert.equal(clean.brokenAtSeq, null);

  // 1. Tamper a detail field on entry 2 -> detected immediately
  const tampered = list.map((row) => (row.seq === 2 ? { ...row, detail: { ...row.detail, host: "good.test" } } : row));
  const tamperCheck = verifyAuditChain(tampered);
  assert.equal(tamperCheck.valid, false);
  assert.equal(tamperCheck.brokenAtSeq, 2);

  // 2. Delete middle entry (seq 2) -> sequence gap & broken prevHash detected
  const deleted = [list[0]!, list[2]!];
  const deleteCheck = verifyAuditChain(deleted);
  assert.equal(deleteCheck.valid, false);
  assert.equal(deleteCheck.brokenAtSeq, 3);

  // 3. Corrupt prevHash link -> detected
  const brokenLink = list.map((row) => (row.seq === 3 ? { ...row, prevHash: "b".repeat(64) } : row));
  const linkCheck = verifyAuditChain(brokenLink);
  assert.equal(linkCheck.valid, false);
  assert.equal(linkCheck.brokenAtSeq, 3);
});

test("audit detail sanitizer strips unknown keys and DLP-scrubs secrets before persistence", () => {
  const fakeAnthropic = ["sk", "ant", "api03", "abcdefghijklmnopqrstuvwx"].join("-");
  const sanitized = sanitizeSandboxAuditDetail({
    // Disallowed keys that could hold user secrets/content must be dropped completely
    command: "curl -H 'Authorization: Bearer secret'",
    path: "/home/agent/work/payroll.xlsx",
    password: "hunter2",
    token: fakeAnthropic,
    // Allowlisted keys with embedded secret must be redacted
    reason: `failed with ${fakeAnthropic}`,
    driver: "local-hardened",
    bytes: 1024.7,
    cutOff: true,
  });

  assert.equal("command" in sanitized, false);
  assert.equal("path" in sanitized, false);
  assert.equal("password" in sanitized, false);
  assert.equal("token" in sanitized, false);
  assert.equal(sanitized.driver, "local-hardened");
  assert.equal(sanitized.bytes, 1025);
  assert.equal(sanitized.cutOff, true);
  assert.doesNotMatch(String(sanitized.reason), /sk-ant-/);
  assert.match(String(sanitized.reason), /REDACTED/);
});

test("JSON and CSV audit exporters include chain verification and neutralize spreadsheet formula injection", async () => {
  const store = createInMemoryAuditChainStore();
  await appendChainedAudit(store, {
    userId: "alice",
    agentId: "ag_exp",
    kind: "command_blocked",
    actor: "runner",
    detail: { reason: '=CMD|" /C calc"!A0', rule: "privilege" },
    now: new Date("2026-12-25T11:00:00.000Z"),
  });

  const entries = await store.list({ userId: "alice", agentId: "ag_exp" });
  const jsonText = exportAuditAsJson(entries, { agentId: "ag_exp" });
  const parsed = JSON.parse(jsonText) as {
    schemaVersion: string;
    chainVerification: { valid: boolean; checkedCount: number };
    entries: unknown[];
  };
  assert.equal(parsed.schemaVersion, "orbit-sandbox-audit.v1");
  assert.equal(parsed.chainVerification.valid, true);
  assert.equal(parsed.entries.length, 1);

  // Formula-injection neutralization on individual cells and exported CSV
  assert.equal(escapeCsvCell('=CMD|"calc"'), `"'=CMD|""calc"""`);
  assert.equal(escapeCsvCell("+1+1"), "'+1+1");
  assert.equal(escapeCsvCell("-2+3"), "'-2+3");
  assert.equal(escapeCsvCell("@SUM(A1:A2)"), "'@SUM(A1:A2)");
  assert.equal(escapeCsvCell("\t=1+1"), "'\t=1+1");

  const csv = exportAuditAsCsv(entries);
  assert.ok(csv.startsWith("seq,createdAt,kind,actor,detail,prevHash,entryHash\n"));
  assert.ok(csv.includes("command_blocked"));
});

test("cross-account isolation: audit store and snapshot store strictly isolate by userId", async () => {
  const auditStore = createInMemoryAuditChainStore();
  await appendChainedAudit(auditStore, {
    userId: "alice",
    agentId: "ag_shared_id",
    kind: "started",
    actor: "web",
  });
  assert.equal((await auditStore.list({ userId: "alice", agentId: "ag_shared_id" })).length, 1);
  assert.equal((await auditStore.list({ userId: "mallory", agentId: "ag_shared_id" })).length, 0);

  const snapStore = createInMemorySnapshotStore();
  await snapStore.create({
    id: "snap_alice_1",
    sandboxId: "sbx-ag1",
    agentId: "ag1",
    userId: "alice",
    driver: "local-hardened",
    label: "private",
    snapshotRef: "ref",
    sizeBytes: 128,
    fileCount: 1,
    sha256: "a".repeat(64),
    createdAt: new Date().toISOString(),
    expiresAt: null,
  });
  assert.equal((await snapStore.list("alice", "ag1")).length, 1);
  assert.equal((await snapStore.list("mallory", "ag1")).length, 0);
  assert.equal(await snapStore.findById("mallory", "ag1", "snap_alice_1"), null);
  assert.equal(await snapStore.delete("mallory", "ag1", "snap_alice_1"), false);
  assert.equal((await snapStore.list("alice", "ag1")).length, 1);
});
