import { attachedFileText, pdfAttachmentFallbackNote } from "@/lib/attachment-context";
import { canInlineDocument, isPdfAttachment, oversizeDocumentNote } from "@/lib/attachment-bytes";
import { REASONING_TIERS, clampReasoningEffort, reasoningCaps } from "@/lib/model-metrics";
import { googleNativeBaseUrl, normalizeProviderKey, providerApiKey } from "@/lib/providers";
import type { McpFunctionTool } from "@/lib/mcp";
import type { ModelInfo } from "@/lib/models";
import { portableSchemaIssues, portableToGemini, sanitizeForGeminiJsonSchema } from "@/lib/tools/schema";
import type { PortableSchema, ResolvedTool } from "@/lib/tools/types";
import type { ReasoningEffort } from "@/types/chat";
import type { ClientSource } from "@/types/chat";
import type { MessageForModel } from "@/types/llm";

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/gif", "image/webp"];

/**
 * `thoughtSignature` is an opaque token Gemini 3 returns on the parts it
 * reasoned with (always on a `functionCall`, sometimes on text). It has to be
 * echoed back VERBATIM in history or the next request fails with
 * `400 INVALID_ARGUMENT … missing thought_signature`. The union could not even
 * represent the field before, so the tool loop dropped it on every replay.
 */
export type GeminiPart =
  | { text: string; thought?: boolean; thoughtSignature?: string }
  | { inlineData: { mimeType: string; data: string } }
  | { functionCall: { id?: string; name: string; args: Record<string, unknown> }; thoughtSignature?: string }
  | { functionResponse: GeminiFunctionResponse };

/**
 * One tool result as Gemini takes it back (SPEC §5.3 items 1, 3, 4).
 *
 * `id` echoes the `functionCall.id` it answers, when Gemini sent one (RC-13).
 * `response` is `{ result }` for a success and `{ error: { code, message } }`
 * for a failure — Google's documented shape, so the model reads a failure as
 * one. `parts` carries a tool's pictures as inline data on Gemini 3, which
 * takes multimodal function responses; older models get them in a separate
 * user turn instead.
 */
export interface GeminiFunctionResponse {
  id?: string;
  name: string;
  response: Record<string, unknown>;
  parts?: Array<{ inlineData: { mimeType: string; data: string } }>;
}

export const MAX_GEMINI_TOOL_ROUNDS = 6;

export type GeminiContent = {
  role: "user" | "model";
  parts: GeminiPart[];
};

const BINARY_ATTACHMENT_LOOKBACK = 8;

export type AttachmentBytesFetcher = (storageKey: string) => Promise<{ bytes: Uint8Array }>;

async function defaultStorageFetcher(storageKey: string): Promise<{ bytes: Uint8Array }> {
  const { getObjectBytes } = await import("@/lib/storage");
  return getObjectBytes(storageKey);
}

