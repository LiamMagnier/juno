import test from "node:test";
import assert from "node:assert/strict";
import {
  createAnthropicAdapter,
  createCohereAdapter,
  createCustomEndpointAdapter,
  createGoogleAdapter,
  createOpenAICompatAdapter,
  createOpenRouterAdapter,
  createPerplexityAdapter,
} from "../src/lib/model-registry/adapters";
import { containsSecretLeak, redactObject, redactSecrets, sanitizeEndpointUrl } from "../src/lib/model-registry/redact";

function mockJsonFetch(
  routes: Record<string, { status?: number; body?: unknown; error?: Error }>,
): { fetchImpl: typeof fetch; calls: Array<{ url: string; headers: Record<string, string> }> } {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers: Record<string, string> = {};
    if (init?.headers && typeof init.headers === "object") {
      for (const [k, v] of Object.entries(init.headers as Record<string, string>)) {
        headers[k.toLowerCase()] = v;
      }
    }
    calls.push({ url, headers });
    const match = routes[url];
    if (!match) {
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }
    if (match.error) throw match.error;
    return new Response(JSON.stringify(match.body), {
      status: match.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchImpl, calls };
}

test("Anthropic adapter paginates models and extracts context/output limits without leaking key", async () => {
  const secret = ["sk", "ant", "api03", "SUPERSECRETKEY1234567890"].join("-");
  const { fetchImpl, calls } = mockJsonFetch({
    "https://api.anthropic.com/v1/models?limit=100": {
      body: {
        data: [
          {
            id: "claude-sonnet-5-5-20261001",
            display_name: "Claude Sonnet 5.5",
            created_at: "2026-10-01T00:00:00Z",
            max_input_tokens: 1_000_000,
            max_tokens: 128_000,
          },
        ],
        has_more: true,
        last_id: "claude-sonnet-5-5-20261001",
      },
    },
    "https://api.anthropic.com/v1/models?limit=100&after_id=claude-sonnet-5-5-20261001": {
      body: {
        data: [{ id: "claude-nova-6-20261201", display_name: "Claude Nova 6", max_input_tokens: 2_000_000, max_tokens: 128_000 }],
        has_more: false,
      },
    },
  });

  const adapter = createAnthropicAdapter();
  const result = await adapter.discover({
    env: { ANTHROPIC_API_KEY: secret },
    fetchImpl,
    timeoutMs: 5_000,
  });

  assert.equal(result.status, "ok");
  assert.equal(result.models.length, 2);
  assert.equal(result.models[0].providerModel, "claude-sonnet-5-5");
  assert.equal(result.models[1].providerModel, "claude-nova-6");
  assert.equal(result.models[1].contextWindow, 2_000_000);
  assert.equal(result.models[1].maxOutputTokens, 128_000);
  assert.equal(calls[0].headers["x-api-key"], secret);
  assert.equal(containsSecretLeak(JSON.stringify(result)), false);
});

test("Google Gemini adapter strips /openai base suffix and reads native token limits", async () => {
  const secret = ["AIza", "SyD-FakeGeminiKeyValue1234567890abcdef"].join("");
  const { fetchImpl } = mockJsonFetch({
    "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000": {
      body: {
        models: [
          {
            name: "models/gemini-4.1-flash",
            displayName: "Gemini 4.1 Flash",
            inputTokenLimit: 1_048_576,
            outputTokenLimit: 65_536,
            supportedGenerationMethods: ["generateContent"],
            thinking: true,
          },
          {
            name: "models/text-embedding-004",
            displayName: "Embedding",
            supportedGenerationMethods: ["embedContent"],
          },
        ],
      },
    },
  });

  const adapter = createGoogleAdapter();
  const result = await adapter.discover({
    env: {
      GOOGLE_API_KEY: secret,
      GOOGLE_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    },
    fetchImpl,
    timeoutMs: 5_000,
  });

  assert.equal(result.status, "ok");
  assert.equal(result.models.length, 1);
  assert.equal(result.models[0].providerModel, "gemini-4.1-flash");
  assert.equal(result.models[0].contextWindow, 1_048_576);
  assert.equal(result.models[0].maxOutputTokens, 65_536);
  assert.equal(result.models[0].reasoning, true);
  assert.equal(containsSecretLeak(JSON.stringify(result)), false);
});

test("OpenAI-compat, OpenRouter, Perplexity, Cohere, and Custom/Ollama adapters normalize cleanly", async () => {
  const { fetchImpl } = mockJsonFetch({
    "https://api.openai.com/v1/models": {
      body: {
        data: [
          { id: "gpt-6.3-sol", created: 1_795_000_000 },
          { id: "text-embedding-3-large", created: 1_700_000_000 },
        ],
      },
    },
    "https://openrouter.ai/api/v1/models": {
      body: {
        data: [
          {
            id: "openai/gpt-6.3-sol",
            name: "OpenAI: GPT-6.3 Sol",
            context_length: 1_050_000,
            top_provider: { max_completion_tokens: 128_000 },
            pricing: { prompt: "0.000002", completion: "0.00001", input_cache_read: "0.0000002" },
            supported_parameters: ["tools", "structured_outputs", "reasoning"],
            architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] },
          },
        ],
      },
    },
    "https://api.perplexity.ai/models": {
      body: { data: [{ id: "sonar-reasoning-pro", context_length: 200_000 }] },
    },
    "https://api.cohere.com/v1/models?endpoint=chat&page_size=100": {
      body: {
        models: [{ name: "command-a-03-2025", context_length: 256_000, supports_vision: true, features: ["tools", "json_schema"] }],
      },
    },
    "http://127.0.0.1:11434/v1/models": {
      body: { data: [{ id: "qwen3-coder:32b" }] },
    },
  });

  const openaiRes = await createOpenAICompatAdapter("openai").discover({
    env: { OPENAI_API_KEY: ["sk", "proj", "testkey1234567890"].join("-") },
    fetchImpl,
    timeoutMs: 5_000,
  });
  assert.equal(openaiRes.status, "ok");
  assert.deepEqual(openaiRes.models.map((m) => m.providerModel), ["gpt-6.3-sol"]);

  const orRes = await createOpenRouterAdapter().discover({
    env: { MODEL_REGISTRY_ENABLE_OPENROUTER: "1" },
    fetchImpl,
    timeoutMs: 5_000,
  });
  assert.equal(orRes.status, "ok");
  assert.equal(orRes.models[0].vision, true);
  assert.equal(orRes.models[0].pdfNative, true);
  assert.equal(orRes.models[0].structuredOutput, "native_json_schema");
  assert.equal(orRes.models[0].pricing?.inputPerMTok, 2);

  const pplxRes = await createPerplexityAdapter().discover({
    env: { PERPLEXITY_API_KEY: "pplx-testsecret1234567890" },
    fetchImpl,
    timeoutMs: 5_000,
  });
  assert.equal(pplxRes.status, "ok");
  assert.equal(pplxRes.models[0].reasoning, true);

  const cohereRes = await createCohereAdapter().discover({
    env: { COHERE_API_KEY: "co_testsecret1234567890" },
    fetchImpl,
    timeoutMs: 5_000,
  });
  assert.equal(cohereRes.status, "ok");
  assert.equal(cohereRes.models[0].structuredOutput, "native_json_schema");

  const customRes = await createCustomEndpointAdapter().discover({
    env: { OLLAMA_BASE_URL: "http://127.0.0.1:11434" },
    fetchImpl,
    timeoutMs: 5_000,
  });
  assert.equal(customRes.status, "ok");
  assert.equal(customRes.models[0].providerModel, "ollama/qwen3-coder:32b");
});

