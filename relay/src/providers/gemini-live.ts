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

const DEFAULT_LIVE_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

/** Dec 2026 Google Gemini Live production models. */
export const GEMINI_LIVE_MODEL = "gemini-live-1";
export const GEMINI_LIVE_DUPLEX_MODEL = "gemini-live-duplex-1";

/** The REST host the token exchange talks to; tests point it elsewhere. */
function restBase(): string {
  return process.env.RELAY_GEMINI_REST_URL || "https://generativelanguage.googleapis.com";
}

/** Read per call, not at import: tests point this at a local server. */
function liveUrl(): string {
  return process.env.RELAY_GEMINI_LIVE_URL || DEFAULT_LIVE_URL;
}

/**
 * Name what kind of key this is, without ever printing it.
 *
 * The Live surface takes a classic AI Studio key (`AIza…`). The newer `AQ.…`
 * keys authenticate only against the OpenAI-compat surface, and the failure
 * they produce here is a generic credential rejection that reads like a
 * revoked key rather than a key of the wrong kind.
 */
function describeGeminiKey(key: string): string {
  const source = process.env.GEMINI_LIVE_API_KEY ? "GEMINI_LIVE_API_KEY" : "GOOGLE_API_KEY";
  if (key.startsWith("AQ.")) {
    return (
      `${source} holds a new "AQ." key, which this socket does not take as a query key — that is expected, ` +
      `and the relay answers it by exchanging the key for a short-lived token.`
    );
  }
  if (!key.startsWith("AIza")) {
    return `${source} holds a key in neither known format, so nothing can be said about its kind.`;
  }
  return (
    `${source} holds a classic "AIza" key, so the shape is right — check that it is enabled for the ` +
    `Generative Language API and not restricted by referrer or IP.`
  );
}

/**
 * The API key travels in the query string, so it can surface in whatever a
 * socket error quotes back. Scrub it on the way out — an error message ends up
 * in a relay log and on the caller's screen, and neither is a place for a
 * credential.
 */