/** Convert persisted messages (+ attachments) into Gemini contents payload. */
export async function toGeminiContents(
  history: MessageForModel[],
  vision: boolean,
  fetchBytes: AttachmentBytesFetcher = defaultStorageFetcher,
  /** Per-file text ceiling, from the model's own context window. */
  attachmentTextMaxChars?: number
): Promise<GeminiContent[]> {
  const contents: GeminiContent[] = [];
  const binaryFrom = Math.max(
    0,
    Math.floor((history.length - BINARY_ATTACHMENT_LOOKBACK) / BINARY_ATTACHMENT_LOOKBACK) *
      BINARY_ATTACHMENT_LOOKBACK
  );

  for (let i = 0; i < history.length; i++) {
    const msg = history[i];
    if (msg.role === "SYSTEM") continue;
    const role = msg.role === "ASSISTANT" ? "model" : "user";
    const parts: GeminiPart[] = [];

    if (msg.content.trim()) {
      parts.push({ text: msg.content });
    }

    const embedBinary = i >= binaryFrom;

    for (const att of msg.attachments) {
      try {
        if (att.kind === "IMAGE" && IMAGE_TYPES.includes(att.mimeType)) {
          if (!vision) {
            parts.push({ text: `[Image "${att.fileName}" shared — this model cannot view images.]` });
          } else if (!embedBinary) {
            parts.push({ text: `[Image "${att.fileName}" shared earlier in the conversation.]` });
          } else {
            const { bytes } = await fetchBytes(att.storageKey);
            parts.push({
              inlineData: {
                mimeType: att.mimeType,
                data: Buffer.from(bytes).toString("base64"),
              },
            });
          }
        } else if (isPdfAttachment(att)) {
          if (!embedBinary && att.extractedText) {
            parts.push({ text: attachedFileText(att.fileName, att.extractedText, { sharedEarlier: true, maxChars: attachmentTextMaxChars }) });
          } else if (!embedBinary) {
            parts.push({ text: `[PDF "${att.fileName}" shared earlier in the conversation.]` });
          } else {
            const { bytes } = await fetchBytes(att.storageKey);
            // See the same guard in the Anthropic adapter: an oversized inline
            // document fails the turn, not just the file.
            if (canInlineDocument(bytes.byteLength)) {
              parts.push({
                inlineData: {
                  mimeType: "application/pdf",
                  data: Buffer.from(bytes).toString("base64"),
                },
              });
            } else {
              if (att.extractedText) {
                parts.push({ text: attachedFileText(att.fileName, att.extractedText, { maxChars: attachmentTextMaxChars }) });
              }
              parts.push({ text: oversizeDocumentNote(att.fileName, bytes.byteLength, !!att.extractedText) });
            }
          }
        } else if (att.extractedText) {
          parts.push({ text: attachedFileText(att.fileName, att.extractedText, { maxChars: attachmentTextMaxChars }) });
        } else {
          const note =
            att.mimeType === "application/pdf"
              ? ` ${pdfAttachmentFallbackNote(att.parserState)}`
              : att.kind === "IMAGE" && !vision
              ? " This model cannot view images."
              : " This attachment has no extracted text.";
          parts.push({ text: `[Attached file "${att.fileName}" (${att.mimeType}).${note}]` });
        }
      } catch {
        parts.push({ text: `[Attachment "${att.fileName}" could not be loaded.]` });
      }
    }

    if (parts.length === 0) {
      parts.push({ text: "(no content)" });
    }
    contents.push({ role, parts });
  }

  return contents;
}

const GROUNDING_REDIRECT = /^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//i;

