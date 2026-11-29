"use client";

import * as React from "react";

import { onVoiceFrame } from "@/components/voice/voice-level-loop";
import type { VoiceController } from "@/components/chat/voice-engine";
import { useReducedMotion } from "@/lib/motion-preference";
import { easeLevel, type VoiceCallView } from "@/lib/voice-call-state";
import { readVoiceLevel } from "@/lib/voice-level";
import { cn } from "@/lib/utils";

/*
 * THE CALL VIEW: a presence for the call, asked for, never imposed.
 *
 * Voice happens in the thread (INTERACTION_SPEC C16), and that stays the
 * default: the chip, the controls and the transcript. The call view is the
 * owner's ask of 29 Nov 2026 ("something that looks good"): one button in the
 * call's controls opens a stage above the composer, in the flow (the thread
 * stays above it, scrollable), holding a graphite orb that moves with the
 * actual audio — your microphone while you talk, Alevr's voice while it
 * answers — the call's word, and the last line said. Nothing on it is
 * decoration over real state: it reads the same level bus as the chip's meter.
 *
 * The choice is remembered per browser (a convenience, so a failed read just
 * means the default). Closed, it costs nothing: no frame loop runs.
 */

const STORAGE_KEY = "juno:voice:stage";
const listeners = new Set<() => void>();
let expanded: boolean | null = null;

function readStored(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function snapshot(): boolean {
  if (expanded === null) expanded = typeof window === "undefined" ? false : readStored();
  return expanded;
}

export function setVoiceStageExpanded(next: boolean) {
  expanded = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
  } catch {
    /* the default (closed) is fine */
  }
  for (const listener of listeners) listener();
}

export function useVoiceStageExpanded(): boolean {
  return React.useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot,
    () => false
  );
}

/** Who the orb follows, from the call's one state: whoever is audible, else nobody. */
function orbVoice(view: VoiceCallView): "you" | "alevr" | null {
  if (view.meter === "you" || view.meter === "alevr") return view.meter;
  return null;
}

/**
 * The orb: a core and a halo, moved only by transform and opacity, written
 * per frame from the level bus (lib/voice-level.ts) on the shared voice frame
 * loop, which sleeps once the orb has settled. Your voice is graphite, Alevr's
 * the accent; thinking settles it smaller and quieter, muted desaturates it.
 * Reduced motion: no loop at all, a still orb in the state's tone.
 */
export function VoiceOrb({ view, size }: { view: VoiceCallView; size: number }) {
  const reduced = useReducedMotion();
  const core = React.useRef<HTMLSpanElement>(null);
  const halo = React.useRef<HTMLSpanElement>(null);
  const who = orbVoice(view);
  const whoRef = React.useRef(who);
  whoRef.current = who;
  // Thinking rests the core a little smaller (the CSS says so for reduced
  // motion; with the loop running, the script owns the transform).
  const baseRef = React.useRef(1);
  baseRef.current = view.state === "thinking" ? 0.92 : 1;
  const loop = React.useRef<{ wake: () => void } | null>(null);

  React.useEffect(() => {
    if (reduced) return;
    let level = 0;
    const handle = onVoiceFrame((_now, dt) => {
      const speaker = whoRef.current;
      const target = speaker ? Math.min(1, readVoiceLevel(speaker === "you" ? "user" : "assistant") * 1.5) : 0;
      level = easeLevel(level, target, dt, 70, 260);
      const c = core.current;
      const h = halo.current;
      if (c) c.style.transform = `scale(${(baseRef.current + 0.16 * level).toFixed(4)})`;
      if (h) {
        h.style.transform = `scale(${(1.04 + 0.34 * level).toFixed(4)})`;
        h.style.opacity = (0.18 + 0.5 * level).toFixed(3);
      }
      return speaker !== null || level > 0.002;
    });
    loop.current = handle;
    return () => {
      handle.stop();
      loop.current = null;
    };
  }, [reduced]);

  React.useEffect(() => {
    loop.current?.wake();
  }, [who, view.state]);

  return (
    <span
      aria-hidden="true"
      data-orb={who ?? view.state}
      className="voice-orb relative grid shrink-0 place-items-center"
      style={{ width: size, height: size }}
    >
      <span ref={halo} className="voice-orb__halo absolute inset-0 rounded-full" />
      <span ref={core} className="voice-orb__core absolute inset-[14%] rounded-full" />
    </span>
  );
}

/**
 * The stage above the composer while the call view is open: the orb, the
 * call's word, and the last line said in the call (yours or Alevr's), two
 * lines at most. In the flow, so the thread above stays readable and the
 * composer below stays where it was. Hidden from screen readers: the chip's
 * live region and the transcript already say all of it.
 */
export function VoiceStage({ voice, view }: { voice: VoiceController; view: VoiceCallView }) {
  const open = useVoiceStageExpanded();
  const callUp = voice.status === "live" || voice.status === "connecting" || voice.status === "reconnecting" || voice.status === "idle";
  if (!open || !callUp) return null;
  const lines = voice.transcript;
  const last = lines.length ? lines[lines.length - 1] : null;
  const caption = last?.text.trim() || null;
  return (
    <div aria-hidden="true" className="voice-stage mx-auto mb-3 flex w-full max-w-[39rem] flex-col items-center justify-center gap-4 px-4 [height:clamp(13rem,36vh,21rem)]">
      <VoiceOrb view={view} size={144} />
      <p className={cn("text-ui font-medium", view.state === "listening" || view.state === "speaking" ? "text-foreground" : "text-muted-foreground")}>
        {view.word}
      </p>
      {caption ? <p className="line-clamp-2 max-w-[34rem] text-balance text-center text-body text-muted-foreground">{caption}</p> : null}
    </div>
  );
}