export function redactKey(message: string): string {
  // Both credentials ride in the query now — the key directly, and the
  // short-lived token it can be exchanged for.
  return message.replace(/([?&](?:key|access_token)=)[^&\s"']+/gi, "$1***");
}

/**
 * Gemini Live API (native audio) over its stateful WebSocket.
 * Input 16 kHz PCM16, output 24 kHz PCM16. Connections live ~10 minutes: the
 * server sends goAway before dropping, and we transparently reconnect using
 * the session-resumption handle so one relay session spans many connections.
 */
export class GeminiLiveSession implements VoiceProviderSession {
  readonly provider = "gemini" as const;
  private ws: WebSocket | null = null;
  private events: ProviderEvents | null = null;
  private seed: VoiceSessionSeed | null = null;
  private resumeHandle: string | null = null;
  private closedByUs = false;
  private reconnecting = false;
  private assistantSpeaking = false;
  /** Gemini Live has no explicit cancel frame while automatic VAD is enabled.
   * After a manual interrupt, discard the old turn's remaining output until
   * the server acknowledges interruption or completes that turn. */
  private suppressAssistantOutput = false;
  private userTranscriptPending = false;
  private setupResolve: (() => void) | null = null;
  /** Set once the key has been exchanged; the socket then carries this. */
  private ephemeralToken: string | null = null;
  private readonly thinking: boolean;
  private readonly model: string;
  /** The rung of the call's thinking dial (gemini-delegate.ts `geminiVoicePlan`). */
  private readonly effort: VoiceReasoningEffort;
  /** Extended Thinking's own level; absent on plain 3.8 Live, which refuses one. */
  private readonly liveThinkingLevel: "low" | "high" | undefined;
  /** Gemini 3.8 Flash behind the voice: low for Live, high for Extended Thinking. */
  private readonly delegate: VoiceDelegate;
  /** Delegated calls in flight, by function call id, so a cancellation can stop one. */
  private readonly pendingDelegations = new Map<string, AbortController>();
  /** The chat's tools this session declared, beside the delegate. */
  private declaredTools: VoiceToolDeclaration[] = [];
  /** When `gemini-live-duplex-1` is requested directly, route over Live Interactions v1beta. */
  private interactionsSession: VoiceProviderSession | null = null;
  private hasEmittedAudioInTurn = false;

  /**
   * Gemini Live 1 is Google's default production Live model (`minimal|low|medium|high`
   * thinking levels); Gemini Live 1 Duplex (`gemini-live-duplex-1`) adds full-duplex
   * overlapping AV, natural backchannels, smooth barge-in, continuous 1 FPS vision,
   * and async tools. Gemini 4 Live and Gemini 4 Live Translate are also selectable.
   */
  constructor(options: { effort?: VoiceReasoningEffort; thinking?: boolean; model?: string } = {}) {
    // `thinking` is the older on/off request: on is what the Medium rung runs.
    this.effort = options.effort ?? (options.thinking === true ? "medium" : "low");
    const plan = geminiVoicePlan(this.effort);
    this.thinking = plan.thinking;
    this.liveThinkingLevel = plan.liveThinkingLevel;
    this.delegate = plan.delegate;
    this.model =
      options.model ||
      (this.thinking
        ? process.env.RELAY_GEMINI_THINKING_MODEL || process.env.RELAY_GEMINI_MODEL || GEMINI_LIVE_MODEL
        : process.env.RELAY_GEMINI_MODEL || GEMINI_LIVE_MODEL);
  }

  established(): SessionEstablished {
    if (this.interactionsSession?.established) {
      return this.interactionsSession.established();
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
    this.seed = seed;
    this.events = events;
    // The chat's tools beside the delegate (relay/src/tools.ts). The delegate's
    // name is the relay's own, so a listed tool can never take it over.
    this.declaredTools = events.onToolCall
      ? (seed.tools ?? []).filter((tool) => tool.name !== GEMINI_DELEGATE_FUNCTION)
      : [];
    // Google rejects `gemini-live-duplex-1` on BidiGenerateContent; always use
    // the v1beta Live Interactions WebSocket transport (with automatic fallback
    // back to `gemini-live-1` on BidiGenerateContent if unavailable).
    if (this.model === GEMINI_LIVE_DUPLEX_MODEL) {
      const { GeminiLiveInteractionsSession } = await import("./gemini-live-interactions.js");
      const interactions = new GeminiLiveInteractionsSession({
        effort: this.effort,
        thinking: this.thinking,
        model: this.model,
      });
      await interactions.connect(seed, events);
      this.interactionsSession = interactions;
      return;
    }
    try {
      await this.openConnection(seed, /* seedHistory */ true);
    } catch (err) {
      // Google is retiring the classic "AIza" keys, and the "AQ." ones that
      // replaced them are not accepted as a `key` query parameter on this
      // socket. The documented path for them is to swap the key for a
      // short-lived token server-side — which is what this process is — and
      // carry that instead. Only worth trying when the credential is what was
      // refused; a wrong model id would fail the same way twice.
      if (!(err as { authRejected?: boolean }).authRejected) throw err;
      const token = await this.mintEphemeralToken().catch((mintErr: unknown) => {
        // Report the exchange's own failure, not a second copy of the socket's:
        // a key that cannot mint a token is a fact about the key, stated plainly.
        throw new Error(
          `${err instanceof Error ? err.message : String(err)} Exchanging it for a short-lived token failed too: ` +
            `${mintErr instanceof Error ? mintErr.message : String(mintErr)}`
        );
      });
      this.ephemeralToken = token;
      await this.openConnection(seed, /* seedHistory */ true);
    }
  }

  /**
   * Swap the API key for a short-lived Live token.
   *
   * `uses: 1` and the two expiries are the shape Google's own example uses:
   * a minute to open the session, half an hour to hold it. Nothing here is
   * cached — a token is worth one connection, and reconnects mint their own.
   */
  private async mintEphemeralToken(): Promise<string> {
    const key = process.env.GEMINI_LIVE_API_KEY || requiredEnv("GOOGLE_API_KEY");
    const now = Date.now();
    const res = await fetch(`${restBase()}/v1beta/auth_tokens`, {
      method: "POST",
      headers: { "x-goog-api-key": key, "content-type": "application/json" },
      body: JSON.stringify({
        uses: 1,
        expireTime: new Date(now + 30 * 60_000).toISOString(),
        newSessionExpireTime: new Date(now + 60_000).toISOString(),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      throw new Error(`${res.status} ${res.statusText} — ${redactKey(text).replace(/\s+/g, " ").slice(0, 200)}`);
    }
    const name = (JSON.parse(text) as { name?: string }).name;
    if (!name) throw new Error("the token service answered 200 with no token in it");
    return name;
  }

  private async openConnection(seed: VoiceSessionSeed, seedHistory: boolean): Promise<void> {
    // This comment used to say that "AQ." keys work only on the OpenAI-compat
    // surface and that you should mint a classic one instead. Both halves are
    // now wrong: AI Studio issues nothing but "AQ." keys, so there is no
    // classic one to mint, and a probe of both surfaces shows the compat one
    // rejecting an AQ key with "Invalid Auth key" while the native one takes
    // it. What this socket will not do is accept one as `?key=`, which is what
    // the token exchange in connect() is for. `npm run gemini:live-auth`
    // re-runs that probe against whatever key is configured.
    const key = process.env.GEMINI_LIVE_API_KEY || requiredEnv("GOOGLE_API_KEY");
    // The Live socket authenticates by QUERY PARAMETER. `x-goog-api-key` is
    // what the REST surface takes, and it is simply not read on the WebSocket
    // upgrade — Google answers "Expected OAuth 2 access token, login cookie or
    // other valid authentication credential", which reads like a rejected key
    // and is really a credential it never saw. The header stays because
    // ephemeral tokens do travel that way and sending both costs nothing.
    const url = new URL(liveUrl());
    if (this.ephemeralToken) {
      // A token is accepted on the Constrained variant of the method, and as
      // `access_token` rather than `key`.
      url.pathname = `${url.pathname}Constrained`;
      url.searchParams.set("access_token", this.ephemeralToken);
    } else {
      url.searchParams.set("key", key);
    }
    const ws = new WebSocket(url.toString(), { headers: { "x-goog-api-key": key } });
    this.ws = ws;

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("gemini live connect timed out")), 15_000);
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
      const detail = reason?.toString() || "";
      if (detail) console.error("[gemini-live] closed", code, detail.slice(0, 300));
      // goAway-triggered reconnects set this.reconnecting first.
      if (!this.closedByUs && !this.reconnecting) {
        if (detail) this.events?.onError(`gemini closed (${code}): ${detail.slice(0, 200)}`);
        this.events?.onClosed("provider");
      }
    });
    ws.on("error", (err) => this.events?.onError(`gemini: ${redactKey(err.message)}`));

    // Gemini rejects a setup frame by CLOSING the socket, and this promise
    // used to settle on exactly two things: setupComplete, or a 15s timer. A
    // retired model id, a key the Live surface will not take, and a genuinely
    // mute server therefore all printed the same sentence — "gemini setup
    // timed out" — while the close carrying the real reason went to the relay
    // log and no further. Settle on the close too, and quote the server: that
    // sentence is the one that names the fix.
    const setupDone = new Promise<void>((resolve, reject) => {
      let settle = (err?: Error) => {
        void err;
      };
      const onSetupClose = (code: number, reason: Buffer) => {
        const detail = reason?.toString().trim().slice(0, 200);
        // Google reports an unusable credential and an unusable model through
        // the same close, so say which one this looks like rather than listing
        // both and leaving the reader to guess. The key's SHAPE is knowable
        // here without asking anyone: the Live surface takes classic AI Studio
        // keys, and the newer "AQ." keys reach only the OpenAI-compat surface.
        const authRejected = code === 1008 || /authenticat|credential|API key|permission/i.test(detail);
        const fail = (message: string) => {
          const error = new Error(message) as Error & { authRejected?: boolean };
          error.authRejected = authRejected;
          return error;
        };
        settle(
          fail(
            authRejected
              ? `gemini rejected the credential (close ${code}${detail ? `: ${detail}` : ""}). ` +
                describeGeminiKey(key) +
                ` The model id "${this.model}" was never reached — Google checks the credential first.`
              : `gemini refused the session setup for model "${this.model}" (close ${code}${detail ? `: ${detail}` : ""}). ` +
                `Check that the model id exists on the Live API; override it with RELAY_GEMINI_MODEL.`
          )
        );
      };
      const onSetupError = (err: Error) => settle(new Error(`gemini setup failed: ${redactKey(err.message)}`));
      const timer = setTimeout(
        () => settle(new Error(`gemini setup timed out after 15s (model "${this.model}", no reply to the setup frame)`)),
        15_000
      );
      settle = (err?: Error) => {
        clearTimeout(timer);
        ws.off("close", onSetupClose);
        ws.off("error", onSetupError);
        this.setupResolve = null;
        if (err) reject(err);
        else resolve();
      };
      ws.on("close", onSetupClose);
      ws.on("error", onSetupError);
      this.setupResolve = () => settle();
    });

    this.send({
      setup: {
        model: `models/${this.model}`,
        generationConfig: {
          responseModalities: ["AUDIO"],
          // BidiGenerateContent requires UPPERCASE thinkingLevel ("MINIMAL" |
          // "LOW" | "MEDIUM" | "HIGH"); lowercase is rejected with WS close 1007.
          ...(this.liveThinkingLevel
            ? { thinkingConfig: { thinkingLevel: this.liveThinkingLevel.toUpperCase() } }
            : {}),
          ...(seed.voice
            ? { speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: seed.voice } } } }
            : {}),
        },
        // The shared instructions say the call cannot browse; with a
        // web-searching delegate it can, and must be told so or it refuses.
        // With the chat's tools it can do more again, and is told that instead.
        // Note: `gemini-live-1` does not support `clientContent` history seeding
        // with `role: "model"` turns on BidiGenerateContent, so prior turns are
        // folded into systemInstruction instead.
        systemInstruction: {
          parts: [
            {
              text: (() => {
                const base = this.declaredTools.length
                  ? withToolsLimit(seed.instructions, seed.toolInstructions, { delegateSearches: this.delegate.webSearch })
                  : this.delegate.webSearch
                    ? withWebSearchLimit(seed.instructions)
                    : seed.instructions;
                if (!seedHistory || !seed.transcript.length || this.model !== GEMINI_LIVE_MODEL) return base;
                const prior = seed.transcript
                  .filter((t) => t.text.trim())
                  .map((t) => `${t.role === "assistant" ? "Assistant" : "User"}: ${providerText(t.text, t.context)}`)
                  .join("\n");
                return prior ? `${base}\n\nRecent conversation context:\n${prior}` : base;
              })(),
            },
          ],
        },
        // One function: hand the question to Gemini 3.8 Flash (gemini-delegate.ts).
        // A call lent the chat's tools declares them after it; their schemas
        // are JSON Schema already cut to the subset Google documents, so they
        // go in `parametersJsonSchema` as the chat's Gemini adapter sends a
        // connector's (src/lib/tools/schema.ts).
        tools: this.declaredTools.length
          ? [
              {
                functionDeclarations: [
                  GEMINI_DELEGATE_DECLARATION,
                  ...this.declaredTools.map((tool) => ({
                    name: tool.name,
                    description: tool.description,
                    parametersJsonSchema: tool.parameters,
                  })),
                ],
              },
            ]
          : [{ functionDeclarations: [GEMINI_DELEGATE_DECLARATION] }],
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        // Longer sessions: sliding-window compression + resumption handles.
        contextWindowCompression: { slidingWindow: {} },
        sessionResumption: this.resumeHandle ? { handle: this.resumeHandle } : {},
      },
    });

    await setupDone;

    // Resumption restores server-side context; only seed history via clientContent
    // on models that support it (gemini-live-1 folds prior turns into systemInstruction).
    if (seedHistory && seed.transcript.length && this.model !== GEMINI_LIVE_MODEL) {
      this.send({
        clientContent: {
          turns: seed.transcript
            .filter((t) => t.text.trim())
            .map((t) => ({ role: t.role === "assistant" ? "model" : "user", parts: [{ text: providerText(t.text, t.context) }] })),
          turnComplete: false,
        },
      });
    }
  }

  sendAudio(pcm16k: Buffer): void {
    if (this.interactionsSession) {
      this.interactionsSession.sendAudio(pcm16k);
      return;
    }
    const base64 = pcm16k.toString("base64");
    this.send({
      realtimeInput: {
        audio: { data: base64, mimeType: "audio/pcm;rate=16000" },
      },
    });
    this.events?.onUsage({ audioInSec: pcm16k.length / 2 / 16000 });
  }

  sendText(text: string): void {
    if (this.interactionsSession) {
      this.interactionsSession.sendText(text);
      return;
    }
    this.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } });
  }

  sendVideoFrame(jpeg: Buffer): void {
    if (this.interactionsSession) {
      this.interactionsSession.sendVideoFrame(jpeg);
      return;
    }
    const base64 = jpeg.toString("base64");
    this.send({
      realtimeInput: {
        video: { data: base64, mimeType: "image/jpeg" },
      },
    });
  }

  interrupt(): void {
    if (this.interactionsSession) {
      this.interactionsSession.interrupt();
      return;
    }
    // Gemini has no explicit cancel event; its VAD cancels on user speech.
    // For the manual mute-button case, drop our speaking state so the client
    // UI recovers; the client flushes its own playback queue.
    const hadActiveOutput = this.assistantSpeaking;
    if (hadActiveOutput) {
      this.suppressAssistantOutput = true;
      this.assistantSpeaking = false;
      this.hasEmittedAudioInTurn = false;
      this.events?.onTurn("end");
    }
    this.events?.onInterrupted();
  }

  async close(): Promise<void> {
    this.closedByUs = true;
    for (const controller of this.pendingDelegations.values()) controller.abort();
    this.pendingDelegations.clear();
    if (this.interactionsSession) {
      const delegated = this.interactionsSession;
      this.interactionsSession = null;
      await delegated.close();
      return;
    }
    this.ws?.close();
    this.ws = null;
  }

  private send(obj: Record<string, unknown>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  private handleMessage(data: WebSocket.RawData): void {
    let msg: {
      setupComplete?: unknown;
      goAway?: { timeLeft?: string };
      sessionResumptionUpdate?: { newHandle?: string; resumable?: boolean };
      toolCall?: { functionCalls?: Array<{ id?: string; name?: string; args?: Record<string, unknown> }> };
      toolCallCancellation?: { ids?: string[] };
      serverContent?: {
        interrupted?: boolean;
        turnComplete?: boolean;
        interactionStatus?: string;
        inputTranscription?: { text?: string };
        outputTranscription?: { text?: string };
        modelTurn?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string }; text?: string }> };
      };
      usageMetadata?: { thoughtsTokenCount?: number };
    };
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }
    const ev = this.events;
    if (!ev) return;

    // Extended Thinking bills its reasoning as output tokens, which the
    // per-minute audio estimate cannot see. Priced at the Live audio-output
    // rate ($12/M, the dearest Live rate) — high rather than low.
    const thoughts = msg.usageMetadata?.thoughtsTokenCount;
    if (typeof thoughts === "number" && thoughts > 0) ev.onUsage({ extraCostUsd: (thoughts * 12) / 1_000_000 });

    if (msg.setupComplete !== undefined) {
      this.setupResolve?.();
      this.setupResolve = null;
      return;
    }
    if (msg.sessionResumptionUpdate?.resumable && msg.sessionResumptionUpdate.newHandle) {
      this.resumeHandle = msg.sessionResumptionUpdate.newHandle;
    }
    if (msg.toolCall?.functionCalls?.length) {
      for (const call of msg.toolCall.functionCalls) void this.runDelegation(call);
      return;
    }
    if (msg.toolCallCancellation?.ids?.length) {
      for (const id of msg.toolCallCancellation.ids) {
        this.pendingDelegations.get(id)?.abort();
        this.pendingDelegations.delete(id);
      }
      return;
    }
    if (msg.goAway) {
      // Connection is about to die — roll to a fresh one with the handle.
      void this.reconnect();
      return;
    }
    const sc = msg.serverContent;
    if (!sc) return;

    if (sc.interrupted) {
      // Gemini reports no speech-onset event of its own; the cancel its VAD
      // raises when the caller starts talking is the same boundary.
      ev.onUserSpeechStart();
      const alreadyReported = this.suppressAssistantOutput;
      this.suppressAssistantOutput = false;
      if (this.assistantSpeaking) {
        this.assistantSpeaking = false;
        ev.onTurn("end");
      }
      if (!alreadyReported) ev.onInterrupted();
    }
    if (sc.inputTranscription?.text) {
      this.userTranscriptPending = true;
      ev.onTranscript({ role: "user", text: sc.inputTranscription.text, final: false });
    }

    // Gemini emits input transcription as rolling chunks with no dedicated
    // completion event. Once the model starts answering, the user's turn is
    // complete; commit the relay's accumulated user caption exactly once.
    const suppressAssistantOutput = this.suppressAssistantOutput;
    const modelResponseStarted =
      Boolean(sc.outputTranscription?.text) || Boolean(sc.modelTurn?.parts?.some((part) => part.text || part.inlineData));
    if (modelResponseStarted && !suppressAssistantOutput) this.finalizeUserTranscript();

    if (sc.outputTranscription?.text && !suppressAssistantOutput)
      ev.onTranscript({ role: "assistant", text: sc.outputTranscription.text, final: false });

    for (const part of suppressAssistantOutput ? [] : sc.modelTurn?.parts ?? []) {
      const inline = part.inlineData;
      if (inline?.data && inline.mimeType?.startsWith("audio/pcm")) {
        const rate = Number(/rate=(\d+)/.exec(inline.mimeType)?.[1] ?? 24000);
        const pcm = Buffer.from(inline.data, "base64");
        // Discard tiny leading <= 4-byte all-zero PCM chunks before playback/metering.
        if (!this.hasEmittedAudioInTurn && pcm.length <= 4 && pcm.every((b) => b === 0)) continue;
        if (pcm.length === 0) continue;
        this.hasEmittedAudioInTurn = true;
        if (!this.assistantSpeaking) {
          this.assistantSpeaking = true;
          ev.onTurn("start");
        }
        ev.onAudio(pcm, rate);
        ev.onUsage({ audioOutSec: pcm.length / 2 / rate });
      }
    }
    // Under LOW/MEDIUM/HIGH thinking, gemini-live-1 emits turnComplete: true on
    // intermediate spoken updates with interactionStatus === "IN_PROGRESS"; wait
    // for interactionStatus === "IDLE" (or absent interactionStatus).
    const interactionSettled =
      sc.interactionStatus === "IDLE" || (sc.turnComplete && sc.interactionStatus !== "IN_PROGRESS");
    if (interactionSettled) {
      // Fallback for textless/error responses where no model delta marked the
      // boundary. The pending flag prevents a duplicate final event.
      if (!suppressAssistantOutput) this.finalizeUserTranscript();
      if (!suppressAssistantOutput && this.assistantSpeaking) {
        this.assistantSpeaking = false;
        this.hasEmittedAudioInTurn = false;
        ev.onTurn("end");
        // Gemini transcription arrives as rolling partials; mark the turn's
        // transcript final so clients can commit the caption line.
        ev.onTranscript({ role: "assistant", text: "", final: true });
      }
      this.suppressAssistantOutput = false;
    }
  }

  /**
   * Answer one function call from the voice model. Only the delegate is
   * declared; anything else is answered with an error rather than left
   * hanging, because the Live model waits on every call it makes.
   */
  private async runDelegation(call: { id?: string; name?: string; args?: Record<string, unknown> }): Promise<void> {
    const id = call.id ?? "";
    const name = call.name ?? "";
    if (name !== GEMINI_DELEGATE_FUNCTION && this.declaredTools.some((tool) => tool.name === name) && this.events?.onToolCall) {
      await this.runChatTool(id, name, call.args ?? {});
      return;
    }
    if (name !== GEMINI_DELEGATE_FUNCTION) {
      this.send({ toolResponse: { functionResponses: [{ id, name, response: { error: `Unknown function "${name}".` } }] } });
      return;
    }
    const controller = new AbortController();
    this.pendingDelegations.set(id, controller);
    // Billed whether or not the answer is still wanted: the request was made.
    const result = await askGeminiDelegate(this.delegate, call.args ?? {}, controller.signal, fetch, (usd) =>
      this.events?.onUsage({ extraCostUsd: usd })
    );
    // Cancelled (the caller moved on) or the call has ended: nothing to answer.
    if (!this.pendingDelegations.has(id) || controller.signal.aborted || this.closedByUs) return;
    this.pendingDelegations.delete(id);
    this.send({ toolResponse: { functionResponses: [{ id, name, response: result }] } });
  }

  /**
   * One of the chat's tools, run on Juno through the relay's bridge. Its
   * answer comes back as the function's `output`; a change waiting on the
   * person answers at once with a note saying so, so the model can ask aloud
   * rather than hold the turn. A call Gemini cancels meanwhile is left
   * unanswered, as the delegate's is.
   */
  private async runChatTool(id: string, name: string, args: Record<string, unknown>): Promise<void> {
    const controller = new AbortController();
    this.pendingDelegations.set(id, controller);
    const output = await this.events!.onToolCall!({ id: id || `${name}:${Date.now()}`, name, arguments: JSON.stringify(args) }).catch(
      () => "The tool could not be reached, so nothing was done."
    );
    if (!this.pendingDelegations.has(id) || controller.signal.aborted || this.closedByUs) return;
    this.pendingDelegations.delete(id);
    this.send({ toolResponse: { functionResponses: [{ id, name, response: { output } }] } });
  }

  private finalizeUserTranscript(): void {
    if (!this.userTranscriptPending) return;
    this.userTranscriptPending = false;
    this.events?.onTranscript({ role: "user", text: "", final: true });
  }

  private async reconnect(): Promise<void> {
    if (this.reconnecting || this.closedByUs || !this.seed) return;
    this.reconnecting = true;
    try {
      const old = this.ws;
      this.ws = null;
      old?.close();
      await this.openConnection(this.seed, /* seedHistory */ this.resumeHandle == null);
    } catch (err) {
      this.events?.onError(`gemini reconnect failed: ${redactKey(err instanceof Error ? err.message : String(err))}`);
      this.events?.onClosed("provider");
    } finally {
      this.reconnecting = false;
    }
  }
}
