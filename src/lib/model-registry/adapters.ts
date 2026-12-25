import { OPENROUTER_MODELS_URL } from "@/lib/code-v2/openrouter";
import { normalizeProviderKey, PROVIDERS, type Provider } from "@/lib/providers";
import { sanitizeEndpointUrl, sanitizeErrorCode } from "./redact";
import type { DiscoveredModelRaw, Modality, RegistryProviderId, StructuredOutputMode } from "./schema";

export interface DiscoveryFetchContext {
  env: Readonly<Record<string, string | undefined>>;
  fetchImpl: typeof fetch;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface AdapterDiscoveryResult {
  provider: RegistryProviderId;
  status: "ok" | "unconfigured" | "error" | "skipped";
  models: DiscoveredModelRaw[];
  errorCode: string | null;
}

export interface ProviderDiscoveryAdapter {
  readonly provider: RegistryProviderId;
  readonly label: string;
  isConfigured(env: Readonly<Record<string, string | undefined>>): boolean;
  discover(ctx: DiscoveryFetchContext): Promise<AdapterDiscoveryResult>;
}

const DEFAULT_TIMEOUT_MS = 8_000;

function readEnvKey(env: Readonly<Record<string, string | undefined>>, names: readonly string[]): string | undefined {
  for (const name of names) {
    const val = normalizeProviderKey(env[name]);
    if (val) return val;
  }
  return undefined;
}

function providerEnvKey(provider: Provider, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const def = PROVIDERS[provider];
  return readEnvKey(env, [def.apiKeyEnv, ...(def.apiKeyEnvAliases ?? [])]);
}

function providerEnvBaseUrl(provider: Provider, env: Readonly<Record<string, string | undefined>>): string | undefined {
  const def = PROVIDERS[provider];
  const override = def.baseUrlEnv ? normalizeProviderKey(env[def.baseUrlEnv]) : undefined;
  return (override ?? def.defaultBaseUrl)?.replace(/\/+$/, "");
}

function composeSignal(parent: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("timeout")), timeoutMs);
  timer.unref?.();
  const onAbort = () => controller.abort(parent?.reason);
  if (parent?.aborted) onAbort();
  else parent?.addEventListener("abort", onAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      parent?.removeEventListener("abort", onAbort);
    },
  };
}

async function fetchJsonSafe(
  url: string,
  headers: Record<string, string>,
  ctx: DiscoveryFetchContext,
): Promise<{ ok: true; body: unknown } | { ok: false; errorCode: string }> {
  const { signal, cleanup } = composeSignal(ctx.signal, ctx.timeoutMs || DEFAULT_TIMEOUT_MS);
  try {
    const res = await ctx.fetchImpl(url, {
      method: "GET",
      headers: { accept: "application/json", ...headers },
      signal,
      cache: "no-store",
    });
    if (!res.ok) {
      return { ok: false, errorCode: sanitizeErrorCode(null, res.status) };
    }
    const body = await res.json();
    return { ok: true, body };
  } catch (err) {
    return { ok: false, errorCode: sanitizeErrorCode(err, null) };
  } finally {
    cleanup();
  }
}

function inferModalityFromId(id: string): Modality {
  const lower = id.toLowerCase();
  if (/(?:^|[-/])(?:veo|sora|seedance|video|omni-\d)/.test(lower)) return "video";
  if (/(?:^|[-/])(?:imagen|gpt-image|dall-e|image-01|glm-image|muse-image|grok-imagine-image|-image$)/.test(lower)) {
    return "image";
  }
  if (/(?:^|[-/])(?:lyria|tts|whisper|audio-gen|music)/.test(lower)) return "audio";
  return "chat";
}

/** Ignore non-generative utility ids (embeddings, moderation, rerank, legacy completion-only). */
const SKIP_UTILITY_ID_RE =
  /(?:^|[-_/])(embedding|embed|moderation|rerank|babbage|davinci|curie|ada|whisper|tts-|transcribe|text-search|similarity|aqa|imagen-capability)/i;

