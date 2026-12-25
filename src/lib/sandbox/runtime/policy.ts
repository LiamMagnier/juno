/**
 * Fail-closed security policy engine for Orbit sandboxes:
 * 1. Path traversal & symlink escape prevention (POSIX + URL-encoded + NUL + dotfiles)
 * 2. Command safety guard (wraps `src/lib/sandbox/command-guard.ts` + env-exfil & privilege checks)
 * 3. Egress allowlist + SSRF/private-IP/metadata/port/protocol + instant cutout + hourly byte budget
 * 4. Secret scrubbing / DLP redaction (wraps `src/lib/security/dlp.ts` + defense-in-depth patterns)
 *
 * Pure module — zero DB, zero `server-only`, 100% locally testable.
 */

import path from "node:path";
import { guardCommand, guardProgram, type CommandVerdict } from "@/lib/sandbox/command-guard";
import { scanAndRedact } from "@/lib/security/dlp";
import {
  DEFAULT_SANDBOX_EGRESS_POLICY,
  SandboxError,
  type SandboxEgressPolicy,
} from "./types";

export const SANDBOX_HOME_ROOT = "/home/agent";
export const SANDBOX_WORK_ROOT = "/home/agent/work";

// ── 1. Path & Symlink Containment ───────────────────────────────────────────

const FORBIDDEN_PATH_CHARS = /[\0\r\n\u001b]/;
const ENCODED_TRAVERSAL = /%2e%2e|%2f|%5c|%00/i;

export interface PathCheckResult {
  ok: boolean;
  resolved?: string;
  reason?: string;
}

/**
 * Validates and canonicalizes a sandbox path strictly under `root`.
 * Refuses NUL/control bytes, percent-encoded traversal, Windows backslashes,
 * `..` escapes, and (when `write` is true) dotfiles/dot-directories and writes outside `/home/agent/work`.
 */
export function validateSandboxPath(
  rawPath: string,
  opts: { root?: string; write?: boolean; workRoot?: string } = {},
): PathCheckResult {
  const root = opts.root ?? SANDBOX_HOME_ROOT;
  const workRoot = opts.workRoot ?? SANDBOX_WORK_ROOT;

  if (typeof rawPath !== "string" || rawPath.trim().length === 0 || rawPath.length > 4096) {
    return { ok: false, reason: "Path must be a non-empty string under 4096 characters." };
  }
  if (FORBIDDEN_PATH_CHARS.test(rawPath)) {
    return { ok: false, reason: "Path contains forbidden control or NUL characters." };
  }
  if (rawPath.includes("\\")) {
    return { ok: false, reason: "Backslash path separators are not permitted in Linux sandboxes." };
  }
  if (ENCODED_TRAVERSAL.test(rawPath)) {
    return { ok: false, reason: "Encoded path traversal sequences are refused." };
  }

  const trimmed = rawPath.trim();
  // Reject raw `..` segments before normalization too (defense-in-depth against traversal attempts).
  const rawSegments = trimmed.split("/").filter((s) => s.length > 0);
  if (rawSegments.some((seg) => seg === "..")) {
    return { ok: false, reason: "Parent directory traversal (..) is refused." };
  }

  const candidate = trimmed.startsWith("/") ? trimmed : path.posix.join(workRoot, trimmed);
  const normalized = path.posix.normalize(candidate);
  const cleanRoot = root.replace(/\/+$/, "");

  if (normalized !== cleanRoot && !normalized.startsWith(`${cleanRoot}/`)) {
    return { ok: false, reason: `Path escapes sandbox root ${cleanRoot}.` };
  }

  if (opts.write) {
    const cleanWork = workRoot.replace(/\/+$/, "");
    if (!normalized.startsWith(`${cleanWork}/`)) {
      return { ok: false, reason: `Writes are restricted strictly under ${cleanWork}.` };
    }
    const relSegments = normalized.slice(cleanWork.length + 1).split("/");
    if (relSegments.length === 0 || relSegments.some((part) => part.length === 0 || part.startsWith("."))) {
      return { ok: false, reason: "Writing to dotfiles or hidden directories is refused." };
    }
  }

  return { ok: true, resolved: normalized };
}

/**
 * Verifies that a realpath-resolved target (after dereferencing any symlinks)
 * still stays strictly inside the allowed root and obeys write restrictions.
 */
