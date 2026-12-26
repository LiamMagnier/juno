"use client";

import * as React from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  ArrowRight,
  ArrowUp,
  Check,
  ChevronDown,
  Code2,
  FileCode,
  FileText,
  GitBranch,
  ImagePlus,
  JunoLibrary,
  JunoOrbit,
  MessageSquareText,
  Mic,
  PanelRight,
  Plus,
  RotateCcw,
  Search,
  Share2,
  Sparkles,
  SquarePen,
  Telescope,
  Terminal,
  User,
} from "@/components/ui/icons";
import { ContinuumMark } from "@/components/brand/continuum-mark";
import { GalaxyMark, type ThinkingPhase } from "@/components/brand/galaxy-mark";
import { prefersReducedMotion, useReducedMotion } from "@/lib/motion-preference";

/**
 * Interactive Alevr workspace preview for the landing hero.
 *
 * Visitors can switch between 5 live modes (Chat, Deep Research, Code,
 * Media Studio, Orbit Agents), click starter prompts, or type their own
 * prompt and press Enter to trigger a choreographed streaming response using
 * local sample data — zero network calls, zero fake claims.
 */

export type HeroMode = "chat" | "research" | "code" | "media" | "orbit";

interface ModeDef {
  id: HeroMode;
  label: string;
  title: string;
  model: string;
  placeholder: string;
  phase: ThinkingPhase;
  starters: readonly string[];
  steps: readonly string[];
  doneLabel: string;
}

const MODES: readonly ModeDef[] = [
  {
    id: "chat",
    label: "Chat",
    title: "Onboarding research",
    model: "Auto · Claude Fable 5.2",
    placeholder: "Ask anything across every frontier model…",
    phase: "working",
    starters: [
      "Compare these three onboarding studies. What should we fix first?",
      "Turn my launch notes into a crisp 3-bullet exec update",
      "Explain why Europe teams pick EU-hosted AI workspaces",
    ],
    steps: [
      "Choosing the best model for synthesis",
      "Reading 3 attached files",
      "Drafting concise answer with citations",
    ],
    doneLabel: "Answered with Auto · 3 sources linked",
  },
  {
    id: "research",
    label: "Deep Research",
    title: "Deep Field brief",
    model: "Deep Field · GPT-6.3 Astra",
    placeholder: "Give Deep Field a topic to investigate with sources…",
    phase: "working",
    starters: [
      "How do top product teams cut time-to-first-value?",
      "Benchmark European AI compliance readiness for 2026",
      "Compare local-first vs cloud workspace retention metrics",
    ],
    steps: [
      "Planning 4 research tracks",
      "Reading 14 primary sources",
      "Cross-checking conflicting figures",
    ],
    doneLabel: "Brief compiled · 14 sources verified",
  },
  {
    id: "code",
    label: "Code",
    title: "trial-templates",
    model: "Alevr Code · Claude Fable 5.2",
    placeholder: "Describe a change to preview the diff and test run…",
    phase: "thinking",
    starters: [
      "Start new trials from a role template instead of blank",
      "Add keyboard shortcuts for switching workspace modes",
      "Cache pricing estimates safely per billing locale",
    ],
    steps: [
      "Inspecting 4 files in src/onboarding",
      "Drafting minimal patch for review",
      "Running npm test onboarding",
    ],
    doneLabel: "18 tests passed · 1 file ready to review",
  },
  {
    id: "media",
    label: "Media Studio",
    title: "Nano Banana 3 studio",
    model: "Nano Banana 3 · 16:9",
    placeholder: "Describe a painterly scene to reveal in Studio…",
    phase: "working",
    starters: [
      "Warm alabaster valley at golden hour, painterly oil light",
      "Quiet Mediterranean coast with cypress silhouette at dawn",
      "Obsidian mountain ridge bathed in dusk indigo and amber",
    ],
    steps: [
      "Composing lighting & camera framing",
      "Rendering Nano Banana 3 pass",
      "Refining warm alabaster highlights",
    ],
    doneLabel: "Generated with Nano Banana 3 · 16:9",
  },
  {
    id: "orbit",
    label: "Orbit Agents",
    title: "Orbit run monitor",
    model: "Orbit · Sandboxed workspace",
    placeholder: "Delegate a standing task to Mira, Otto or Scout…",
    phase: "working",
    starters: [
      "Monitor competitor pricing and summarize weekly deltas",
      "Draft Friday customer digest and wait for approval",
      "Audit open launch docs and flag missing owners",
    ],
    steps: [
      "Assigning task to Mira in sandbox",
      "Checking action permissions matrix",
      "Writing summary into workspace/brief.md",
    ],
    doneLabel: "Run paused at Ask first · awaiting your yes",
  },
];

