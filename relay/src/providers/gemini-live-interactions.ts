import WebSocket from "ws";
import type {
  ProviderEvents,
  SessionEstablished,
  VoiceProviderSession,
  VoiceSessionSeed,
} from "./types.js";
import { requiredEnv } from "./types.js";
import { providerText, withToolsLimit, withWebSearchLimit } from "../voice-context.js";
import type { VoiceDelegate, VoiceReasoningEffort, VoiceToolDeclaration } from "../protocol.js";
import {
  askGeminiDelegate,
  geminiVoicePlan,
  GEMINI_DELEGATE_DECLARATION,
  GEMINI_DELEGATE_FUNCTION,
} from "./gemini-delegate.js";
import {
  GeminiLiveSession,
  GEMINI_LIVE_DUPLEX_MODEL,
  GEMINI_LIVE_MODEL,
  redactKey,
} from "./gemini-live.js";

const DEFAULT_INTERACTIONS_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/v1beta/interactions/live";

/** 200 ms of silent 16 kHz 16-bit mono PCM for Duplex 1 WebSocket keepalive. */
const ZERO_PCM_16K_200MS_B64 = Buffer.alloc(16000 * 0.2 * 2).toString("base64");
const KEEPALIVE_INTERVAL_MS = 250;
const KEEPALIVE_IDLE_THRESHOLD_MS = 220;

function restBase(): string {
  return (process.env.RELAY_GEMINI_REST_URL || "https://generativelanguage.googleapis.com").replace(/\/+$/, "");
}

function interactionsWsUrl(): string {
  return process.env.RELAY_GEMINI_INTERACTIONS_WS_URL || DEFAULT_INTERACTIONS_WS_URL;
}

/** Discard empty or <= 4-byte all-zero leading PCM chunks before playback/metering. */
function isTinyLeadingZeroPcm(pcm: Buffer): boolean {
  if (pcm.length === 0) return true;
  if (pcm.length > 4) return false;
  for (let i = 0; i < pcm.length; i++) {
    if (pcm[i] !== 0) return false;
  }
  return true;
}

function toInteractionsThinkingLevel(effort: VoiceReasoningEffort): "low" | "medium" | "high" {
  if (effort === "low") return "low";
  if (effort === "medium") return "medium";
  return "high";
}

function buildSystemInstruction(
  seed: VoiceSessionSeed,
  declaredTools: VoiceToolDeclaration[],
  delegateWebSearch: boolean
): string {
  const base = declaredTools.length
    ? withToolsLimit(seed.instructions, seed.toolInstructions, { delegateSearches: delegateWebSearch })
    : delegateWebSearch
      ? withWebSearchLimit(seed.instructions)
      : seed.instructions;
  const prior = seed.transcript
    .filter((t) => t.text.trim())
    .map((t) => `${t.role === "assistant" ? "Assistant" : "User"}: ${providerText(t.text, t.context)}`)
    .join("\n");
  return prior ? `${base}\n\nRecent conversation context:\n${prior}` : base;
}

function buildInteractionTools(declaredTools: VoiceToolDeclaration[]): Array<Record<string, unknown>> {
  return [
    {
      type: "function",
      name: GEMINI_DELEGATE_FUNCTION,
      description: GEMINI_DELEGATE_DECLARATION.description,
      parameters: {
        type: "object",
        properties: {
          question: {
            type: "string",
            description: GEMINI_DELEGATE_DECLARATION.parameters.properties.question.description,
          },
          context: {
            type: "string",
            description: GEMINI_DELEGATE_DECLARATION.parameters.properties.context.description,
          },
        },
        required: ["question"],
      },
    },
    ...declaredTools.map((tool) => ({
      type: "function",
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    })),
  ];
}

