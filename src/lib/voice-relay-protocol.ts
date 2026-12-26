/**
 * Client mirror of the voice-relay wire protocol.
 * KEEP IN SYNC with relay/src/protocol.ts (source of truth) and
 * JunoApp Juno/Features/Voice/Realtime/VoiceRelayProtocol.swift.
 */

import type { ClientActionApproval } from "@/lib/action-approval";

export type VoiceProviderId = "openai" | "gemini" | "qwen" | "minimax" | "xai" | "mock";

/**
 * How hard a provider's delegated model reasons (relay/src/protocol.ts).
 * GPT-Live-1 delegates to GPT-6.1 Sol, which accepts these rungs and not
 * `none` or `minimal`.
 */
export type VoiceReasoningEffort = "low" | "medium" | "high" | "xhigh";
export const VOICE_REASONING_EFFORTS: readonly VoiceReasoningEffort[] = ["low", "medium", "high", "xhigh"];
export const DEFAULT_VOICE_REASONING_EFFORT: VoiceReasoningEffort = "high";

/** The rung names, spelled as the chat composer's thinking slider spells them. */
export const VOICE_REASONING_EFFORT_LABELS: Record<VoiceReasoningEffort, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
};

export function parseVoiceReasoningEffort(value: unknown): VoiceReasoningEffort | null {
  return typeof value === "string" && (VOICE_REASONING_EFFORTS as readonly string[]).includes(value)
    ? (value as VoiceReasoningEffort)
    : null;
}

/** The backend model a delegating voice session hands harder turns to. */
export interface VoiceDelegate {
  model: string;
  effort: VoiceReasoningEffort;
  webSearch: boolean;
}

export interface ProviderCapabilities {
  videoInput: boolean;
  screenInput?: boolean;
  trueS2S: boolean;
  needsClientTranscript: boolean;
  /** The caller may choose whether this provider reasons before answering. */
  thinkingChoice: boolean;
  /** Where present, the caller may choose the delegated model's effort. */
  reasoningEfforts?: readonly VoiceReasoningEffort[];
  /** The rung a call gets when none is asked for — the dial's reset. */
  defaultReasoningEffort?: VoiceReasoningEffort;
  maxSessionSec: number;
}

/** Finalized existing-chat context sent once when voice mode starts. */
export interface VoiceHistoryEntry {
  role: "user" | "assistant";
  text: string;
  context?: string;
}

export const VOICE_HISTORY_MAX_TURNS = 20;
export const VOICE_HISTORY_MAX_TURN_CHARS = 2_000;
export const VOICE_HISTORY_MAX_TOTAL_CHARS = 12_000;

/** Where one of a call's tool calls stands (relay/src/protocol.ts). */
export type VoiceToolStatus = "running" | "awaiting_approval" | "succeeded" | "failed" | "denied" | "cancelled";

export type VoiceClientMessage =
  | {
      type: "session.start";
      provider: VoiceProviderId;
      /** Specific allowlisted voice model id (e.g. "gemini-live-duplex-1"). */
      model?: string;
      history?: VoiceHistoryEntry[];
      thinking?: boolean;
      effort?: VoiceReasoningEffort;
    }
  | { type: "session.switch"; provider: VoiceProviderId; model?: string; thinking?: boolean; effort?: VoiceReasoningEffort }
  | {
      type: "input.text";
      text: string;
      turnId?: string;
      displayText?: string;
      context?: string;
      attachmentIds?: string[];
    }
  | { type: "control.interrupt" }
  | { type: "video.frame"; jpegBase64: string }
  | { type: "ping" };

