import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import postcss from "postcss";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ActivityTimeline } from "@/components/chat/activity-timeline";
import { AnswerMemory } from "@/components/chat/answer-memory";
import { ThoughtInline, THOUGHT_INLINE_LABEL, isRedundantLiveStub } from "@/components/chat/thought-inline";
import { buildRun, type Step } from "@/components/chat/thought-process-model";
import { TurnReceipt } from "@/components/chat/turn-receipt";
import { TooltipProvider } from "@/components/ui/tooltip";

(globalThis as { React?: typeof React }).React = React;

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const h = React.createElement;

const step = (over: Partial<Step> & Pick<Step, "id" | "kind" | "label">): Step => ({
  phase: "think",
  detail: null,
  ms: null,
  running: false,
  failed: false,
  ...over,
});

test("TurnReceipt + compact AnswerMemory render quiet flush-left editorial text without pill boxes, detached buttons, or Activity squiggle", () => {
  const html = renderToStaticMarkup(
    h(
      TooltipProvider,
      null,
      h(TurnReceipt, {
        calls: [],
        fallback: "Thought for 3m 3s",
        duration: null,
        memory: h(AnswerMemory, {
          compact: true,
          activity: [
            {
              id: "mem-1",
              kind: "context",
              title: "Remembered about you",
              createdAt: "2026-12-25T10:00:00.000Z",
              memoryReceipt: [{ id: "m1", content: "Prefers concise answers", category: "preferences", sourceRef: "manual" }],
            },
          ],
        }),
        expanded: false,
        controls: "thought-inline-1",
        onToggle: () => {},
        triggerRef: null,
      }),
    ),
  );

  assert.match(html, /data-turn-receipts=""/);
  assert.match(html, /thinking-pill-rest/);
  assert.match(html, /-ml-1\.5/);
  assert.match(html, /rounded-md/);
  assert.match(html, /Thought for 3m 3s/);
  assert.match(html, /thinking-memory-trigger/);
  assert.match(html, /data-answer-memory=""/);
  assert.doesNotMatch(html, /thinking-panel-btn/, "no detached floating circular panel button on the row");
  assert.doesNotMatch(html, /thinking-dot__halo/, "no pulsing halo orb");
  assert.doesNotMatch(html, /conversation-receipt/, "completed row must not render heavy sharp-cornered grey boxes");
  // TurnReceipt code must not import or render the squiggly Activity icon.
  const receiptCode = read("src/components/chat/turn-receipt.tsx").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(receiptCode, /\bActivity\b/);

  // Passing onOpenFull explicitly still renders an understated borderless button (no circular pill).
  const withFullHtml = renderToStaticMarkup(
    h(
      TooltipProvider,
      null,
      h(TurnReceipt, {
        calls: [],
        fallback: "Thought for 12s",
        duration: null,
        expanded: false,
        controls: "thought-inline-2",
        onToggle: () => {},
        triggerRef: null,
        onOpenFull: () => {},
        fullOpen: false,
      }),
    ),
  );
  assert.match(withFullHtml, /aria-label="Open thought process"/);
  assert.doesNotMatch(withFullHtml, /thinking-panel-btn/);
});

