import test from "node:test";
import assert from "node:assert/strict";
import { redactRecord, scanAndRedact } from "@/lib/security/dlp";
import { createHarnessTracer, HarnessProtocolProjector } from "@/lib/harness";

const CANARIES = {
  anthropic: ["sk", "ant", "api03", "CANARYabcdef1234567890abcdef12"].join("-"),
  openai: ["sk", "proj", "CANARY1234567890abcdef1234567890"].join("-"),
  gemini: ["AIza", "SyCANARY1234567890abcdefghijkLMNOPQ"].join(""),
  xai: ["xai", "CANARY1234567890abcdef1234567890"].join("-"),
  github: ["ghp", "CANARY1234567890abcdef1234567890abcd"].join("_"),
  aws: ["AKIA", "IOSFODNN7EXAMPLE"].join(""),
  stripe: ["sk", "live", "CANARY1234567890abcdefghijkl"].join("_"),
  jwt: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U",
  bearerRaw: "OpaqueBearerCanarySecretToken987654321",
  queryToken: "superSecretQueryVal42",
  privateKey: [
    ["-----BEGIN", "OPENSSH", "PRIVATE", "KEY-----"].join(" "),
    "CANARY_KEY_BODY",
    ["-----END", "OPENSSH", "PRIVATE", "KEY-----"].join(" "),
  ].join("\n"),
};

test("scanAndRedact catches every provider credential, Bearer token, and URL query secret", () => {
  const blob = [
    CANARIES.anthropic,
    CANARIES.openai,
    CANARIES.gemini,
    CANARIES.xai,
    CANARIES.github,
    CANARIES.aws,
    CANARIES.stripe,
    CANARIES.jwt,
    `Authorization: Bearer ${CANARIES.bearerRaw}`,
    `https://api.example.com/v1/data?api_key=${CANARIES.queryToken}&token=anotherSecretVal99&safe=ok`,
    CANARIES.privateKey,
  ].join("\n");

  const res = scanAndRedact(blob);
  assert.equal(res.hasViolations, true);
  assert.ok(res.detectedTypes.includes("GOOGLE_API_KEY"));
  assert.ok(res.detectedTypes.includes("XAI_API_KEY"));
  assert.ok(res.detectedTypes.includes("BEARER_TOKEN"));
  assert.ok(res.detectedTypes.includes("URL_QUERY_SECRET"));

  for (const [label, secret] of Object.entries(CANARIES)) {
    assert.equal(res.sanitizedText.includes(secret), false, `leaked ${label} in scanAndRedact`);
  }
  assert.equal(res.sanitizedText.includes("anotherSecretVal99"), false);
  assert.ok(res.sanitizedText.includes("safe=ok"), "non-secret query parameter preserved");
});

test("redactRecord masks secret keys while preserving safe fields like author and scrubs nested values", () => {
  const input = {
    author: "Liam",
    apiKey: "plain-not-matching-regex",
    headers: {
      Authorization: `Bearer ${CANARIES.bearerRaw}`,
      "x-api-key": "opaque-key",
    },
    nested: {
      url: `https://example.com/cb?access_token=${CANARIES.queryToken}`,
      gemini: CANARIES.gemini,
    },
  };
  const redacted = redactRecord(input);
  assert.equal(redacted.author, "Liam");
  assert.equal(redacted.apiKey, "[REDACTED]");
  assert.equal(redacted.headers.Authorization, "[REDACTED]");
  assert.equal(redacted.headers["x-api-key"], "[REDACTED]");
  assert.equal(JSON.stringify(redacted).includes(CANARIES.bearerRaw), false);
  assert.equal(JSON.stringify(redacted).includes(CANARIES.queryToken), false);
  assert.equal(JSON.stringify(redacted).includes(CANARIES.gemini), false);
});

test("HarnessTracer and ProtocolProjector drop unallowlisted fields and redact canary secrets", () => {
  const tracer = createHarnessTracer({ runId: "r-sec", sessionId: "s-sec" });
  const ev = tracer.emit({
    phase: "tool",
    event: "tool.error",
    level: "warn",
    ok: false,
    errorCode: "tool_error",
    attrs: {
      toolName: "web_fetch",
      // Non-allowlisted fields (raw prompt / raw args) must be dropped completely
      rawPrompt: `Use ${CANARIES.openai}`,
      secretToken: CANARIES.anthropic,
      // Allowlisted field containing embedded secrets must be redacted
      reason: `Failed calling https://x.test?api_key=${CANARIES.queryToken} with ${CANARIES.xai}`,
    },
  });

  assert.equal("rawPrompt" in ev.attrs, false);
  assert.equal("secretToken" in ev.attrs, false);
  const traceStr = JSON.stringify(ev);
  assert.equal(traceStr.includes(CANARIES.openai), false);
  assert.equal(traceStr.includes(CANARIES.anthropic), false);
  assert.equal(traceStr.includes(CANARIES.queryToken), false);
  assert.equal(traceStr.includes(CANARIES.xai), false);

  const projector = new HarnessProtocolProjector({ sessionId: "s-sec", runId: "r-sec" });
  const projected = projector.project({
    type: "run.error",
    code: "internal",
    message: `Provider failed with ${CANARIES.gemini} and Bearer ${CANARIES.bearerRaw}`,
    retryable: false,
    ts: new Date().toISOString(),
  });
  const projStr = JSON.stringify(projected);
  assert.equal(projStr.includes(CANARIES.gemini), false);
  assert.equal(projStr.includes(CANARIES.bearerRaw), false);
});