/**
 * Gemini Live Interactions API (`v1beta`) WebSocket transport for
 * `gemini-live-duplex-1` (full-duplex overlapping audio & video).
 *
 * Google rejects `gemini-live-duplex-1` on `BidiGenerateContent`. This adapter:
 * 1. Creates a live interaction via `POST /v1beta/interactions` (`store: false`,
 *    lowercase `thinking_level`, array `speech_config`).
 * 2. Connects `wss://generativelanguage.googleapis.com/ws/v1beta/interactions/live`
 *    with `x-goog-api-key` and sends `interaction.connect`.
 * 3. Streams 16 kHz PCM via `input.audio.append` (plus 200 ms zero-PCM keepalive
 *    during quiet/mute gaps so full-duplex inference never stalls or hits the 60 s
 *    idle timeout) and 1 FPS JPEGs via `input.video.append`.
 * 4. Handles `output.audio.append` (24 kHz PCM), `output.transcript.*`,
 *    `function_call` -> `function_result`, and `interaction.requires_reconnection`.
 * 5. Gracefully falls back to `gemini-live-1` on `BidiGenerateContent` if the
 *    Interactions endpoint returns 404/400/unsupported or fails initial setup.
 */
export class GeminiLiveInteractionsSession implements VoiceProviderSession {
  readonly provider = "gemini" as const;
  private ws: WebSocket | null = null;
  private events: ProviderEvents | null = null;
  private interactionId: string | null = null;
  private closedByUs = false;
  private reconnecting = false;
  private assistantSpeaking = false;
  private hasEmittedAudioInTurn = false;
  private suppressAssistantOutput = false;
  private connectResolve: (() => void) | null = null;
  private connectReject: ((err: Error) => void) | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private lastAudioSentAtMs = 0;
  private readonly transcriptRoles = new Map<string, "user" | "assistant">();
  private readonly anchoredUserTranscripts = new Set<string>();
  private readonly pendingDelegations = new Map<string, AbortController>();
  private declaredTools: VoiceToolDeclaration[] = [];

  private fallback: VoiceProviderSession | null = null;
  private fallbackNotice: string | undefined;

  private readonly effort: VoiceReasoningEffort;
  private readonly thinking: boolean;
  private readonly duplexThinkingLevel: "low" | "medium" | "high";
  private readonly delegate: VoiceDelegate;
  private readonly model: string;
  private readonly fallbackFactory: () => VoiceProviderSession;

  constructor(
    options: {
      effort?: VoiceReasoningEffort;
      thinking?: boolean;
      model?: string;
      fallbackFactory?: () => VoiceProviderSession;
    } = {}
  ) {
    this.effort = options.effort ?? (options.thinking === true ? "medium" : "low");
    const plan = geminiVoicePlan(this.effort);
    this.thinking = plan.thinking;
    this.duplexThinkingLevel = toInteractionsThinkingLevel(this.effort);
    this.delegate = plan.delegate;
    this.model = options.model || GEMINI_LIVE_DUPLEX_MODEL;
    this.fallbackFactory =
      options.fallbackFactory ??
      (() => new GeminiLiveSession({ effort: this.effort, thinking: this.thinking, model: GEMINI_LIVE_MODEL }));
  }

  established(): SessionEstablished {
    if (this.fallback) {
      const answered = this.fallback.established?.() ?? { thinking: this.thinking, model: GEMINI_LIVE_MODEL };
      return {
        ...answered,
        ...(this.fallbackNotice ? { notice: this.fallbackNotice } : {}),
      };
    }
    return {
      thinking: this.thinking,
      model: this.model,
      effort: this.effort,
      delegate: this.delegate,
      tools: this.declaredTools.length,
    };
  }

