/**
 * Juno voice relay — client <-> relay wire protocol (single source of truth).
 *
 * Mirrors: src/lib/voice-relay-protocol.ts (web) and VoiceRelayProtocol.swift
 * (iOS). Change all three together.
 *
 * ONE DELIBERATE EXCEPTION: the `thinking` fields below are carried by the
 * relay and the web client only. Swift's decoder ignores JSON keys it has no
 * CodingKey for, so iOS keeps working untouched — it simply never asks for the
 * reasoning variant and never reads which one it got. Mirroring them needs
 * `sessionReady` to grow a payload, which changes an enum case every
 * exhaustive switch in the iOS app matches on; that belongs in a change that
 * can build and test Swift.
 *
 * `effort` on session.start/switch IS mirrored (JunoVoiceReasoningEffort); the
 * `delegate` and `model` on session.ready are read by the web only, for the
 * same reason as `thinking`.
 *
 * Transport: one WebSocket per voice session, authenticated with a short-lived
 * HMAC token minted by the Juno backend (?token= query param).
 *
 * Frames:
 *  - BINARY client->relay : microphone audio, PCM16 little-endian mono 16 kHz
 *  - BINARY relay->client : model speech,     PCM16 little-endian mono 24 kHz
 *  - TEXT   both ways     : one JSON message per frame (types below)
 */

export type VoiceProviderId = "openai" | "gemini" | "qwen" | "minimax" | "xai" | "mock";
// "mock" is dev-only (relay env RELAY_ENABLE_MOCK=1) — no external calls.

/**
 * How hard a provider's DELEGATED model reasons — the effort ladder of the
 * Responses API, cut to the rungs the delegate accepts. GPT-Live-1 reasons
 * nowhere itself; it hands anything past conversation to a backend Responses
 * model (GPT-6.1 Sol), and this is that model's `reasoning.effort`. GPT-6.1
 * Sol has no `none` or `minimal`, so the ladder starts at `low`.
 */
export type VoiceReasoningEffort = "low" | "medium" | "high" | "xhigh";
export const VOICE_REASONING_EFFORTS: readonly VoiceReasoningEffort[] = ["low", "medium", "high", "xhigh"];
/**
 * `high`, not the API's `medium`: a delegated turn is by definition one the
 * voice model judged too hard to answer itself, and it runs while the voice
 * keeps the caller company — the wait is already paid for in conversation.
 */
export const DEFAULT_VOICE_REASONING_EFFORT: VoiceReasoningEffort = "high";

/** An untrusted wire value, read as an effort a provider can be given. */
export function parseVoiceReasoningEffort(value: unknown): VoiceReasoningEffort | null {
  return typeof value === "string" && (VOICE_REASONING_EFFORTS as readonly string[]).includes(value)
    ? (value as VoiceReasoningEffort)
    : null;
}

/**
 * The effort a provider is actually given: none for a provider without rungs,
 * the request where the provider lists it, and the default otherwise.
 */
export function effectiveVoiceEffort(
  rungs: readonly VoiceReasoningEffort[] | undefined,
  requested: unknown,
  fallback: VoiceReasoningEffort = DEFAULT_VOICE_REASONING_EFFORT
): VoiceReasoningEffort | undefined {
  if (!rungs?.length) return undefined;
  const asked = parseVoiceReasoningEffort(requested);
  if (asked && rungs.includes(asked)) return asked;
  return rungs.includes(fallback) ? fallback : rungs[0];
}

/** The backend model a delegating voice session hands its harder turns to. */
export interface VoiceDelegate {
  /** Responses model id, e.g. "gpt-6.1-sol". */
  model: string;
  effort: VoiceReasoningEffort;
  /** The delegate may search the web (`web_search` hosted tool). */
  webSearch: boolean;
}