test("ActivityTimeline renders quiet flush-left editorial live and resting rows with zero AI-slop orbs or detached buttons", () => {
  const liveHtml = renderToStaticMarkup(
    h(
      TooltipProvider,
      null,
      h(ActivityTimeline, {
        messageId: "m-live",
        streaming: true,
        events: [
          {
            id: "e1",
            kind: "reasoning",
            title: "Thinking",
            createdAt: new Date(Date.now() - 34_000).toISOString(),
          },
        ],
      }),
    ),
  );

  assert.match(liveHtml, /thinking-pill-live/);
  assert.match(liveHtml, /-ml-1\.5/);
  assert.match(liveHtml, /rounded-md/);
  assert.match(liveHtml, /thinking-live-label/);
  assert.match(liveHtml, /Thinking/);
  assert.doesNotMatch(liveHtml, /thinking-dot/, "live row must not render a pulsing colored dot or halo");
  assert.doesNotMatch(liveHtml, /thinking-dot__halo/);
  assert.doesNotMatch(liveHtml, /thinking-panel-btn/, "live row must not attach a floating circular panel button");
  assert.doesNotMatch(liveHtml, /aria-label="Open thought process"/);
  assert.doesNotMatch(liveHtml, /conversation-receipt/);

  const restHtml = renderToStaticMarkup(
    h(
      TooltipProvider,
      null,
      h(ActivityTimeline, {
        messageId: "m-rest",
        streaming: false,
        reasoning: "Evaluated two trade-offs before answering.",
        events: [
          {
            id: "e1",
            kind: "reasoning",
            title: "Thinking",
            createdAt: "2026-12-25T10:00:00.000Z",
          },
          {
            id: "e2",
            kind: "write",
            title: "Writing",
            createdAt: "2026-12-25T10:00:12.000Z",
          },
        ],
      }),
    ),
  );

  assert.match(restHtml, /thinking-pill-rest/);
  assert.match(restHtml, /Thought for 12s/);
  assert.match(restHtml, /rounded-md/);
  assert.doesNotMatch(restHtml, /thinking-dot/);
  assert.doesNotMatch(restHtml, /thinking-panel-btn/);
  assert.doesNotMatch(restHtml, /aria-label="Open thought process"/);
});

test("ThoughtInline suppresses redundant bare live Thinking stub, renders quiet Open full trace, and applies bottom fade mask to long prose", () => {
  assert.equal(
    isRedundantLiveStub({
      kind: "step",
      id: "running",
      stepKind: "think",
      label: "Thinking",
      detail: null,
      ms: null,
      running: true,
      failed: false,
    }),
    true,
  );
  // Real running tool calls stay visible.
  assert.equal(
    isRedundantLiveStub({
      kind: "step",
      id: "t1",
      stepKind: "tool",
      label: "Running Python",
      detail: null,
      ms: null,
      running: true,
      failed: false,
    }),
    false,
  );

  // Expanding a live thinking block before prose arrives must NOT show a lonely "• Thinking" row.
  const silentLiveRun = buildRun(
    [{ id: "e1", kind: "reasoning", title: "Thinking", createdAt: "2026-12-25T10:00:00.000Z" }],
    Date.parse("2026-12-25T10:00:34.000Z"),
  );
  const silentHtml = renderToStaticMarkup(
    h(ThoughtInline, {
      id: "thought-inline-live",
      run: silentLiveRun,
      streaming: true,
      onOpenFull: () => {},
      fullOpen: false,
    }),
  );
  assert.ok(silentHtml.includes(THOUGHT_INLINE_LABEL.liveQuiet));
  assert.doesNotMatch(silentHtml, /<ol\b/, "no redundant bullet list when only the bare Thinking stub exists");
  assert.ok(silentHtml.includes(THOUGHT_INLINE_LABEL.openFull));
  assert.match(silentHtml, /border-l border-border\/60/);
  assert.doesNotMatch(silentHtml, /border-t /, "no noisy horizontal divider chrome above Open full trace");
  assert.doesNotMatch(silentHtml, /thinking-dot__halo/);

  // Long reasoning prose gets the bottom fade mask class, and running tool rows avoid halo dots.
  const longProse = "Paragraph one with substantive architectural analysis. ".repeat(8);
  const proseRun = {
    ...buildRun([], null),
    steps: [
      step({ id: "reason-0", kind: "think", label: "Evaluating options", body: { type: "prose", text: longProse } }),
      step({ id: "tool-1", kind: "tool", label: "Running Python", running: true }),
    ],
  };
  const proseHtml = renderToStaticMarkup(
    h(ThoughtInline, {
      id: "thought-inline-prose",
      run: proseRun,
      streaming: true,
      onOpenFull: () => {},
      fullOpen: false,
    }),
  );
  assert.match(proseHtml, /thinking-inline-prose/);
  assert.match(proseHtml, /Evaluating options/);
  assert.ok(proseHtml.includes(THOUGHT_INLINE_LABEL.openFull));
  assert.doesNotMatch(proseHtml, /thinking-dot__halo/);
});

