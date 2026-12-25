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

test("TurnReceipt + compact AnswerMemory render one harmonious hairline row without boxed rectangles or Activity squiggle", () => {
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
        onOpenFull: () => {},
        fullOpen: false,
      }),
    ),
  );

  assert.match(html, /data-turn-receipts=""/);
  assert.match(html, /thinking-pill-rest/);
  assert.match(html, /Thought for 3m 3s/);
  assert.match(html, /thinking-memory-trigger/);
  assert.match(html, /data-answer-memory=""/);
  assert.match(html, /aria-label="Open thought process"/);
  assert.doesNotMatch(html, /conversation-receipt/, "completed pill must not render heavy sharp-cornered grey boxes");
  // TurnReceipt code must not import or render the squiggly Activity icon.
  const receiptCode = read("src/components/chat/turn-receipt.tsx").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  assert.doesNotMatch(receiptCode, /\bActivity\b/);
});

test("streaming ActivityTimeline renders sleek live pill with breathing dot, phase label, and inline panel button", () => {
  const html = renderToStaticMarkup(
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

  assert.match(html, /thinking-pill-live/);
  assert.match(html, /thinking-dot/);
  assert.match(html, /thinking-live-label/);
  assert.match(html, /Thinking/);
  assert.match(html, /aria-label="Open thought process"/);
  assert.doesNotMatch(html, /conversation-receipt/);
});

test("ThoughtInline suppresses redundant bare live Thinking stub and applies bottom fade mask to long prose", () => {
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

  // Long reasoning prose gets the bottom fade mask class.
  const longProse = "Paragraph one with substantive architectural analysis. ".repeat(8);
  const proseRun = {
    ...buildRun([], null),
    steps: [step({ id: "reason-0", kind: "think", label: "Evaluating options", body: { type: "prose", text: longProse } })],
  };
  const proseHtml = renderToStaticMarkup(
    h(ThoughtInline, {
      id: "thought-inline-prose",
      run: proseRun,
      streaming: false,
      onOpenFull: () => {},
      fullOpen: false,
    }),
  );
  assert.match(proseHtml, /thinking-inline-prose/);
  assert.match(proseHtml, /Evaluating options/);
});

test("ThoughtProcessPanel and its CSS use Phase 1 elevation tokens with zero backdrop-filter and zero ease-in-out loops", () => {
  const panelSrc = read("src/components/chat/thought-process-panel.tsx");
  const panelCss = read("src/components/chat/thought-process.css");
  const sigCss = read("src/components/ui/signature.css");

  assert.match(panelSrc, /bg-\[hsl\(var\(--surface-1\)\)\]/);
  assert.match(panelSrc, /tpp-hero-card/);
  assert.match(panelSrc, /tpp-body-card/);
  assert.match(panelSrc, /@\[50rem\]\/split:/);
  assert.doesNotMatch(panelSrc.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""), /\blg:/);

  const stripCss = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
  const panelCssCode = stripCss(panelCss);
  assert.match(panelCssCode, /--surface-2/);
  assert.match(panelCssCode, /--border-hairline/);
  assert.match(panelCssCode, /--elev-1/);
  assert.doesNotMatch(panelCssCode, /backdrop-filter/);
  assert.doesNotMatch(panelCssCode, /ease-in-out[^;]*infinite/);

  const thinkingSection = stripCss(sigCss.slice(sigCss.indexOf("/* ── 15. Thinking pill")));
  assert.ok(thinkingSection.length > 0);
  assert.doesNotMatch(thinkingSection, /backdrop-filter/);
  assert.doesNotMatch(thinkingSection, /ease-in-out[^;]*infinite/);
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
