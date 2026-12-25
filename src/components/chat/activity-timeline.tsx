"use client";

import * as React from "react";
import nextDynamic from "next/dynamic";
import { createPortal } from "react-dom";
import { ChevronRight, PanelRight } from "@/components/ui/icons";
import { WebSearchBlock } from "@/components/aicss/web-search";
import {
  buildRun,
  domainOf,
  formatSpan,
  toSearchSites,
  useRunClock,
} from "@/components/chat/thought-process-model";

/**
 * The panel is fetched when it is opened, not when the strip renders.
 *
 * This strip renders on every turn; the panel renders only once a reader
 * presses it open, and it is 64 kB of source. They shared a module until the
 * model was split out (thought-process-model.tsx), which is why the import
 * below can be dynamic at all — a `next/dynamic` here while the helpers above
 * still came from the panel's own file would have moved nothing.
 *
 * `ssr: false` is not a constraint: the render site is already behind
 * `open && panel.container`, and `panel.container` is a DOM node the dock
 * publishes after mount, so this never had a server render to give up.
 */
const ThoughtProcessPanel = nextDynamic(
  () => import("@/components/chat/thought-process-panel").then((m) => m.ThoughtProcessPanel),
  { ssr: false },
);
import { ThoughtPanelProvider, useThoughtPanel, type ThoughtPanelContextValue } from "@/components/chat/thought-panel-context";
import { ThoughtInline } from "@/components/chat/thought-inline";
import { Collapse } from "@/components/ui/collapse";
import { BottomSheet } from "@/components/ui/bottom-sheet";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatLiveSeconds, useHeldPhase } from "@/components/chat/live-line";
import { TIMING } from "@/lib/interaction";
import { cn, truncate } from "@/lib/utils";
import { receiptLabelForCall } from "@/lib/chat/tool-receipt";
import { activeRunId, runReceiptParts } from "@/lib/chat/tool-run";
import { ToolRunOutputs } from "@/components/chat/tool-run-files";
import { FaviconStack } from "@/components/chat/run/favicon-stack";
import type { ClientActivityEvent, ClientAttachment, ClientSource } from "@/types/chat";
import { reasoningHeadline } from "@/lib/chat/reasoning-headline";
import { buildRunView } from "@/lib/run/timeline";
import { AnswerMemory } from "@/components/chat/answer-memory";
import { TurnReceipt } from "@/components/chat/turn-receipt";
import { answerMemory } from "@/lib/chat/memory-receipts";

/**
 * WHAT THE RUN IS DOING, RIGHT NOW — one sentence, computed once.
 *
 * Exported in spirit but not in fact: the panel receives the RESULT of this as a
 * prop rather than calling it a second time. It has no events of its own to call
 * it with, and one value handed down cannot drift from itself, which is the same
 * argument that keeps `useRunClock` to a single caller.
 *
 * `thinkMs` — NOT the total elapsed. The "Still thinking" ladder below is about
 * a silent reasoning stretch, and passing the whole run's elapsed time fired it
 * on a deep-research run that had spent its first hundred seconds visibly
 * SEARCHING, with sources landing on screen the entire time.
 */