/** Resolve Gemini vertex search redirects to final publisher URLs. */
export async function resolveGroundingUrls(list: ClientSource[]): Promise<ClientSource[]> {
  const needsResolving = list.some((s) => GROUNDING_REDIRECT.test(s.url));
  if (!needsResolving) return list;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 6_000);
  try {
    return await Promise.all(
      list.map(async (s) => {
        if (!GROUNDING_REDIRECT.test(s.url)) return s;
        try {
          const res = await fetch(s.url, { method: "HEAD", redirect: "follow", signal: ctrl.signal });
          const finalUrl = res.url;
          if (!finalUrl || GROUNDING_REDIRECT.test(finalUrl)) return s;
          return { ...s, url: finalUrl };
        } catch {
          return s;
        }
      })
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Map reasoning effort to Gemini thinkingBudget tokens. */
export function geminiThinkingBudget(
  model: ModelInfo,
  effort?: ReasoningEffort | null
): number | undefined {
  if (!model.reasoning) return undefined;
  const caps = reasoningCaps(model);
  if (!effort) {
    if (caps.canDisable) return 0;
    return undefined;
  }
  switch (effort) {
    case "minimal":
      return 1024;
    case "low":
      return 2048;
    case "medium":
      return 8192;
    case "high":
      return 16384;
    case "xhigh":
      return 24576;
    case "max":
      return 32768;
    default:
      return undefined;
  }
}

export type GeminiThinkingLevel = "MINIMAL" | "LOW" | "MEDIUM" | "HIGH" | "XHIGH";

export type GeminiThinkingConfig =
  | { includeThoughts: true; thinkingLevel: GeminiThinkingLevel }
  | { includeThoughts: true; thinkingBudget: number }
  | { includeThoughts: true };

/** Gemini 3+ (including named Gemini Helium) speaks `thinkingLevel`; 2.5 and earlier speak `thinkingBudget`. */
export function isGemini3OrLater(model: Pick<ModelInfo, "providerModel">): boolean {
  const providerModel = model.providerModel.replace(/^models\//, "");
  if (/^gemini-helium(?:[.\-]|$)/i.test(providerModel)) return true;
  const match = /^gemini-(\d+)(?:[.\-]|$)/.exec(providerModel);
  return match !== null && Number(match[1]) >= 3;
}

/**
 * Map one clamped tier onto the level Google spells it with.
 *
 * Only tiers a model's `reasoningCaps` declares can arrive here —
 * `clampReasoningEffort` already reduces anything else to that model's declared
 * default — so the catalog stays the single per-model source of truth about
 * which levels exist. `xhigh`/`max` are not Gemini levels at all and collapse
 * to the deepest one that is.
 */
function geminiLevelFor(tier: Exclude<ReasoningEffort, null>): GeminiThinkingLevel {
  switch (tier) {
    case "minimal":
      return "MINIMAL";
    case "low":
      return "LOW";
    case "medium":
      return "MEDIUM";
    case "xhigh":
      return "XHIGH";
    default:
      return "HIGH";
  }
}

/** The provider-native Gemini thinking object for Juno's GenerateContent path. */
export function geminiThinkingConfig(
  model: ModelInfo,
  effort?: ReasoningEffort | null,
): GeminiThinkingConfig | undefined {
  if (!model.reasoning) return undefined;
  const clamped = clampReasoningEffort(model, effort ?? null);

  // Gemini 3+ accepts provider-native thinking levels. Sending the legacy
  // token budget to these models can end a stream after thought tokens without
  // a final answer. Thought parts are omitted unless includeThoughts is true.
  if (isGemini3OrLater(model)) {
    // NO TIER MEANS NO TIER. The old `else` branch turned every unmapped value
    // — including `null`, i.e. "the catalog declares no ladder for this id" —
    // into MEDIUM, which (a) defeated the deliberate fail-closed
    // `caps([], false)` for discovered Gemini models (model-metrics.ts) and
    // (b) sent MEDIUM to ids that only accept low|high (Gemini 3 Pro answers
    // `400 INVALID_ARGUMENT Thinking level MEDIUM is not supported for this
    // model`). Omitting the level asks Google for its own per-model default,
    // which is the only correct request for "no preference".
    if (!clamped) return { includeThoughts: true };
    return { includeThoughts: true, thinkingLevel: geminiLevelFor(clamped) };
  }

  const thinkingBudget = geminiThinkingBudget(model, clamped);
  return thinkingBudget === undefined ? { includeThoughts: true } : { includeThoughts: true, thinkingBudget };
}

/**
 * Build the native GenerateContent configuration in one place. Gemini 3.x
 * rejects legacy sampling knobs and token budgets that older adapters often
 * sent by default, so keep its payload deliberately small and provider-native.
 */
export function geminiGenerationConfig(
  model: ModelInfo,
  maxOutputTokens: number,
  effort?: ReasoningEffort | null,
): Record<string, unknown> {
  const config: Record<string, unknown> = { maxOutputTokens };
  const thinkingConfig = geminiThinkingConfig(model, effort);
  if (thinkingConfig !== undefined) config.thinkingConfig = thinkingConfig;
  return config;
}

/**
 * The generation config for a CONTINUATION pass — the same reply, resumed.
 *
 * ONE THING CHANGES, and it is the whole point: thinking drops to this model's
 * floor. On Gemini 3 `maxOutputTokens` is a combined budget for thinking and
 * answer, and the model expands its thinking to fill very nearly all of it, so
 * a turn at HIGH can spend 59k of 65,536 reasoning and write the answer in what
 * is left. The reasoning for THIS answer has already been done — its conclusion
 * is in the partial answer the continuation is handed — so a second pass at the
 * same level buys nothing and re-loses the same budget, which is precisely why
 * pressing Continue by hand loops (see `geminiShouldContinue`). At the floor,
 * almost the entire ceiling goes to prose.
 *
 * NOT `clampReasoningEffort(model, "minimal")`, which looks like the same thing
 * and is not: a model that does not declare `minimal` gets its DEFAULT back
 * from that function, and for a Gemini 3 id accepting only low|high the default
 * is `high` — so the continuation would think its way to the ceiling again, and
 * the fix would quietly do nothing. The floor is read off the model's own
 * declared ladder instead.
 */
export function geminiContinuationConfig(
  model: ModelInfo,
  maxOutputTokens: number,
): Record<string, unknown> {
  const config: Record<string, unknown> = { maxOutputTokens };
  if (!model.reasoning) return config;

  const caps = reasoningCaps(model);
  // An on/off model has no floor to drop to; leaving its thinking as the turn
  // asked for it is the only honest option.
  if (caps.onOff) {
    const thinkingConfig = geminiThinkingConfig(model, null);
    if (thinkingConfig !== undefined) config.thinkingConfig = thinkingConfig;
    return config;
  }

  // REASONING_TIERS is the ladder in order, so the first match is the floor.
  const floor = REASONING_TIERS.find((tier) => caps.tiers.includes(tier));

  if (isGemini3OrLater(model)) {
    // No declared ladder means no business naming a level: Google's own
    // per-model default is the only correct request for "no preference", and an
    // unsupported level is a 400 that costs the reader the REST of their answer
    // rather than shortening it.
    config.thinkingConfig = floor
      ? { includeThoughts: true, thinkingLevel: geminiLevelFor(floor) }
      : { includeThoughts: true };
    return config;
  }

  // 2.5 and earlier take a numeric budget, so "off" is expressible — and it is
  // better than a small budget, because nothing is left to re-derive.
  const budget = caps.canDisable ? 0 : floor ? geminiThinkingBudget(model, floor) : undefined;
  config.thinkingConfig =
    budget === undefined ? { includeThoughts: true } : { includeThoughts: true, thinkingBudget: budget };
  return config;
}

/** `models/<id>`, the path segment Google's REST surface addresses a model by. */
export function geminiModelPath(model: Pick<ModelInfo, "providerModel">): string {
  return model.providerModel.startsWith("models/") ? model.providerModel : `models/${model.providerModel}`;
}

/**
 * The native endpoint for one Gemini method.
 *
 * Built from `googleNativeBaseUrl()` rather than a hardcoded host so a regional
 * or proxied deployment cannot end up probing one host and chatting with
 * another — which is exactly what `GOOGLE_BASE_URL` did while the health probe,
 * discovery and the capability probe read it and this adapter did not.
 */
export function geminiEndpoint(
  model: Pick<ModelInfo, "providerModel">,
  method: "streamGenerateContent" | "generateContent",
  baseUrl: string = googleNativeBaseUrl(),
): string {
  const base = baseUrl.replace(/\/+$/, "");
  const query = method === "streamGenerateContent" ? "?alt=sse" : "";
  return `${base}/${geminiModelPath(model)}:${method}${query}`;
}

export type GeminiTool =
  | { functionDeclarations: Array<Record<string, unknown>> }
  | { google_search: Record<string, never> };

/**
 * One function as a Gemini declaration, judged by its schema alone: inside the
 * portable subset it rides on `parameters`; anything else (a connector's own
 * schema, vendor keys such as `x-mcp-header`) on `parametersJsonSchema`, cut
 * to Google's documented subset, because `parameters` 400s on unknown keys.
 */
export function geminiDeclarationForFunction(fn: {
  name: string;
  description?: string;
  parameters?: unknown;
}): Record<string, unknown> {
  const parameters = fn.parameters ?? { type: "object", properties: {} };
  const description = fn.description ?? "";
  return portableSchemaIssues(parameters).length === 0
    ? { name: fn.name, description, parameters: portableToGemini(parameters as unknown as PortableSchema) }
    : { name: fn.name, description, parametersJsonSchema: sanitizeForGeminiJsonSchema(parameters) };
}

/**
 * The turn's tools as Gemini function declarations (SPEC §5.3 item 2, RC-4).
 *
 * Two kinds of schema, two fields, never both on one declaration. Juno's own
 * specs are in the portable subset, which Gemini's OpenAPI-flavoured
 * `parameters` accepts as it is. A connector's schema is whatever its server
 * wrote — `$schema`, `$ref`, `oneOf`, `additionalProperties` — and `parameters`
 * rejects most of that, which failed the whole turn before the model saw a
 * word; it goes to `parametersJsonSchema`, cut to Google's documented subset.
 * A Juno spec that somehow left the subset takes the connector path rather than
 * the 400.
 */
export function geminiFunctionDeclarations(toolset: {
  tools: readonly McpFunctionTool[];
  resolve?(name: string): Pick<ResolvedTool, "origin"> | undefined;
}): Array<Record<string, unknown>> {
  return toolset.tools.map((tool) => {
    const { name, description, parameters } = tool.function;
    const juno = toolset.resolve?.(name)?.origin === "juno" && portableSchemaIssues(parameters).length === 0;
    return juno
      ? { name, description: description ?? "", parameters: portableToGemini(parameters as unknown as PortableSchema) }
      : { name, description: description ?? "", parametersJsonSchema: sanitizeForGeminiJsonSchema(parameters) };
  });
}

/**
 * Which tools ride on one request.
 *
 * `google_search` is a SERVER-side tool that resolves inside one request, so it
 * rides on every request that asked for search — including the single request
 * of a turn with no function tools, where it used to be dropped because that
 * request was also the final one.
 *
 * Gemini 3 combines built-in tools with function declarations; Gemini 2.5 and
 * earlier reject the combination. There the FUNCTIONS win (SPEC §5.3 item 6):
 * chat never asks for both on those models — they have no native search in
 * the capability record and get Juno's `web_search` instead — and a caller that
 * does ask keeps its tools rather than silently losing every one of them to
 * the search (RC-4).
 *
 * The final request keeps its declarations and turns them off through
 * `geminiToolConfig`: withholding them while the history holds `functionCall`
 * parts risks `UNEXPECTED_TOOL_CALL`. `withholdDeclarations` is the fallback
 * for a model that rejects mode `NONE` (probe P2).
 */
export function geminiToolsPayload(input: {
  model: Pick<ModelInfo, "providerModel">;
  functionDeclarations?: Array<Record<string, unknown>>;
  webSearch?: boolean;
  withholdDeclarations?: boolean;
  isFinalRound?: boolean;
}): GeminiTool[] {
  const withhold = input.withholdDeclarations || input.isFinalRound;
  const declarations = withhold ? [] : input.functionDeclarations ?? [];
  const functionTools: GeminiTool[] = declarations.length > 0 ? [{ functionDeclarations: declarations }] : [];
  const searchTools: GeminiTool[] = input.webSearch ? [{ google_search: {} }] : [];
  if (functionTools.length === 0 || searchTools.length === 0) return [...functionTools, ...searchTools];
  return isGemini3OrLater(input.model) ? [...functionTools, ...searchTools] : functionTools;
}

/**
 * `toolConfig` for one request: mode `NONE` on the final request, which keeps
 * the declarations the history refers to while forbidding a new call (SPEC
 * §4.6). Absent otherwise — Google's default is `AUTO`.
 */
export function geminiToolConfig(input: { final: boolean; declarations: boolean }): Record<string, unknown> | undefined {
  if (!input.final || !input.declarations) return undefined;
  return { functionCallingConfig: { mode: "NONE" } };
}

/**
 * Structured output for a tool-less call (SPEC §5.0 `responseSchema`): Gemini
 * constrains the reply itself, so the schema goes into the generation config
 * and the answer streams as JSON text.
 */
export function geminiStructuredConfig(schema: PortableSchema): Record<string, unknown> {
  // The portable subset is JSON Schema already, which is what `responseJsonSchema` takes.
  return { responseMimeType: "application/json", responseJsonSchema: JSON.parse(JSON.stringify(schema)) as Record<string, unknown> };
}

/** The exact JSON body the native adapter POSTs. Pure, so a test can pin it. */
export function geminiRequestBody(input: {
  contents: GeminiContent[];
  generationConfig: Record<string, unknown>;
  system?: string;
  tools?: GeminiTool[];
  toolConfig?: Record<string, unknown>;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    contents: input.contents,
    generationConfig: input.generationConfig,
  };
  if (input.system?.trim()) body.systemInstruction = { parts: [{ text: input.system }] };
  if (input.tools && input.tools.length > 0) body.tools = input.tools;
  if (input.toolConfig && input.tools?.some((tool) => "functionDeclarations" in tool)) body.toolConfig = input.toolConfig;
  return body;
}

/**
 * Every Google credential this deployment knows, most-canonical first.
 *
 * EVERY candidate is normalised the way `providers.ts` normalises the primary
 * one (trim, strip one layer of quotes, drop CR/LF). Reading the aliases raw
 * from `process.env` produced a SECOND, malformed variant of the same key that
 * `new Set` could not collapse — and `gemini-network.ts` rotates keys on an
 * auth failure, so a key stored with its quotes gave Juno two "different"
 * credentials, one of which could only ever 401.
 */
export function getGoogleApiKeys(): string[] {
  const candidates = [
    providerApiKey("google"),
    normalizeProviderKey(process.env.GOOGLE_API_KEY),
    normalizeProviderKey(process.env.GEMINI_LIVE_API_KEY),
    normalizeProviderKey(process.env.GEMINI_API_KEY),
  ].filter((k): k is string => typeof k === "string" && k.length > 0);
  return [...new Set(candidates)];
}
