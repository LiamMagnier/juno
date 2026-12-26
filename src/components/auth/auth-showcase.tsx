"use client";

import * as React from "react";
import {
  AudioLines,
  Check,
  Code2,
  GitBranch,
  JunoOrbit,
  Sparkles,
  Telescope,
  Terminal,
} from "@/components/ui/icons";
import { ContinuumMark } from "@/components/brand/continuum-mark";
import { GalaxyMark } from "@/components/brand/galaxy-mark";
import { prefersReducedMotion, useReducedMotion } from "@/lib/motion-preference";

/**
 * Interactive luminous showcase panel on /sign-in and /sign-up.
 *
 * Replaces the static dark side panel with a living obsidian-indigo canvas:
 * subtle chromatic light planes drift smoothly over the dot matrix while
 * four clickable showcase pills cycle through authentic Alevr micro-cards.
 */

const DWELL_MS = 6400;

interface ShowcaseItem {
  id: "unified" | "research" | "orbit" | "media";
  label: string;
  caption: string;
}

const ITEMS: readonly ShowcaseItem[] = [
  {
    id: "unified",
    label: "Unified Chat & Code",
    caption: "Every frontier model and a review-first code workspace in one thread.",
  },
  {
    id: "research",
    label: "Deep Research",
    caption: "Plans searches, reads primary sources, and cites every single claim.",
  },
  {
    id: "orbit",
    label: "Orbit Cloud Computers",
    caption: "Autonomous agents with real permissions, files, and inspectable runs.",
  },
  {
    id: "media",
    label: "Live Voice & Media",
    caption: "Low-latency voice conversations beside Nano Banana 3 image generation.",
  },
];

const WAVE = [28, 46, 72, 92, 62, 40, 80, 100, 68, 48, 86, 54, 36, 70, 44, 26];

function MicroCard({ id, reduce }: { id: ShowcaseItem["id"]; reduce: boolean }) {
  if (id === "unified") {
    return (
      <div className="alv-auth-card" aria-hidden="true">
        <div className="alv-auth-card-bar">
          <span className="alv-auth-card-title">
            <Code2 />
            <span>trial-templates</span>
          </span>
          <span className="alv-auth-card-pill">
            <GitBranch />
            <span>feat/onboarding</span>
          </span>
        </div>
        <div className="alv-auth-model-strip">
          <span className="alv-auth-model-chip" data-on="">
            <ContinuumMark size={13} />
            Auto
          </span>
          <span className="alv-auth-model-chip">Claude Fable 5.2</span>
          <span className="alv-auth-model-chip">GPT-6.3 Astra</span>
        </div>
        <div className="alv-auth-diff">
          <div className="alv-auth-diff-line">
            <span className="alv-auth-ln">12</span>
            <span>export function startTrial(role) {"{"}</span>
          </div>
          <div className="alv-auth-diff-line" data-t="del">
            <span className="alv-auth-ln">13</span>
            <span>- return createWorkspace(&quot;blank&quot;);</span>
          </div>
          <div className="alv-auth-diff-line" data-t="add">
            <span className="alv-auth-ln">13</span>
            <span>+ return createWorkspace(templateFor(role));</span>
          </div>
          <div className="alv-auth-diff-line">
            <span className="alv-auth-ln">14</span>
            <span>{"}"}</span>
          </div>
        </div>
        <div className="alv-auth-card-foot">
          <span className="alv-auth-ok">
            <Check />
            18 tests passed
          </span>
          <span>Ready for review</span>
        </div>
      </div>
    );
  }

  if (id === "research") {
    return (
      <div className="alv-auth-card" aria-hidden="true">
        <div className="alv-auth-card-bar">
          <span className="alv-auth-card-title">
            <Telescope />
            <span>Deep Field</span>
          </span>
          <span className="alv-auth-card-live">
            <GalaxyMark phase={reduce ? "idle" : "working"} size={16} />
            <span>Reading 14 sources</span>
          </span>
        </div>
        <p className="alv-auth-card-q">How do top product teams cut time-to-first-value?</p>
        <div className="alv-auth-sources">
          <span className="alv-auth-src"><b>N</b>Activation benchmarks<sup>1</sup></span>
          <span className="alv-auth-src"><b>H</b>Retention cohorts<sup>2</sup></span>
          <span className="alv-auth-src"><b>S</b>Templates vs blank<sup>3</sup></span>
        </div>
        <div className="alv-auth-synth">
          <div className="alv-auth-synth-line" data-w="full" />
          <div className="alv-auth-synth-line" data-w="mid" />
          <div className="alv-auth-synth-line" data-w="short" />
        </div>
        <div className="alv-auth-card-foot">
          <span>Every claim linked to source</span>
          <span>Brief ready · 2 pp</span>
        </div>
      </div>
    );
  }

  if (id === "orbit") {
    return (
      <div className="alv-auth-card" aria-hidden="true">
        <div className="alv-auth-card-bar">
          <span className="alv-auth-card-title">
            <JunoOrbit />
            <span>Orbit agents</span>
          </span>
          <span className="alv-auth-card-pill">Sandboxed · Active</span>
        </div>
        <div className="alv-auth-agent-list">
          <div className="alv-auth-agent-row">
            <img src="/brand/agents/quill.webp" alt="" width={32} height={32} />
            <div className="alv-auth-agent-meta">
              <b>Mira</b>
              <small>Comparing pricing snapshots</small>
            </div>
            <span className="alv-auth-perm" data-tone="ok">Allowed</span>
          </div>
          <div className="alv-auth-agent-row">
            <img src="/brand/agents/bell.webp" alt="" width={32} height={32} />
            <div className="alv-auth-agent-meta">
              <b>Scout</b>
              <small>Drafted Friday summary email</small>
            </div>
            <span className="alv-auth-perm" data-tone="ask">Ask first</span>
          </div>
        </div>
        <div className="alv-auth-card-foot">
          <span className="alv-auth-term-line">
            <Terminal />
            workspace/reports/q4-brief.md
          </span>
          <span>2 running</span>
        </div>
      </div>
    );
  }

  return (
    <div className="alv-auth-card" aria-hidden="true">
      <div className="alv-auth-card-bar">
        <span className="alv-auth-card-title">
          <Sparkles />
          <span>Nano Banana 3</span>
        </span>
        <span className="alv-auth-card-pill">
          <AudioLines />
          <span>Voice live</span>
        </span>
      </div>
      <div className="alv-auth-media-frame">
        <img src="/brand/plates/valley-dusk.jpg" alt="" width={420} height={190} />
        <div className="alv-auth-media-caption">
          <span>Obsidian valley at dusk · 16:9</span>
        </div>
      </div>
      <div className="alv-auth-wave-bar">
        {WAVE.map((h, i) => (
          <i key={i} style={{ ["--h" as string]: h, ["--i" as string]: i }} />
        ))}
      </div>
    </div>
  );
}