function liveCopy(
  activeLabel: string | undefined,
  latest: ClientActivityEvent | undefined,
  thinkMs: number | null,
  /** One readable line of what the model is reasoning about (reasoning-headline.ts). */
  headline: string | null = null,
) {
  if (latest?.kind === "warning") {
    return { message: latest.title, warning: true };
  }

  if (activeLabel === "Research") {
    if (latest?.kind === "visit" && latest.url) {
      return { message: `Reading ${domainOf(latest.url)}`, warning: false };
    }
    if (latest?.kind === "search" && latest.title === "Searching the web" && latest.detail) {
      return { message: `Searching for “${truncate(latest.detail, 58)}”`, warning: false };
    }
    return { message: "Researching", warning: false };
  }

  if (latest?.kind === "tool" && latest.title.startsWith("Using ")) {
    // The receipt's own present tense ("Searching the web", "Linear · Create
    // issue"), so the strip and the Thought process row say one call one way.
    return {
      message: receiptLabelForCall(latest.title.slice("Using ".length), latest.detail, true),
      warning: false,
    };
  }

  // Prefix matches `SKILL_USED_ACTIVITY_PREFIX` in `@/lib/chat/skills`, kept as
  // a literal so this strip does not pull the skill permission module.
  if (latest?.kind === "tool" && latest.title.startsWith("Used skill")) {
    return { message: latest.title, warning: false };
  }

  if (activeLabel === "Write") {
    return { message: "Writing", warning: false };
  }

  // One word until the wait needs explaining. The later rungs keep a long
  // silent reasoning stretch (Kimi, Claude Max, …) from reading as hung, and
  // say that leaving is safe. The same three sentences as the transcript's
  // own status line (message-item.tsx, StreamStatus), so the strip and the
  // line never describe one wait in two voices.
  // What the model is actually working through, in one line, while it
  // reasons: the owner's ChatGPT/Claude reference. The words come from the
  // reasoning itself and only when they read as prose (see the helper).
  if (headline && (!latest || latest.kind === "reasoning")) {
    return { message: headline, warning: false };
  }
  const elapsed = thinkMs ?? 0;
  if (elapsed >= 10 * 60_000) {
    return { message: "Still working. You can leave; the answer will be here.", warning: false };
  }
  if (elapsed >= 2 * 60_000) {
    return { message: "Still thinking. This can take a few minutes.", warning: false };
  }
  return { message: "Thinking", warning: false };
}

/**
 * The collapsed run strip in the message list. Live reasoning is intentionally
 * not previewed here: provider summaries often contain code, media queries and
 * half-finished sentences, which made the primary transcript look broken. The
 * strip communicates the useful contract instead (phase, current action and
 * elapsed time) while the full provider text remains one click away.
 *
 *   live    [Continuum] Searching the web · 4s
 *   rest    Worked 8.4s, searched the web 4 times and read 9 sources  ›
 *
 * IT IS ONE TRIGGER WHOSE TENSE CHANGES, not two controls. The live state is
 * the live line (live-line.tsx) in the present tense; the resting state is one
 * sentence in the past tense, set as type in the third ink, with the caret
 * that opens the dock. There is one formatter (`formatSpan`) and one figure,
 * so the line, the panel and the ledger can never time the run three ways.
 */