export function assertNoSymlinkEscape(
  requestedPath: string,
  realResolvedPath: string,
  opts: { root?: string; write?: boolean; workRoot?: string } = {},
): string {
  const reqCheck = validateSandboxPath(requestedPath, opts);
  if (!reqCheck.ok) {
    throw new SandboxError("path_refused", reqCheck.reason ?? "Path refused.", requestedPath);
  }
  const realCheck = validateSandboxPath(realResolvedPath, opts);
  if (!realCheck.ok || !realCheck.resolved) {
    throw new SandboxError(
      "symlink_escape",
      "A symlink target escapes the allowed sandbox workspace.",
      `${requestedPath} -> ${realResolvedPath}`,
    );
  }
  return realCheck.resolved;
}

// ── 2. Command & Secret-Exfiltration Guard ──────────────────────────────────

const ENV_EXFIL_PATTERNS: ReadonlyArray<{ id: string; pattern: RegExp; reason: string }> = [
  {
    id: "proc-environ",
    pattern: /\/proc\/(?:self|[0-9]+)\/(?:environ|cmdline|maps|mem|root|fd)/i,
    reason: "It attempts to read process environment or kernel procfs descriptors.",
  },
  {
    id: "browser-profile-access",
    pattern: /\/home\/browser(?:\/|\b)|\/run\/juno(?:\/|\b)|cdp-token|vncpass/i,
    reason: "It attempts to access isolated browser credentials or internal runtime tokens.",
  },
  {
    id: "cloud-metadata-access",
    pattern: /169\.254\.169\.254|168\.63\.129\.16|metadata\.google\.internal|metadata\.azure\.com/i,
    reason: "It attempts to reach cloud instance metadata endpoints.",
  },
  {
    id: "env-dump",
    pattern: /(?:^|[;&|(\n])\s*(?:env|printenv|export\s+-p|declare\s+-x|set)\s*(?:$|[;&|)\n])/m,
    reason: "It attempts to dump the full process environment.",
  },
];

export interface SandboxCommandVerdict extends CommandVerdict {
  allowed: boolean;
}

export function evaluateSandboxCommand(input: {
  language: "bash" | "python" | "javascript";
  code: string;
}): SandboxCommandVerdict {
  const base =
    input.language === "bash"
      ? guardCommand(input.code, "cloud-sandbox")
      : guardProgram(input.language, input.code, "cloud-sandbox");

  if (base.risk === "block") {
    return { ...base, allowed: false };
  }

  for (const rule of ENV_EXFIL_PATTERNS) {
    if (rule.pattern.test(input.code)) {
      return {
        allowed: false,
        risk: "block",
        rule: rule.id,
        reason: rule.reason,
      };
    }
  }

  return { ...base, allowed: true };
}

// ── 3. Network Egress Policy & SSRF / Metadata / Cutout Guard ───────────────

export interface SandboxEgressVerdict {
  allowed: boolean;
  host: string;
  port: number;
  reason: string;
  code:
    | "allowed"
    | "cut_off"
    | "network_disabled"
    | "invalid_url"
    | "bad_protocol"
    | "credentials_in_url"
    | "port_refused"
    | "private_ip"
    | "not_allowlisted"
    | "over_budget";
}

export function normalizeEgressHost(host: string): string {
  let clean = host.trim().toLowerCase().replace(/^\*\./, ".").replace(/\.+$/, "");
  if (clean.startsWith("[") && clean.endsWith("]")) {
    clean = clean.slice(1, -1);
  }
  return clean;
}

export function egressHostMatches(host: string, entry: string): boolean {
  const target = normalizeEgressHost(host);
  const rule = normalizeEgressHost(entry);
  if (!target || !rule) return false;
  if (rule.startsWith(".")) {
    const base = rule.slice(1);
    return target === base || target.endsWith(`.${base}`);
  }
  return target === rule;
}

/**
 * Checks if a hostname or IP literal resolves to loopback, private RFC1918,
 * link-local / cloud metadata (169.254.0.0/16, 168.63.129.16), CGNAT (100.64/10),
 * IPv6 unique-local/link-local/loopback, or IPv4-mapped IPv6 private space.
 */