function isCandidateModelId(id: string): boolean {
  if (!id || id.length > 160) return false;
  return !SKIP_UTILITY_ID_RE.test(id);
}

// ── Anthropic Adapter ────────────────────────────────────────────────────────

export function createAnthropicAdapter(): ProviderDiscoveryAdapter {
  return {
    provider: "anthropic",
    label: PROVIDERS.anthropic.label,
    isConfigured: (env) => Boolean(providerEnvKey("anthropic", env)),
    async discover(ctx) {
      const apiKey = providerEnvKey("anthropic", ctx.env);
      if (!apiKey) return { provider: "anthropic", status: "unconfigured", models: [], errorCode: null };
      const base = (normalizeProviderKey(ctx.env.ANTHROPIC_BASE_URL) ?? "https://api.anthropic.com").replace(/\/+$/, "");
      const models: DiscoveredModelRaw[] = [];
      const seen = new Set<string>();
      let afterId: string | undefined;

      for (let page = 0; page < 5; page++) {
        const url = `${base}/v1/models?limit=100${afterId ? `&after_id=${encodeURIComponent(afterId)}` : ""}`;
        const result = await fetchJsonSafe(url, { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }, ctx);
        if (!result.ok) {
          return { provider: "anthropic", status: "error", models: [], errorCode: result.errorCode };
        }
        const payload = result.body as {
          data?: Array<{
            id?: string;
            display_name?: string;
            created_at?: string;
            max_input_tokens?: number;
            max_tokens?: number;
          }>;
          has_more?: boolean;
          last_id?: string;
        };
        for (const item of payload.data ?? []) {
          if (!item?.id || !isCandidateModelId(item.id)) continue;
          const canonical = item.id.replace(/-\d{8}$/, "");
          if (seen.has(canonical)) continue;
          seen.add(canonical);
          models.push({
            provider: "anthropic",
            providerModel: canonical,
            displayName: item.display_name,
            modality: "chat",
            contextWindow: typeof item.max_input_tokens === "number" ? item.max_input_tokens : undefined,
            maxOutputTokens: typeof item.max_tokens === "number" ? item.max_tokens : undefined,
            vision: true,
            pdfNative: true,
            tools: true,
            structuredOutput: "tool_emulated",
            released: typeof item.created_at === "string" ? item.created_at.slice(0, 7) : undefined,
            source: `api:${sanitizeEndpointUrl(base)}/v1/models`,
          });
        }
        if (!payload.has_more || !payload.last_id) break;
        afterId = payload.last_id;
      }

      return { provider: "anthropic", status: "ok", models, errorCode: null };
    },
  };
}

// ── Google Gemini Adapter ────────────────────────────────────────────────────