export interface ProviderCapabilities {
  /** Accepts JPEG video/screen frames (video.frame messages). */
  videoInput: boolean;
  /** Accepts a continuing low-frame-rate screen stream without bloating the
   * provider's conversational item history. */
  screenInput?: boolean;
  /** True speech-to-speech (sends/receives audio natively). MiniMax is a
   *  composed ASR->LLM->TTS pipeline and is false. */
  trueS2S: boolean;
  /** Provider needs the CLIENT to transcribe the user (send input.text with
   *  final utterances instead of relying on server transcripts). */
  needsClientTranscript: boolean;
  /** The caller may choose whether this provider reasons before answering.
   *  Where false, `thinking` on session.start/switch is ignored. */
  thinkingChoice: boolean;
  /** Where present, the caller may choose how hard this provider's delegated
   *  model reasons, among these rungs (`effort` on session.start/switch). */
  reasoningEfforts?: readonly VoiceReasoningEffort[];
  /** The rung a call gets when the client asks for none (or one not listed). */
  defaultReasoningEffort?: VoiceReasoningEffort;
  /** Hard provider session ceiling, seconds. Relay closes with
   *  reason "session-limit" when reached. */
  maxSessionSec: number;
}

/** A finalized existing-chat turn supplied when voice mode starts. The relay
 * validates and bounds this untrusted client history before giving it to a
 * provider. */
export interface VoiceHistoryEntry {
  role: "user" | "assistant";
  text: string;
  /** Bounded, untrusted document context for a composed user turn. */
  context?: string;
}

export const VOICE_HISTORY_MAX_TURNS = 20;
export const VOICE_HISTORY_MAX_TURN_CHARS = 2_000;
export const VOICE_HISTORY_MAX_TOTAL_CHARS = 12_000;

/**
 * One tool a call may use, as Juno describes it (`GET /api/voice/tools`): the
 * chat's own registry tools and the person's connector tools, already cut to
 * what the chat's policy grants. A name, a description and a JSON Schema —
 * never a credential. The tool runs on Juno, not here (relay/src/tools.ts).
 */
export interface VoiceToolDeclaration {
  name: string;
  description: string;
  /** JSON Schema with an object root, in the subset every provider accepts. */
  parameters: Record<string, unknown>;
}

/** Where one tool call stands, for the call's chips. */
export type VoiceToolStatus = "running" | "awaiting_approval" | "succeeded" | "failed" | "denied" | "cancelled";

/**
 * A pending approval as the chat's card reads it (ClientActionApproval in
 * src/lib/action-approval.ts): redacted arguments, the receipt digest the
 * answer must carry back, and when it expires. The relay forwards Juno's
 * projection untouched and reads only these fields of it.
 */
export interface VoiceToolApproval {
  id: string;
  receiptDigest: string;
  riskClass: string;
  preview: string;
  [key: string]: unknown;
}

// ---- client -> relay ----
export type ClientMessage =
  /** `thinking` asks for the reasoning variant of a provider that has one. It
   *  is a request, not a fact: the relay answers with what it actually got. */
  | {
      type: "session.start";
      provider: VoiceProviderId;
      /** Specific allowlisted voice model id (e.g. "gemini-live-duplex-1", "gpt-live-1.2"). */
      model?: string;
      history?: VoiceHistoryEntry[];
      thinking?: boolean;
      /** Delegate effort, for a provider with `reasoningEfforts`. */
      effort?: VoiceReasoningEffort;
    }
  | { type: "session.switch"; provider: VoiceProviderId; model?: string; thinking?: boolean; effort?: VoiceReasoningEffort }
  /** Final user utterance from on-device speech recognition (MiniMax mode). */
  | {
      type: "input.text";
      text: string;
      turnId?: string;
      displayText?: string;
      /** Context returned by the authenticated attachment route, never bytes. */
      context?: string;
      /** Exact uploaded ids retained for the transcript save boundary. */
      attachmentIds?: string[];
    }
  /** Explicit barge-in: stop the model speaking now. */
  | { type: "control.interrupt" }
  /** One JPEG screen/camera frame, base64 (no data: prefix). Send <= 1 fps. */
  | { type: "video.frame"; jpegBase64: string }
  | { type: "ping" };

