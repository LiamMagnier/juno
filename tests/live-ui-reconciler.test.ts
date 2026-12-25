import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { compileIntelligentUI } from "@/lib/live-ui/compiler";
import { LiveReconciler } from "@/lib/live-ui/runtime";
import {
  LIVE_UI_LRU_KEY,
  readLocalLiveState,
  scopedLiveStorageKey,
  writeLocalLiveState,
  type StorageLike,
} from "@/lib/live-ui/state-store";
import { restoreLiveState } from "@/components/chat/live-ui/use-live-state";
import { parseLiveUI } from "@/lib/live-ui/spec";
import { computeYDomain } from "@/components/chat/live-ui/live-ui-chart";
import { LiveUIBlock } from "@/components/chat/live-ui/live-ui-block";
import { LiveHtmlEscape } from "@/components/chat/live-ui/live-html-escape";
import { csvEscapeCell } from "@/components/chat/live-ui/intelligent-ui-renderer";
import { splitIntoBlocks } from "@/components/chat/markdown";
import { MDX_INTELLIGENT_SAMPLES } from "@/app/dev/live-ui/samples";

(globalThis as { React?: typeof React }).React = React;

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => void store.set(k, v),
    removeItem: (k) => void store.delete(k),
  };
}

test("LiveReconciler preserves mid-stream useState slider & checkbox edits across incoming streaming chunks", () => {
  const reconciler = new LiveReconciler();

  // Chunk 1: preamble + slider arrive; rest of widget is still streaming!
  const chunk1 = [
    "---js",
    "const [tip, setTip] = useState(15);",
    "const [roundUp, setRoundUp] = useState(false);",
    "const total = Math.round(100 * (1 + tip / 100)) + (roundUp ? 2 : 0);",
    "---",
    "<Stack>",
    "  <Heading title=\"Tip Split\" />",
    "  <Slider id=\"tip\" label=\"Tip\" min={0} max={30} value={tip} onChange={(v) => setTip(v)} />",
    "  <Checkbox id=\"ru\" label=\"Round up\" checked={roundUp} onChange={(v) => setRoundUp(v)} />",
    "  <Metric label=\"To",
  ].join("\n");

  const p1 = compileIntelligentUI(chunk1, { streaming: true }).program!;
  const s1 = reconciler.reconcile(p1);
  assert.equal(s1.state.tip, 15);
  assert.equal(s1.derived.total, 115);

  // User drags the slider to 22 and ticks Checkbox WHILE chunk 2 is still streaming!
  const stack1 = s1.tree[0];
  assert.equal(stack1.kind, "element");
  const sliderNode = stack1.children.find((c) => c.kind === "element" && c.tag === "Slider");
  const checkNode = stack1.children.find((c) => c.kind === "element" && c.tag === "Checkbox");
  assert.ok(sliderNode && sliderNode.kind === "element" && sliderNode.handlers.onChange);
  assert.ok(checkNode && checkNode.kind === "element" && checkNode.handlers.onChange);

  reconciler.dispatch(sliderNode.handlers.onChange, 22);
  reconciler.dispatch(checkNode.handlers.onChange, true);
  assert.equal(reconciler.getState().tip, 22);
  assert.equal(reconciler.getState().roundUp, true);

  // Chunk 2 arrives with Metric, Chart, Button, and closing </Stack>!
  const chunk2 = [
    "---js",
    "const [tip, setTip] = useState(15);",
    "const [roundUp, setRoundUp] = useState(false);",
    "const total = Math.round(100 * (1 + tip / 100)) + (roundUp ? 2 : 0);",
    "---",
    "<Stack>",
    "  <Heading title=\"Tip Split\" />",
    "  <Slider id=\"tip\" label=\"Tip\" min={0} max={30} value={tip} onChange={(v) => setTip(v)} />",
    "  <Checkbox id=\"ru\" label=\"Round up\" checked={roundUp} onChange={(v) => setRoundUp(v)} />",
    "  <Metric label=\"Total\" value={total} format=\"currency\" emphasis={true} />",
    "  <Button label=\"Confirm\" prompt={`Total is ${total}`} />",
    "</Stack>",
  ].join("\n");

  const p2 = compileIntelligentUI(chunk2, { streaming: false }).program!;
  const s2 = reconciler.reconcile(p2);

  // State NEVER snapped back to 15 / false!
  assert.equal(s2.state.tip, 22);
  assert.equal(s2.state.roundUp, true);
  assert.equal(s2.derived.total, 124);
  assert.ok(s2.stats.preservedHooks.includes("tip"));
  assert.ok(s2.stats.preservedHooks.includes("roundUp"));
  assert.ok(s2.dirty);

  // describeState reports moved hooks for `liveViews` model awareness
  const lines = reconciler.describeState();
  assert.ok(lines.some((l) => l.includes("tip: 22 (the reply set 15)")), lines.join("; "));
  assert.ok(lines.some((l) => l.includes("roundUp: true (the reply set false)")), lines.join("; "));

  // Reset + Undo Reset round-trip cleanly
  const afterReset = reconciler.reset()!;
  assert.equal(afterReset.state.tip, 15);
  assert.equal(afterReset.dirty, false);
  assert.equal(afterReset.canUndo, true);

  const afterUndo = reconciler.undoReset()!;
  assert.equal(afterUndo.state.tip, 22);
  assert.equal(afterUndo.dirty, true);
});