const MEDIA_PLATES = [
  { id: "dawn", label: "Golden valley", src: "/brand/plates/valley-dawn.jpg", ratio: "16:9 · Alabaster dawn" },
  { id: "coast", label: "Quiet coast", src: "/brand/plates/coast.jpg", ratio: "4:3 · Morning haze" },
  { id: "dusk", label: "Obsidian dusk", src: "/brand/plates/valley-dusk.jpg", ratio: "16:9 · Twilight ridge" },
] as const;

const RESEARCH_SOURCES = [
  { m: "N", label: "Activation benchmarks", ref: "1" },
  { m: "H", label: "First-session retention", ref: "2" },
  { m: "S", label: "Templates vs blank state", ref: "3" },
  { m: "A", label: "Time-to-value teardown", ref: "4" },
];

const RECENT_THREADS = [
  "Onboarding research",
  "Q4 planning notes",
  "Pricing page copy",
  "Interview synthesis",
  "Launch email draft",
];

function slugifyIdentifier(prompt: string): string {
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3);
  return words.length ? words.join("-") : "trial-template";
}

function buildChatAnswer(prompt: string): { heading: string; intro: string; points: string[] } {
  const lower = prompt.toLowerCase();
  if (lower.includes("launch") || lower.includes("update") || lower.includes("exec")) {
    return {
      heading: "Launch update — ready to send",
      intro: "Here is a concise summary grounded in your latest notes, trimmed for executives reading on mobile.",
      points: [
        "Unified Chat, Deep Research, Code and Orbit now share one calm workspace.",
        "Median setup dropped from two days to one session after adding role templates.",
        "EU hosting in France remains enabled by default with zero training on user data.",
      ],
    };
  }
  if (lower.includes("eu") || lower.includes("europe") || lower.includes("privacy")) {
    return {
      heading: "Why teams choose EU-hosted workspaces",
      intro: "Procurement reviews come down to three concrete guarantees that are verifiable before rollout.",
      points: [
        "Data residency in France with GDPR controls baked into every workspace.",
        "Messages encrypted at rest and excluded from model training by default.",
        "Full export plus ChatGPT/Claude history import so teams avoid lock-in.",
      ],
    };
  }
  if (prompt !== MODES[0].starters[0]) {
    return {
      heading: `Summary: ${prompt.slice(0, 56)}${prompt.length > 56 ? "…" : ""}`,
      intro: "In the live Alevr workspace, Auto selects the strongest model for this prompt and links every source inline.",
      points: [
        "Start from the core decision and strip away low-signal context first.",
        "Attach PDFs, repos, or live connectors so answers stay grounded.",
        "Save the output as a versioned document directly in your Library.",
      ],
    };
  }
  return {
    heading: "Fix the first five minutes",
    intro: "All three studies lose people at the same moment: the empty workspace right after sign-up. Make that first screen useful before adding anything new.",
    points: [
      "Start new accounts from a template that matches their role.",
      "Ask for one real file instead of running a product tour.",
      "Measure time to a first finished task, not raw sign-ups.",
    ],
  };
}

function pickPlateIndex(prompt: string): number {
  const lower = prompt.toLowerCase();
  if (lower.includes("coast") || lower.includes("sea") || lower.includes("olive") || lower.includes("morning")) return 1;
  if (lower.includes("dusk") || lower.includes("obsidian") || lower.includes("night") || lower.includes("dark") || lower.includes("indigo")) return 2;
  return 0;
}