export function ActivityTimeline({
  messageId,
  dockKey: dockKeyProp,
  events,
  reasoning,
  reasoningParts,
  topic,
  sources,
  streaming,
  finishNote,
  attachments,
  conversationId,
  showMemory = false,
}: {
  /** The message this run belongs to (citations scroll to it). */
  messageId: string;
  /** Identifies THIS run's panel in the chat-scoped open state, so only one
   *  dock is open at a time across the whole thread. The row's render key
   *  (lib/chat/thought-dock): unlike the message id it survives the swap from
   *  a streamed answer to its saved row. Defaults to `messageId`. */
  dockKey?: string;
  events?: ClientActivityEvent[];
  reasoning?: string | null;
  /** The chat's title: what the live row says the model is thinking about when it streams no readable reasoning. */
  topic?: string | null;
  /** Discrete summary parts, when the provider sent them. Passed straight
   *  through — this component derives nothing from them. */
  reasoningParts?: string[] | null;
  /** The message's own source list. Forwarded into `buildRun` for ONE purpose:
   *  a source step's `citeIndex`, which is meaningful only when the model was
   *  handed a numbered corpus (`ClientSource.cited`). Nothing else reads it —
   *  the run's own `visit` events remain the only claim about what was read. */
  sources?: ClientSource[];
  streaming?: boolean;
  /** The finish-reason sentence message-item already resolved. Passed straight
   *  through to the panel's Notice block; this row does not render it (the
   *  strip already carries `run.note`, and two wordings of "it stopped early"
   *  in one line is how a strip becomes a paragraph). */
  finishNote?: string | null;
  /** The message's own attachments: run files already among them are drawn
   *  by the message, so the strip leaves them out. */
  attachments?: readonly ClientAttachment[];
  conversationId?: string;
  showMemory?: boolean;
}) {
  // Open/close lives in chat-view (see thought-panel-context): the panel is a
  // docked column and cannot be painted from inside this scrolling row. The RUN
  // and its clock stay here, and the panel rides a portal to reach the dock.
  const panel = useThoughtPanel();
  const dockKey = dockKeyProp ?? messageId;
  const open = !!panel && panel.openId === dockKey;
  // Still painted while the dock plays its exit, so the column slides out
  // with the trace in it rather than as an empty card.
  const closing = !!panel && !open && panel.closingId === dockKey;
  const panelDomId = `thought-panel-${dockKey}`;
  const inlineDomId = `thought-inline-${dockKey}`;
  const sheetDomId = `thought-sheet-${dockKey}`;
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const fullButtonRef = React.useRef<HTMLButtonElement>(null);
  const list = React.useMemo(() => events ?? [], [events]);

  /*
   * THE STRIP UNFOLDS IN PLACE (G14). Pressing it opens the run under the
   * live line (ThoughtInline) instead of swapping the conversation for a
   * panel; the docked panel is one press further, as "Open full trace", and a
   * phone gets a bottom sheet over the chat rather than a column that
   * replaces it. Local state, keyed by this row's own lifetime — the row keeps
   * its renderKey across the optimistic → saved id swap, so a disclosure
   * opened while the answer streamed is still open once it lands.
   */
  const [inlineOpen, setInlineOpen] = React.useState(false);
  const [sheetOpen, setSheetOpen] = React.useState(false);
  // The sheet (and its lazily loaded panel) mounts on first use, not per row.
  const [sheetMounted, setSheetMounted] = React.useState(false);

  // Focus comes back on close — the panel took it on open and nothing else
  // claimed it (Esc, or the close button, which unmounts under the caret and
  // drops focus to <body>). If the user closed this dock by opening ANOTHER
  // row's, focus is already on that row's trigger, so we leave it alone rather
  // than yanking it backwards.
  const wasOpen = React.useRef(false);
  React.useEffect(() => {
    if (wasOpen.current && !open) {
      const active = document.activeElement;
      // preventScroll, or the browser scrolls the transcript back up to this row
      // the instant the dock closes — throwing the reader off the answer they
      // had just scrolled down to read. Back to "Open full trace" when the
      // disclosure that holds it is still open, else to the strip.
      if (!active || active === document.body) {
        (fullButtonRef.current ?? triggerRef.current)?.focus({ preventScroll: true });
      }
    }
    wasOpen.current = open;
  }, [open]);

  const hasEvents = list.length > 0;
  const hasReasoning = !!reasoning?.trim();

  // WITHDRAW THE CLAIM when there is nothing left to show. The dock is keyed on
  // `messageId`, but this row can stop rendering while that id stays perfectly
  // valid: paging the VersionPager back to an older version hands us
  // `activity: undefined` and `reasoning: null` under the SAME message, and the
  // early return below takes the panel AND the trigger with it — leaving an
  // empty dock with nothing left to toggle it shut. chat-view reconciles against
  // the message list and cannot see this; only we can.
  const renders = hasEvents || hasReasoning;
  const setPanelOpenId = panel?.setOpenId;
  React.useEffect(() => {
    if (open && !renders) setPanelOpenId?.(null);
    if (!renders) {
      setInlineOpen(false);
      setSheetOpen(false);
    }
  }, [open, renders, setPanelOpenId]);

  /*
   * "Open full trace": the dock beside the chat when the split is engaged,
   * else the bottom sheet. Measured at the press, off the same split mount
   * the dock's own CSS reads (thought-panel-context `coversChat`). A surface
   * with no dock at all (the dev galleries) gets the sheet.
   */
  const openFull = React.useCallback(() => {
    if (panel && !(panel.coversChat?.() ?? false)) {
      panel.setOpenId(open ? null : dockKey);
      return;
    }
    setSheetMounted(true);
    setSheetOpen(true);
  }, [dockKey, open, panel]);

  // Inside the sheet, the panel's "Ask to run again" must hand the chat back
  // before it fills the composer, exactly as the dock does below the split;
  // and a jump to a citation closes the sheet first (`coversChat`).
  const sheetPanel = React.useMemo<ThoughtPanelContextValue | null>(
    () =>
      panel
        ? {
            ...panel,
            coversChat: () => true,
            seedDraft: panel.seedDraft
              ? (text: string) => {
                  setSheetOpen(false);
                  panel.seedDraft?.(text);
                }
              : undefined,
          }
        : null,
    [panel],
  );

  // THE run's clock and THE run's model — singular, and passed down to the panel
  // rather than rebuilt there. Calibration happens on the render that first sees
  // an event, which is this component's, because it mounts with the run. A second
  // instance inside the panel would calibrate whenever the sheet was opened and
  // read 0.0s next to this row's 8.4s.
  const { nowServer, anchorT0 } = useRunClock(list, streaming);
  const headline = React.useMemo(() => {
    if (!streaming) return null;
    const fromReasoning = reasoningHeadline(reasoning);
    if (fromReasoning) return fromReasoning;
    const subject = topic?.trim();
    // A title is a name the server gave the chat, not reasoning, so it is
    // phrased as the topic: "Thinking about Lisbon vs Porto 3-day trip".
    return subject && subject !== "New chat" ? `Thinking about ${subject}` : null;
  }, [streaming, reasoning, topic]);
  const run = React.useMemo(
    () => buildRun(list, nowServer, anchorT0, { sources, reasoning, reasoningParts }),
    [list, nowServer, anchorT0, sources, reasoning, reasoningParts],
  );
  const settledTools = React.useMemo(() => !streaming && list.length
    ? buildRunView({ activity: list, sources, content: "" }).tools.map(({ call }) => call).filter((call) => call.status === "succeeded")
    : [], [list, sources, streaming]);
  const memory = React.useMemo(() => showMemory && !streaming ? answerMemory(list) : null, [list, showMemory, streaming]);
  const hasMemory = Boolean(memory && (memory.used.length || memory.saved.length || memory.forgotten.length || memory.summaryScope));

  if (!hasEvents && !hasReasoning) return null;

  const latest = hasEvents ? list[list.length - 1] : undefined;
  const active = run.phases.find((p) => p.active);
  // A real run that is working is what the turn is doing, in its own words
  // ("Running Python", "Waiting for your answer"), not "Thinking": the strip
  // follows the truthful work row (MOTION_AND_THINKING.md).
  const runViews = run.calls.flatMap((c) => (c.run ? [c.run] : []));
  const liveRunId = activeRunId(runViews, !!streaming);
  const liveRun = liveRunId ? runViews.find((v) => v.id === liveRunId) : undefined;
  // The THINK span, not the whole run — see liveCopy.
  const live = liveRun
    ? { message: runReceiptParts(liveRun).label, warning: false }
    : liveCopy(active?.label, latest, run.phases.find((p) => p.key === "think")?.ms ?? null, headline);
  // One reading, two consumers: the live count below and WebSearchBlock's
  // settled flag further down describe the same moment of the run.
  const researchActive = run.phases.some((phase) => phase.key === "research" && phase.active);
  // The running count beside the verb, while the run is visibly reading. The
  // verbs alone can't carry progress — "Reading nature.com" looks identical at
  // source 2 and source 20 — and the count lands in the exact noun the resting
  // row will keep ("9 sources"), so settling rewrites tense, not layout. It is
  // deliberately NOT part of copyKey: a count tick must not restart the shine
  // the way a phase change does.
  const liveSources =
    streaming && researchActive && run.sourceCount
      ? `${run.sourceCount} ${run.sourceCount === 1 ? "source" : "sources"}`
      : null;
  // Tool calls join the resting nouns for the same reason sources did: a run
  // that used connectors and searched nothing had NO noun at all, so its strip
  // read "See how this response was made" — the generic invitation — over the
  // one kind of run whose panel now carries the most. Warnings are excluded;
  // they already have their own slot in `run.note`.
  // Runs are counted by their own words (the title below), not again as
  // "tool calls": "2 runs · 2 tool calls" says one thing twice.
  const toolCalls = run.calls.filter((c) => !c.warn && !c.run).length;
  // The connectors this run reached, by name, for the resting line. "Run" was
  // the one word the row could say about a turn that used GitHub and Linear,
  // and it named the mechanism rather than what happened.
  const toolServers = [
    ...new Set(list.filter((e) => e.kind === "tool" && e.title.startsWith("Using ")).map((e) => e.title.slice(6).trim())),
  ].filter(Boolean);
  /*
   * THE RESTING LINE IS ONE GLANCEABLE LINE (INTERACTION_SPEC M4, M5):
   * "Thought for 12s", or, when the turn did work, what it did as short
   * past-tense clauses and the time last: "Searched the web · Read 6 sources
   * · Used GitHub and Linear · 12s". Typography, not a row: no fill, no
   * second column for the clock. The figure is the one formatter's
   * (`formatSpan`), so the line and the panel cannot disagree about how long
   * the run took. The sources clause leads with the sites' own marks.
   */
  const span = run.elapsedMs === null ? null : formatSpan(run.elapsedMs);
  const singleRun = runViews.length === 1 ? runReceiptParts(runViews[0]) : null;
  const did = [
    singleRun
      ? [singleRun.label, singleRun.object].filter(Boolean).join(" · ")
      : runViews.length
        ? `Ran ${runViews.length} programs`
        : null,
    run.searches ? (run.searches === 1 ? "Searched the web" : `Ran ${run.searches} searches`) : null,
    run.sourceCount ? `Read ${run.sourceCount} ${run.sourceCount === 1 ? "source" : "sources"}` : null,
    toolServers.length
      ? `Used ${toolServers.length > 2 ? `${toolServers.slice(0, 2).join(", ")} +${toolServers.length - 2}` : toolServers.join(" and ")}`
      : toolCalls
        ? `Made ${toolCalls} ${toolCalls === 1 ? "tool call" : "tool calls"}`
        : null,
  ].filter((part): part is string => !!part);
  const sourcesClause = run.sourceCount ? did.findIndex((part) => part.startsWith("Read ")) : -1;
  // Reasoning alone keeps its own sentence; work is listed, then timed.
  const lead = did.length ? null : hasReasoning ? (span ? `Thought for ${span}` : "Thought process") : null;
  const restingParts = did.length ? [...did, ...(span ? [span] : [])] : lead ? [lead] : [];
  const restingLine = restingParts.join(" · ");
  const hasTrace = Boolean(restingLine || settledTools.length);
  // A settled run with no reasoning, no searches, no sources and no tool calls
  // has nothing to open: the line would invite a reader into an empty panel.
  // ChatGPT and Claude show no trace line for a plain completion, and neither
  // does this. Live runs always render: the live line IS the feedback while
  // the first token is on its way.
  if (!streaming && !hasTrace && !hasMemory) return null;

  // THE ACCESSIBLE NAME IS THE WHOLE CONTROL. The elapsed number alone rewrites
  // once a second, so the visual content is hidden from the tree and the label
  // carries the state instead. It changes once per run, on settle; the live
  // phase itself is announced by the PhaseAnnouncer beside it, once per phase.
  const label = streaming
    ? "Thought process, in progress"
    : [hasReasoning ? "Thought process, complete" : "Run details, complete", restingLine, run.note]
        .filter(Boolean)
        .join(", ");

  // Live blocks: only the search line still streams under the strip. Reasoning
  // no longer renders here (summary first; the panel owns the full trace).
  const searchSites = streaming ? toSearchSites(run.sources) : [];
  // The open disclosure already lists the search; one query drawn twice is noise.
  const showSearch = !!streaming && !!run.query && !inlineOpen;
  const hasLiveBlocks = showSearch;
  const fullOpen = open || sheetOpen;
  const fullControls = open ? panelDomId : sheetOpen ? sheetDomId : undefined;
  const elapsedSeconds = run.elapsedMs === null ? null : Math.floor(run.elapsedMs / 1000);

  return (
    <>
      {streaming && <PhaseAnnouncer text={live.message} />}
      {streaming ? (
        /*
         * LIVE: whisper-light editorial capsule with a luminous breathing dot,
         * calm directional text sheen, tabular elapsed duration, inline chevron
         * and a compact one-click side panel trigger directly on the header row.
         */
        <div className={cn("inline-flex max-w-full items-center gap-1", hasLiveBlocks || inlineOpen ? "mb-1" : "mb-2")}>
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setInlineOpen((v) => !v)}
            aria-expanded={inlineOpen}
            aria-controls={inlineOpen ? inlineDomId : undefined}
            aria-label={label}
            data-open={fullOpen ? "true" : undefined}
            className={cn(
              "thinking-pill-live group/thought inline-flex min-h-8 max-w-full items-center gap-2 rounded-full pl-3 pr-2.5 text-start",
              "coarse:min-h-11",
            )}
          >
            <LivePillContent
              text={live.message}
              warning={live.warning}
              detail={!live.warning ? liveSources : null}
              seconds={elapsedSeconds}
            />
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform duration-base ease-in-out motion-reduce:transition-none",
                inlineOpen && "rotate-90",
              )}
            />
          </button>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={openFull}
                aria-label="Open thought process"
                aria-expanded={fullOpen}
                aria-controls={fullOpen ? fullControls : undefined}
                data-open={fullOpen ? "true" : undefined}
                className="thinking-panel-btn inline-flex size-8 shrink-0 items-center justify-center rounded-full coarse:size-11"
              >
                <PanelRight className="size-3.5" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">Thought process</TooltipContent>
          </Tooltip>
        </div>
      ) : showMemory ? (
        <TurnReceipt
          calls={settledTools}
          fallback={hasTrace ? (lead ?? did.join(" · ")) || "Activity" : null}
          duration={hasTrace && !lead ? span : null}
          memory={hasMemory && <AnswerMemory activity={list} conversationId={conversationId} compact />}
          expanded={inlineOpen}
          controls={inlineDomId}
          onToggle={() => setInlineOpen((value) => !value)}
          triggerRef={triggerRef}
          onOpenFull={hasTrace ? openFull : undefined}
          fullOpen={fullOpen}
          fullControls={fullControls}
        />
      ) : (
        <div className={cn("inline-flex max-w-full items-center gap-0.5", inlineOpen ? "mb-1" : "mb-2")}>
          <button
            ref={triggerRef}
            type="button"
            onClick={() => setInlineOpen((v) => !v)}
            aria-expanded={inlineOpen}
            aria-controls={inlineOpen ? inlineDomId : undefined}
            aria-label={label}
            data-open={fullOpen ? "true" : undefined}
            className={cn(
              "thinking-pill-rest group/thought -ml-2.5 inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full px-2.5 text-start text-nav tabular-nums",
              "coarse:min-h-11",
            )}
          >
            <RestingLine
              did={did}
              sourcesClause={sourcesClause}
              sourceCount={run.sourceCount}
              sources={run.sources}
              span={span}
              note={run.note}
              fallback={restingLine}
            />
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform duration-base ease-in-out motion-reduce:transition-none",
                inlineOpen && "rotate-90",
              )}
            />
          </button>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={openFull}
                aria-label="Open thought process"
                aria-expanded={fullOpen}
                aria-controls={fullOpen ? fullControls : undefined}
                data-open={fullOpen ? "true" : undefined}
                className="thinking-panel-btn inline-flex size-7 shrink-0 items-center justify-center rounded-full coarse:size-11"
              >
                <PanelRight className="size-3.5" aria-hidden="true" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="top">Thought process</TooltipContent>
          </Tooltip>
        </div>
      )}

      {/* The run, unfolded in place: grid rows 0fr → 1fr with a fade (Collapse),
          folding back the same way, snapped under reduced motion. */}
      <Collapse open={inlineOpen}>
        <ThoughtInline
          id={inlineDomId}
          run={run}
          streaming={streaming}
          onOpenFull={openFull}
          fullOpen={open || sheetOpen}
          fullControls={open ? panelDomId : sheetOpen ? sheetDomId : undefined}
          fullButtonRef={fullButtonRef}
        />
      </Collapse>

      {/* LIVE REASONING STAYS OUT OF THE TRANSCRIPT. Summary first, detail on
          demand (Claude Code / Codex): the strip above is the whole live status
          ("Thinking · 4s"), and the full trace opens in ThoughtProcessPanel.
          Streaming `ThinkingReasoning` here used to dump provider reasoning as
          a growing grey wall above the answer; even capped at 180px it made
          the primary timeline look broken and buried the reply. Searches still
          stream because they are a single query line the reader is waiting on,
          not the model's private channel. */}
      {/* What the turn's runs made (lib/chat/tool-run): the chart or the
          workbook, above the answer that talks about it, and the polite
          announcement of each run's phase change. Nothing when no run. */}
      <ToolRunOutputs events={list} streaming={!!streaming} attachments={attachments} />

      {showSearch && (
        <div className="mb-3 flex flex-col gap-2.5 pl-2">
          <WebSearchBlock
            query={run.query!}
            sites={searchSites}
            // Settled once the run has moved past research: the query stops
            // shimmering the moment the phase it describes is over, not when
            // the whole answer lands.
            settled={!researchActive}
          />
        </div>
      )}

      {/* The portal is the whole trick: the panel stays in THIS React subtree —
          so it keeps receiving the run built from the one clock above — while
          its DOM lands in the dock beside the chat column. */}
      {(open || closing) && panel?.container
        ? createPortal(
            <ThoughtProcessPanel
              id={panelDomId}
              messageId={messageId}
              onClose={() => panel.setOpenId(null)}
              run={run}
              reasoning={reasoning}
              streaming={streaming}
              // Computed ONCE, above, and handed down — the same argument as
              // `run`: the strip and the panel must be incapable of disagreeing
              // about what the run is doing, and the only way to guarantee that
              // is for there to be one value rather than two agreeing ones.
              live={live}
              finishNote={finishNote}
            />,
            panel.container
          )
        : null}

      {/* A phone's full trace: a bottom sheet over the chat, never a column that
          replaces it. The conversation stays visible above the sheet. */}
      {sheetMounted && (
        <BottomSheet tall open={sheetOpen} onOpenChange={setSheetOpen} title="Thought process">
          <ThoughtPanelProvider value={sheetPanel}>
            <div className="min-h-0 flex-1 overflow-hidden">
              <ThoughtProcessPanel
                id={sheetDomId}
                messageId={messageId}
                onClose={() => setSheetOpen(false)}
                run={run}
                reasoning={reasoning}
                streaming={streaming}
                live={live}
                finishNote={finishNote}
                presentation="sheet"
              />
            </div>
          </ThoughtPanelProvider>
        </BottomSheet>
      )}
    </>
  );
}