test("ThoughtProcessPanel, message-item, and signature.css enforce anti-slop editorial thinking controls with zero halo dots or bordered pill chrome", () => {
  const panelSrc = read("src/components/chat/thought-process-panel.tsx");
  const messageSrc = read("src/components/chat/message-item.tsx");
  const panelCss = read("src/components/chat/thought-process.css");
  const sigCss = read("src/components/ui/signature.css");

  assert.match(panelSrc, /bg-\[hsl\(var\(--surface-1\)\)\]/);
  assert.match(panelSrc, /tpp-hero-card/);
  assert.match(panelSrc, /tpp-body-card/);
  assert.match(panelSrc, /@\[50rem\]\/split:/);
  assert.doesNotMatch(panelSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""), /\blg:/);
  assert.doesNotMatch(panelSrc, /thinking-dot__halo/, "ThoughtProcessPanel must not render pulsing halo dots");
  assert.doesNotMatch(panelSrc, /\btpp-badge\b/, "ThoughtProcessPanel recap must use quiet monochrome eyebrow, not a pill badge");
  assert.doesNotMatch(messageSrc, /thinking-dot__halo/, "message-item StreamStatus must not render pulsing halo dots");

  const stripCss = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const panelCssCode = stripCss(panelCss);
  assert.match(panelCssCode, /--surface-2/);
  assert.match(panelCssCode, /--border-hairline/);
  assert.match(panelCssCode, /--elev-1/);
  assert.doesNotMatch(panelCssCode, /backdrop-filter/);
  assert.doesNotMatch(panelCssCode, /ease-in-out[^;]*infinite/);

  const thinkingSection = stripCss(sigCss.slice(sigCss.indexOf("/* ── 15. Thinking")));
  assert.ok(thinkingSection.length > 0);
  assert.doesNotMatch(thinkingSection, /backdrop-filter/);
  assert.doesNotMatch(thinkingSection, /ease-in-out[^;]*infinite/);
  assert.doesNotMatch(thinkingSection, /thinking-dot/);
  assert.doesNotMatch(thinkingSection, /thinking-panel-btn/);
  assert.doesNotMatch(thinkingSection, /var\(--elev-1\)/, "thinking controls must have zero elevation drop shadow");
  assert.match(thinkingSection, /\.thinking-pill-live\s*\{[^}]*background-color:\s*transparent/);
  assert.match(thinkingSection, /\.thinking-pill-rest\s*\{[^}]*background-color:\s*transparent/);
  assert.match(thinkingSection, /\.thinking-memory-trigger\s*\{[^}]*background-color:\s*transparent/);

  const armedSection = stripCss(sigCss.slice(sigCss.indexOf("/* ── 9. Armed pills"), sigCss.indexOf("/* ── 10.")));
  assert.match(armedSection, /height:\s*28px/);
  assert.match(armedSection, /font-size:\s*12\.5px/);
  assert.match(armedSection, /box-shadow:\s*none/);
});

test("design-primitives-audit E2E targets live Personalization fields (Custom instructions + Personality)", () => {
  const e2e = read("e2e/design-primitives-audit.spec.ts");
  assert.doesNotMatch(e2e, /What .* calls you/);
  assert.match(e2e, /name: "Custom instructions", exact: true/);
  assert.match(e2e, /name: \/\^Personality \//);
});

test("thinking pill and panel stylesheets introduce zero universal sibling selectors", () => {
  const require = createRequire(import.meta.url);
  const sibling = require(join(ROOT, "scripts/postcss/sibling-invalidation.cjs")) as {
    universalSiblingSelectors(selector: string): string[];
  };
  const found: string[] = [];
  for (const rel of ["src/components/chat/thought-process.css", "src/components/ui/signature.css"]) {
    postcss.parse(read(rel)).walkRules((rule) => {
      for (const selector of sibling.universalSiblingSelectors(rule.selector)) {
        found.push(`${rel}: ${selector}`);
      }
    });
  }
  assert.deepEqual(found, []);
});
