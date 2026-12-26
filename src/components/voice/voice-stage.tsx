"use client";

import * as React from "react";

import { onVoiceFrame } from "@/components/voice/voice-level-loop";
import type { VoiceController } from "@/components/chat/voice-engine";
import { useReducedMotion } from "@/lib/motion-preference";
import { easeLevel, type VoiceCallView } from "@/lib/voice-call-state";
import { readVoiceBands, readVoiceLevel, VOICE_BAND_COUNT } from "@/lib/voice-level";
import { voiceModelLabel } from "@/lib/voice-relay-protocol";
import { cn } from "@/lib/utils";

/*
 * THE VOICE STAGE: an atmospheric, audio-reactive presence above the composer.
 *
 * Opens by default whenever a voice call starts so the experience immediately
 * feels serene and alive (like ChatGPT Advanced Voice and Gemini Live), while
 * staying in-flow above the composer so the conversation remains scrollable
 * and accessible. The user can collapse or expand it anytime; their choice is
 * remembered per browser. When collapsed, no animation frame loop runs.
 */

const STORAGE_KEY = "juno:voice:stage";
const listeners = new Set<() => void>();
let expanded: boolean | null = null;

function readStored(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

function snapshot(): boolean {
  if (expanded === null) expanded = typeof window === "undefined" ? true : readStored();
  return expanded;
}

export function setVoiceStageExpanded(next: boolean) {
  expanded = next;
  try {
    window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
  } catch {
    /* default open is fine */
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
    () => true
  );
}

/** Who the orb follows, from the call's one state: whoever is audible, else nobody. */
function orbVoice(view: VoiceCallView): "you" | "alevr" | null {
  if (view.meter === "you" || view.meter === "alevr") return view.meter;
  return null;
}

/**
 * Multi-layered organic luminous voice orb driven at 60fps by real microphone
 * and assistant audio amplitude + spectral bands (transform + opacity only).
 *
 * Layers:
 * - Outer ambient aura: wide atmospheric bloom responsive to vocal energy
 * - Fluid mid-ring: soft luminous membrane with gentle harmonic breath
 * - Sculpted inner core: tactile monochrome-silver / indigo-slate sphere
 * - Interior resonance veil: subtle flowing sheen that glides with voice cadence
 * - Specular highlight: crisp curved upper-left reflection
 *
 * Reduced motion: zero animation loop, serene still orb toned per call state.
 */
export function VoiceOrb({ view, size }: { view: VoiceCallView; size: number }) {
  const reduced = useReducedMotion();
  const aura = React.useRef<HTMLSpanElement>(null);
  const ring = React.useRef<HTMLSpanElement>(null);
  const core = React.useRef<HTMLSpanElement>(null);
  const veil = React.useRef<HTMLSpanElement>(null);
  const highlight = React.useRef<HTMLSpanElement>(null);

  const who = orbVoice(view);
  const whoRef = React.useRef(who);
  whoRef.current = who;

  const stateRef = React.useRef(view.state);
  stateRef.current = view.state;

  const loop = React.useRef<{ wake: () => void } | null>(null);

  React.useEffect(() => {
    if (reduced) return;
    let level = 0;
    let lowBand = 0;
    let highBand = 0;
    let phase = 0;
    const bands = new Float32Array(VOICE_BAND_COUNT);

    const handle = onVoiceFrame((_now, dt) => {
      const speaker = whoRef.current;
      const callState = stateRef.current;
      const baseScale = callState === "thinking" ? 0.9 : callState === "muted" ? 0.94 : 1;

      const targetLevel = speaker
        ? Math.min(1, readVoiceLevel(speaker === "you" ? "user" : "assistant") * 1.55)
        : 0;
      level = easeLevel(level, targetLevel, dt, 65, 240);

      if (speaker) {
        readVoiceBands(bands);
        lowBand = easeLevel(lowBand, Math.min(1, (bands[0] + bands[1]) * 0.7), dt, 80, 260);
        highBand = easeLevel(highBand, Math.min(1, (bands[3] + bands[4]) * 0.8), dt, 75, 250);
      } else {
        lowBand = easeLevel(lowBand, 0, dt, 80, 240);
        highBand = easeLevel(highBand, 0, dt, 80, 240);
      }

      phase = (phase + dt * (0.0014 + level * 0.0032)) % (Math.PI * 2);
      const driftX = Math.sin(phase) * (2.5 + level * 6.5);
      const driftY = Math.cos(phase * 0.85) * (2 + level * 5.5);

      // Gentle organic breathing ratios so speech feels fluid rather than mechanical.
      const stretchX = baseScale + 0.145 * level + 0.024 * lowBand * Math.sin(phase);
      const stretchY = baseScale + 0.145 * level + 0.024 * highBand * Math.cos(phase);

      const c = core.current;
      const r = ring.current;
      const a = aura.current;
      const v = veil.current;
      const h = highlight.current;

      if (c) {
        c.style.transform = `scale(${stretchX.toFixed(4)}, ${stretchY.toFixed(4)})`;
      }
      if (r) {
        const ringScale = (callState === "thinking" ? 0.98 : 1.03) + 0.24 * level + 0.03 * lowBand;
        r.style.transform = `scale(${ringScale.toFixed(4)})`;
        r.style.opacity = (0.28 + 0.52 * level).toFixed(3);
      }
      if (a) {
        const auraScale = 1.08 + 0.38 * level;
        a.style.transform = `scale(${auraScale.toFixed(4)})`;
        a.style.opacity = (0.18 + 0.56 * level).toFixed(3);
      }
      if (v) {
        v.style.transform = `translate3d(${driftX.toFixed(2)}px, ${driftY.toFixed(2)}px, 0) scale(${(1 + 0.18 * level).toFixed(4)})`;
        v.style.opacity = (0.34 + 0.46 * level).toFixed(3);
      }
      if (h) {
        h.style.transform = `scale(${(baseScale + 0.13 * level).toFixed(4)})`;
        h.style.opacity = (0.62 + 0.28 * level).toFixed(3);
      }

      return speaker !== null || level > 0.002 || lowBand > 0.002 || highBand > 0.002;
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
      <span ref={aura} className="voice-orb__aura absolute inset-0 rounded-full" />
      <span ref={ring} className="voice-orb__ring absolute inset-[7%] rounded-full" />
      <span ref={core} className="voice-orb__core absolute inset-[16%] overflow-hidden rounded-full">
        <span ref={veil} className="voice-orb__veil absolute -inset-[18%] rounded-full" />
      </span>
      <span ref={highlight} className="voice-orb__highlight pointer-events-none absolute inset-[16%] rounded-full" />
    </span>
  );
}

/**
 * The voice stage above the composer while expanded: active model caption,
 * luminous audio-reactive orb, crisp speaker state label, and live editorial
 * captions. Hidden from screen readers: the chip's live region and chat
 * transcript already announce everything cleanly.
 */
export function VoiceStage({ voice, view }: { voice: VoiceController; view: VoiceCallView }) {
  const open = useVoiceStageExpanded();
  const callUp =
    voice.status === "live" ||
    voice.status === "connecting" ||
    voice.status === "reconnecting" ||
    voice.status === "idle";
  if (!open || !callUp) return null;

  const lines = voice.transcript;
  const last = lines.length ? lines[lines.length - 1] : null;
  const caption = last?.text.trim() || null;
  const activeModelName = voiceModelLabel(voice.model ?? voice.selectedModel);
  const activeSpeaker = view.state === "listening" || view.state === "speaking";

  return (
    <div
      aria-hidden="true"
      className="voice-stage mx-auto mb-3 flex w-full max-w-[40rem] flex-col items-center justify-center gap-4 px-5 py-3 [min-height:clamp(15rem,38vh,22rem)]"
    >
      {activeModelName ? (
        <span className="text-caption font-medium text-muted-foreground">{activeModelName}</span>
      ) : null}

      <VoiceOrb view={view} size={160} />

      <div className="flex w-full max-w-[34rem] flex-col items-center gap-1.5 text-center">
        <p
          className={cn(
            "text-ui font-medium tracking-tight",
            activeSpeaker ? "text-foreground" : "text-muted-foreground"
          )}
        >
          {view.word}
        </p>

        {caption ? (
          <p
            key={`${last?.role ?? "line"}-${lines.length}`}
            className={cn(
              "voice-caption line-clamp-3 text-balance text-body leading-relaxed",
              last?.role === "assistant" ? "text-foreground" : "text-muted-foreground"
            )}
          >
            {caption}
          </p>
        ) : view.state === "listening" ? (
          <p className="text-caption text-muted-foreground">Speak naturally — interrupt anytime</p>
        ) : null}
      </div>
    </div>
  );
}