export function createGoogleAdapter(): ProviderDiscoveryAdapter {
  return {
    provider: "google",
    label: PROVIDERS.google.label,
    isConfigured: (env) => Boolean(providerEnvKey("google", env)),
    async discover(ctx) {
      const apiKey = providerEnvKey("google", ctx.env);
      if (!apiKey) return { provider: "google", status: "unconfigured", models: [], errorCode: null };
      const rawBase = providerEnvBaseUrl("google", ctx.env) ?? "https://generativelanguage.googleapis.com/v1beta";
      const nativeBase = rawBase.replace(/\/openai$/i, "");
      const models: DiscoveredModelRaw[] = [];
      const seen = new Set<string>();
      let pageToken: string | undefined;

      for (let page = 0; page < 5; page++) {
        const url = `${nativeBase}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`;
        const result = await fetchJsonSafe(url, { "x-goog-api-key": apiKey }, ctx);
        if (!result.ok) {
          return { provider: "google", status: "error", models: [], errorCode: result.errorCode };
        }
        const payload = result.body as {
          models?: Array<{
            name?: string;
            displayName?: string;
            description?: string;
            inputTokenLimit?: number;
            outputTokenLimit?: number;
            supportedGenerationMethods?: string[];
            thinking?: boolean;
          }>;
          nextPageToken?: string;
        };
        for (const item of payload.models ?? []) {
          const id = (item?.name ?? "").replace(/^models\//, "");
          if (!id || !isCandidateModelId(id) || seen.has(id)) continue;
          const methods = item.supportedGenerationMethods ?? [];
          if (methods.length > 0 && !methods.some((m) => /generateContent|predict|predictLongRunning/i.test(m))) {
            continue;
          }
          seen.add(id);
          const modality = inferModalityFromId(id);
          models.push({
            provider: "google",
            providerModel: id,
            displayName: item.displayName,
            description: item.description,
            modality,
            contextWindow: typeof item.inputTokenLimit === "number" ? item.inputTokenLimit : undefined,
            maxOutputTokens: typeof item.outputTokenLimit === "number" ? item.outputTokenLimit : undefined,
            vision: modality === "chat" ? true : undefined,
            audioInput: modality === "chat" && /^gemini-(?:2\.5|3|4)/i.test(id),
            pdfNative: modality === "chat",
            reasoning: typeof item.thinking === "boolean" ? item.thinking : undefined,
            tools: modality === "chat" ? true : false,
            structuredOutput: modality === "chat" ? "native_json_schema" : "none",
            source: `api:${sanitizeEndpointUrl(nativeBase)}/models`,
          });
        }
        if (!payload.nextPageToken) break;
        pageToken = payload.nextPageToken;
      }

      return { provider: "google", status: "ok", models, errorCode: null };
    },
  };
}

// ── OpenAI-Compatible First-Party Adapter ────────────────────────────────────

export function createOpenAICompatAdapter(provider: Provider): ProviderDiscoveryAdapter {
  const def = PROVIDERS[provider];
  return {
    provider,
    label: def.label,
    isConfigured: (env) => Boolean(providerEnvKey(provider, env) && providerEnvBaseUrl(provider, env)),
    async discover(ctx) {
      const apiKey = providerEnvKey(provider, ctx.env);
      const base = providerEnvBaseUrl(provider, ctx.env);
      if (!apiKey || !base) return { provider, status: "unconfigured", models: [], errorCode: null };

      const url = `${base}/models`;
      const result = await fetchJsonSafe(url, { authorization: `Bearer ${apiKey}` }, ctx);
      if (!result.ok) {
        return { provider, status: "error", models: [], errorCode: result.errorCode };
      }

      const payload = result.body as {
        data?: Array<{
          id?: string;
          name?: string;
          description?: string;
          created?: number;
          max_context_length?: number;
          context_length?: number;
          max_output_tokens?: number;
          deprecation?: string | null;
          capabilities?: {
            vision?: boolean;
            function_calling?: boolean;
            completion_chat?: boolean;
          };
        }>;
      };

      const models: DiscoveredModelRaw[] = [];
      const seen = new Set<string>();
      const source = `api:${sanitizeEndpointUrl(url)}`;

      for (const item of payload.data ?? []) {
        if (!item?.id || !isCandidateModelId(item.id) || seen.has(item.id)) continue;
        if (item.capabilities?.completion_chat === false) continue;
        seen.add(item.id);
        const modality = inferModalityFromId(item.id);
        const released =
          typeof item.created === "number" && item.created > 1_577_836_800
            ? new Date(item.created * 1000).toISOString().slice(0, 7)
            : undefined;
        models.push({
          provider,
          providerModel: item.id,
          displayName: item.name,
          description: item.description,
          modality,
          contextWindow: item.max_context_length ?? item.context_length,
          maxOutputTokens: item.max_output_tokens,
          vision: item.capabilities?.vision,
          tools: item.capabilities?.function_calling,
          deprecated: Boolean(item.deprecation),
          retiresOn: typeof item.deprecation === "string" && /^\d{4}-\d{2}-\d{2}/.test(item.deprecation)
            ? item.deprecation.slice(0, 10)
            : undefined,
          released,
          source,
        });
      }

      return { provider, status: "ok", models, errorCode: null };
    },
  };
}

// ── OpenRouter Adapter (BYOK / Catalog Signal) ───────────────────────────────

function parsePerMTok(raw: string | undefined): number | null {
  if (raw === undefined) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1_000_000 * 1000) / 1000 : null;
}

