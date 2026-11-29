/**
 * What a voice call says when it cannot start, stops, or ends.
 *
 * The rule (voice audit §4.6): no provider ids, HTTP codes or raw provider
 * text on screen. The call used to show "budget_exceeded" (the token route's
 * code, with the route's own sentence beside it unread), "Couldn't start
 * gemini: …" and "gemini closed (1011): …". Callers log the raw detail to the
 * console; the screen gets a sentence that says what happened and what to do.
 */

import type { VoiceCloseReason, VoiceErrorCode } from "@/lib/voice-relay-protocol";

const BUDGET = "Voice is paused: you’ve used this period’s voice budget.";
const UNREACHABLE = "Couldn’t reach voice. Check your connection, then try again.";

/** A refusal from `/api/voice/relay-token`: its `error` (a code or a sentence) and optional `message`. */
export function voiceStartErrorCopy(code: string | undefined, message?: string): string {
  if (message?.trim()) return message.trim();
  if (!code) return UNREACHABLE;
  if (code === "budget_exceeded") return BUDGET;
  if (code === "Unauthorized") return "Sign in again to start a voice call.";
  // A sentence the route already wrote (the plan gate, the rate limit) stands.
  if (/\s/.test(code) && /[.!?]$/.test(code)) return code;
  return UNREACHABLE;
}

/**
 * An `error` frame from the relay, as the person should read it. The relay's
 * `code` decides when there is one; an older relay sends only text, which is
 * read the way it always was.
 */
export function voiceErrorCopy(raw: string, modelName: string | null, code?: VoiceErrorCode): string {
  const voice = modelName ?? "This voice";
  switch (code) {
    case "budget":
      return BUDGET;
    case "session_limit":
      return "This call reached its time limit. Start a new call to continue.";
    case "provider_unknown":
    case "provider_unavailable":
    case "provider_failed":
      return `${voice} isn’t available right now. Try again, or pick another voice.`;
    case "provider_error":
      return `${voice} stopped responding. Try again.`;
  }
  if (/budget/i.test(raw)) return BUDGET;
  if (/time limit|session[- ]limit/i.test(raw)) return "This call reached its time limit. Start a new call to continue.";
  if (/^couldn'?t start|not configured|unknown provider|unavailable/i.test(raw)) {
    return `${voice} isn’t available right now. Try again, or pick another voice.`;
  }
  if (/closed \(\d+\)|stopped|disconnect/i.test(raw)) return `${voice} stopped responding. Try again.`;
  return "Voice stopped. Try again.";
}

/**
 * Why a call ended, when the person did not end it themselves. A provider's
 * hard cap (Gemini Live: 15 minutes) used to end the call with no reason on
 * screen; `session.closed` carried one that nothing read.
 */
export function voiceEndedCopy(reason: string | null, modelName: string | null, maxSessionSec: number | null): string | null {
  if (!reason || reason === "client") return null;
  if (reason === "session-limit") {
    const minutes = maxSessionSec && maxSessionSec > 0 ? Math.round(maxSessionSec / 60) : null;
    return modelName && minutes
      ? `Ended: calls with ${modelName} last up to ${minutes} minutes.`
      : "Ended: this call reached its time limit.";
  }
  if (reason === "budget") return "Ended: you’ve used this period’s voice budget.";
  return "The call ended.";
}

/**
 * The last minute of a capped call, said before the cap ends it: "1 min left"
 * from 60 s, then the seconds from 30 s. Null outside that minute, for an
 * uncapped provider, and once the cap has passed (the close says the rest).
 */
export function voiceLimitWarning(startedAtMs: number | null, maxSessionSec: number | null, nowMs: number): string | null {
  if (startedAtMs == null || !maxSessionSec || maxSessionSec <= 0) return null;
  const leftMs = startedAtMs + maxSessionSec * 1000 - nowMs;
  if (leftMs <= 0 || leftMs > 60_000) return null;
  return leftMs > 30_000 ? "1 min left in this call" : `${Math.ceil(leftMs / 1000)} s left in this call`;
}

/** Screen sharing failed for a reason other than the person cancelling the picker. */
export const VOICE_SCREEN_SHARE_FAILED = "Couldn’t share your screen.";
/** The browser or the system refused the camera: say where to change it. */
export const VOICE_CAMERA_BLOCKED = "Camera access is off for this site. Turn it on in the browser’s settings to show what you see.";
export const VOICE_CAMERA_FAILED = "Couldn’t open the camera.";

/**
 * The one thing to do next once a call is over, or null when there is
 * nothing to do but close. A call that ran into its time limit or was ended
 * by the provider goes on where it left off (the transcript rides into the new
 * session), so it says Continue; a failed call says Try again; a spent budget
 * offers nothing, because a new call would be refused the same way.
 */
export function voiceRestartLabel(state: "ended" | "error", closedReason: VoiceCloseReason | string | null): string | null {
  if (state === "error") return "Try again";
  if (closedReason === "budget") return null;
  if (closedReason === "client") return "Start again";
  // A line that dropped and would not come back closes with no reason.
  return closedReason ? "Continue" : "Try again";
}