export function isPrivateOrMetadataAddress(rawHost: string): boolean {
  const host = normalizeEgressHost(rawHost);
  if (!host) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host === "metadata.google.internal" ||
    host === "metadata" ||
    host === "168.63.129.16"
  ) {
    return true;
  }

  // IPv4-mapped IPv6 e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1 or ::ffff:169.254.169.254
  const mappedDotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(host);
  if (mappedDotted) {
    return isPrivateIpv4(mappedDotted[1]!);
  }
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    const lo = parseInt(mappedHex[2]!, 16);
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    return isPrivateIpv4(ipv4);
  }

  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) {
    return isPrivateIpv4(host);
  }

  // Integer / octal / hex IP obfuscation (e.g. 2130706433, 0x7f000001, 0177.0.0.1)
  if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host) || /^0[0-7]+\./.test(host)) {
    return true;
  }

  // IPv6 literals
  if (host.includes(":")) {
    if (host === "::" || host === "::1" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("ff")) {
      return true;
    }
    if (host.startsWith("0:0:0:0:0:0:0:")) return true;
  }

  return false;
}

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local + AWS/GCP/Azure metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 192 && b === 0 && parts[2] === 2) return true; // RFC 5737 TEST-NET-1 (DNS sentinel)
  if (a === 168 && b === 63 && parts[2] === 129 && parts[3] === 16) return true; // Azure WireServer
  if (a >= 224) return true; // multicast / reserved
  return false;
}

export function normalizeEgressPolicy(input?: Partial<SandboxEgressPolicy> | null): SandboxEgressPolicy {
  const mode =
    input?.mode === "none" || input?.mode === "allowlist" || input?.mode === "public_filtered"
      ? input.mode
      : DEFAULT_SANDBOX_EGRESS_POLICY.mode;
  const rawDomains = Array.isArray(input?.allowedDomains)
    ? input.allowedDomains
    : [...DEFAULT_SANDBOX_EGRESS_POLICY.allowedDomains];
  const allowedDomains = [
    ...new Set(
      rawDomains
        .filter((d): d is string => typeof d === "string")
        .map((d) => normalizeEgressHost(d))
        .filter((d) => d.length > 0 && d.length <= 253 && !isPrivateOrMetadataAddress(d.replace(/^\./, ""))),
    ),
  ].slice(0, 128);
  const rawPorts = Array.isArray(input?.allowedPorts)
    ? input.allowedPorts
    : [...DEFAULT_SANDBOX_EGRESS_POLICY.allowedPorts];
  const allowedPorts = [
    ...new Set(rawPorts.filter((p): p is number => typeof p === "number" && Number.isInteger(p) && p > 0 && p <= 65535)),
  ];
  return {
    mode,
    allowedDomains,
    allowedPorts: allowedPorts.length > 0 ? allowedPorts : [443],
    cutOff: input?.cutOff === true,
  };
}

/**
 * Evaluates a single outbound network request against the sandbox's active policy,
 * optional resolved IP (for DNS-rebinding defense), and hourly byte budget.
 */
export function evaluateSandboxEgress(
  rawUrl: string,
  policy: SandboxEgressPolicy,
  opts: { resolvedIp?: string; bytesUsed?: number; bytesLimit?: number; requestBytes?: number } = {},
): SandboxEgressVerdict {
  if (policy.cutOff) {
    return {
      allowed: false,
      host: "cut_off",
      port: 0,
      reason: "Network egress is cut off by the sandbox kill-switch/lockdown.",
      code: "cut_off",
    };
  }
  if (policy.mode === "none") {
    return {
      allowed: false,
      host: "disabled",
      port: 0,
      reason: "Network egress is disabled for this sandbox.",
      code: "network_disabled",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      allowed: false,
      host: "unparseable",
      port: 0,
      reason: "The request URL could not be parsed.",
      code: "invalid_url",
    };
  }

  const host = normalizeEgressHost(parsed.hostname);
  const port = parsed.port ? Number(parsed.port) : parsed.protocol === "https:" ? 443 : parsed.protocol === "http:" ? 80 : 0;

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return {
      allowed: false,
      host,
      port,
      reason: `Protocol ${parsed.protocol} is not permitted.`,
      code: "bad_protocol",
    };
  }

  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      host,
      port,
      reason: "Request URLs carrying embedded credentials are refused.",
      code: "credentials_in_url",
    };
  }

  const allowedPorts = policy.allowedPorts.length > 0 ? policy.allowedPorts : [443];
  if (!allowedPorts.includes(port)) {
    return {
      allowed: false,
      host,
      port,
      reason: `Port ${port} is not on the sandbox's allowed port list.`,
      code: "port_refused",
    };
  }

  if (isPrivateOrMetadataAddress(host) || (opts.resolvedIp && isPrivateOrMetadataAddress(opts.resolvedIp))) {
    return {
      allowed: false,
      host,
      port,
      reason: "Private, loopback, link-local, and cloud metadata destinations are blocked.",
      code: "private_ip",
    };
  }

  if (
    typeof opts.bytesLimit === "number" &&
    opts.bytesLimit > 0 &&
    (opts.bytesUsed ?? 0) + (opts.requestBytes ?? 0) > opts.bytesLimit
  ) {
    return {
      allowed: false,
      host,
      port,
      reason: "Hourly sandbox egress byte budget exceeded.",
      code: "over_budget",
    };
  }

  if (policy.mode === "allowlist") {
    const matched = policy.allowedDomains.some((entry) => egressHostMatches(host, entry));
    if (!matched) {
      return {
        allowed: false,
        host,
        port,
        reason: `${host} is not on the sandbox egress allowlist.`,
        code: "not_allowlisted",
      };
    }
  }

  return {
    allowed: true,
    host,
    port,
    reason: policy.mode === "allowlist" ? `${host} matched egress allowlist.` : `${host} allowed via public filtered proxy.`,
    code: "allowed",
  };
}