export function createOpenRouterAdapter(): ProviderDiscoveryAdapter {
  return {
    provider: "openrouter",
    label: "OpenRouter",
    isConfigured: (env) => Boolean(readEnvKey(env, ["OPENROUTER_API_KEY"]) || env.MODEL_REGISTRY_ENABLE_OPENROUTER === "1"),
    async discover(ctx) {
      const apiKey = readEnvKey(ctx.env, ["OPENROUTER_API_KEY"]);
      const enabled = Boolean(apiKey || ctx.env.MODEL_REGISTRY_ENABLE_OPENROUTER === "1");
      if (!enabled) return { provider: "openrouter", status: "unconfigured", models: [], errorCode: null };

      const url = normalizeProviderKey(ctx.env.OPENROUTER_MODELS_URL) ?? OPENROUTER_MODELS_URL;
      const headers: Record<string, string> = apiKey ? { authorization: `Bearer ${apiKey}` } : {};
      const result = await fetchJsonSafe(url, headers, ctx);
      if (!result.ok) {
        return { provider: "openrouter", status: "error", models: [], errorCode: result.errorCode };
      }

      const payload = result.body as {
        data?: Array<{
          id?: string;
          name?: string;
          description?: string;
          created?: number;
          context_length?: number;
          top_provider?: { max_completion_tokens?: number | null };
          pricing?: { prompt?: string; completion?: string; input_cache_read?: string };
          supported_parameters?: string[];
          architecture?: { input_modalities?: string[]; output_modalities?: string[] };
        }>;
      };

      const models: DiscoveredModelRaw[] = [];
      const seen = new Set<string>();
      const source = `api:${sanitizeEndpointUrl(url)}`;

      for (const row of payload.data ?? []) {
        if (!row?.id || !row.id.includes("/") || seen.has(row.id) || !isCandidateModelId(row.id)) continue;
        const outputs = row.architecture?.output_modalities ?? ["text"];
        if (!outputs.includes("text")) continue;
        seen.add(row.id);

        const inputs = row.architecture?.input_modalities ?? ["text"];
        const params = row.supported_parameters ?? [];
        const input = parsePerMTok(row.pricing?.prompt);
        const output = parsePerMTok(row.pricing?.completion);
        const cacheRead = parsePerMTok(row.pricing?.input_cache_read);
        const structuredOutput: StructuredOutputMode = params.includes("structured_outputs")
          ? "native_json_schema"
          : params.includes("response_format")
            ? "json_object"
            : "none";

        models.push({
          provider: "openrouter",
          providerModel: row.id,
          displayName: (row.name ?? row.id).replace(/^[^:]+:\s*/, ""),
          description: row.description,
          modality: "chat",
          contextWindow: typeof row.context_length === "number" && row.context_length > 0 ? row.context_length : undefined,
          maxOutputTokens:
            typeof row.top_provider?.max_completion_tokens === "number" && row.top_provider.max_completion_tokens > 0
              ? row.top_provider.max_completion_tokens
              : undefined,
          vision: inputs.includes("image"),
          audioInput: inputs.includes("audio"),
          pdfNative: inputs.includes("file") || inputs.includes("pdf"),
          reasoning: params.includes("reasoning") || params.includes("include_reasoning"),
          tools: params.includes("tools"),
          structuredOutput,
          pricing:
            input !== null && output !== null
              ? {
                  inputPerMTok: input,
                  outputPerMTok: output,
                  ...(cacheRead !== null ? { cacheReadPerMTok: cacheRead } : {}),
                  source: "openrouter",
                }
              : undefined,
          released:
            typeof row.created === "number" && row.created > 1_577_836_800
              ? new Date(row.created * 1000).toISOString().slice(0, 7)
              : undefined,
          source,
        });
      }

      return { provider: "openrouter", status: "ok", models, errorCode: null };
    },
  };
}