// ---- relay -> client ----
export type ServerMessage =
  /** `thinking` is the EFFECTIVE state, not the request: a provider with no
   *  reasoning variant reports false however it was asked. */
  | {
      type: "session.ready";
      provider: VoiceProviderId;
      capabilities: ProviderCapabilities;
      thinking: boolean;
      /** True when the call was given what Juno remembers about the caller. */
      memory?: boolean;
      /** Present only for a call in an agent's thread: true when the call is
       *  that agent, false when its persona could not be had and Juno answers. */
      persona?: boolean;
      /** The model actually serving the call, as the provider reports it. */
      model?: string;
      /** Present when the call hands harder turns to a backend model: which
       *  one, at what effort, and whether it may search the web. */
      delegate?: VoiceDelegate;
      /** The rung of the provider's thinking dial the call runs at (EFFECTIVE). */
      effort?: VoiceReasoningEffort;
      /** A non-fatal note about how the session came up — a fallback protocol,
       *  say. Unlike `error` this does not end the call. */
      notice?: string;
      /** Present only for a call Juno lent tools to: how many the connected
       *  model was given. 0 means this voice model cannot use them. */
      tools?: number;
    }
  /** One tool call's progress, for the call's chips. `approval` rides only
   *  while the call waits on the person; `spoken` says whether saying yes
   *  aloud can answer it (false: only the on-screen card can). Web only, like
   *  `thinking`: the apps' decoder carries an unknown type without failing. */
  | {
      type: "tool.activity";
      id: string;
      name: string;
      label: string;
      status: VoiceToolStatus;
      approval?: VoiceToolApproval;
      spoken?: boolean;
    }
  /** The person answered a waiting card aloud (relay/src/tools.ts `spokenDecision`).
   *  The relay records nothing: the signed-in client answers the card through
   *  `/api/approvals/[id]` with its digest, as a tap would. Web only. */
  | { type: "tool.spoken"; id: string; approvalId: string; decision: "allow_once" | "deny" }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean; turnId?: string }
  | { type: "turn"; speaker: "assistant" | "user"; phase: "start" | "end" }
  /** Model output was cancelled (user barge-in). Client must flush its
   *  audio playback queue immediately. */
  | { type: "interrupted" }
  /** Running session estimate, pushed every 5s. `estCostInUsd`/`estCostOutUsd`
   *  split `estCostUsd` into what the user's speech and the model's speech
   *  cost; both are optional because a provider may report no usable token
   *  counts, and clients predating the split simply ignore them. */
  | {
      type: "usage";
      provider: VoiceProviderId;
      audioInSec: number;
      audioOutSec: number;
      estCostUsd: number;
      estCostInUsd?: number;
      estCostOutUsd?: number;
    }
  /** `budget`: the account's voice budget ran out mid-call. The relay sends
   *  this, then the same `error` an older client understands, then closes the
   *  socket. The native decoder drops an unknown reason, so the apps go on
   *  reading the error as before. */
  | { type: "session.closed"; reason: VoiceCloseReason }
  /**
   * `code` says which failure, so a client can word it without parsing
   * provider text; `fatal: false` is a provider hiccup the call outlives (a
   * cancel with nothing to cancel, a transient socket error). Both are
   * optional: an older relay sends neither, and every error then ends the
   * call, as it always did. A provider that really fails also closes, so a
   * non-fatal error is never the only word on a dead call.
   */
  | { type: "error"; message: string; code?: VoiceErrorCode; fatal?: boolean }
  | { type: "pong" };

export type VoiceCloseReason = "session-limit" | "provider" | "client" | "error" | "budget";

/** Why the relay could not go on (`error.code`). */
export type VoiceErrorCode =
  | "session_limit"
  | "provider_unknown"
  | "provider_unavailable"
  | "provider_failed"
  | "provider_error"
  | "budget";

export const MIC_SAMPLE_RATE = 16000;
export const PLAYBACK_SAMPLE_RATE = 24000;