test("unconfigured adapters short-circuit with zero fetch calls and errors never leak secrets", async () => {
  let called = 0;
  const fakeOpenAi = ["sk", "proj", "SHOULDNOTLEAK1234567890"].join("-");
  const fakeAnthropic = ["sk", "ant", "SECRET9999999999"].join("-");
  const fetchImpl: typeof fetch = async () => {
    called += 1;
    throw new Error(`Bearer ${fakeOpenAi} failed with x-api-key: ${fakeAnthropic}`);
  };

  const unconfigured = await createOpenAICompatAdapter("openai").discover({
    env: {},
    fetchImpl,
    timeoutMs: 5_000,
  });
  assert.equal(unconfigured.status, "unconfigured");
  assert.equal(called, 0);

  const failed = await createOpenAICompatAdapter("openai").discover({
    env: { OPENAI_API_KEY: fakeOpenAi },
    fetchImpl,
    timeoutMs: 5_000,
  });
  assert.equal(failed.status, "error");
  assert.equal(failed.errorCode, "sync_failed");
  assert.equal(containsSecretLeak(JSON.stringify(failed)), false);

  const redacted = redactSecrets(
    `Authorization: Bearer ${["sk", "proj", "SecretToken1234567890"].join("-")} https://api.test.com/v1?api_key=${["AIza", "SyFakeKey1234567890123456"].join("")}`,
  );
  assert.equal(containsSecretLeak(redacted), false);
  assert.equal(sanitizeEndpointUrl("https://api.example.com/v1/models?key=secret123"), "https://api.example.com/v1/models");

  const scrubbed = redactObject({
    apiKey: ["sk", "ant", "123456789012345678"].join("-"),
    nested: { msg: `Bearer ${["sk", "proj", "9999999999999999"].join("-")}` },
  });
  assert.equal(scrubbed.apiKey, "[REDACTED]");
  assert.equal(containsSecretLeak(JSON.stringify(scrubbed)), false);
});
