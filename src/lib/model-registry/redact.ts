/**
 * Secret-redaction boundary for the dynamic model registry.
 *
 * Every adapter error, sync diagnostic, log line, and persisted cache snapshot
 * passes through this module so credentials (API keys, Bearer headers, query
 * tokens, or provider echo bodies) can never leak into logs, cache files, or
 * HTTP responses.
 */

const SECRET_PATTERNS: readonly RegExp[] = [
  // Authorization headers & Bearer tokens
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bBasic\s+[A-Za-z0-9+/=]{8,}/gi,
  // Anthropic / OpenAI / OpenRouter / xAI / Moonshot / DeepSeek / generic sk- keys
  /\bsk-(?:ant|proj|or-v1|live|test|svcacct)?-?[A-Za-z0-9_-]{12,}/gi,
  /\bxai-[A-Za-z0-9_-]{12,}/gi,
  // Google API keys (Gemini / AI Studio)
  /\bAIza[0-9A-Za-z_-]{20,}/g,
  // Perplexity / Cohere / Mistral / generic prefixed keys
  /\bpplx-[A-Za-z0-9_-]{16,}/gi,
  /\bco_[A-Za-z0-9_-]{16,}/gi,
  // Query-string secret params (?key=..., &api_key=..., &token=...)
  /([?&](?:key|api[_-]?key|token|access[_-]?token|secret|auth|authorization)=)(?!\[REDACTED\])[^&\s"'<>]+/gi,
  // Header-style key echoes (`x-api-key: ...`, `x-goog-api-key: ...`)
  /((?:x-api-key|x-goog-api-key|api-key|authorization)\s*[:=]\s*)(?!\[REDACTED\])[^\s,;'"}\]]+/gi,
];

const SECRET_KEY_NAME_RE = /(?:api[_-]?key|token|secret|password|authorization|credential|cookie|private[_-]?key)/i;

/** Scrub any secret-looking material from an arbitrary string. */
export function redactSecrets(input: string, maxLength = 240): string {
  if (!input) return "";
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (_match, prefix?: string) =>
      typeof prefix === "string" && prefix.length > 0 ? `${prefix}[REDACTED]` : "[REDACTED]",
    );
  }
  // Long opaque hex/base64 runs that look like raw keys echoed by a gateway
  out = out.replace(/\b[A-Za-z0-9_-]{32,}\b/g, (token) => {
    // Keep harmless SHA-256 digests explicitly prefixed by our snapshotVersion or URLs without secrets
    if (/^[0-9a-f]{64}$/i.test(token)) return token;
    if (/^(?:https?|localhost)/i.test(token)) return token;
    return "[REDACTED]";
  });
  return out.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim().slice(0, maxLength);
}

/**
 * Reduce any provider fetch error or HTTP status into a safe, bounded error code
 * suitable for cache persistence and UI display. Never persists raw provider bodies.
 */
export function sanitizeErrorCode(err: unknown, httpStatus?: number | null): string {
  if (typeof httpStatus === "number" && Number.isFinite(httpStatus)) {
    if (httpStatus === 401 || httpStatus === 403) return `http_${httpStatus}_auth`;
    if (httpStatus === 404) return "http_404_not_found";
    if (httpStatus === 429) return "http_429_rate_limited";
    if (httpStatus >= 500) return `http_${httpStatus}_upstream`;
    return `http_${httpStatus}`;
  }
  if (err instanceof Error) {
    const name = err.name.toLowerCase();
    const msg = err.message.toLowerCase();
    if (name === "aborterror" || name === "timeouterror" || msg.includes("timeout") || msg.includes("aborted")) {
      return "timeout";
    }
    if (msg.includes("enotfound") || msg.includes("econnrefused") || msg.includes("fetch failed") || msg.includes("network")) {
      return "network_error";
    }
    if (msg.includes("json") || msg.includes("parse") || msg.includes("unexpected token")) {
      return "invalid_response";
    }
  }
  return "sync_failed";
}

/** Sanitize a URL for provenance/diagnostics: origin + pathname only, zero query or userinfo. */
export function sanitizeEndpointUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, "");
  } catch {
    return "custom-endpoint";
  }
}

/** Deeply redact any secret values or secret-named fields before logging or serialization. */
export function redactObject<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactSecrets(value, 512) as T;
  if (typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((item) => redactObject(item)) as T;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SECRET_KEY_NAME_RE.test(key)) {
      out[key] = "[REDACTED]";
    } else {
      out[key] = redactObject(val);
    }
  }
  return out as T;
}

/** Assert that a serialized string contains no known API key patterns. */
export function containsSecretLeak(serialized: string): boolean {
  for (const pattern of SECRET_PATTERNS) {
    pattern.lastIndex = 0;
    if (pattern.test(serialized)) return true;
  }
  return false;
}
