/**
 * Phase 5 Orbit Sandbox — Network Egress Allowlist, SSRF/Metadata Defense, Byte Budget & Instant Cutout Tests.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  LocalHardenedSandboxDriver,
  evaluateSandboxEgress,
  isPrivateOrMetadataAddress,
  normalizeEgressPolicy,
} from "@/lib/sandbox/runtime";

test("egress policy enforces default-deny domain allowlist, subdomain rules, ports, protocols, and credential rejection", () => {
  const policy = normalizeEgressPolicy({
    mode: "allowlist",
    allowedDomains: ["registry.npmjs.org", ".pythonhosted.org"],
    allowedPorts: [443],
    cutOff: false,
  });

  // Allowed exact & subdomain & trailing-dot normalized
  assert.equal(evaluateSandboxEgress("https://registry.npmjs.org/zod", policy).allowed, true);
  assert.equal(evaluateSandboxEgress("https://registry.npmjs.org./zod", policy).allowed, true);
  assert.equal(evaluateSandboxEgress("https://files.pythonhosted.org/pkg.whl", policy).allowed, true);
  assert.equal(evaluateSandboxEgress("https://pythonhosted.org/index", policy).allowed, true);

  // Suffix spoofing & unlisted domains refused
  assert.equal(evaluateSandboxEgress("https://evil-registry.npmjs.org/x", policy).allowed, false);
  assert.equal(evaluateSandboxEgress("https://notpythonhosted.org/x", policy).allowed, false);
  assert.equal(evaluateSandboxEgress("https://exfil.attacker.example/dump", policy).code, "not_allowlisted");

  // Port & protocol & URL-credential refusals
  assert.equal(evaluateSandboxEgress("http://registry.npmjs.org/zod", policy).code, "port_refused");
  assert.equal(evaluateSandboxEgress("https://registry.npmjs.org:8443/zod", policy).code, "port_refused");
  assert.equal(evaluateSandboxEgress("file:///etc/passwd", policy).code, "bad_protocol");
  assert.equal(evaluateSandboxEgress("gopher://registry.npmjs.org:443/1", policy).code, "bad_protocol");
  assert.equal(evaluateSandboxEgress("https://user:secret@registry.npmjs.org/zod", policy).code, "credentials_in_url");
});

test("blocks SSRF to RFC1918, loopback, cloud metadata, Azure WireServer, IPv4-mapped IPv6, and DNS rebinding", () => {
  const policy = normalizeEgressPolicy({
    mode: "public_filtered",
    allowedPorts: [80, 443],
    cutOff: false,
  });

  const blockedHosts = [
    "http://127.0.0.1/",
    "http://localhost/",
    "http://sub.localhost/",
    "http://10.0.0.5/",
    "http://172.16.0.1/",
    "http://192.168.1.1/",
    "http://100.64.0.1/",
    "http://169.254.169.254/latest/meta-data/",
    "http://168.63.129.16/metadata/instance",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[fe80::1]/",
    "http://[fc00::1]/",
    "http://2130706433/",
  ];

  for (const url of blockedHosts) {
    const verdict = evaluateSandboxEgress(url, policy);
    assert.equal(verdict.allowed, false, `expected SSRF refusal for ${url}`);
    assert.equal(verdict.code, "private_ip", `expected private_ip for ${url}, got ${verdict.code}`);
  }

  // DNS rebinding: public hostname resolving to internal IP is blocked
  const rebind = evaluateSandboxEgress("https://rebind.attacker.example/", policy, {
    resolvedIp: "169.254.169.254",
  });
  assert.equal(rebind.allowed, false);
  assert.equal(rebind.code, "private_ip");
  assert.equal(isPrivateOrMetadataAddress("192.0.2.53"), true);
});

test("enforces hourly egress byte budget, instant cutout toggle, and per-call narrowing inside sandbox runtime", async () => {
  const driver = new LocalHardenedSandboxDriver({ nodeEnv: () => "test" });
  const handle = await driver.provision({
    agentId: "ag_net",
    userId: "u1",
    quotas: { egressBytesPerHour: 1024 },
    egress: {
      mode: "allowlist",
      allowedDomains: ["registry.npmjs.org"],
      allowedPorts: [443],
      cutOff: false,
    },
  });
  await driver.start(handle);

  // Allowed request within budget
  driver.setExecSimulator(() => ({
    stdout: "fetched package",
    egressRequests: [{ url: "https://registry.npmjs.org/zod", resolvedIp: "104.16.25.34", bytes: 600 }],
  }));
  const okRes = await driver.exec(handle, { command: "npm view zod" });
  assert.equal(okRes.status, "succeeded");

  // Per-call narrowing (`networkPolicy: "none"`) blocks even allowlisted hosts
  const narrowed = await driver.exec(handle, { command: "npm view zod", networkPolicy: "none" });
  assert.equal(narrowed.status, "blocked");
  assert.equal(narrowed.blockedRule, "network_disabled");

  // Second 600B request pushes total to 1200B > 1024B hourly cap -> quota_exceeded
  const overRes = await driver.exec(handle, { command: "npm view react" });
  assert.equal(overRes.status, "quota_exceeded");
  assert.equal(overRes.quotaBreached, "egress");

  // Reset budget & engage instant egress cutout -> immediately blocks & sets badge to egress_locked
  driver.setResourceUsageForTest(handle.sandboxId, { egressBytesUsed: 0 });
  await driver.setEgressPolicy(handle, { cutOff: true });
  const cutTel = await driver.telemetry(handle);
  assert.equal(cutTel.egressCutOff, true);
  assert.equal(cutTel.badgeState, "egress_locked");

  const cutRes = await driver.exec(handle, { command: "npm view zod" });
  assert.equal(cutRes.status, "blocked");
  assert.equal(cutRes.blockedRule, "cut_off");
  assert.ok((await driver.telemetry(handle)).egressBlockedCount >= 2);
});