export function AuthShowcase() {
  const [active, setActive] = React.useState(0);
  const [held, setHeld] = React.useState(false);
  const [chosen, setChosen] = React.useState(false);
  const reduce = Boolean(useReducedMotion());

  React.useEffect(() => {
    if (reduce || held || chosen || prefersReducedMotion()) return;
    const t = window.setTimeout(() => setActive((i) => (i + 1) % ITEMS.length), DWELL_MS);
    return () => window.clearTimeout(t);
  }, [active, held, chosen, reduce]);

  const current = ITEMS[active];

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    setChosen(true);
    setActive((i) => (i + (e.key === "ArrowRight" ? 1 : ITEMS.length - 1)) % ITEMS.length);
  };

  return (
    <div
      className="alv-auth-showcase"
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <div className="alv-auth-aurora" aria-hidden="true">
        <span className="alv-auth-aurora-a" />
        <span className="alv-auth-aurora-b" />
        <span className="alv-auth-aurora-c" />
      </div>

      <div className="alv-auth-stage">
        <div className="alv-auth-card-slot" key={current.id}>
          <MicroCard id={current.id} reduce={reduce} />
        </div>
        <p className="alv-auth-stage-caption" key={`${current.id}-cap`}>{current.caption}</p>
        <div className="alv-auth-pills" role="tablist" aria-label="Alevr highlights" onKeyDown={onKeyDown}>
          {ITEMS.map((item, i) => {
            const on = i === active;
            const autoRun = on && !reduce && !held && !chosen;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={on}
                tabIndex={on ? 0 : -1}
                className="alv-auth-pill"
                onClick={() => {
                  setChosen(true);
                  setActive(i);
                }}
              >
                <span>{item.label}</span>
                {on && (
                  <span className="alv-auth-pill-bar" aria-hidden="true">
                    <i
                      key={`${active}-${autoRun}`}
                      data-run={autoRun ? "" : undefined}
                      data-full={!autoRun ? "" : undefined}
                      style={{ animationDuration: `${DWELL_MS}ms` }}
                    />
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="alv-access-promise" aria-hidden="true">
        <p className="alv-display">Go further.</p>
        <p>Chat, research, Orbit agents and code in one luminous workspace.</p>
      </div>
    </div>
  );
}
