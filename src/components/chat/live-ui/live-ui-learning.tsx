"use client";

import * as React from "react";
import { ArrowLeft, ArrowRight, Check, Eye, Info, Play, Plus, RotateCcw, Star, Target, TriangleAlert, X } from "@/components/ui/icons";
import type { LiveCalloutTone, LiveComponent } from "@/lib/live-ui/spec";
import { CodeRunOutput, useCodeRun } from "@/components/chat/code-run";
import { cn } from "@/lib/utils";
import { useLiveReport } from "@/components/chat/live-ui/report";
import type { ExercisePersistedState, QuizPersistedState, StepsPersistedState } from "@/lib/live-ui/state-store";

/*
 * The Live UI components that teach rather than calculate: a guided
 * walkthrough (steps), a self-check (quiz), a key idea (callout) and an
 * ordered process (timeline). docs/design/LIVE_UI.md §2.
 *
 * Same grammar as the rest of Live UI: no card fill, structure from hairlines
 * and type, two weights. Newsreader carries the one display moment in each (a
 * step's title, a question, a key idea), the accent appears only on progress,
 * and motion only answers the reader (a step arriving from the side it was
 * asked for, a wrong answer's single nudge).
 */

type Steps = Extract<LiveComponent, { type: "steps" }>;
type Quiz = Extract<LiveComponent, { type: "quiz" }>;
type Callout = Extract<LiveComponent, { type: "callout" }>;
type Timeline = Extract<LiveComponent, { type: "timeline" }>;

/** Interpolates `{{expr}}` in authored text against the view's scope. */
type Interp = (text: string) => string;

// ── Shared pieces ───────────────────────────────────────────────────────────

/** Segmented progress: one hairline per step, the done ones inked. */
function Segments({
  count,
  current,
  state,
  onSelect,
  labels,
}: {
  count: number;
  current: number;
  /** Per segment: done, missed (a wrong answer) or upcoming. */
  state: (index: number) => "done" | "missed" | "todo";
  onSelect?: (index: number) => void;
  labels: (index: number) => string;
}) {
  return (
    <div className="flex items-center gap-1" role={onSelect ? "group" : undefined} aria-label={onSelect ? "Steps" : undefined}>
      {Array.from({ length: count }, (_, i) => {
        const s = state(i);
        const bar = (
          <span
            aria-hidden
            className={cn(
              "block h-1 w-full rounded-full transition-colors duration-base ease-out-soft",
              i === current ? "bg-[hsl(var(--live,var(--primary)))]" : s === "done" ? "bg-foreground/55" : s === "missed" ? "bg-destructive/45" : "bg-foreground/[0.1]",
            )}
          />
        );
        return onSelect ? (
          <button
            key={i}
            type="button"
            onClick={() => onSelect(i)}
            aria-label={labels(i)}
            aria-current={i === current ? "step" : undefined}
            className="group relative flex h-5 min-w-0 flex-1 items-center rounded-full outline-offset-2 hit-44"
          >
            {bar}
          </button>
        ) : (
          <span key={i} className="flex h-5 min-w-0 flex-1 items-center">
            {bar}
          </span>
        );
      })}
    </div>
  );
}

function Disclosure({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const id = React.useId();
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((v) => !v)}
        className="inline-flex w-fit items-center gap-1.5 rounded-control py-1 text-ui text-muted-foreground transition-colors duration-fast ease-out-soft hover:text-foreground coarse:min-h-11"
      >
        {label}
        <Plus aria-hidden motion="none" className={cn("size-3.5 transition-transform duration-base ease-in-out motion-reduce:transition-none", open && "rotate-45")} />
      </button>
      <div
        id={id}
        aria-hidden={!open}
        inert={!open}
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-base ease-out-soft motion-reduce:[transition-property:opacity]",
          open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">{children}</div>
      </div>
    </div>
  );
}

const navButton =
  "inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-ui font-medium transition-[background-color,color,transform] duration-fast ease-out-soft active:scale-[0.97] motion-reduce:transition-[background-color,color] coarse:h-11 disabled:pointer-events-none disabled:opacity-40";

// ── Steps ───────────────────────────────────────────────────────────────────