export type VoiceServerMessage =
  | {
      type: "session.ready";
      provider: VoiceProviderId;
      capabilities: ProviderCapabilities;
      thinking: boolean;
      /**
       * True when the call was given what Juno remembers about the caller
       * (relay-side; the memory itself never reaches the client). Swift's
       * decoder ignores the key, like `thinking`, until the native apps ask
       * for memory themselves.
       */
      memory?: boolean;
      /**
       * Present only for a call in an agent's thread: true when the call is
       * that agent (the relay was given its persona), false when it could not
       * be had and Juno answers. The persona itself never reaches the client.
       */
      persona?: boolean;
      /** The model actually serving the call, as the provider reports it. */
      model?: string;
      /** Present when the call hands harder turns to a backend model. */
      delegate?: VoiceDelegate;
      /** The rung of the provider's thinking dial the call runs at. */
      effort?: VoiceReasoningEffort;
      /** Non-fatal note about how the session came up; does not end the call. */
      notice?: string;
      /**
       * Present only for a call Juno lent some of the chat's tools to: how
       * many the connected voice model was given. 0 means this model cannot
       * use them (GPT-Live, Qwen, MiniMax), and the dock says so.
       */
      tools?: number;
    }
  /**
   * One tool call's progress, for the call's chips (relay/src/tools.ts).
   * `approval` is the chat's own ClientActionApproval while the call waits on
   * the person — the dock shows the chat's card for it — and `spoken` says
   * whether a spoken yes may answer it. Web only: the apps' decoder carries an
   * unknown frame type, and they approve from the notification instead.
   */
  | {
      type: "tool.activity";
      id: string;
      name: string;
      label: string;
      status: VoiceToolStatus;
      approval?: ClientActionApproval;
      spoken?: boolean;
    }
  /**
   * The person answered a waiting card aloud. The relay records nothing: this
   * client answers the card through `/api/approvals/[id]` with the digest it
   * was shown, exactly as a tap would (src/lib/voice-tool-activity.ts).
   */
  | { type: "tool.spoken"; id: string; approvalId: string; decision: "allow_once" | "deny" }
  | { type: "transcript"; role: "user" | "assistant"; text: string; final: boolean; turnId?: string }
  | { type: "turn"; speaker: "assistant" | "user"; phase: "start" | "end" }
  | { type: "interrupted" }
  /** estCostInUsd/estCostOutUsd split estCostUsd into the user's speech vs the
   *  model's; optional — a provider may report no usable token counts. */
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

export const VOICE_PROVIDER_LABELS: Record<VoiceProviderId, string> = {
  openai: "OpenAI",
  gemini: "Gemini",
  qwen: "Qwen",
  minimax: "MiniMax",
  xai: "Grok",
  mock: "Mock (dev)",
};

/**
 * The provider a call opens on when the caller has not picked one: Gemini
 * Live. A pick in the switcher still wins for the rest of that call, and a
 * provider the relay reports as unavailable still falls back down
 * `VOICE_PROVIDERS`. The native apps pin the same default
 * (`JunoVoiceProvider.productionDefault`).
 */
export const DEFAULT_VOICE_PROVIDER: VoiceProviderId = "gemini";

/** Providers shown in the switcher (mock appears only in dev builds). */
export const VOICE_PROVIDERS: VoiceProviderId[] =
  process.env.NODE_ENV === "development"
    ? ["openai", "gemini", "xai", "qwen", "minimax", "mock"]
    : ["openai", "gemini", "xai", "qwen", "minimax"];

/**
 * The model each provider runs by default, by name. Shown on the provider
 * rows before a call is up; once it is, the relay's own report (`model` on
 * session.ready) is what the active row names, through `voiceModelLabel`.
 */
export const VOICE_PROVIDER_MODELS: Record<VoiceProviderId, string> = {
  openai: "gpt-live-1.2",
  gemini: "gemini-live-1",
  qwen: "qwen3.8-omni-flash",
  minimax: "MiniMax-M4",
  xai: "grok-voice-3.0",
  mock: "mock",
};

/** Default live voice model for new calls. */
export const DEFAULT_VOICE_MODEL = "gemini-live-1";

