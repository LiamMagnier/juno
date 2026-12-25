import test from "node:test";
import assert from "node:assert/strict";
import { detectLiveFormat, isLiveHtmlFence, isLiveUIFence } from "@/lib/live-ui/fence";
import {
  autoCloseMDX,
  compileIntelligentUI,
  createAsyncSlotResolver,
  createIncrementalCompiler,
  extractMdxSummaryLines,
} from "@/lib/live-ui/compiler";
import { readableLiveUIText } from "@/lib/live-ui/summary";
import { parseLiveUI } from "@/lib/live-ui/spec";
import { exportableMarkdown } from "@/components/chat/conversation-export";
import { MDX_INTELLIGENT_SAMPLES } from "@/app/dev/live-ui/samples";

test("fence detection recognizes live-ui, intelligent-ui, live-html, and auto-detects JSON vs MDX", () => {
  assert.ok(isLiveUIFence("live-ui"));
  assert.ok(isLiveUIFence("intelligent-ui"));
  assert.ok(isLiveUIFence("LIVE"));
  assert.ok(isLiveHtmlFence("live-html"));
  assert.ok(isLiveHtmlFence("live-app"));
  assert.ok(!isLiveHtmlFence("html"));

  assert.equal(detectLiveFormat('{"title":"Calc","ui":[]}'), "json");
  assert.equal(detectLiveFormat("  \n {\"ui\":[]}"), "json");
  assert.equal(detectLiveFormat("---js\nconst [x, setX] = useState(1);\n---\n<Stack />"), "mdx");
  assert.equal(detectLiveFormat("<Stack><Heading title=\"Hi\" /></Stack>"), "mdx");
});

test("autoCloseMDX supplies implicit closing tags immediately during streaming and holds back half-typed tags", () => {
  const partial = [
    "---js",
    "const [tip, setTip] = useState(15);",
    "---",
    "<Stack>",
    "  <Card title=\"Split\">",
    "    <Slider label=\"Tip\" min={0} max={30} value={tip} onChange={(v) => setTip(v)} />",
    "    <Metric label=\"Per pers",
  ].join("\n");

  const closed = autoCloseMDX(partial, true);
  assert.deepEqual(closed.openTags, ["Stack", "Card"]);
  assert.equal(closed.hasUnclosedTail, true);
  assert.ok(closed.markup.includes("<Slider "));
  assert.ok(!closed.markup.includes('label="Per pers'), "half-typed trailing tag must be held back");
  assert.ok(closed.markup.endsWith("<Pending /></Card></Stack>"), closed.markup);
});

test("autoCloseMDX peels leading bare useState lines and handles unclosed ---js blocks gracefully", () => {
  const unclosedJs = "---js\nconst [a, setA] = useState(10);\nconst [b, setB] = useSta";
  const r1 = autoCloseMDX(unclosedJs, true);
  assert.equal(r1.jsBlocks.length, 1);
  assert.equal(r1.jsBlocks[0], "const [a, setA] = useState(10);");
  assert.equal(r1.hasUnclosedTail, true);

  const bareHooks = "const [n, setN] = useState(5);\nconst dbl = n * 2;\n<Metric label=\"Double\" value={dbl} />";
  const r2 = autoCloseMDX(bareHooks, false);
  assert.equal(r2.jsBlocks.length, 2);
  assert.match(r2.markup, /<Metric/);
});

test("compileIntelligentUI compiles useState, useMemo, handlers, .map(), conditionals, and ${expr} interpolation", () => {
  const src = `---js
const [qty, setQty] = useState(4);
const [vip, setVip] = useState(false);
const total = useMemo(() => qty * (vip ? 8 : 10), [qty, vip]);
const items = [{ id: "a", name: "Brownie" }, { id: "b", name: "Cookie" }];
function bump() {
  setQty(qty + 1);
}
---
<Stack>
  <Heading title="Bake Sale" />
  Total due: \${total} dollars
  {vip && <Badge label="VIP Discount" tone="success" />}
  {qty > 5 ? <Callout tone="tip" text="Bulk bonus unlocked" /> : <Text tone="muted" text="Add more for bulk bonus" />}
  <Grid columns={2}>
    {items.map((item, idx) => <Card key={item.id} title={item.name}><Badge label={idx + 1} /></Card>)}
  </Grid>
  <Button label="Add one" onClick={bump} />
</Stack>`;

  const { program, error } = compileIntelligentUI(src, { streaming: false });
  assert.ok(program, error);
  assert.equal(program!.title, "Bake Sale");
  assert.equal(program!.stateDecls.length, 2);
  assert.equal(program!.stateDecls[0].name, "qty");
  assert.equal(program!.stateDecls[0].setter, "setQty");
  assert.equal(program!.derivedDecls.length, 2);
  assert.ok(program!.handlers.bump);
  assert.equal(program!.streaming, false);
  assert.equal(program!.diagnostics.length, 0);
});