// ── Optional External / Local / Custom Adapters (Perplexity, Cohere, Ollama/Custom) ─

export function createPerplexityAdapter(): ProviderDiscoveryAdapter {
  return {
    provider: "perplexity",
    label: "Perplexity",
    isConfigured: (env) => Boolean(readEnvKey(env, ["PERPLEXITY_API_KEY"])),
    async discover(ctx) {
      const apiKey = readEnvKey(ctx.env, ["PERPLEXITY_API_KEY"]);
      if (!apiKey) return { provider: "perplexity", status: "unconfigured", models: [], errorCode: null };
      const base = (normalizeProviderKey(ctx.env.PERPLEXITY_BASE_URL) ?? "https://api.perplexity.ai").replace(/\/+$/, "");
      const result = await fetchJsonSafe(`${base}/models`, { authorization: `Bearer ${apiKey}` }, ctx);
      if (!result.ok) return { provider: "perplexity", status: "error", models: [], errorCode: result.errorCode };
      const payload = result.body as { data?: Array<{ id?: string; name?: string; context_length?: number }> };
      const models: DiscoveredModelRaw[] = (payload.data ?? [])
        .filter((m): m is { id: string; name?: string; context_length?: number } => Boolean(m?.id && isCandidateModelId(m.id)))
        .map((m) => ({
          provider: "perplexity",
          providerModel: m.id,
          displayName: m.name,
          modality: "chat",
          contextWindow: m.context_length,
          reasoning: /reasoning|deep-research/i.test(m.id),
          source: `api:${sanitizeEndpointUrl(base)}/models`,
        }));
      return { provider: "perplexity", status: "ok", models, errorCode: null };
    },
  };
}

export function createCohereAdapter(): ProviderDiscoveryAdapter {
  return {
    provider: "cohere",
    label: "Cohere",
    isConfigured: (env) => Boolean(readEnvKey(env, ["COHERE_API_KEY"])),
    async discover(ctx) {
      const apiKey = readEnvKey(ctx.env, ["COHERE_API_KEY"]);
      if (!apiKey) return { provider: "cohere", status: "unconfigured", models: [], errorCode: null };
      const base = (normalizeProviderKey(ctx.env.COHERE_BASE_URL) ?? "https://api.cohere.com/v1").replace(/\/+$/, "");
      const result = await fetchJsonSafe(`${base}/models?endpoint=chat&page_size=100`, { authorization: `Bearer ${apiKey}` }, ctx);
      if (!result.ok) return { provider: "cohere", status: "error", models: [], errorCode: result.errorCode };
      const payload = result.body as {
        models?: Array<{
          name?: string;
          context_length?: number;
          supports_vision?: boolean;
          features?: string[];
          is_deprecated?: boolean;
        }>;
      };
      const models: DiscoveredModelRaw[] = (payload.models ?? [])
        .filter((m): m is { name: string; context_length?: number; supports_vision?: boolean; features?: string[]; is_deprecated?: boolean } =>
          Boolean(m?.name && isCandidateModelId(m.name)),
        )
        .map((m) => ({
          provider: "cohere",
          providerModel: m.name,
          modality: "chat",
          contextWindow: m.context_length,
          vision: m.supports_vision === true,
          tools: m.features?.includes("tools") ?? true,
          structuredOutput: m.features?.includes("json_schema") ? "native_json_schema" : "json_object",
          deprecated: m.is_deprecated === true,
          source: `api:${sanitizeEndpointUrl(base)}/models`,
        }));
      return { provider: "cohere", status: "ok", models, errorCode: null };
    },
  };
}

interface CustomEndpointSpec {
  id: string;
  baseUrl: string;
  apiKey?: string;
}