  async connect(seed: VoiceSessionSeed, events: ProviderEvents): Promise<void> {
    this.events = events;
    this.declaredTools = events.onToolCall
      ? (seed.tools ?? []).filter((tool) => tool.name !== GEMINI_DELEGATE_FUNCTION)
      : [];

    try {
      const key = process.env.GEMINI_LIVE_API_KEY || requiredEnv("GOOGLE_API_KEY");
      this.interactionId = await this.createInteraction(key, seed);
      await this.openSocket(key, this.interactionId);
      this.startKeepalive();
    } catch (err) {
      await this.teardownLiveSocket();
      const reason = redactKey(err instanceof Error ? err.message : String(err))
        .replace(/\r/g, "")
        .replace(/\n/g, " ");
      console.error("[gemini-live-interactions] duplex unavailable, falling back to gemini-live-1:", reason);

      const fallback = this.fallbackFactory();
      await fallback.connect(seed, events);
      this.fallback = fallback;
      this.fallbackNotice =
        "Gemini Live 1 Duplex is unavailable on this key right now, so this call is running on Gemini Live 1.";
    }
  }

  private async createInteraction(key: string, seed: VoiceSessionSeed): Promise<string> {
    const systemInstruction = buildSystemInstruction(seed, this.declaredTools, this.delegate.webSearch);
    const tools = buildInteractionTools(this.declaredTools);
    const res = await fetch(`${restBase()}/v1beta/interactions`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        store: false,
        system_instruction: systemInstruction,
        tools,
        generation_config: {
          thinking_level: this.duplexThinkingLevel,
          speech_config: [{ voice: seed.voice || "Fola", language: "en-US" }],
        },
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      throw new Error(
        `POST /v1beta/interactions failed (${res.status} ${res.statusText}): ${redactKey(text).replace(/\s+/g, " ").slice(0, 200)}`
      );
    }
    const parsed = JSON.parse(text) as { id?: string };
    if (!parsed.id) throw new Error("POST /v1beta/interactions returned 200 without an interaction id");
    return parsed.id;
  }