// ── 4. Secret Scrubbing & Zero-Plaintext-Env Defense ────────────────────────

const EXTRA_SECRET_PATTERNS: ReadonlyArray<{ type: string; pattern: RegExp; mask: string }> = [
  { type: "GEMINI_API_KEY", pattern: /\bAIza[0-9A-Za-z_-]{35}\b/g, mask: "[REDACTED_GEMINI_KEY]" },
  { type: "XAI_API_KEY", pattern: /\bxai-[0-9A-Za-z_-]{20,}\b/g, mask: "[REDACTED_XAI_KEY]" },
  { type: "BEARER_TOKEN", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi, mask: "Bearer [REDACTED_TOKEN]" },
  {
    type: "URL_QUERY_SECRET",
    pattern: /([?&](?:api_key|apikey|token|access_token|secret|key|auth|password)=)[^&\s"'`]+/gi,
    mask: "$1[REDACTED]",
  },
  {
    type: "POSTGRES_URL",
    pattern: /\bpostgres(?:ql)?:\/\/[^\s"'`]+/gi,
    mask: "[REDACTED_DATABASE_URL]",
  },
];

const SECRET_ENV_KEY_PATTERN = /(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|AUTH|DATABASE_URL|DIRECT_URL|COOKIE|PRIVATE|JWT|STRIPE|RESEND|OPENAI|ANTHROPIC|GEMINI|XAI|AWS_)/i;

export interface RedactionOutcome {
  text: string;
  redactedCount: number;
  detectedTypes: string[];
}

export function redactSandboxOutput(input: string): RedactionOutcome {
  if (!input) return { text: "", redactedCount: 0, detectedTypes: [] };
  const base = scanAndRedact(input);
  let text = base.sanitizedText;
  const types = new Set(base.detectedTypes);
  let count = base.redactedCount;

  for (const extra of EXTRA_SECRET_PATTERNS) {
    const rx = new RegExp(extra.pattern.source, extra.pattern.flags);
    const matches = text.match(rx);
    if (matches && matches.length > 0) {
      types.add(extra.type);
      count += matches.length;
      text = text.replace(new RegExp(extra.pattern.source, extra.pattern.flags), extra.mask);
    }
  }

  return {
    text,
    redactedCount: count,
    detectedTypes: Array.from(types),
  };
}

/**
 * Filters a caller-supplied env map so zero host credentials or secret-shaped keys
 * or secret-shaped values can ever be forwarded into a sandbox.
 */
export function sanitizeSandboxEnv(envMap?: Record<string, string>): {
  safeEnv: Record<string, string>;
  blockedKeys: string[];
} {
  const safeEnv: Record<string, string> = {};
  const blockedKeys: string[] = [];
  if (!envMap) return { safeEnv, blockedKeys };

  for (const [key, value] of Object.entries(envMap)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) || SECRET_ENV_KEY_PATTERN.test(key)) {
      blockedKeys.push(key);
      continue;
    }
    const check = redactSandboxOutput(String(value ?? ""));
    if (check.redactedCount > 0) {
      blockedKeys.push(key);
      continue;
    }
    safeEnv[key] = String(value ?? "").slice(0, 1024);
  }
  return { safeEnv, blockedKeys };
}
