import { createHash, randomUUID } from "node:crypto";
import type WebSocket from "ws";
import { resamplePcm16 } from "./audio.js";
import type { ClientMessage, ServerMessage, VoiceHistoryEntry, VoiceProviderId } from "./protocol.js";
import {
  effectiveVoiceEffort,
  PLAYBACK_SAMPLE_RATE,
  VOICE_HISTORY_MAX_TOTAL_CHARS,
  VOICE_HISTORY_MAX_TURN_CHARS,
  VOICE_HISTORY_MAX_TURNS,
} from "./protocol.js";
import { mintRelayCallbackToken, type VoiceToolGrant } from "./auth.js";
import { PROVIDERS, agentVoice, resolveVoiceModel } from "./providers/registry.js";
import type { ProviderEvents, TranscriptEntry, VoiceProviderSession } from "./providers/types.js";
import { effectiveRelaySessionLimitSec } from "./session-limit.js";
import { VoiceToolBridge, type VoiceToolListing } from "./tools.js";
import { providerText, VOICE_CONTEXT_MAX_CHARS, VOICE_TOOL_LIMIT } from "./voice-context.js";

// What this call cannot do lives beside the provider text helpers
// (voice-context.ts), so a provider that CAN do more — GPT-Live with a
// web-searching delegate — can say so without importing this module.
export { VOICE_TOOL_LIMIT };

/*
 * Who is speaking, and how. Split so an agent's persona can replace the first
 * without touching the second: a call in an agent's thread is that agent, but
 * it is still a spoken conversation with every rule a spoken conversation has.
 * The speech rules carry the tool limit above; otherwise they are the
 * instructions every call had before.
 */
// The product's name as src/lib/brand/names.ts spells it (PRODUCT_NAME); this
// package is built on its own, so the word is restated here.
const VOICE_IDENTITY = "You are Alevr, a warm, quick-witted voice assistant.";
const VOICE_SPEECH_RULES = `You are having a spoken conversation: keep replies short and conversational (one to three sentences unless asked for more), never use markdown, lists, or symbols that sound wrong aloud, and match the user's language. ${VOICE_TOOL_LIMIT} It is fine to be interrupted mid-sentence — just pick up naturally.`;
const VOICE_INSTRUCTIONS = `${VOICE_IDENTITY} ${VOICE_SPEECH_RULES}`;
const VOICE_INPUT_MAX_CHARS = 4_000;

/**
 * The most memory a call's instructions will carry, whatever the app sends —
 * the app already caps it (src/lib/voice-memory.ts); this is the relay not
 * trusting that to hold.
 */
export const VOICE_MEMORY_MAX_CHARS = 4_000;
/** The same distrust for an agent's persona (the app caps it in src/lib/voice-persona.ts). */
export const VOICE_PERSONA_MAX_CHARS = 4_000;
/** A call must not wait long on memory: past this it starts without it. */
const MEMORY_FETCH_TIMEOUT_MS = 2_500;
/**
 * How long after the model's speech should have finished playing a new turn
 * still counts as heard over it — client buffering and network jitter. Such a
 * turn may decline a card but never approve one (relay/src/tools.ts).
 */
const ECHO_GUARD_MS = 600;
/**
 * The least time between two camera/screen frames forwarded to a provider.
 * The protocol asks clients for at most 1 fps and nothing enforced it; this is
 * that rate, less the jitter a 1 fps client's frames arrive with.
 */
const VIDEO_FRAME_MIN_INTERVAL_MS = 900;

/**
 * Ask Juno what this call should know about its caller. Server to server,
 * under a callback token scoped to exactly this purpose (and project) — the
 * browser never carries memory, so nothing a page does can put words in it.
 * Any failure is "no memory": a call that cannot reach Juno's memory is still
 * a call.
 */