function parseCustomEndpoints(env: Readonly<Record<string, string | undefined>>): CustomEndpointSpec[] {
  const endpoints: CustomEndpointSpec[] = [];
  const ollama = normalizeProviderKey(env.OLLAMA_BASE_URL);
  if (ollama && /^https?:\/\//i.test(ollama)) {
    endpoints.push({ id: "ollama", baseUrl: `${ollama.replace(/\/+$/, "")}/v1` });
  }
  const raw = env.CUSTOM_LLM_ENDPOINTS_JSON;
  if (raw) {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (
            item &&
            typeof item === "object" &&
            typeof (item as { id?: unknown }).id === "string" &&
            typeof (item as { baseUrl?: unknown }).baseUrl === "string" &&
            /^https?:\/\//i.test((item as { baseUrl: string }).baseUrl)
          ) {
            const rec = item as { id: string; baseUrl: string; apiKey?: unknown };
            endpoints.push({
              id: rec.id.replace(/[^a-z0-9_-]/gi, "").slice(0, 32) || "custom",
              baseUrl: rec.baseUrl.replace(/\/+$/, ""),
              apiKey: typeof rec.apiKey === "string" ? normalizeProviderKey(rec.apiKey) : undefined,
            });
          }
        }
      }
    } catch {
      /* ignore malformed custom endpoint config */
    }
  }
  return endpoints;
}

export function createCustomEndpointAdapter(): ProviderDiscoveryAdapter {
  return {
    provider: "custom",
    label: "Custom / Local Endpoints",
    isConfigured: (env) => parseCustomEndpoints(env).length > 0,
    async discover(ctx) {
      const endpoints = parseCustomEndpoints(ctx.env);
      if (endpoints.length === 0) {
        return { provider: "custom", status: "unconfigured", models: [], errorCode: null };
      }
      const models: DiscoveredModelRaw[] = [];
      let lastError: string | null = null;
      let anyOk = false;

      for (const ep of endpoints) {
        const url = `${ep.baseUrl}/models`;
        const headers: Record<string, string> = ep.apiKey ? { authorization: `Bearer ${ep.apiKey}` } : {};
        const result = await fetchJsonSafe(url, headers, ctx);
        if (!result.ok) {
          lastError = result.errorCode;
          continue;
        }
        anyOk = true;
        const payload = result.body as { data?: Array<{ id?: string; context_length?: number }> };
        const cleanSource = `api:${sanitizeEndpointUrl(url)}`;
        for (const row of payload.data ?? []) {
          if (!row?.id || !isCandidateModelId(row.id)) continue;
          models.push({
            provider: "custom",
            providerModel: `${ep.id}/${row.id}`,
            displayName: row.id,
            modality: "chat",
            contextWindow: row.context_length,
            endpointLabel: ep.id,
            source: cleanSource,
          });
        }
      }

      if (!anyOk && lastError) {
        return { provider: "custom", status: "error", models: [], errorCode: lastError };
      }
      return { provider: "custom", status: "ok", models, errorCode: null };
    },
  };
}

/** First-party providers with OpenAI-compatible `/models` discovery endpoints. */
const OPENAI_COMPAT_DISCOVERY_PROVIDERS: readonly Provider[] = [
  "openai",
  "xai",
  "mistral",
  "deepseek",
  "zhipu",
  "moonshot",
  "minimax",
  "mimo",
  "qwen",
];

/** Default adapter roster covering all repo first-party labs + OpenRouter + opt-in external/local adapters. */
export function buildDefaultDiscoveryAdapters(): ProviderDiscoveryAdapter[] {
  return [
    createAnthropicAdapter(),
    createGoogleAdapter(),
    ...OPENAI_COMPAT_DISCOVERY_PROVIDERS.map(createOpenAICompatAdapter),
    createOpenRouterAdapter(),
    createPerplexityAdapter(),
    createCohereAdapter(),
    createCustomEndpointAdapter(),
  ];
}