/** The delegate GPT-Live hands harder turns to (relay `GPT_LIVE_DELEGATE_MODEL`). */
export const VOICE_OPENAI_DELEGATE_MODEL = "gpt-6.2-sol";
/** The delegate Gemini Live hands harder turns to (relay `GEMINI_DELEGATE_MODEL`). */
export const VOICE_GEMINI_DELEGATE_MODEL = "gemini-helium";

export interface VoiceCatalogEntry {
  id: string;
  provider: VoiceProviderId;
  /** Canonical lab id for rendering the provider logo in Settings → Models. */
  logoProvider: "google" | "openai" | "xai" | "qwen" | "minimax";
  name: string;
  description: string;
  /** Short badge (e.g. "Full-duplex", "Translate", "Transcribe"). */
  badge?: string;
  /** True for interactive speech-to-speech call models selectable in voice calls. */
  selectableInCall: boolean;
}

/**
 * Complete Voice & Live catalog across all supported labs (Dec 2026).
 * Rendered in Settings → Models (Voice & Live), Settings → Voice, and the
 * in-call switcher popover so every voice model including Gemini Live 1 Duplex
 * is discoverable and directly selectable.
 */
export const VOICE_CATALOG: readonly VoiceCatalogEntry[] = [
  {
    id: "gemini-live-1",
    provider: "gemini",
    logoProvider: "google",
    name: "Gemini Live 1",
    description: "Google's production Live model: 70+ languages, 2,000+ voices, screen vision, tools and thinking.",
    selectableInCall: true,
  },
  {
    id: "gemini-live-duplex-1",
    provider: "gemini",
    logoProvider: "google",
    name: "Gemini Live 1 Duplex",
    description: "Full-duplex overlapping audio & video, natural backchannels, smooth barge-in, 1 FPS vision and async tools.",
    badge: "Full-duplex",
    selectableInCall: true,
  },
  {
    id: "gemini-4-live",
    provider: "gemini",
    logoProvider: "google",
    name: "Gemini 4 Live",
    description: "Bidirectional Live WebSocket model with history seeding, voice replication and screen vision.",
    selectableInCall: true,
  },
  {
    id: "gemini-4-live-translate",
    provider: "gemini",
    logoProvider: "google",
    name: "Gemini 4 Live Translate",
    description: "Real-time speech-to-speech translation across 70+ languages.",
    badge: "Translate",
    selectableInCall: true,
  },
  {
    id: "gemini-transcribe-live-1",
    provider: "gemini",
    logoProvider: "google",
    name: "Gemini Transcribe Live 1",
    description: "Real-time streaming speech-to-text transcription across 88 languages.",
    badge: "Transcribe",
    selectableInCall: false,
  },
  {
    id: "gpt-live-1.2",
    provider: "openai",
    logoProvider: "openai",
    name: "GPT-Live 1.2",
    description: "OpenAI's full-duplex voice and live video streaming model; thinks with GPT-6.2 Sol.",
    badge: "Full-duplex",
    selectableInCall: true,
  },
  {
    id: "gpt-realtime-2.1",
    provider: "openai",
    logoProvider: "openai",
    name: "GPT-Realtime 2.1",
    description: "OpenAI Realtime speech-to-speech with native function tool calling.",
    selectableInCall: true,
  },
  {
    id: "grok-voice-3.0",
    provider: "xai",
    logoProvider: "xai",
    name: "Grok Voice 3.0",
    description: "xAI's real-time speech-to-speech voice agent with tool calling.",
    selectableInCall: true,
  },
  {
    id: "qwen3.8-omni-flash",
    provider: "qwen",
    logoProvider: "qwen",
    name: "Qwen3.8 Omni Flash",
    description: "Long omni-modal voice calls with image and live screen understanding.",
    selectableInCall: true,
  },
  {
    id: "MiniMax-M4",
    provider: "minimax",
    logoProvider: "minimax",
    name: "MiniMax M4",
    description: "Long conversational calls powered by MiniMax M4 and Speech 2.6 Turbo.",
    selectableInCall: true,
  },
];