/**
 * The run's phase, spoken politely and at most once every three seconds
 * (INTERACTION_SPEC M5). Separate from the trigger, because a region inside a
 * button is read as the button's name rather than announced, and separate from
 * the clock, which is never spoken.
 */
/**
 * The resting line's clauses, fullest first, as the room runs out: the sources
 * clause drops its verb ("Read 6 sources" to "6 sources", the sites' marks
 * still lead it), then whole clauses step out from the end, the sources
 * clause last. Never a clause cut mid-word: at 360 the line read "Searched
 * the web · Read 2 so… · 9.0s". The time and the note are not clauses; they
 * always stay. `sources` is the sources clause's index in `parts`, or -1.
 */
export function restingLadder(
  did: readonly string[],
  sourcesClause: number,
  sourceCount: number,
): { parts: string[]; sources: number }[] {
  const ladder: { parts: string[]; sources: number }[] = [{ parts: [...did], sources: sourcesClause }];
  let current = ladder[0];
  if (sourcesClause >= 0 && sourcesClause < did.length) {
    const parts = [...did];
    parts[sourcesClause] = `${sourceCount} ${sourceCount === 1 ? "source" : "sources"}`;
    current = { parts, sources: sourcesClause };
    ladder.push(current);
  }
  while (current.parts.length > 1) {
    let drop = current.parts.length - 1;
    if (drop === current.sources) drop -= 1;
    const parts = current.parts.filter((_, i) => i !== drop);
    current = { parts, sources: current.sources > drop ? current.sources - 1 : current.sources };
    ladder.push(current);
  }
  return ladder;
}