test("LRU state store bounds stored keys to cap and scopedLiveStorageKey prevents DocumentView collisions", () => {
  const storage = createMemoryStorage();
  for (let i = 0; i < 30; i++) {
    writeLocalLiveState(`live-ui:v1:m${i}:aaaaaaaa`, { v: { x: i } }, storage, 20);
  }
  const lru = JSON.parse(storage.getItem(LIVE_UI_LRU_KEY) ?? "[]") as string[];
  assert.equal(lru.length, 20);
  assert.equal(readLocalLiveState("live-ui:v1:m0:aaaaaaaa", storage), null, "oldest entry evicted");
  assert.deepEqual(readLocalLiveState("live-ui:v1:m29:aaaaaaaa", storage), { v: { x: 29 } });

  const sameSrc = '{"title":"Budget","ui":[]}';
  const docA = scopedLiveStorageKey("doc:artA:blk1", sameSrc);
  const docB = scopedLiveStorageKey("doc:artB:blk1", sameSrc);
  assert.notEqual(docA.key, docB.key, "separate documents with identical views must not collide");
});

test("restoreLiveState persists and validates quiz, steps, recipe, flashcards, tabs, explorer, exercise, and timer", () => {
  const spec = parseLiveUI(
    JSON.stringify({
      title: "Study",
      ui: [
        { type: "slider", id: "a", label: "A", min: 0, max: 10, value: 5 },
        { type: "checklist", id: "c1", items: ["One", "Two"] },
      ],
    }),
  ).spec!;

  const restored = restoreLiveState(
    {
      v: { a: 8 },
      c: { c1: [1] },
      q: { "1": { i: 1, a: [0, null], d: false } },
      s: { "2": { a: 2, r: 3 } },
      r: { "3": { n: 6, h: [0, 2], d: [0] } },
      f: { "4": { i: 2, k: [0, 1] } },
      t: { "5": 1 },
      e: { "6": "emp" },
      x: { "7": { draft: "SELECT * FROM employees;", shown: 1, sent: false } },
      tm: { "8": { at: 2, left: 15, finished: false } },
    },
    spec,
  );

  assert.equal(restored.values.a, 8);
  assert.deepEqual(restored.checks.c1, [1]);
  assert.deepEqual(restored.quizzes?.["1"], { i: 1, a: [0, null], d: false });
  assert.deepEqual(restored.steps?.["2"], { a: 2, r: 3 });
  assert.deepEqual(restored.recipes?.["3"], { n: 6, h: [0, 2], d: [0] });
  assert.deepEqual(restored.flashcards?.["4"], { i: 2, k: [0, 1] });
  assert.equal(restored.tabs?.["5"], 1);
  assert.equal(restored.explorers?.["6"], "emp");
  assert.equal(restored.exercises?.["7"]?.draft, "SELECT * FROM employees;");
  assert.deepEqual(restored.timers?.["8"], { at: 2, left: 15, finished: false });
});