/** Voice models selectable for live interactive calls. */
export const CALL_VOICE_MODELS: readonly VoiceCatalogEntry[] = VOICE_CATALOG.filter((m) => m.selectableInCall);

export function voiceCatalogEntry(id: string | null | undefined): VoiceCatalogEntry | undefined {
  if (!id) return undefined;
  return VOICE_CATALOG.find((m) => m.id === id);
}

export function voiceProviderForModel(id: string | null | undefined): VoiceProviderId | null {
  if (!id) return null;
  if (id === "mock") return "mock";
  return voiceCatalogEntry(id)?.provider ?? null;
}

const VOICE_MODEL_LABELS: Record<string, string> = {
  // Dec 2026 live models
  "gemini-live-1": "Gemini Live 1",
  "gemini-live-duplex-1": "Gemini Live 1 Duplex",
  "gemini-4-live": "Gemini 4 Live",
  "gemini-4-live-translate": "Gemini 4 Live Translate",
  "gemini-transcribe-live-1": "Gemini Transcribe Live 1",
  "gemini-helium": "Gemini Helium",
  "gpt-live-1.2": "GPT-Live 1.2",
  "gpt-live-1": "GPT-Live 1",
  "gpt-6.2-sol": "GPT-6.2 Sol",
  "gpt-6.1-sol": "GPT-6.1 Sol",
  "gpt-6-sol": "GPT-6 Sol",
  "gpt-6-luna": "GPT-6 Luna",
  "gpt-5.6-luna": "GPT-5.6 Luna",
  "gpt-realtime-2.1": "GPT-Realtime 2.1",
  "qwen3.8-omni-flash": "Qwen3.8 Omni Flash",
  "qwen3.5-omni-flash-realtime": "Qwen3.5 Omni Flash",
  "MiniMax-M4": "MiniMax M4",
  "grok-voice-3.0": "Grok Voice 3.0",
  "grok-voice-latest": "Grok Voice",
  // Legacy labels retained for historical call receipts & logs
  "gemini-3.8-live": "Gemini 3.8 Live",
  "gemini-3.8-flash": "Gemini 3.8 Flash",
  "gemini-3.8-live-extended-thinking": "Gemini 3.8 Live Thinking",
  "MiniMax-M2.7-highspeed": "MiniMax M2.7",
  mock: "Mock",
};

/**
 * A model id as a person reads it. Known ids get their published names; an
 * unknown one (an env pin, a future id) is shown as itself rather than
 * guessed at.
 */
export function voiceModelLabel(id: string | null | undefined): string | null {
  if (!id) return null;
  return VOICE_MODEL_LABELS[id] ?? id;
}

/**
 * What one rung of a provider's thinking dial runs: the voice model, and the
 * model it hands harder questions to at what level. Mirrors the relay
 * (gpt-live.ts; gemini-delegate.ts `geminiVoicePlan`), so the dial can say
 * what a rung means before the call has come up on it.
 */
export function voiceEffortPlan(
  provider: VoiceProviderId,
  effort: VoiceReasoningEffort,
  activeModel?: string | null
): { voiceModel: string; delegateModel: string; delegateEffort: VoiceReasoningEffort } | null {
  if (provider === "openai") {
    return {
      voiceModel: activeModel || VOICE_PROVIDER_MODELS.openai,
      delegateModel: VOICE_OPENAI_DELEGATE_MODEL,
      delegateEffort: effort,
    };
  }
  if (provider === "gemini") {
    const delegateEffort: VoiceReasoningEffort = effort === "low" ? "low" : effort === "medium" ? "medium" : "high";
    return {
      voiceModel: activeModel || VOICE_PROVIDER_MODELS.gemini,
      delegateModel: VOICE_GEMINI_DELEGATE_MODEL,
      delegateEffort,
    };
  }
  return null;
}