  private async openSocket(key: string, interactionId: string): Promise<void> {
    const ws = new WebSocket(interactionsWsUrl(), {
      headers: { "x-goog-api-key": key },
    });
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("gemini live interactions connect timed out")), 15_000);
      ws.once("open", () => {
        clearTimeout(timer);
        resolve();
      });
      ws.once("error", (err: Error) => {
        clearTimeout(timer);
        reject(new Error(redactKey(err.message)));
      });
    });

    ws.on("message", (data) => this.handleMessage(data));
    ws.on("close", (code, reason) => {
      if (this.ws === ws) this.stopKeepalive();
      const detail = reason?.toString() || "";
      if (detail) console.error("[gemini-live-interactions] closed", code, detail.slice(0, 300));
      if (!this.closedByUs && !this.reconnecting && this.ws === ws) {
        if (detail) this.events?.onError(`gemini duplex closed (${code}): ${detail.slice(0, 200)}`);
        this.events?.onClosed("provider");
      }
    });
    ws.on("error", (err) => {
      if (this.ws === ws && !this.connectReject) {
        this.events?.onError(`gemini duplex: ${redactKey(err.message)}`);
      }
    });

    const connected = new Promise<void>((resolve, reject) => {
      let settle = (err?: Error) => {
        void err;
      };
      const onClose = (code: number, reason: Buffer) => {
        const detail = reason?.toString().trim().slice(0, 200);
        settle(
          new Error(
            `gemini live interactions closed during connect (${code}${detail ? `: ${detail}` : ""}) for model "${this.model}"`
          )
        );
      };
      const onError = (err: Error) => settle(new Error(`gemini live interactions connect failed: ${redactKey(err.message)}`));
      const timer = setTimeout(
        () => settle(new Error(`gemini live interactions connect timed out after 15s (model "${this.model}")`)),
        15_000
      );
      settle = (err?: Error) => {
        clearTimeout(timer);
        ws.off("close", onClose);
        ws.off("error", onError);
        this.connectResolve = null;
        this.connectReject = null;
        if (err) reject(err);
        else resolve();
      };
      ws.on("close", onClose);
      ws.on("error", onError);
      this.connectResolve = () => settle();
      this.connectReject = (err: Error) => settle(err);
    });

    this.send({
      event_type: "interaction.connect",
      interaction_id: interactionId,
    });

    await connected;
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    this.lastAudioSentAtMs = Date.now();
    this.keepaliveTimer = setInterval(() => {
      if (this.closedByUs || this.reconnecting) return;
      const ws = this.ws;
      if (!ws || ws.readyState !== WebSocket.OPEN) return;
      if (Date.now() - this.lastAudioSentAtMs < KEEPALIVE_IDLE_THRESHOLD_MS) return;
      try {
        ws.send(JSON.stringify({ event_type: "input.audio.append", data: ZERO_PCM_16K_200MS_B64 }));
        this.lastAudioSentAtMs = Date.now();
      } catch {
        this.stopKeepalive();
      }
    }, KEEPALIVE_INTERVAL_MS);
    this.keepaliveTimer.unref?.();
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private async teardownLiveSocket(): Promise<void> {
    this.stopKeepalive();
    const ws = this.ws;
    this.ws = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      ws.close();
    }
  }

  sendAudio(pcm16k: Buffer): void {
    if (this.fallback) {
      this.fallback.sendAudio(pcm16k);
      return;
    }
    this.lastAudioSentAtMs = Date.now();
    this.send({ event_type: "input.audio.append", data: pcm16k.toString("base64") });
    this.events?.onUsage({ audioInSec: pcm16k.length / 2 / 16000 });
  }

  sendText(text: string): void {
    if (this.fallback) {
      this.fallback.sendText(text);
      return;
    }
    // gemini-live-duplex-1 does not support mid-session discrete `input` turns;
    // only send discrete text input on non-duplex Live Interactions models.
    if (this.model === GEMINI_LIVE_DUPLEX_MODEL) return;
    this.send({
      event_type: "input",
      content: [{ type: "text", text }],
      mode: "immediate",
    });
  }

  sendVideoFrame(jpeg: Buffer): void {
    if (this.fallback) {
      this.fallback.sendVideoFrame(jpeg);
      return;
    }
    this.send({
      event_type: "input.video.append",
      data: jpeg.toString("base64"),
      mime_type: "image/jpeg",
    });
  }

  interrupt(): void {
    if (this.fallback) {
      this.fallback.interrupt();
      return;
    }
    // Duplex 1 handles full-duplex overlap natively without output.interrupted;
    // locally silence the turn when the caller explicitly hits Stop/Mute.
    if (this.assistantSpeaking) {
      this.suppressAssistantOutput = true;
      this.assistantSpeaking = false;
      this.hasEmittedAudioInTurn = false;
      this.events?.onTurn("end");
    }
    this.events?.onInterrupted();
  }

  async close(): Promise<void> {
    this.closedByUs = true;
    this.stopKeepalive();
    for (const controller of this.pendingDelegations.values()) controller.abort();
    this.pendingDelegations.clear();
    if (this.fallback) {
      const fb = this.fallback;
      this.fallback = null;
      await fb.close();
      return;
    }
    try {
      this.send({ event_type: "interaction.complete" });
    } catch {
      /* socket already closed */
    }
    const ws = this.ws;
    this.ws = null;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
      ws.close();
    }
  }

  private send(obj: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  private handleMessage(data: WebSocket.RawData): void {
    let msg: {
      event_type?: string;
      status?: string;
      data?: string;
      text?: string;
      delta?: string;
      source?: string;
      transcript_id?: string;
      call_id?: string;
      name?: string;
      arguments?: Record<string, unknown> | string;
      usage?: { thought_tokens?: number; thoughts_token_count?: number };
      error?: { code?: string; message?: string } | string;
      message?: string;
    };
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    const ev = this.events;
    if (!ev) return;

    switch (msg.event_type) {
      case "interaction.connected": {
        this.connectResolve?.();
        return;
      }

      case "interaction.requires_reconnection": {
        void this.reconnect();
        return;
      }

      case "interaction.status_update": {
        const thoughts = msg.usage?.thought_tokens ?? msg.usage?.thoughts_token_count;
        if (typeof thoughts === "number" && thoughts > 0) {
          ev.onUsage({ extraCostUsd: (thoughts * 7.5) / 1_000_000 });
        }
        if (msg.status === "idle" && this.assistantSpeaking) {
          this.assistantSpeaking = false;
          this.hasEmittedAudioInTurn = false;
          this.suppressAssistantOutput = false;
          ev.onTurn("end");
        } else if (msg.status === "failed" && !this.closedByUs) {
          ev.onError("gemini duplex interaction failed");
          ev.onClosed("error");
        }
        return;
      }

      case "interaction.completed":
      case "interaction.cancelled": {
        if (!this.closedByUs) ev.onClosed("provider");
        return;
      }

      case "output.audio.start": {
        this.hasEmittedAudioInTurn = false;
        if (!this.suppressAssistantOutput && !this.assistantSpeaking) {
          this.assistantSpeaking = true;
          ev.onTurn("start");
        }
        return;
      }

      case "output.audio.append": {
        if (this.suppressAssistantOutput || !msg.data) return;
        const pcm = Buffer.from(msg.data, "base64");
        if (!this.hasEmittedAudioInTurn && isTinyLeadingZeroPcm(pcm)) return;
        if (pcm.length === 0) return;
        this.hasEmittedAudioInTurn = true;
        if (!this.assistantSpeaking) {
          this.assistantSpeaking = true;
          ev.onTurn("start");
        }
        ev.onAudio(pcm, 24000);
        ev.onUsage({ audioOutSec: pcm.length / 2 / 24000 });
        return;
      }

      case "output.audio.stop": {
        if (this.assistantSpeaking) {
          this.assistantSpeaking = false;
          this.hasEmittedAudioInTurn = false;
          ev.onTurn("end");
        }
        this.suppressAssistantOutput = false;
        return;
      }

      case "output.transcript.start": {
        const id = msg.transcript_id ?? "";
        const role: "user" | "assistant" = msg.source === "user" ? "user" : "assistant";
        if (id) this.transcriptRoles.set(id, role);
        if (role === "user") {
          if (id) this.anchoredUserTranscripts.add(id);
          ev.onUserSpeechStart();
        }
        const text = msg.text ?? msg.delta ?? "";
        if (text && (role === "user" || !this.suppressAssistantOutput)) {
          ev.onTranscript({ role, text, final: false });
        }
        return;
      }

      case "output.transcript.delta": {
        const id = msg.transcript_id ?? "";
        const role: "user" | "assistant" =
          msg.source === "user"
            ? "user"
            : msg.source === "model"
              ? "assistant"
              : this.transcriptRoles.get(id) ?? "assistant";
        if (id && !this.transcriptRoles.has(id)) this.transcriptRoles.set(id, role);
        if (role === "user" && (!id || !this.anchoredUserTranscripts.has(id))) {
          if (id) this.anchoredUserTranscripts.add(id);
          ev.onUserSpeechStart();
        }
        const text = msg.text ?? msg.delta ?? "";
        if (text && (role === "user" || !this.suppressAssistantOutput)) {
          ev.onTranscript({ role, text, final: false });
        }
        return;
      }

      case "output.transcript.stop": {
        const id = msg.transcript_id ?? "";
        const role: "user" | "assistant" =
          msg.source === "user"
            ? "user"
            : msg.source === "model"
              ? "assistant"
              : this.transcriptRoles.get(id) ?? "assistant";
        if (id) {
          this.transcriptRoles.delete(id);
          this.anchoredUserTranscripts.delete(id);
        }
        if (role === "user" || !this.suppressAssistantOutput) {
          ev.onTranscript({ role, text: msg.text ?? "", final: true });
        }
        return;
      }

      case "output.interrupted": {
        ev.onUserSpeechStart();
        const alreadyReported = this.suppressAssistantOutput;
        this.suppressAssistantOutput = false;
        if (this.assistantSpeaking) {
          this.assistantSpeaking = false;
          this.hasEmittedAudioInTurn = false;
          ev.onTurn("end");
        }
        if (!alreadyReported) ev.onInterrupted();
        return;
      }

      case "function_call": {
        void this.handleFunctionCall(msg);
        return;
      }

      case "error": {
        const detail =
          typeof msg.error === "string"
            ? msg.error
            : msg.error?.message || msg.message || msg.error?.code || "unknown error";
        if (this.connectReject) {
          this.connectReject(new Error(`gemini live interactions error: ${redactKey(detail)}`));
          return;
        }
        ev.onError(`gemini duplex: ${redactKey(detail)}`);
        return;
      }

      default:
        return;
    }
  }

  private async handleFunctionCall(call: {
    call_id?: string;
    name?: string;
    arguments?: Record<string, unknown> | string;
  }): Promise<void> {
    const callId = call.call_id ?? "";
    const name = call.name ?? "";
    let args: Record<string, unknown> = {};
    if (typeof call.arguments === "string") {
      try {
        args = JSON.parse(call.arguments) as Record<string, unknown>;
      } catch {
        args = {};
      }
    } else if (call.arguments && typeof call.arguments === "object") {
      args = call.arguments;
    }

    if (name !== GEMINI_DELEGATE_FUNCTION && this.declaredTools.some((tool) => tool.name === name) && this.events?.onToolCall) {
      const controller = new AbortController();
      this.pendingDelegations.set(callId, controller);
      const output = await this.events
        .onToolCall({ id: callId || `${name}:${Date.now()}`, name, arguments: JSON.stringify(args) })
        .catch(() => "The tool could not be reached, so nothing was done.");
      if (!this.pendingDelegations.has(callId) || controller.signal.aborted || this.closedByUs) return;
      this.pendingDelegations.delete(callId);
      this.send({
        event_type: "function_result",
        call_id: callId,
        name,
        is_error: false,
        result: { output },
      });
      return;
    }

    if (name !== GEMINI_DELEGATE_FUNCTION) {
      this.send({
        event_type: "function_result",
        call_id: callId,
        name,
        is_error: true,
        result: { error: `Unknown function "${name}".` },
      });
      return;
    }

    const controller = new AbortController();
    this.pendingDelegations.set(callId, controller);
    const result = await askGeminiDelegate(this.delegate, args, controller.signal, fetch, (usd) =>
      this.events?.onUsage({ extraCostUsd: usd })
    );
    if (!this.pendingDelegations.has(callId) || controller.signal.aborted || this.closedByUs) return;
    this.pendingDelegations.delete(callId);
    this.send({
      event_type: "function_result",
      call_id: callId,
      name,
      is_error: "error" in result,
      result,
    });
  }

  private async reconnect(): Promise<void> {
    if (this.reconnecting || this.closedByUs || !this.interactionId) return;
    this.reconnecting = true;
    this.stopKeepalive();
    try {
      const key = process.env.GEMINI_LIVE_API_KEY || requiredEnv("GOOGLE_API_KEY");
      const old = this.ws;
      this.ws = null;
      if (old && old.readyState === WebSocket.OPEN) {
        try {
          old.send(JSON.stringify({ event_type: "interaction.disconnect" }));
        } catch {
          /* ignore */
        }
      }
      old?.close();
      await this.openSocket(key, this.interactionId);
      this.startKeepalive();
    } catch (err) {
      this.events?.onError(
        `gemini duplex reconnect failed: ${redactKey(err instanceof Error ? err.message : String(err))}`
      );
      this.events?.onClosed("provider");
    } finally {
      this.reconnecting = false;
    }
  }
}