/**
 * A guided walkthrough. The step list sits beside the stage once there is
 * room (a map you can jump around), and collapses to the segmented rail at
 * phone width. Each step can carry its own visual — any Live UI components —
 * a "notice" line saying what to look at, and optional detail. The takeaway
 * lands when the reader reaches the end.
 */
export function LiveSteps({
  steps,
  interp,
  renderUI,
  saved,
  onSave,
}: {
  steps: Steps;
  interp: Interp;
  renderUI: (list: readonly LiveComponent[]) => React.ReactNode;
  saved?: StepsPersistedState;
  onSave?: (state: StepsPersistedState) => void;
}) {
  const total = steps.steps.length;
  const [active, setActive] = React.useState(() => Math.min(saved?.a ?? 0, Math.max(0, total - 1)));
  const [reached, setReached] = React.useState(() => Math.min(saved?.r ?? 0, Math.max(0, total - 1)));
  React.useEffect(() => {
    if (!saved) return;
    setActive(Math.min(saved.a, Math.max(0, total - 1)));
    setReached(Math.min(saved.r, Math.max(0, total - 1)));
  }, [saved, total]);
  const dir = React.useRef(1);
  const step = steps.steps[Math.min(active, total - 1)];
  const last = active === total - 1;
  const finished = reached >= total - 1 && last;

  const go = React.useCallback(
    (next: number) => {
      const clamped = Math.max(0, Math.min(total - 1, next));
      dir.current = clamped >= active ? 1 : -1;
      const nextReached = Math.max(reached, clamped);
      setActive(clamped);
      setReached(nextReached);
      onSave?.({ a: clamped, r: nextReached });
    },
    [active, reached, total, onSave],
  );

  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "ArrowRight") {
      e.preventDefault();
      go(active + 1);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      go(active - 1);
    }
  };

  return (
    <div
      className="flex min-w-0 flex-col gap-5 rounded-control outline-offset-4"
      tabIndex={0}
      onKeyDown={onKeyDown}
      aria-roledescription="walkthrough"
      aria-label={steps.title ? interp(steps.title) : "Walkthrough"}
    >
      <div className={cn("flex flex-col gap-2", !steps.title && "@[40rem]:hidden")}>
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 text-ui font-medium text-foreground">{steps.title ? interp(steps.title) : null}</p>
          {/* The step list shows the position once it is visible; the count is for the narrow rail. */}
          <p className="shrink-0 text-ui tabular-nums text-muted-foreground @[40rem]:hidden">
            {active + 1} of {total}
          </p>
        </div>
        <div className="@[40rem]:hidden">
          <Segments
            count={total}
            current={active}
            state={(i) => (i <= reached ? "done" : "todo")}
            onSelect={go}
            labels={(i) => `Step ${i + 1}: ${steps.steps[i].title}`}
          />
        </div>
      </div>

      <div className="grid min-w-0 gap-8 @[40rem]:grid-cols-[12rem_minmax(0,1fr)]">
        <ol className="hidden min-w-0 flex-col @[40rem]:flex" aria-label="Steps">
          {steps.steps.map((s, i) => {
            const on = i === active;
            const done = i < active || (i <= reached && i !== active);
            return (
              <li key={i}>
                <button
                  type="button"
                  onClick={() => go(i)}
                  aria-current={on ? "step" : undefined}
                  className={cn(
                    "group relative grid w-full grid-cols-[1.5rem_minmax(0,1fr)] items-baseline gap-2 py-2 pl-3 text-left transition-colors duration-fast ease-out-soft",
                    "before:absolute before:inset-y-1 before:left-0 before:w-[2px] before:rounded-full before:transition-colors before:duration-base",
                    on ? "before:bg-[hsl(var(--live,var(--primary)))]" : "before:bg-transparent hover:before:bg-foreground/15",
                  )}
                >
                  <span className={cn("text-caption font-medium tabular-nums", on ? "text-[hsl(var(--live,var(--primary)))]" : "text-muted-foreground")}>
                    {done ? <Check aria-hidden className="inline-block size-3.5 align-[-2px] text-success-ink" /> : String(i + 1).padStart(2, "0")}
                  </span>
                  <span className={cn("min-w-0 text-ui leading-snug", on ? "font-medium text-foreground" : "text-muted-foreground group-hover:text-foreground")}>
                    {s.title}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>

        <div
          key={active}
          className="flex min-w-0 flex-col gap-4 motion-safe:animate-stage-in"
          style={{ "--stage-dx": dir.current > 0 ? "12px" : "-12px" } as React.CSSProperties}
          aria-live="polite"
        >
          <div className="flex flex-col gap-2">
            <h5 className="text-body font-semibold leading-snug tracking-[-0.01em] text-foreground">{step.title}</h5>
            {step.summary ? <p className="text-body leading-7 text-foreground">{interp(step.summary)}</p> : null}
          </div>

          {step.ui.length ? <div className="flex min-w-0 flex-col gap-5 py-1">{renderUI(step.ui)}</div> : null}

          {step.notice ? (
            <p className="grid grid-cols-[1rem_minmax(0,1fr)] gap-2 text-ui leading-6">
              <Eye aria-hidden className="mt-1 size-3.5 text-muted-foreground" />
              <span className="min-w-0 text-muted-foreground">
                <span className="font-medium text-foreground">Notice </span>
                {interp(step.notice)}
              </span>
            </p>
          ) : null}

          {step.detail ? (
            <Disclosure label="More detail">
              <p className="whitespace-pre-line border-l border-border pl-4 pt-1 text-ui leading-relaxed text-foreground">{interp(step.detail)}</p>
            </Disclosure>
          ) : null}

          {finished && steps.takeaway ? (
            <p className="border-l-2 border-foreground/60 pl-4 text-[0.9375rem] leading-relaxed text-foreground motion-safe:animate-fade-in-up">
              {interp(steps.takeaway)}
            </p>
          ) : null}
        </div>
      </div>

      {total > 1 ? (
        <div className="flex items-center justify-between gap-3 border-t border-border/50 pt-3">
          <button type="button" onClick={() => go(active - 1)} disabled={active === 0} className={cn(navButton, "shrink-0 whitespace-nowrap text-muted-foreground hover:bg-accent hover:text-foreground")}>
            <ArrowLeft aria-hidden className="size-3.5" />
            Back
          </button>
          {last ? (
            <button type="button" onClick={() => go(0)} className={cn(navButton, "text-muted-foreground hover:bg-accent hover:text-foreground")}>
              <RotateCcw aria-hidden className="size-3.5" />
              Start over
            </button>
          ) : (
            <button
              type="button"
              onClick={() => go(active + 1)}
              className={cn(navButton, "max-w-[70%] bg-foreground text-background hover:bg-foreground/85")}
            >
              {/* A phone has room for "Next" alone; the step's title is on the rail above. */}
              <span className="truncate @[32rem]:hidden">Next</span>
              <span className="hidden truncate @[32rem]:inline">Next: {steps.steps[active + 1].title}</span>
              <ArrowRight aria-hidden className="size-3.5 shrink-0" />
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}

// ── Quiz ────────────────────────────────────────────────────────────────────

const LETTERS = "ABCDEF";

/**
 * A self-check, answered in place (it never sends a message). One question at
 * a time; choosing locks the answer, marks it, and explains. The end is a
 * score with the questions it came from, and a way to go again.
 */
export function LiveQuiz({
  quiz,
  interp,
  saved,
  onSave,
}: {
  quiz: Quiz;
  interp: Interp;
  saved?: QuizPersistedState;
  onSave?: (state: QuizPersistedState) => void;
}) {
  const total = quiz.questions.length;
  const [current, setCurrent] = React.useState(() => Math.min(saved?.i ?? 0, Math.max(0, total - 1)));
  const [answers, setAnswers] = React.useState<(number | null)[]>(() =>
    quiz.questions.map((_, idx) => (saved?.a?.[idx] !== undefined ? saved.a[idx] : null)),
  );
  const [done, setDone] = React.useState(() => Boolean(saved?.d));
  React.useEffect(() => {
    if (!saved) return;
    setCurrent(Math.min(saved.i, Math.max(0, total - 1)));
    setAnswers(quiz.questions.map((_, idx) => (saved.a?.[idx] !== undefined ? saved.a[idx] : null)));
    setDone(Boolean(saved.d));
  }, [saved, total, quiz.questions]);
  const q = quiz.questions[Math.min(current, total - 1)];
  const chosen = answers[current];
  const answered = chosen !== null && chosen !== undefined;
  const right = answered && chosen === q.answer;
  const score = answers.filter((a, i) => a === quiz.questions[i].answer).length;
  const attempted = answers.filter((a) => a !== null && a !== undefined).length;
  const missed = quiz.questions
    .map((qq, i) => (answers[i] !== null && answers[i] !== undefined && answers[i] !== qq.answer ? `"${qq.question.slice(0, 80)}"` : null))
    .filter((m): m is string => m !== null);
  useLiveReport(
    `quiz:${quiz.key}`,
    attempted === 0
      ? null
      : `${quiz.title ?? "Quiz"}: ${done ? "finished" : `${attempted} of ${total} answered`}, ${score} right${missed.length ? `; missed ${missed.slice(0, 4).join(", ")}` : ""}`,
  );

  const reset = () => {
    const fresh = quiz.questions.map(() => null);
    setAnswers(fresh);
    setCurrent(0);
    setDone(false);
    onSave?.({ i: 0, a: fresh, d: false });
  };

  if (done) {
    return (
      <div className="flex min-w-0 flex-col gap-4" aria-live="polite">
        {quiz.title ? <p className="text-ui font-medium">{interp(quiz.title)}</p> : null}
        <p className="flex items-baseline gap-3">
          <span className="text-[2rem] font-semibold leading-none tracking-[-0.02em] tabular-nums text-foreground">
            {score}
            <span className="text-muted-foreground">/{total}</span>
          </span>
          <span className="text-ui text-muted-foreground">{score === total ? "All correct." : score === 0 ? "Worth another look." : "Correct answers."}</span>
        </p>
        <ol className="flex flex-col divide-y divide-border/40 border-y border-border/40">
          {quiz.questions.map((item, i) => {
            const ok = answers[i] === item.answer;
            return (
              <li key={i} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-baseline gap-2.5 py-2.5">
                {ok ? <Check aria-label="Correct" className="size-3.5 text-success-ink" /> : <X aria-label="Missed" className="size-3.5 text-destructive-ink" />}
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-ui text-foreground">{interp(item.question)}</span>
                  {!ok ? <span className="text-caption text-muted-foreground">Answer: {item.options[item.answer].label}</span> : null}
                </span>
              </li>
            );
          })}
        </ol>
        <button type="button" onClick={reset} className={cn(navButton, "-ml-3 w-fit text-muted-foreground hover:bg-accent hover:text-foreground")}>
          <RotateCcw aria-hidden className="size-3.5" />
          Try again
        </button>
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <p className="min-w-0 text-ui font-medium">{quiz.title ? interp(quiz.title) : total > 1 ? "Check yourself" : null}</p>
          {total > 1 ? (
            <p className="shrink-0 text-ui tabular-nums text-muted-foreground">
              {current + 1} of {total}
            </p>
          ) : null}
        </div>
        {total > 1 ? (
          <Segments
            count={total}
            current={current}
            state={(i) => (answers[i] === null ? "todo" : answers[i] === quiz.questions[i].answer ? "done" : "missed")}
            labels={(i) => `Question ${i + 1}`}
          />
        ) : null}
      </div>

      <p key={current} className="live-display-title motion-safe:animate-fade-in">
        {interp(q.question)}
      </p>

      <div role="group" aria-label="Answers" className="flex flex-col gap-1.5">
        {q.options.map((o, i) => {
          const state = !answered ? "idle" : i === q.answer ? "right" : i === chosen ? "wrong" : "dim";
          return (
            <button
              key={`${current}-${i}`}
              type="button"
              aria-disabled={answered}
              aria-pressed={i === chosen}
              onClick={() => {
                if (answered) return;
                const nextAnswers = answers.map((a, k) => (k === current ? i : a));
                setAnswers(nextAnswers);
                onSave?.({ i: current, a: nextAnswers, d: done });
              }}
              className={cn(
                "group/opt grid w-full grid-cols-[1.75rem_minmax(0,1fr)] items-center gap-3 rounded-card border px-3 py-3 text-left transition-[background-color,border-color,opacity,transform,box-shadow] duration-base ease-out-soft active:scale-[0.99] motion-reduce:transition-[background-color,border-color,opacity,box-shadow] coarse:min-h-11",
                state === "idle" && "border-border/70 bg-card hover:border-[hsl(var(--live,var(--primary))/0.45)]",
                state === "right" && "border-success/50 bg-success/[0.07]",
                state === "wrong" && "border-destructive/45 bg-destructive/[0.06] motion-safe:animate-nudge",
                state === "dim" && "border-border/50 opacity-55",
                answered && "cursor-default",
              )}
            >
              <span
                aria-hidden
                className={cn(
                  "flex size-7 items-center justify-center rounded-full text-caption font-semibold tabular-nums transition-colors duration-base",
                  state === "right" ? "bg-success text-white" : state === "wrong" ? "bg-destructive text-white" : "bg-foreground/[0.06] text-muted-foreground group-hover/opt:bg-[hsl(var(--live,var(--primary))/0.12)] group-hover/opt:text-[hsl(var(--live,var(--primary)))]",
                )}
              >
                {state === "right" ? <Check className="size-3.5 motion-safe:animate-pop-in" /> : state === "wrong" ? <X className="size-3.5 motion-safe:animate-pop-in" /> : LETTERS[i]}
              </span>
              <span className="min-w-0 text-ui leading-snug text-foreground">{o.label}</span>
            </button>
          );
        })}
      </div>

      {q.hint && !answered ? (
        <Disclosure label="Hint">
          <p className="pt-1 text-ui italic leading-relaxed text-muted-foreground">{interp(q.hint)}</p>
        </Disclosure>
      ) : null}

      {answered ? (
        <div className="flex flex-col gap-3 border-t border-border/50 pt-3 motion-safe:animate-fade-in" aria-live="polite">
          <p className="text-ui leading-relaxed text-foreground">
            <span className={cn("font-medium", right ? "text-success-ink" : "text-destructive-ink")}>{right ? "Correct." : "Not quite."}</span>{" "}
            {interp(q.options[chosen].explanation ?? q.explanation ?? (right ? "" : `The answer is ${q.options[q.answer].label}.`))}
          </p>
          <div className="flex justify-end">
            {current < total - 1 ? (
              <button
                type="button"
                onClick={() => {
                  const next = current + 1;
                  setCurrent(next);
                  onSave?.({ i: next, a: answers, d: done });
                }}
                className={cn(navButton, "bg-foreground text-background hover:bg-foreground/85")}
              >
                Next question
                <ArrowRight aria-hidden className="size-3.5" />
              </button>
            ) : total > 1 ? (
              <button
                type="button"
                onClick={() => {
                  setDone(true);
                  onSave?.({ i: current, a: answers, d: true });
                }}
                className={cn(navButton, "bg-foreground text-background hover:bg-foreground/85")}
              >
                See your score
                <ArrowRight aria-hidden className="size-3.5" />
              </button>
            ) : (
              <button type="button" onClick={reset} className={cn(navButton, "text-muted-foreground hover:bg-accent hover:text-foreground")}>
                <RotateCcw aria-hidden className="size-3.5" />
                Try again
              </button>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ── Callout ─────────────────────────────────────────────────────────────────

const TONE: Record<LiveCalloutTone, { label: string; Icon: typeof Info; rule: string }> = {
  insight: { label: "Key idea", Icon: Target, rule: "border-foreground/60" },
  tip: { label: "Tip", Icon: Star, rule: "border-success/60" },
  warning: { label: "Watch out", Icon: TriangleAlert, rule: "border-warning/70" },
  note: { label: "Note", Icon: Info, rule: "border-foreground/25" },
};

/** One idea, set apart: a ruled margin, its kind in small type, the idea in Newsreader. */
export function LiveCallout({ callout, interp }: { callout: Callout; interp: Interp }) {
  const tone = TONE[callout.tone];
  return (
    <aside className={cn("flex min-w-0 flex-col gap-2 border-l-2 py-0.5 pl-4", tone.rule)}>
      <p className="flex items-center gap-1.5 text-caption text-muted-foreground">
        <tone.Icon aria-hidden className="size-3.5" />
        {callout.title ? interp(callout.title) : tone.label}
      </p>
      <p className="live-callout-body whitespace-pre-line">{interp(callout.text)}</p>
      {callout.more ? (
        <Disclosure label="Read more">
          <p className="whitespace-pre-line pt-1 text-ui leading-relaxed text-foreground">{interp(callout.more)}</p>
        </Disclosure>
      ) : null}
    </aside>
  );
}

// ── Timeline ────────────────────────────────────────────────────────────────

/** Ordered stages on a single rail; a time, when given, sits right of the label. */
export function LiveTimeline({ timeline, interp }: { timeline: Timeline; interp: Interp }) {
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {timeline.title ? <p className="text-ui font-medium">{interp(timeline.title)}</p> : null}
      <ol className="flex min-w-0 flex-col">
        {timeline.items.map((item, i) => {
          const last = i === timeline.items.length - 1;
          return (
            <li key={i} className="relative grid min-w-0 grid-cols-[1.75rem_minmax(0,1fr)] gap-x-3">
              {!last ? <span aria-hidden className="absolute bottom-0 left-[0.875rem] top-7 w-px -translate-x-1/2 bg-border" /> : null}
              <span
                aria-hidden
                className="relative z-[1] mt-0.5 flex size-7 items-center justify-center rounded-full bg-[hsl(var(--live,var(--primary))/0.1)] text-caption font-semibold tabular-nums text-[hsl(var(--live,var(--primary)))] ring-4 ring-card"
              >
                {i + 1}
              </span>
              <div className={cn("flex min-w-0 flex-col gap-0.5 pt-1", !last && "pb-4")}>
                <p className="flex min-w-0 items-baseline justify-between gap-3">
                  <span className="min-w-0 text-ui font-medium text-foreground">{interp(item.label)}</span>
                  {item.time ? <span className="shrink-0 text-ui tabular-nums text-muted-foreground">{item.time}</span> : null}
                </p>
                {item.detail ? <p className="text-ui leading-relaxed text-muted-foreground">{interp(item.detail)}</p> : null}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

// ── Exercise ────────────────────────────────────────────────────────────────

/** The exercise card's buttons: 32px, the controls' 8px corners, one line;
 *  44px under a finger through the invisible `hit-44` pad. */
const exerciseButton =
  "relative inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-ui font-medium hit-44 transition-[background-color,color,transform] duration-fast ease-out-soft active:scale-[0.97] motion-reduce:transition-[background-color,color] disabled:pointer-events-none disabled:opacity-35";

type Exercise = Extract<LiveComponent, { type: "exercise" }>;

/** `**bold**` and `` `code` `` in an exercise statement; everything else literal. */
function Statement({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return (
    <p className="min-w-0 whitespace-pre-line text-body leading-relaxed text-foreground">
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") && p.length > 4 ? (
          <strong key={i} className="font-medium text-foreground">
            {p.slice(2, -2)}
          </strong>
        ) : p.startsWith("`") && p.endsWith("`") && p.length > 2 ? (
          <code key={i} className="rounded-sm bg-foreground/[0.06] px-1 font-mono text-[0.9em]">
            {p.slice(1, -1)}
          </code>
        ) : (
          <React.Fragment key={i}>{p}</React.Fragment>
        ),
      )}
    </p>
  );
}

/**
 * A practice card, as ChatGPT draws them: the exercise, a box to answer in (a
 * monospace editor when the exercise names a language), hints one at a time,
 * and Send, which posts the answer as the user's next message so the model
 * corrects it in the conversation. The view never holds the solution.
 */
export function LiveExercise({
  exercise,
  interp,
  onPrompt,
  saved,
  onSave,
}: {
  exercise: Exercise;
  interp: Interp;
  onPrompt?: (text: string) => void;
  saved?: ExercisePersistedState;
  onSave?: (state: ExercisePersistedState) => void;
}) {
  const [answer, setAnswer] = React.useState(() => saved?.draft ?? "");
  const [shown, setShown] = React.useState(() => saved?.shown ?? 0);
  const [sent, setSent] = React.useState(() => Boolean(saved?.sent));
  React.useEffect(() => {
    if (!saved) return;
    setAnswer(saved.draft);
    setShown(saved.shown);
    setSent(saved.sent);
  }, [saved]);
  const code = Boolean(exercise.language);
  const title = interp(exercise.title);
  // Try the answer before sending it: the same Run as a chat code block.
  const runner = useCodeRun(exercise.language ?? "");
  const runnable = runner.target !== null;
  const canSend = Boolean(onPrompt) && answer.trim().length > 0 && !sent;

  const send = () => {
    if (!canSend) return;
    const body = code ? `\`\`\`${exercise.language}\n${answer.trim()}\n\`\`\`` : answer.trim();
    onPrompt?.(`**${title}**\n\n${body}`);
    setSent(true);
    onSave?.({ draft: answer, shown, sent: true });
  };

  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-3 rounded-panel border border-border/70 bg-foreground/[0.02] p-4 sm:p-5">
      <div className="flex items-baseline justify-between gap-4">
        <p className="min-w-0 text-body font-medium text-foreground">{title}</p>
        {exercise.tag ? <span className="shrink-0 text-caption text-muted-foreground">{interp(exercise.tag)}</span> : null}
      </div>
      <Statement text={interp(exercise.prompt)} />
      {/* The answer and its output share one surface, as a code block and its output do. */}
      <div className="overflow-hidden rounded-field bg-secondary">
        <textarea
          value={answer}
          onChange={(e) => {
            setAnswer(e.target.value);
            onSave?.({ draft: e.target.value, shown, sent });
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              send();
            }
          }}
          readOnly={sent}
          rows={code ? 5 : 3}
          spellCheck={!code}
          aria-label={`Your answer to ${title}`}
          placeholder={exercise.placeholder ?? (code ? "-- Your query" : "Your answer")}
          className={cn(
            "block min-h-[5.5rem] w-full resize-y border-0 bg-transparent px-4 py-3 text-ui leading-relaxed text-foreground outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30",
            code && "font-mono",
            sent && "text-muted-foreground",
          )}
        />
        {runnable && runner.open && runner.target ? (
          <CodeRunOutput target={runner.target} code={answer} nonce={runner.nonce} onClose={runner.close} />
        ) : null}
      </div>
      {shown > 0 ? (
        <ol className="flex flex-col gap-1.5" aria-live="polite">
          {exercise.hints.slice(0, shown).map((hint, i) => (
            <li key={i} className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-baseline gap-2 text-ui text-muted-foreground">
              <Info aria-hidden className="size-3.5 translate-y-0.5" />
              <span>
                {exercise.hints.length > 1 ? <span className="text-muted-foreground">Hint {i + 1}. </span> : null}
                {interp(hint)}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      <div className="flex flex-wrap items-center gap-1.5">
        {shown < exercise.hints.length && !sent ? (
          <button
            type="button"
            onClick={() => {
              const next = shown + 1;
              setShown(next);
              onSave?.({ draft: answer, shown: next, sent });
            }}
            className={cn(exerciseButton, "-ml-2.5 text-muted-foreground hover:bg-accent hover:text-foreground")}
          >
            <Eye aria-hidden className="size-3.5" />
            {shown === 0 ? "Show a hint" : "Another hint"}
          </button>
        ) : null}
        <span className="ml-auto flex items-center gap-1.5">
          {sent ? (
            <span className="inline-flex h-8 items-center gap-1.5 text-ui text-muted-foreground" aria-live="polite">
              <Check aria-hidden className="size-3.5" />
              Sent for correction
            </span>
          ) : (
            <>
              {runnable ? (
                <button
                  type="button"
                  onClick={runner.run}
                  disabled={!answer.trim()}
                  className={cn(exerciseButton, "border border-border text-foreground hover:bg-accent")}
                >
                  <Play aria-hidden className="size-3.5" />
                  Run
                </button>
              ) : null}
              <button
                type="button"
                onClick={send}
                disabled={!canSend}
                title={onPrompt ? undefined : "Available in a conversation"}
                className={cn(exerciseButton, "bg-foreground text-background hover:bg-foreground/90")}
              >
                Send answer
              </button>
            </>
          )}
        </span>
      </div>
    </section>
  );
}
