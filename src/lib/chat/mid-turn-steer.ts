import { randomUUID } from "node:crypto";

/**
 * Bounded per-conversation mid-turn steering channel ("Queue & Steer").
 *
 * Allows a user to inject follow-up direction while a turn is actively thinking
 * or running tool rounds, without aborting or restarting the generation.
 *
 * Per-process by design: the active SSE generation runs inside a single Node
 * process. Stored on `globalThis` so Next.js's separate route module graphs
 * (`/api/chat` and `/api/chat/steer`) share the same registry. If a steer
 * request lands on another instance or arrives after the turn has finished,
 * `enqueueMidTurnSteer` returns `accepted: false` (`reason: "no_active_turn"`)
 * and `/api/chat/steer` answers `{ ok: true, accepted: false, mode: "client_queue" }`
 * so the client gracefully queues the follow-up for automatic send on finish.
 */

export const MAX_STEER_NOTES_PER_TURN = 8;
export const MAX_STEER_TEXT_CHARS = 4_000;

export interface SteerNote {
  id: string;
  text: string;
  createdAt: number;
}

export interface ActiveTurnSteerChannel {
  /** Drains and returns all queued steer notes in FIFO order for this turn. */
  drainSteerMessages(): SteerNote[];
  /** Number of currently buffered steer notes waiting to be drained. */
  peekSteerCount(): number;
  /** Removes this turn's registration if it is still the active run for the conversation. */
  unregister(): void;
}

export interface EnqueueMidTurnSteerInput {
  conversationId: string;
  userId: string;
  text: string;
}

export interface EnqueueMidTurnSteerResult {
  accepted: boolean;
  reason?: "no_active_turn" | "unauthorized" | "empty" | "queue_full";
  queuedCount?: number;
}

interface ActiveTurnSteerEntry {
  conversationId: string;
  userId: string;
  runId: string;
  queue: SteerNote[];
  totalAccepted: number;
}

const globalState = globalThis as typeof globalThis & {
  __alevrMidTurnSteer?: Map<string, ActiveTurnSteerEntry>;
};

function steerStore(): Map<string, ActiveTurnSteerEntry> {
  globalState.__alevrMidTurnSteer ??= new Map<string, ActiveTurnSteerEntry>();
  return globalState.__alevrMidTurnSteer;
}

/**
 * Register a live turn so `/api/chat/steer` can deliver mid-turn follow-ups to
 * it. Always pair with `unregister()` inside a `finally` block.
 */
export function registerActiveTurnSteer(
  conversationId: string,
  userId: string,
  runId: string,
): ActiveTurnSteerChannel {
  const store = steerStore();
  const entry: ActiveTurnSteerEntry = {
    conversationId,
    userId,
    runId,
    queue: [],
    totalAccepted: 0,
  };
  store.set(conversationId, entry);

  const isCurrent = (): boolean => store.get(conversationId)?.runId === runId;

  return {
    drainSteerMessages(): SteerNote[] {
      if (!isCurrent() || entry.queue.length === 0) return [];
      return entry.queue.splice(0, entry.queue.length);
    },
    peekSteerCount(): number {
      return isCurrent() ? entry.queue.length : 0;
    },
    unregister(): void {
      if (isCurrent()) {
        entry.queue.length = 0;
        store.delete(conversationId);
      }
    },
  };
}

/**
 * Enqueue a mid-turn steer note for an active conversation turn. Validates
 * ownership and enforces per-turn count and character caps.
 */
export function enqueueMidTurnSteer(input: EnqueueMidTurnSteerInput): EnqueueMidTurnSteerResult {
  const trimmed = input.text.trim();
  if (!trimmed) {
    return { accepted: false, reason: "empty" };
  }

  const store = steerStore();
  const entry = store.get(input.conversationId);
  if (!entry) {
    return { accepted: false, reason: "no_active_turn" };
  }
  if (entry.userId !== input.userId) {
    return { accepted: false, reason: "unauthorized" };
  }
  if (entry.queue.length >= MAX_STEER_NOTES_PER_TURN || entry.totalAccepted >= MAX_STEER_NOTES_PER_TURN) {
    return { accepted: false, reason: "queue_full", queuedCount: entry.queue.length };
  }

  const boundedText =
    trimmed.length > MAX_STEER_TEXT_CHARS ? trimmed.slice(0, MAX_STEER_TEXT_CHARS) : trimmed;

  entry.queue.push({
    id: randomUUID(),
    text: boundedText,
    createdAt: Date.now(),
  });
  entry.totalAccepted += 1;

  return { accepted: true, queuedCount: entry.queue.length };
}

/** Format drained steer notes into a clean model-facing follow-up block. */
export function formatMidTurnSteerPrompt(notes: readonly SteerNote[]): string {
  const body = notes.map((note) => note.text.trim()).filter(Boolean).join("\n\n");
  return `[Live follow-up from the user while you are working — incorporate this without restarting from scratch]:\n${body}`;
}

/** True when this process currently holds an active steer channel for the conversation and user. */
export function hasActiveTurnSteer(conversationId: string, userId: string): boolean {
  const entry = steerStore().get(conversationId);
  return Boolean(entry && entry.userId === userId);
}

/** Test-only cleanup helper. */
export function resetMidTurnSteerForTests(): void {
  steerStore().clear();
}