export async function fetchVoiceMemory(
  userId: string,
  grant: { projectId: string | null },
  fetchImpl: typeof fetch = fetch
): Promise<string | null> {
  const appUrl = process.env.JUNO_APP_URL;
  if (!appUrl) return null;
  try {
    const res = await fetchImpl(`${appUrl.replace(/\/$/, "")}/api/voice/memory`, {
      headers: {
        Authorization: `Bearer ${mintRelayCallbackToken(userId, 60, "juno.voice.memory", {
          ...(grant.projectId ? { pid: grant.projectId } : {}),
        })}`,
      },
      signal: AbortSignal.timeout(MEMORY_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { instructions?: unknown } | null;
    if (typeof body?.instructions !== "string") return null;
    const text = body.instructions.replace(/\u0000/g, "").trim().slice(0, VOICE_MEMORY_MAX_CHARS);
    return text || null;
  } catch {
    return null;
  }
}

/**
 * Who a call in an agent's thread is: its persona, and which of the provider's
 * voices it speaks in (`voiceSlot`, a stable number the app derives from the
 * agent's id — the relay owns the names, because only it knows the provider).
 */
export interface VoicePersona {
  instructions: string;
  voiceSlot: number | null;
}

/**
 * Ask Juno who this call is, when it is in an agent's thread. The same shape
 * as the memory fetch, under its own audience, with the agent signed in — the
 * app checked the agent was this person's before it put the id in the call's
 * token, and checks again when asked. Any failure is "no persona": the call
 * goes ahead as Juno rather than not at all.
 */
export async function fetchVoicePersona(
  userId: string,
  agentId: string,
  fetchImpl: typeof fetch = fetch
): Promise<VoicePersona | null> {
  const appUrl = process.env.JUNO_APP_URL;
  if (!appUrl) return null;
  try {
    const res = await fetchImpl(`${appUrl.replace(/\/$/, "")}/api/voice/persona`, {
      headers: {
        Authorization: `Bearer ${mintRelayCallbackToken(userId, 60, "juno.voice.persona", { aid: agentId })}`,
      },
      signal: AbortSignal.timeout(MEMORY_FETCH_TIMEOUT_MS),
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { instructions?: unknown; voiceSlot?: unknown } | null;
    if (typeof body?.instructions !== "string") return null;
    const instructions = body.instructions.replace(/\u0000/g, "").trim().slice(0, VOICE_PERSONA_MAX_CHARS);
    if (!instructions) return null;
    const slot = body.voiceSlot;
    return { instructions, voiceSlot: typeof slot === "number" && Number.isSafeInteger(slot) && slot >= 0 ? slot : null };
  } catch {
    return null;
  }
}

/**
 * The relay's own instructions, with what Juno remembers after them. In an
 * agent's thread the agent's persona stands where Juno's identity stood, and
 * the speech rules follow it unchanged.
 */
export function voiceInstructions(memory: string | null, persona: string | null = null): string {
  const head = persona ? `${persona}\n\n${VOICE_SPEECH_RULES}` : VOICE_INSTRUCTIONS;
  return memory ? `${head}\n\n${memory}` : head;
}

/** One connected client = one RelaySession. Owns at most one provider session
 *  and the running transcript, which survives provider switches. */
export class RelaySession {
  private provider: VoiceProviderSession | null = null;
  private providerId: VoiceProviderId | null = null;
  private transcript: TranscriptEntry[] = [];
  /**
   * Where the caller's next transcribed turn belongs in `transcript`.
   *
   * Input transcription resolves after the fact and routinely arrives once the
   * model has already begun answering, so appending it would record the
   * exchange backwards — and this history is what a mid-call model switch
   * replays to the new provider, which would then read the answer before the
   * question. Speech onset is the real boundary, so the slot is reserved the
   * instant the caller starts talking. -1 means no turn is open.
   */
  private userTurnAnchor = -1;
  // Rolling partials per role so switch-seeding only carries finalized turns.
  private partial: Record<"user" | "assistant", string> = { user: "", assistant: "" };
  // Cost accrues in dollars at report time rather than from a running seconds
  // total, so a mid-session provider switch cannot re-rate earlier audio at the
  // new provider's prices.
  // costIn/OutMeasured stay false until a side is actually priced from a
  // measurement, so an unmeasured side is reported as absent rather than as a
  // confident $0 (qwen reports no input tokens or seconds at all; minimax
  // prices no input). Zero and unknown must not render identically.
  private usage = {
    audioInSec: 0,
    audioOutSec: 0,
    costInUsd: 0,
    costOutUsd: 0,
    costInMeasured: false,
    costOutMeasured: false,
  };
  private usageTimer: NodeJS.Timeout | null = null;
  private sessionTimer: NodeJS.Timeout | null = null;
  private switching = false;
  private closed = false;
  private sessionStartedAtMs: number | null = null;
  private sessionLimitReached = false;
  private historySeeded = false;
  /*
   * How much of `usage` Juno has already been told about, in dollars.
   *
   * Voice used to be billed exactly once — at token mint, before the socket
   * existed — and everything after that was free as far as the ledger was
   * concerned. A session could run to the provider's session cap without
   * moving the account's spend by a cent.
   *
   * The DELTA is what gets reported, not the running total, and it only moves
   * after a post Juno acknowledged. A dropped request therefore re-sends the
   * same money next tick instead of losing it, and a killed relay loses at most
   * one interval's worth rather than the whole session.
   */
  private reportedCostUsd = 0;
  private spendSeq = 0;
  private reporting = false;
  /** Set when Juno answers that the account is out of budget. */
  private budgetExhausted = false;

  /** Identifies this call to Juno's ledger. Paired with `seq` it makes a spend
   *  report idempotent, so a retried post cannot bill the same seconds twice. */
  readonly sessionId: string = randomUUID();

  /**
   * What Juno remembers, fetched once when the call starts and kept for its
   * whole life — a provider switch re-seeds the new provider with the same
   * memory it re-seeds with the same transcript. `undefined` until asked.
   */
  private memory: string | null | undefined;
  /** The agent this call is, fetched once like memory. `undefined` until asked. */
  private persona: VoicePersona | null | undefined;
  /**
   * The chat's tools for this call (relay/src/tools.ts), listed once when the
   * call starts and kept across provider switches. Null when the token granted
   * none or Juno could not be reached for the list.
   */
  private toolBridge: VoiceToolBridge | null = null;
  private toolsLoaded = false;
  /** Whether the caller's current turn has opened (speech onset or first caption) and not yet finished. */
  private userTurnOpen = false;
  /**
   * When the model speech sent so far will have finished playing, by the
   * relay's clock: each chunk extends it by its own length. A turn that opens
   * before this (plus `ECHO_GUARD_MS`) may be the call hearing itself.
   */
  private assistantAudioEndsAtMs = 0;
  /*
   * Camera/screen frames as forwarded to the provider. Clients send one a
   * second whether or not the picture changed, and every frame forwarded is
   * paid for as context — Gemini re-bills it on each turn, OpenAI keeps it as
   * a conversation item — so a frame goes on only when it shows something new.
   */
  private lastFrameHash: string | null = null;
  private lastFrameAtMs = -Infinity;
  /** The newest frame the rate cap held back; sent when the caller next speaks or types. */
  private pendingFrame: { jpeg: Buffer; hash: string } | null = null;

  constructor(
    private ws: WebSocket,
    readonly userId: string,
    private readonly opts: {
      /** Set when the call's token asked for memory — see RelayGrant. */
      memory?: { projectId: string | null } | null;
      /** Test seam: how memory is fetched. */
      fetchMemory?: (userId: string, grant: { projectId: string | null }) => Promise<string | null>;
      /** Set when the call is in an agent's thread — see RelayGrant. */
      agentId?: string | null;
      /** Test seam: how the persona is fetched. */
      fetchPersona?: (userId: string, agentId: string) => Promise<VoicePersona | null>;
      /** Set when the call's token granted the chat's tools — see RelayGrant. */
      tools?: VoiceToolGrant | null;
      /** Test seams: how Juno is reached for tools, or the list itself. */
      toolsFetch?: typeof fetch;
      toolListing?: VoiceToolListing | null;
    } = {}
  ) {
    this.usageTimer = setInterval(() => {
      this.pushUsage();
      void this.reportSpend(false);
    }, 5000);
  }

  async handleText(raw: string): Promise<void> {
    let msg: ClientMessage;
    try {
      msg = JSON.parse(raw) as ClientMessage;
    } catch {
      return;
    }
    if (this.sessionLimitReached && msg.type !== "ping") return;
    switch (msg.type) {
      case "session.start":
        // Existing chat context is accepted once, on the initial start only.
        // Provider switches reuse the relay's finalized running transcript.
        if (!this.historySeeded) {
          this.transcript = sanitizeHistory(msg.history);
          this.userTurnAnchor = -1;
          this.historySeeded = true;
        }
        // Side by side: a call in an agent's thread waits for the slowest of
        // these, not for each in turn.
        await Promise.all([this.loadMemory(), this.loadPersona(), this.loadTools()]);
        await this.startProvider(msg.provider, msg.thinking === true, msg.effort, msg.model);
        return;
      case "session.switch":
        await this.startProvider(msg.provider, msg.thinking === true, msg.effort, msg.model);
        return;
      case "input.text": {
        const text = String(msg.text ?? "").trim().slice(0, VOICE_INPUT_MAX_CHARS);
        if (!text) return;
        const displayText = String(msg.displayText ?? text).trim().slice(0, VOICE_INPUT_MAX_CHARS) || text;
        const context = typeof msg.context === "string"
          ? msg.context.replace(/\u0000/g, "").trim().slice(0, VOICE_CONTEXT_MAX_CHARS)
          : "";
        // Typed turns are first-class voice turns: keep them in provider-switch
        // history and echo them to the client transcript immediately.
        this.transcript.push({ role: "user", text, context: context || undefined, final: true });
        this.send({ type: "transcript", role: "user", text: displayText, final: true, turnId: msg.turnId });
        // A typed turn is the person's own words too, and may answer a card.
        this.toolBridge?.userTurnOpened();
        this.toolBridge?.userTurnFinal(text);
        // Before the words, so the answer to them sees the newest picture.
        this.flushPendingFrame();
        this.provider?.sendText(providerText(text, context));
        return;
      }
      case "control.interrupt":
        this.provider?.interrupt();
        return;
      case "video.frame": {
        const jpeg = Buffer.from(String(msg.jpegBase64 ?? ""), "base64");
        if (jpeg.length > 0 && jpeg.length < 2_000_000) this.offerVideoFrame(jpeg);
        return;
      }
      case "ping":
        this.send({ type: "pong" });
        return;
    }
  }

  /** Once per call, and only when the call's token asked for it. */
  private async loadMemory(): Promise<void> {
    if (this.memory !== undefined) return;
    const grant = this.opts.memory;
    if (!grant) {
      this.memory = null;
      return;
    }
    const fetchMemory = this.opts.fetchMemory ?? ((userId, g) => fetchVoiceMemory(userId, g));
    this.memory = await fetchMemory(this.userId, grant).catch(() => null);
  }

  /** Once per call, and only when the call's token names an agent. */
  private async loadPersona(): Promise<void> {
    if (this.persona !== undefined) return;
    const agentId = this.opts.agentId;
    if (!agentId) {
      this.persona = null;
      return;
    }
    const fetchPersona = this.opts.fetchPersona ?? ((userId, id) => fetchVoicePersona(userId, id));
    this.persona = await fetchPersona(this.userId, agentId).catch(() => null);
  }

  /** Once per call, and only when the call's token granted tools. */
  private async loadTools(): Promise<void> {
    if (this.toolsLoaded) return;
    this.toolsLoaded = true;
    const grant = this.opts.tools;
    if (!grant) return;
    const bridge = new VoiceToolBridge({
      userId: this.userId,
      sessionId: this.sessionId,
      grant,
      send: (msg) => this.send(msg),
      ...(this.opts.toolsFetch ? { fetchImpl: this.opts.toolsFetch } : {}),
      ...(this.opts.toolListing !== undefined ? { listing: this.opts.toolListing } : {}),
    });
    await bridge.load();
    this.toolBridge = bridge;
  }

  /** A turn of the caller's opened: the point a spoken answer to a card is counted from. */
  private openUserTurn(): void {
    if (this.userTurnOpen) return;
    this.userTurnOpen = true;
    this.toolBridge?.userTurnOpened(Date.now() < this.assistantAudioEndsAtMs + ECHO_GUARD_MS);
  }

  handleAudio(pcm16k: Buffer): void {
    this.provider?.sendAudio(pcm16k);
  }

  /**
   * Forward a frame only if it differs from the last one forwarded, and no
   * sooner than `VIDEO_FRAME_MIN_INTERVAL_MS` after it. A changed frame that
   * comes too soon is held, replaced by any newer one, and sent when the
   * caller next speaks or types — the moment the model is asked about it.
   */
  private offerVideoFrame(jpeg: Buffer): void {
    if (!this.provider) return;
    const hash = createHash("sha256").update(jpeg).digest("base64");
    if (hash === this.lastFrameHash) {
      // The newest picture is the one the model already has.
      this.pendingFrame = null;
      return;
    }
    if (Date.now() - this.lastFrameAtMs < VIDEO_FRAME_MIN_INTERVAL_MS) {
      this.pendingFrame = { jpeg, hash };
      return;
    }
    this.forwardFrame(jpeg, hash);
  }

  /** The caller began a turn: whatever the rate cap held goes now. */
  private flushPendingFrame(): void {
    if (this.pendingFrame && this.provider) this.forwardFrame(this.pendingFrame.jpeg, this.pendingFrame.hash);
  }

  private forwardFrame(jpeg: Buffer, hash: string): void {
    this.pendingFrame = null;
    this.lastFrameHash = hash;
    this.lastFrameAtMs = Date.now();
    this.provider?.sendVideoFrame(jpeg);
  }

  private async startProvider(
    id: VoiceProviderId,
    thinking: boolean,
    requestedEffort?: unknown,
    requestedModel?: unknown
  ): Promise<void> {
    // A caller who hung up — while memory and the persona loaded, say — is
    // owed no provider session: one opened now bills with nobody on the line.
    if (this.closed) return;
    if (this.sessionLimitReached) {
      this.send({
        type: "error",
        message: "This voice session reached its time limit. Start a new session to continue.",
        code: "session_limit",
        fatal: true,
      });
      return;
    }
    const factory = PROVIDERS[id];
    if (!factory) {
      this.send({ type: "error", message: `Unknown provider "${id}".`, code: "provider_unknown", fatal: true });
      return;
    }
    if (!factory.available()) {
      this.send({ type: "error", message: `${id} is not configured on this relay.`, code: "provider_unavailable", fatal: true });
      return;
    }
    if (this.switching) return;
    if (this.sessionStartedAtMs === null) this.sessionStartedAtMs = Date.now();
    this.switching = true;
    try {
      // Tear down the old session but keep the transcript for re-seeding.
      if (this.provider) {
        this.flushPartials();
        await this.provider.close().catch(() => {});
        this.provider = null;
      }
      // Hung up mid-switch, while the old session closed: dial nothing new.
      if (this.closed) return;
      if (this.sessionTimer) clearTimeout(this.sessionTimer);

      // A provider with no reasoning variant is not given one to ignore:
      // the effective state is what gets reported back, never the request.
      const effectiveThinking = thinking && factory.capabilities.thinkingChoice;
      // The same for effort: only a provider that lists rungs gets one, only a
      // rung it lists, and the product default when the client sent none (an
      // older client, or the native apps before they ask).
      // An older client sends only `thinking`; on a dial provider that is a
      // request for its first thinking rung, not for nothing.
      const effort = effectiveVoiceEffort(
        factory.capabilities.reasoningEfforts,
        requestedEffort ?? (thinking && id === "gemini" ? "medium" : undefined),
        factory.capabilities.defaultReasoningEffort
      );
      const model = resolveVoiceModel(id, requestedModel);
      const session = factory.create({
        thinking: effectiveThinking,
        ...(effort ? { effort } : {}),
        ...(model ? { model } : {}),
      });
      const events = this.makeEvents(id, session);
      // The voice is chosen per connect, not per call: its names belong to a
      // provider, and a switch lands on a provider with different ones.
      // The tools ride every connect, as memory does: a switch lands on a
      // provider that declares them its own way, or not at all.
      const tools = this.toolBridge?.declarations ?? [];
      await session.connect(
        {
          instructions: voiceInstructions(this.memory ?? null, this.persona?.instructions ?? null),
          transcript: this.transcript.slice(-30),
          voice: agentVoice(id, this.persona?.voiceSlot ?? null),
          ...(tools.length ? { tools, toolInstructions: this.toolBridge?.instructions ?? null } : {}),
        },
        events
      );
      // destroy() closes `this.provider`, which a session still connecting is
      // not yet, so one that connects after the hang-up is closed here and
      // never adopted. Left open it billed (by the second, on GPT-Live and
      // xAI) to its own session cap, unmetered: the usage tick was gone too.
      if (this.closed) {
        await session.close().catch(() => {});
        return;
      }
      this.provider = session;
      this.providerId = id;
      // A provider switched to has seen no picture yet, so the next frame is
      // its first, however like the last one the previous provider was sent.
      this.lastFrameHash = null;
      this.lastFrameAtMs = -Infinity;
      if (this.sessionTimer) clearTimeout(this.sessionTimer);
      const sessionLimitSec = effectiveRelaySessionLimitSec(factory.capabilities.maxSessionSec);
      const elapsedSec = (Date.now() - (this.sessionStartedAtMs ?? Date.now())) / 1000;
      const remainingSec = Math.max(0, sessionLimitSec - elapsedSec);
      if (remainingSec <= 0) {
        this.endAtSessionLimit();
        return;
      }
      this.sessionTimer = setTimeout(() => this.endAtSessionLimit(), remainingSec * 1000);
      // A provider may answer on a path that cannot honour the request — an
      // OpenAI call that fell back to Realtime reasons nowhere. Report what it
      // gave, and carry its note, so the UI never shows a mode nothing runs.
      const established = session.established?.() ?? { thinking: effectiveThinking };
      this.send({
        type: "session.ready",
        provider: id,
        capabilities: { ...factory.capabilities, maxSessionSec: sessionLimitSec },
        thinking: established.thinking,
        // Whether this call knows what Juno remembers — so the client can say
        // so, rather than the caller finding out by being remembered.
        memory: !!this.memory,
        // Whether the call is the agent whose thread it is in, or fell back to
        // Juno — so the client names who is speaking only once that is true.
        ...(this.opts.agentId ? { persona: !!this.persona } : {}),
        ...(established.model ? { model: established.model } : {}),
        ...(established.delegate ? { delegate: established.delegate } : {}),
        ...(established.effort ? { effort: established.effort } : {}),
        ...(established.notice ? { notice: established.notice } : {}),
        // How many of the chat's tools the model was given — only for a call
        // Juno lent some to, so 0 means "this voice model can't use them", never
        // "none were granted" or "Juno could not be asked".
        ...(tools.length ? { tools: established.tools ?? 0 } : {}),
      });
    } catch (err) {
      // Fatal: a switch closed the old provider before dialling this one, so
      // there is nothing left to talk to.
      this.send({
        type: "error",
        message: `Couldn't start ${id}: ${err instanceof Error ? err.message : String(err)}`,
        code: "provider_failed",
        fatal: true,
      });
    } finally {
      this.switching = false;
    }
  }

  private endAtSessionLimit(): void {
    if (this.sessionLimitReached || this.closed) return;
    this.sessionLimitReached = true;
    if (this.sessionTimer) clearTimeout(this.sessionTimer);
    const provider = this.provider;
    this.provider = null;
    void provider?.close().catch(() => {});
    this.send({ type: "session.closed", reason: "session-limit" });
  }

  private makeEvents(id: VoiceProviderId, session: VoiceProviderSession): ProviderEvents {
    const isCurrent = () => this.provider === session;
    return {
      onAudio: (pcm, rate) => {
        if (!isCurrent() || this.closed) return;
        this.assistantAudioEndsAtMs = Math.max(this.assistantAudioEndsAtMs, Date.now()) + (pcm.length / 2 / rate) * 1000;
        const out = rate === PLAYBACK_SAMPLE_RATE ? pcm : resamplePcm16(pcm, rate, PLAYBACK_SAMPLE_RATE);
        if (this.ws.readyState === this.ws.OPEN) this.ws.send(out, { binary: true });
      },
      onTranscript: (t) => {
        if (!isCurrent()) return;
        if (t.final) {
          // Partial-accumulating providers (Gemini) send final:"" as a commit.
          const text = (t.text || this.partial[t.role]).trim();
          this.partial[t.role] = "";
          if (text) this.recordTurn(t.role, text);
          if (t.text) this.send({ type: "transcript", role: t.role, text: t.text, final: true });
          else if (text) this.send({ type: "transcript", role: t.role, text, final: true });
          if (t.role === "user") {
            // The person's finished words are the only thing that can answer
            // a card aloud, and only in a turn that opened after the card did.
            this.openUserTurn();
            this.userTurnOpen = false;
            if (text) this.toolBridge?.userTurnFinal(text);
          }
        } else {
          if (t.role === "user" && t.text) this.openUserTurn();
          this.partial[t.role] += t.text;
          this.send({ type: "transcript", role: t.role, text: t.text, final: false });
        }
      },
      onTurn: (phase) => isCurrent() && this.send({ type: "turn", speaker: "assistant", phase }),
      onUserSpeechStart: () => {
        if (!isCurrent()) return;
        if (this.userTurnAnchor < 0) this.userTurnAnchor = this.transcript.length;
        this.openUserTurn();
        this.flushPendingFrame();
        this.send({ type: "turn", speaker: "user", phase: "start" });
      },
      ...(this.toolBridge && this.toolBridge.declarations.length
        ? {
            onToolCall: (call) => {
              const bridge = this.toolBridge;
              if (!isCurrent() || !bridge) return Promise.resolve("The call moved on, so nothing was run.");
              // A waiting call's outcome reaches the model as a turn of its
              // own, on whichever provider is serving the call by then.
              return bridge.run(call, (late) => this.provider?.sendText(late));
            },
          }
        : {}),
      onInterrupted: () => {
        if (!isCurrent()) return;
        // Providers do not send a final transcript event for cancelled output.
        // Preserve the audible/visible prefix for provider-switch context, then
        // let the client seal its matching partial when it receives interrupted.
        this.commitPartial("assistant");
        // The client flushes its playback now, so nothing more of it is heard.
        this.assistantAudioEndsAtMs = Date.now();
        this.send({ type: "interrupted" });
      },
      onUsage: (u) => {
        if (!isCurrent()) return;
        const { pricing } = PROVIDERS[id];
        this.usage.audioInSec += u.audioInSec ?? 0;
        this.usage.audioOutSec += u.audioOutSec ?? 0;
        if (pricing.tokens) {
          // Token-priced provider: seconds are display-only, so only a report
          // carrying counts moves the cost. Each side is priced independently —
          // a report can measure one modality and omit the other.
          const r = pricing.tokens;
          const input = u.tokens?.input;
          const output = u.tokens?.output;
          if (input) {
            this.usage.costInUsd +=
              (input.audio * r.audioIn +
                input.audioCached * r.audioInCached +
                input.text * r.textIn +
                input.textCached * r.textInCached) /
              1e6;
            this.usage.costInMeasured = true;
          }
          if (output) {
            this.usage.costOutUsd += (output.audio * r.audioOut + output.text * r.textOut) / 1e6;
            this.usage.costOutMeasured = true;
          }
        } else {
          this.usage.costInUsd += (u.audioInSec ?? 0) * pricing.audioInPerSec;
          this.usage.costOutUsd += (u.audioOutSec ?? 0) * pricing.audioOutPerSec;
          // A zero rate is "not priced by duration", not "free".
          if (u.audioInSec != null && pricing.audioInPerSec > 0) this.usage.costInMeasured = true;
          if (u.audioOutSec != null && pricing.audioOutPerSec > 0) this.usage.costOutMeasured = true;
        }
        // Composed pipelines (MiniMax TTS) bill their spoken output per character.
        if (u.extraCostUsd != null) {
          this.usage.costOutUsd += u.extraCostUsd;
          this.usage.costOutMeasured = true;
        }
      },
      // Not fatal on its own. A provider that has really failed also calls
      // onClosed (every provider pairs the two on its dying paths), and that
      // ends the call; an error alone is a hiccup the call outlives: a cancel
      // with nothing to cancel, a socket error the socket recovers from. Sent
      // as fatal, those used to tell the caller the call had stopped while it
      // went on talking.
      onError: (message) => isCurrent() && this.send({ type: "error", message, code: "provider_error", fatal: false }),
      onClosed: (reason) => {
        if (!isCurrent()) return;
        this.send({ type: "session.closed", reason });
      },
    };
  }

  private flushPartials(): void {
    for (const role of ["user", "assistant"] as const) {
      this.commitPartial(role);
    }
  }

  private commitPartial(role: "user" | "assistant"): void {
    const text = this.partial[role].trim();
    this.partial[role] = "";
    if (text) this.recordTurn(role, text);
  }

  /**
   * Record one finished turn in the order it was SPOKEN.
   *
   * The caller's words go into the slot reserved when they started speaking,
   * so a transcription that resolves after the answer has begun still precedes
   * that answer. The model's words always append, and doing so closes the
   * caller's slot: the exchange is complete.
   */
  private recordTurn(role: "user" | "assistant", text: string): void {
    if (role === "user" && this.userTurnAnchor >= 0 && this.userTurnAnchor <= this.transcript.length) {
      this.transcript.splice(this.userTurnAnchor, 0, { role, text, final: true });
      this.userTurnAnchor = -1;
      return;
    }
    this.transcript.push({ role, text, final: true });
    if (role === "assistant") this.userTurnAnchor = -1;
  }

  private pushUsage(): void {
    if (!this.providerId) return;
    const { costInUsd, costOutUsd } = this.usage;
    const est = costInUsd + costOutUsd;
    if (this.usage.audioInSec === 0 && this.usage.audioOutSec === 0 && est === 0) return;
    // 6dp: the client renders 4, and rounding the parts as coarsely as the
    // total would let the displayed split disagree with the displayed sum.
    const round = (n: number) => Math.round(n * 1e6) / 1e6;
    this.send({
      type: "usage",
      provider: this.providerId,
      audioInSec: Math.round(this.usage.audioInSec * 10) / 10,
      audioOutSec: Math.round(this.usage.audioOutSec * 10) / 10,
      estCostUsd: round(est),
      // Omitted, not zeroed, when a side was never measured — the client shows
      // the split only when both halves are real numbers.
      estCostInUsd: this.usage.costInMeasured ? round(costInUsd) : undefined,
      estCostOutUsd: this.usage.costOutMeasured ? round(costOutUsd) : undefined,
    });
  }

  /**
   * Report the unbilled cost so far to Juno, and stop the session if Juno says
   * the account is out of budget.
   *
   * Runs on the same 5s tick as the client-facing usage push, so it adds no
   * timer of its own and the ledger is never more than one interval stale.
   * `reporting` guards re-entry: a slow post must not be joined by the next
   * tick, or the same delta would be sent twice.
   *
   * Every failure path here is deliberately silent about money: if the post
   * fails, `reportedCostUsd` is not advanced, so the same delta is retried on
   * the next tick. Failing to reach Juno must not end a call the user is in the
   * middle of — but it also must not quietly forgive the spend.
   */
  private async reportSpend(final: boolean): Promise<void> {
    if (this.reporting) return;
    const appUrl = process.env.JUNO_APP_URL;
    if (!appUrl) return; // Not configured: behave exactly as before.
    const total = this.usage.costInUsd + this.usage.costOutUsd;
    const delta = total - this.reportedCostUsd;
    // Below a tenth of a cent there is nothing worth a round trip, unless this
    // is the last word on the session.
    if (delta <= 0 || (!final && delta < 0.001)) return;

    this.reporting = true;
    const seq = ++this.spendSeq;
    try {
      const res = await fetch(`${appUrl.replace(/\/$/, "")}/api/voice/spend`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mintRelayCallbackToken(this.userId)}`,
        },
        body: JSON.stringify({
          sessionId: this.sessionId,
          seq,
          provider: this.providerId ?? "unknown",
          costUsd: delta,
          audioInSec: this.usage.audioInSec,
          audioOutSec: this.usage.audioOutSec,
          final,
        }),
        signal: AbortSignal.timeout(4000),
      });
      if (!res.ok) return;
      // Only now is the money considered delivered.
      this.reportedCostUsd = total;
      const body = (await res.json().catch(() => null)) as { allowed?: boolean } | null;
      if (body?.allowed === false && !this.budgetExhausted) {
        this.budgetExhausted = true;
        await this.endForBudget();
      }
    } catch {
      // Network or timeout. reportedCostUsd stays put, so the next tick retries.
    } finally {
      this.reporting = false;
    }
  }

  /**
   * The budget ran out mid-call: say why, then hang up for real.
   *
   * It used to send an error and destroy the provider, but leave the socket
   * open, so the client sat in "Call stopped" with its microphone streaming
   * into a relay with nobody behind it. Now the close says why (`budget`),
   * the same error follows for clients that do not know that reason (the
   * apps drop a close they cannot decode and read the error, as before), and
   * the socket is closed, which ends the call on every client.
   */
  private async endForBudget(): Promise<void> {
    this.send({ type: "session.closed", reason: "budget" });
    this.send({ type: "error", message: "Voice stopped: this month's usage budget is spent.", code: "budget", fatal: true });
    await this.destroy();
    try {
      this.ws.close(1000, "budget");
    } catch {
      /* already closing */
    }
  }

  private send(msg: ServerMessage): void {
    if (!this.closed && this.ws.readyState === this.ws.OPEN) this.ws.send(JSON.stringify(msg));
  }

  async destroy(): Promise<void> {
    // Bill the tail BEFORE latching closed: reportSpend's own send() is a
    // no-op once closed, and the last interval of a call is real money.
    if (!this.closed) await this.reportSpend(true).catch(() => {});
    this.closed = true;
    if (this.usageTimer) clearInterval(this.usageTimer);
    if (this.sessionTimer) clearTimeout(this.sessionTimer);
    // Calls still running are cancelled; an approval nobody answered is
    // superseded on Juno's side when its request goes away.
    this.toolBridge?.close();
    await this.provider?.close().catch(() => {});
    this.provider = null;
  }
}

/** Keep the most recent valid turns within both per-turn and total bounds.
 * Iterate newest-first so old context is discarded before the latest user
 * request when the client sends more than the relay allows. */
function sanitizeHistory(value: unknown): TranscriptEntry[] {
  if (!Array.isArray(value)) return [];

  const result: TranscriptEntry[] = [];
  let remaining = VOICE_HISTORY_MAX_TOTAL_CHARS;
  const candidates = value.slice(-VOICE_HISTORY_MAX_TURNS) as VoiceHistoryEntry[];

  for (let i = candidates.length - 1; i >= 0 && remaining > 0; i--) {
    const turn = candidates[i];
    if (!turn || (turn.role !== "user" && turn.role !== "assistant") || typeof turn.text !== "string") continue;
    const text = turn.text.trim().slice(0, Math.min(VOICE_HISTORY_MAX_TURN_CHARS, remaining));
    if (!text) continue;
    const context = typeof turn.context === "string"
      ? turn.context.replace(/\u0000/g, "").trim().slice(0, Math.min(VOICE_CONTEXT_MAX_CHARS, remaining - text.length))
      : "";
    result.unshift({ role: turn.role, text, context: context || undefined, final: true });
    remaining -= text.length + context.length;
  }

  return result;
}
