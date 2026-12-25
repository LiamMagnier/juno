import assert from "node:assert/strict";
import test from "node:test";

import { createPhasePacer, type PacerClock } from "@/lib/run/pacer";
import type { PacedPhase, PhaseState } from "@/lib/run/types";

/*
 * Which phase a chat run is in, and when the line may say so (SPEC §7.3).
 */

// ── A fake clock ─────────────────────────────────────────────────────────────

function fakeClock(): PacerClock & { advance(ms: number): void; t: number } {
  let t = 0;
  let timers: Array<{ at: number; fn: () => void; id: number }> = [];
  let ids = 0;
  const clock = {
    get t() {
      return t;
    },
    now: () => t,
    setTimeout(fn: () => void, ms: number) {
      ids += 1;
      timers.push({ at: t + ms, fn, id: ids });
      return ids;
    },
    clearTimeout(handle: unknown) {
      timers = timers.filter((timer) => timer.id !== handle);
    },
    advance(ms: number) {
      const until = t + ms;
      for (;;) {
        const due = timers.filter((timer) => timer.at <= until).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers = timers.filter((timer) => timer !== due);
        t = due.at;
        due.fn();
      }
      t = until;
    },
  };
  return clock;
}

function pacer() {
  const clock = fakeClock();
  const shown: Array<PacedPhase & { t: number }> = [];
  const p = createPhasePacer((state) => shown.push({ ...state, t: clock.now() }), undefined, clock);
  const state = (phase: PhaseState["phase"], extra: Partial<PhaseState> = {}): PhaseState => ({
    phase,
    stalled: false,
    calm: false,
    escalation: 0,
    ...extra,
  });
  return { clock, shown, push: (s: PhaseState) => p.push(s), state, last: () => shown[shown.length - 1], dispose: () => p.dispose() };
}

test("nothing before 150 ms, the glyph at 150, the label at 400", () => {
  const { clock, shown, push, state, last } = pacer();
  push(state("thinking"));
  assert.equal(shown.length, 0);
  clock.advance(149);
  assert.equal(shown.length, 0);
  clock.advance(1);
  assert.equal(last().reveal, "glyph");
  assert.equal(last().t, 150);
  clock.advance(249);
  assert.equal(last().reveal, "glyph");
  clock.advance(1);
  assert.equal(last().reveal, "label");
  assert.equal(last().t, 400);
});

test("a fast answer never flashes Thinking: the settled phases skip the wait", () => {
  const { clock, shown, push, state } = pacer();
  push(state("thinking"));
  clock.advance(100);
  push(state("answering"));
  assert.deepEqual(shown.map((s) => [s.phase, s.reveal]), [["answering", "label"]]);
  clock.advance(1_000);
  assert.equal(shown.length, 1, "no stale timer shows thinking later");
});

test("a shown label stays 600 ms and changes are 700 ms apart; the newest phase wins", () => {
  const { clock, shown, push, state, last } = pacer();
  push(state("thinking"));
  clock.advance(400);
  assert.equal(last().phase, "thinking");
  push(state("searching", { subjectKey: "a" }));
  clock.advance(100);
  push(state("reading", { subjectKey: "b" }));
  clock.advance(100);
  push(state("tool", { subjectKey: "c" }));
  assert.equal(last().phase, "thinking", "held until the dwell is over");
  clock.advance(499);
  assert.equal(last().phase, "thinking");
  clock.advance(1);
  assert.equal(last().phase, "tool", "intermediate phases were dropped, never queued");
  assert.equal(last().t, 1_100);
  assert.deepEqual([...new Set(shown.map((s) => s.phase))], ["thinking", "tool"]);
});

test("waiting skips the dwell", () => {
  const { clock, push, state, last } = pacer();
  push(state("thinking"));
  clock.advance(450);
  push(state("waiting", { subjectKey: "call_1" }));
  assert.equal(last().phase, "waiting");
  assert.equal(last().t, 450);
});

test("a new subject in the same phase swaps at most every 1.5 s; the facts update meanwhile", () => {
  const { clock, push, state, last } = pacer();
  push(state("searching", { subjectKey: "q1" }));
  clock.advance(400);
  assert.equal(last().subjectKey, "q1");
  clock.advance(300);
  push(state("searching", { subjectKey: "q2", calm: true }));
  assert.equal(last().subjectKey, "q1");
  assert.equal(last().calm, true, "the calm updates in place");
  clock.advance(1_199);
  assert.equal(last().subjectKey, "q1");
  clock.advance(1);
  assert.equal(last().subjectKey, "q2");
  assert.equal(last().t, 1_900, "1.5 s after the label was shown at 400");
});

test("a count under the same identity updates in place, without a swap", () => {
  const { clock, shown, push, state, last } = pacer();
  push(state("reading", { subjectKey: "batch:r1", coalesced: 2 }));
  clock.advance(400);
  const swaps = shown.length;
  push(state("reading", { subjectKey: "batch:r1", coalesced: 3 }));
  assert.equal(last().coalesced, 3);
  assert.equal(last().t, 400);
  assert.equal(shown.length, swaps + 1);
});

test("re-entry after answering owes no dwell", () => {
  const { clock, push, state, last } = pacer();
  push(state("thinking"));
  clock.advance(500);
  push(state("answering"));
  clock.advance(50);
  push(state("searching", { subjectKey: "late" }));
  assert.equal(last().phase, "searching");
  assert.equal(last().t, 550);
});

test("a disposed pacer shows nothing more", () => {
  const { clock, shown, push, state, dispose } = pacer();
  push(state("thinking"));
  dispose();
  clock.advance(1_000);
  push(state("done"));
  assert.equal(shown.length, 0);
});