function RestingLine({
  did,
  sourcesClause,
  sourceCount,
  sources,
  span,
  note,
  fallback,
}: {
  did: string[];
  sourcesClause: number;
  sourceCount: number;
  sources: React.ComponentProps<typeof FaviconStack>["sources"];
  span: string | null;
  note: string | null | undefined;
  /** The line when the run did nothing to list ("Thought for 12s"). */
  fallback: string;
}) {
  const lineRef = React.useRef<HTMLSpanElement>(null);
  const key = `${did.join("\u0000")}|${sourcesClause}|${sourceCount}|${span}|${note ?? ""}`;
  const ladder = React.useMemo(() => restingLadder(did, sourcesClause, sourceCount), [key]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` spells out `did`.
  const [fit, setFit] = React.useState({ key, at: 0 });
  const at = fit.key === key ? Math.min(fit.at, ladder.length - 1) : 0;
  const last = at === ladder.length - 1;
  // Step down a rung while the line overflows its room. Every clause holds
  // its width (shrink-0) until the last rung, so an overflow is measurable;
  // a layout effect, so the reader never sees a rung that does not fit.
  React.useLayoutEffect(() => {
    const line = lineRef.current;
    if (!line || last) return;
    if (line.scrollWidth > line.clientWidth + 1) setFit({ key, at: at + 1 });
  }, [key, at, last]);
  // The room follows the column: a wider one starts again from the fullest line.
  React.useEffect(() => {
    const host = lineRef.current?.closest("button")?.parentElement;
    if (!host || typeof ResizeObserver === "undefined") return;
    let width = host.clientWidth;
    const observer = new ResizeObserver(() => {
      if (host.clientWidth === width) return;
      width = host.clientWidth;
      setFit({ key, at: 0 });
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [key]);
  const { parts, sources: sourcesAt } = ladder[at];
  return (
    <span ref={lineRef} aria-hidden="true" className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
      {parts.length ? (
        <>
          {parts.map((part, i) => (
            <React.Fragment key={part}>
              {i > 0 ? <span className="shrink-0 text-ink-tertiary">·</span> : null}
              {/* Only a lone clause wider than the whole line may still end
                  on an ellipsis: there is nothing left to step out. */}
              <span className={cn("inline-flex items-center gap-1.5", last && i === parts.length - 1 ? "min-w-0" : "shrink-0")}>
                {i === sourcesAt ? <FaviconStack sources={sources} className="me-0.5" /> : null}
                <span className={cn(last && i === parts.length - 1 && "truncate")}>{part}</span>
              </span>
            </React.Fragment>
          ))}
          {span ? (
            <>
              <span className="shrink-0 text-ink-tertiary">·</span>
              <span className="shrink-0 font-mono text-caption tabular-nums">{span}</span>
            </>
          ) : null}
        </>
      ) : (
        <span className="truncate">{fallback}</span>
      )}
      {note ? <span className="shrink-0 text-warning">{`· ${note}`}</span> : null}
    </span>
  );
}

function LivePillContent({
  text,
  warning,
  detail,
  seconds,
}: {
  text: string;
  warning: boolean;
  detail: string | null;
  seconds: number | null;
}) {
  const held = useHeldPhase(text);
  const showClock = seconds != null && seconds * 1000 >= TIMING.elapsedAfter;
  return (
    <span aria-hidden="true" className="flex min-w-0 items-center gap-2 text-nav">
      <span className="thinking-dot" data-live={warning ? undefined : "true"} data-tone={warning ? "warning" : "live"}>
        <span className="thinking-dot__halo" />
        <span className="thinking-dot__core" />
      </span>
      <span className="min-w-0 truncate">
        <span
          key={held}
          data-live={warning ? undefined : "true"}
          className={cn(
            "thinking-live-label font-medium tracking-[-0.005em] duration-fast motion-safe:animate-fade-in",
            warning && "text-warning",
          )}
        >
          {held}
        </span>
        {detail ? <span className="ml-1.5 text-caption tabular-nums text-muted-foreground">· {detail}</span> : null}
      </span>
      {showClock ? (
        <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-caption tabular-nums text-muted-foreground">
          <span className="text-ink-tertiary">·</span>
          <span>{formatLiveSeconds(seconds)}</span>
        </span>
      ) : null}
    </span>
  );
}

function PhaseAnnouncer({ text }: { text: string }) {
  const spoken = useHeldPhase(text, 3000);
  return (
    <span className="sr-only" role="status" aria-live="polite" data-no-auto-translate>
      {spoken}
    </span>
  );
}