test("async offloading detects <Image query='...' /> and <Map /> mid-stream and resolves them in parallel", async () => {
  const streamingChunk = [
    "<Stack>",
    "  <Heading title=\"Kyoto Morning\" />",
    "  <Image query=\"Arashiyama bamboo grove dawn\" alt=\"Bamboo Grove\" />",
    "  <Map query=\"Kiyomizu-dera, Kyoto\" />",
    "  <Text text=\"Still writing...",
  ].join("\n");

  const { program } = compileIntelligentUI(streamingChunk, { streaming: true });
  assert.ok(program);
  assert.equal(program!.asyncSlots.length, 2);
  assert.equal(program!.asyncSlots[0].kind, "image");
  assert.equal(program!.asyncSlots[0].query, "Arashiyama bamboo grove dawn");
  assert.equal(program!.asyncSlots[1].kind, "map");

  const seen: string[] = [];
  const resolver = createAsyncSlotResolver();
  const patches = await resolver.ensureSlots(program!.asyncSlots, (p) => seen.push(`${p.slotId}:${p.status}`));
  assert.equal(patches.length, 2);
  assert.equal(patches[0].status, "ready");
  assert.ok(patches[0].svgMarkup?.includes("<svg"));
  assert.equal(patches[1].status, "ready");
  assert.match(patches[1].mapLinks?.appleUrl ?? "", /^https:\/\/maps\.apple\.com\/\?q=/);
  assert.equal(seen.length, 2);

  // Calling ensureSlots again deduplicates without re-fetching
  const second = await resolver.ensureSlots(program!.asyncSlots);
  assert.equal(second.length, 2);
  assert.equal(seen.length, 2);
  resolver.dispose();
});

test("incremental compiler memoizes repeated compiles and enforces source size limits", () => {
  const compiler = createIncrementalCompiler(8);
  const src = "<Stack><Heading title=\"Memo\" /></Stack>";
  const a = compiler.compile(src, false);
  const b = compiler.compile(src, false);
  assert.strictEqual(a, b, "identical source should return memoized CompileResult");

  const huge = "<Stack>" + "x".repeat(40_000) + "</Stack>";
  const over = compiler.compile(huge, false);
  assert.equal(over.program, null);
  assert.match(over.error ?? "", /exceeds/i);
});

test("every MDX sample in dev gallery compiles cleanly with zero diagnostics", () => {
  for (const sample of MDX_INTELLIGENT_SAMPLES) {
    const match = /```(?:live-ui|intelligent-ui)\n([\s\S]*?)\n```/.exec(sample.reply);
    if (!match) continue;
    const { program, error } = compileIntelligentUI(match[1], { streaming: false });
    assert.ok(program, `${sample.id}: ${error}`);
    assert.equal(program!.diagnostics.length, 0, `${sample.id}: ${program!.diagnostics.join("; ")}`);
    assert.ok(extractMdxSummaryLines(program!).length > 0, `${sample.id} should produce readable summary lines`);
  }
});

test("readableLiveUIText and conversation-export produce readable Markdown for MDX and JSON Live UI views", () => {
  const mdxReply = [
    "Here is your planner:",
    "",
    "```intelligent-ui",
    "<Stack><Heading title=\"Bake Sale\" /><Metric label=\"Profit\" value={120} /></Stack>",
    "```",
  ].join("\n");
  const readable = readableLiveUIText(mdxReply, (s) => parseLiveUI(s).spec);
  assert.ok(readable.includes("**Bake Sale**"), readable);
  assert.ok(!readable.includes("<Stack>"), readable);

  const exported = exportableMarkdown(mdxReply);
  assert.ok(exported.includes("**Bake Sale**"), exported);
  assert.ok(!exported.includes("<Stack>"), exported);

  // Classic JSON with readable title & schedule exports as readable text
  const jsonReply = "```live-ui\n" + JSON.stringify({ title: "Week 1", ui: [{ type: "checklist", id: "c1", items: ["Run 5k"] }] }) + "\n```";
  const exportedJson = exportableMarkdown(jsonReply);
  assert.ok(exportedJson.includes("**Week 1**"), exportedJson);
  assert.ok(exportedJson.includes("Run 5k"), exportedJson);
});