interface RunState {
  phase: "idle" | "thinking" | "streaming" | "done";
  step: number;
  progress: number;
  prompt: string;
}

function ModeIcon({ id }: { id: HeroMode }) {
  if (id === "chat") return <MessageSquareText aria-hidden="true" />;
  if (id === "research") return <Telescope aria-hidden="true" />;
  if (id === "code") return <Code2 aria-hidden="true" />;
  if (id === "media") return <ImagePlus aria-hidden="true" />;
  return <JunoOrbit aria-hidden="true" />;
}

export function ProductWindow() {
  const reduce = Boolean(useReducedMotion());
  const [mode, setMode] = React.useState<HeroMode>("chat");
  const [draft, setDraft] = React.useState("");
  const [plateIndex, setPlateIndex] = React.useState(0);
  const [approved, setApproved] = React.useState(false);
  const [run, setRun] = React.useState<RunState>({
    phase: "done",
    step: 3,
    progress: 1,
    prompt: MODES[0].starters[0],
  });
  const timersRef = React.useRef<number[]>([]);
  const inputRef = React.useRef<HTMLInputElement>(null);

  const def = MODES.find((item) => item.id === mode) ?? MODES[0];

  const clearTimers = React.useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  }, []);

  React.useEffect(() => clearTimers, [clearTimers]);

  const startRun = React.useCallback(
    (targetMode: HeroMode, promptText: string) => {
      clearTimers();
      const trimmed = promptText.trim();
      const modeInfo = MODES.find((item) => item.id === targetMode) ?? MODES[0];
      const finalPrompt = trimmed || modeInfo.starters[0];
      if (targetMode === "media") setPlateIndex(pickPlateIndex(finalPrompt));
      if (targetMode === "orbit") setApproved(false);

      if (reduce || prefersReducedMotion()) {
        setRun({ phase: "done", step: modeInfo.steps.length, progress: 1, prompt: finalPrompt });
        return;
      }

      setRun({ phase: "thinking", step: 0, progress: 0, prompt: finalPrompt });

      const schedule = (ms: number, fn: () => void) => {
        timersRef.current.push(window.setTimeout(fn, ms));
      };

      schedule(520, () => setRun((prev) => ({ ...prev, step: 1 })));
      schedule(1060, () => setRun((prev) => ({ ...prev, step: 2 })));
      schedule(1580, () => setRun((prev) => ({ ...prev, phase: "streaming", step: modeInfo.steps.length, progress: 0.2 })));
      schedule(1840, () => setRun((prev) => ({ ...prev, progress: 0.45 })));
      schedule(2120, () => setRun((prev) => ({ ...prev, progress: 0.72 })));
      schedule(2380, () => setRun((prev) => ({ ...prev, progress: 0.92 })));
      schedule(2620, () => setRun((prev) => ({ ...prev, phase: "done", progress: 1 })));
    },
    [clearTimers, reduce],
  );

  const selectMode = (nextMode: HeroMode) => {
    setMode(nextMode);
    setDraft("");
    const nextDef = MODES.find((item) => item.id === nextMode) ?? MODES[0];
    startRun(nextMode, nextDef.starters[0]);
  };

  const onTabKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const idx = MODES.findIndex((item) => item.id === mode);
    const nextIdx = (idx + (e.key === "ArrowRight" ? 1 : MODES.length - 1)) % MODES.length;
    selectMode(MODES[nextIdx].id);
  };

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const submitted = draft.trim() || def.starters[0];
    setDraft("");
    startRun(mode, submitted);
  };

  const showOutput = run.phase === "streaming" || run.phase === "done";
  const revealCount = (total: number) => Math.max(1, Math.ceil(total * run.progress));
  const chatData = buildChatAnswer(run.prompt);
  const slug = slugifyIdentifier(run.prompt);
  const activePlate = MEDIA_PLATES[plateIndex] ?? MEDIA_PLATES[0];

  const isCode = mode === "code";

  return (
      <div className="alv-hero-preview" data-mode={mode}>
        <div className="alv-mode-bar" role="tablist" aria-label="Try Alevr modes" onKeyDown={onTabKeyDown}>
          {MODES.map((item) => {
            const active = item.id === mode;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                id={`alv-hero-tab-${item.id}`}
                aria-selected={active}
                aria-controls="alv-hero-workspace-panel"
                tabIndex={active ? 0 : -1}
                className="alv-mode-tab"
                onClick={() => selectMode(item.id)}
              >
                {active && (
                  <motion.span
                    layoutId="hero-mode-pill"
                    className="alv-mode-pill"
                    transition={reduce ? { duration: 0 } : { type: "spring", stiffness: 420, damping: 34 }}
                    aria-hidden="true"
                  />
                )}
                <span className="alv-mode-tab-content">
                  <ModeIcon id={item.id} />
                  <span>{item.label}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div
          id="alv-hero-workspace-panel"
          role="tabpanel"
          aria-labelledby={`alv-hero-tab-${mode}`}
          className="alv-window"
          data-dark-pane={isCode ? "" : undefined}
        >
          <aside className="alv-window-side" aria-hidden="true">
            <div className="alv-traffic"><i /><i /><i /></div>
            <div className="alv-side-row"><SquarePen />New chat</div>
            <div className="alv-side-row"><Search />Search</div>
            <div className="alv-side-row" data-active={mode === "chat" ? "" : undefined}><MessageSquareText />Chat</div>
            <div className="alv-side-row" data-active={mode === "research" ? "" : undefined}><Telescope />Deep Field</div>
            <div className="alv-side-row" data-active={mode === "media" ? "" : undefined}><JunoLibrary />Studio</div>
            <div className="alv-side-row" data-active={mode === "orbit" ? "" : undefined}><JunoOrbit />Orbit</div>
            <div className="alv-side-row" data-active={mode === "code" ? "" : undefined}><Code2 />Code</div>
            <div className="alv-side-label">Recent</div>
            {RECENT_THREADS.map((title, i) => (
              <div key={title} className="alv-side-recent" data-active={i === 0 ? "" : undefined}>{title}</div>
            ))}
            <div className="alv-side-user">
              <span className="alv-avatar"><User className="size-3.5" aria-hidden="true" /></span>
              <span>Personal</span>
            </div>
          </aside>

          <div className="alv-window-main">
            <div className="alv-window-bar">
              <span className="alv-window-title">
                {def.title}
                <span className="alv-window-badge">{def.model}</span>
              </span>
              <span className="alv-window-tools" aria-hidden="true">
                <span><Share2 /></span>
                <span><PanelRight /></span>
              </span>
            </div>

            <div className="alv-thread">
              <div className="alv-thread-col">
                <div className="alv-user-turn">{run.prompt}</div>

                {mode === "chat" && run.prompt === MODES[0].starters[0] && (
                  <div className="alv-files" aria-hidden="true">
                    {["Study A, March", "Study B, June", "Study C, Sept"].map((name) => (
                      <span key={name} className="alv-file">
                        <span className="alv-file-icon"><FileText /></span>
                        <span><b>{name}</b><br /><small>PDF</small></span>
                      </span>
                    ))}
                  </div>
                )}

                <div className="alv-work" role="status" aria-live="polite">
                  {run.phase === "thinking" || run.phase === "streaming" ? (
                    <GalaxyMark
                      phase={reduce ? "idle" : def.phase}
                      eventKey={run.step}
                      size={18}
                    />
                  ) : (
                    <span className="alv-work-done-dot" aria-hidden="true">
                      <Check />
                    </span>
                  )}
                  <span className="alv-work-word">
                    {run.phase === "thinking"
                      ? def.steps[Math.min(run.step, def.steps.length - 1)]
                      : run.phase === "streaming"
                        ? "Synthesizing response…"
                        : def.doneLabel}
                  </span>
                </div>

                {showOutput && mode === "chat" && (
                  <div className="alv-answer alv-live-reveal">
                    <h4>{chatData.heading}</h4>
                    <p>
                      {chatData.intro}
                      <span className="alv-cite">1</span>
                      <span className="alv-cite">2</span>
                    </p>
                    <ol>
                      {chatData.points.slice(0, revealCount(chatData.points.length)).map((pt, i) => (
                        <li key={i}>
                          <span>{pt}{i === 0 && <span className="alv-cite">3</span>}</span>
                        </li>
                      ))}
                    </ol>
                  </div>
                )}

                {showOutput && mode === "research" && (
                  <div className="alv-research-preview alv-live-reveal">
                    <div className="alv-research-chips">
                      {RESEARCH_SOURCES.slice(0, revealCount(RESEARCH_SOURCES.length)).map((src) => (
                        <span key={src.ref} className="alv-res-chip">
                          <b>{src.m}</b>
                          <span>{src.label}</span>
                          <sup>{src.ref}</sup>
                        </span>
                      ))}
                    </div>
                    <div className="alv-answer">
                      <h4>Executive synthesis</h4>
                      <p>
                        Evidence across 14 verified sources points to the same lever: replacing blank onboarding states with role-specific templates lifts first-session activation sharply.
                        <span className="alv-cite">1</span>
                        <span className="alv-cite">3</span>
                      </p>
                    </div>
                  </div>
                )}

                {showOutput && mode === "code" && (
                  <div className="alv-code-preview alv-live-reveal">
                    <div className="alv-hero-step"><FileCode aria-hidden="true" />Read <b>4 files</b> in src/onboarding</div>
                    <div className="alv-hero-step"><Terminal aria-hidden="true" />Ran <b>npm test onboarding</b></div>
                    <div className="alv-diff">
                      <div className="alv-diff-head">
                        <span><GitBranch className="mr-1.5 inline size-3.5" aria-hidden="true" />src/onboarding/{slug}.ts</span>
                        <span><em>+2</em> <del>−1</del></span>
                      </div>
                      <div className="alv-diff-row" data-t="ctx"><span>12</span><span>  export async function startTrial(account: Account) {"{"}</span></div>
                      <div className="alv-diff-row" data-t="del"><span>13</span><span>-   return createWorkspace(account, {"{"} template: &quot;blank&quot; {"}"});</span></div>
                      <div className="alv-diff-row" data-t="add"><span>13</span><span>+   const template = templateFor(account.role) ?? &quot;blank&quot;;</span></div>
                      <div className="alv-diff-row" data-t="add"><span>14</span><span>+   return createWorkspace(account, {"{"} template {"}"});</span></div>
                      <div className="alv-diff-row" data-t="ctx"><span>15</span><span>  {"}"}</span></div>
                    </div>
                    <div className="alv-hero-pass"><Check aria-hidden="true" /><b>18 tests passed</b> · 0 regressions</div>
                  </div>
                )}

                {mode === "media" && (
                  <div className="alv-media-preview">
                    <div className="alv-media-canvas" data-ready={run.phase === "done" || undefined}>
                      <img
                        src={activePlate.src}
                        alt={activePlate.label}
                        className="alv-media-img"
                        width={640}
                        height={240}
                      />
                      <div className="alv-media-shimmer" data-loading={run.phase === "thinking" || run.phase === "streaming" || undefined} aria-hidden="true" />
                      <div className="alv-media-overlay">
                        <span className="alv-media-tag">
                          <Sparkles className="size-3.5" aria-hidden="true" />
                          <span>Nano Banana 3 · {activePlate.ratio}</span>
                        </span>
                      </div>
                    </div>
                    <div className="alv-plate-switch" role="group" aria-label="Choose scene style">
                      {MEDIA_PLATES.map((plate, i) => (
                        <button
                          key={plate.id}
                          type="button"
                          className="alv-plate-btn"
                          data-active={i === plateIndex ? "" : undefined}
                          onClick={() => {
                            setPlateIndex(i);
                            setRun({ phase: "done", step: def.steps.length, progress: 1, prompt: MODES[3].starters[i] });
                          }}
                        >
                          {plate.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {showOutput && mode === "orbit" && (
                  <div className="alv-orbit-preview alv-live-reveal">
                    <div className="alv-orbit-row">
                      <img src="/brand/agents/quill.webp" alt="" width={36} height={36} />
                      <div className="alv-orbit-row-copy">
                        <b>Mira</b>
                        <small>Completed read &amp; drafted workspace/brief.md</small>
                      </div>
                      <span className="alv-perm-badge" data-tone="ok">Allowed</span>
                    </div>
                    <div className="alv-orbit-row">
                      <img src="/brand/agents/bell.webp" alt="" width={36} height={36} />
                      <div className="alv-orbit-row-copy">
                        <b>Scout</b>
                        <small>{approved ? "Approved — ready to send Friday summary" : "Waiting for your approval before sending"}</small>
                      </div>
                      <button
                        type="button"
                        className="alv-perm-btn"
                        data-approved={approved ? "" : undefined}
                        onClick={() => setApproved((prev) => !prev)}
                      >
                        {approved ? (
                          <>
                            <Check className="size-3.5" aria-hidden="true" />
                            <span>Approved</span>
                          </>
                        ) : (
                          <span>Approve</span>
                        )}
                      </button>
                    </div>
                    <div className="alv-orbit-row">
                      <img src="/brand/agents/sprout.webp" alt="" width={36} height={36} />
                      <div className="alv-orbit-row-copy">
                        <b>Pip</b>
                        <small>Scheduled follow-up check for Monday 09:00</small>
                      </div>
                      <span className="alv-perm-badge" data-tone="info">Standing</span>
                    </div>
                  </div>
                )}

                {run.phase === "done" && (
                  <div className="alv-folio">
                    <span className="alv-folio-thumb" aria-hidden="true"><i /><i /><i /><i /><i /></span>
                    <div>
                      <b>{mode === "code" ? "Pull request diff ready" : mode === "media" ? "Full-res 4K export ready" : mode === "orbit" ? "Full run trace saved" : "Onboarding brief"}</b>
                      <small>{mode === "chat" ? "Document · 2 pages" : "Keep working with live models"}</small>
                    </div>
                    <Link href="/sign-up" className="alv-folio-cta">
                      <span>Continue in Alevr</span>
                      <ArrowRight className="size-3.5" aria-hidden="true" />
                    </Link>
                  </div>
                )}
              </div>
            </div>

            <div className="alv-composer-wrap">
              <div className="alv-starters" aria-label="Starter prompts">
                {def.starters.map((starter) => (
                  <button
                    key={starter}
                    type="button"
                    className="alv-starter-chip"
                    onClick={() => {
                      setDraft("");
                      startRun(mode, starter);
                    }}
                  >
                    {starter}
                  </button>
                ))}
              </div>
              <form className="alv-composer" onSubmit={onSubmit}>
                <label htmlFor="alv-hero-prompt" className="sr-only">Try a prompt in the Alevr preview</label>
                <input
                  ref={inputRef}
                  id="alv-hero-prompt"
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={def.placeholder}
                  className="alv-composer-input"
                  autoComplete="off"
                />
                <div className="alv-composer-row">
                  <span className="alv-icon-btn" aria-hidden="true"><Plus /></span>
                  <span className="alv-icon-btn" style={{ color: "var(--alv-presence)" }} aria-hidden="true">
                    {mode === "chat" ? <ContinuumMark size={16} /> : <ModeIcon id={mode} />}
                  </span>
                  <span className="alv-model" aria-hidden="true">Auto<ChevronDown /></span>
                  <span className="alv-icon-btn" aria-hidden="true"><Mic /></span>
                  <button type="submit" className="alv-send" aria-label="Run preview prompt">
                    <ArrowUp aria-hidden="true" />
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>

        <div className="alv-stage-foot">
          <span className="alv-caption">Interactive preview using sample data — sign up to run live models.</span>
          <button
            type="button"
            className="alv-ghost-btn"
            onClick={() => startRun(mode, run.prompt)}
          >
            <RotateCcw className="size-3.5" aria-hidden="true" />
            <span>Replay</span>
          </button>
        </div>
      </div>
  );
}