test("computeYDomain zooms tightly for non-zero line series while keeping zero baseline for bars and areas", () => {
  const [lineLo, lineHi] = computeYDomain([181, 184, 189, 186], "line");
  assert.ok(lineLo > 175 && lineLo < 181, `expected tight lineLo near 180, got ${lineLo}`);
  assert.ok(lineHi > 189 && lineHi < 194, `expected tight lineHi near 190, got ${lineHi}`);

  const [barLo, barHi] = computeYDomain([181, 184, 189], "bar");
  assert.equal(barLo, 0, "bar charts must keep 0 baseline");
  assert.equal(barHi, 189);

  const [areaLo] = computeYDomain([181, 189], "area");
  assert.equal(areaLo, 0, "area charts must keep 0 baseline");
});

test("splitIntoBlocks marks fence closure accurately so closed Live UI fences stop building during trailing prose", () => {
  const openFence = "Intro\n\n```live-ui\n<Stack><Slider";
  const openBlocks = splitIntoBlocks(openFence);
  assert.equal(openBlocks[openBlocks.length - 1].unclosedFence, true);

  const closedWithTrailingProse = "Intro\n\n```live-ui\n<Stack><Heading title=\"Done\" /></Stack>\n```\n\nNow streaming more explanation...";
  const closedBlocks = splitIntoBlocks(closedWithTrailingProse);
  const liveBlock = closedBlocks.find((b) => b.text.includes("```live-ui"));
  assert.ok(liveBlock);
  assert.equal(liveBlock.unclosedFence, false, "closed fence must not stay marked unclosed while trailing prose streams");
});

test("SSR rendering of MDX Bake Sale view, LiveHtmlEscape (no srcdoc / no allow-same-origin), and CSV escaping", () => {
  const bakeSrc = /```live-ui\n([\s\S]*?)\n```/.exec(MDX_INTELLIGENT_SAMPLES[0].reply)![1];
  const mdxHtml = renderToStaticMarkup(React.createElement(LiveUIBlock, { source: bakeSrc }));
  assert.match(mdxHtml, /Bake Sale Planner/);
  assert.match(mdxHtml, /data-live-mdx=""/);
  assert.match(mdxHtml, /aria-live="polite"/);

  const htmlView = renderToStaticMarkup(
    React.createElement(LiveHtmlEscape, { source: "<title>Pendulum</title><canvas id='c'></canvas>" }),
  );
  assert.match(htmlView, /Pendulum/);
  assert.doesNotMatch(htmlView, /srcdoc/i);
  assert.doesNotMatch(htmlView, /allow-same-origin/i);

  assert.equal(csvEscapeCell("=SUM(A1:A5)"), "'=SUM(A1:A5)");
  assert.equal(csvEscapeCell("+cmd|' /C calc'!A0"), "'+cmd|' /C calc'!A0");
  assert.equal(csvEscapeCell('hello, "world"'), '"hello, ""world"""');
});

test("private-turn wires input.liveViews into volatile context tail", () => {
  const src = readFileSync(new URL("../src/lib/chat/turn/private-turn.ts", import.meta.url), "utf8");
  assert.match(src, /liveViewsSection\(input\.liveViews\)/);
  assert.match(src, /appendVolatileTail\(privateHistory,\s*privateTurnTail\)/);
});
