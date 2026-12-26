import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DISPLAY_OVERRIDES, GLYPHS, type Glyph, type GlyphMotion } from "@/components/ui/alevr-glyphs";
import * as Icons from "@/components/ui/icons";

(globalThis as { React?: typeof React }).React = React;

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const h = React.createElement;

const ICONS_SRC = read("src/components/ui/icons.tsx");
const GLYPHS_SRC = read("src/components/ui/alevr-glyphs.ts");
const SIGNATURE_CSS = read("src/components/ui/signature.css");
const SECTION_6 = SIGNATURE_CSS.slice(
  SIGNATURE_CSS.indexOf("/* ── 6. The icons move"),
  SIGNATURE_CSS.indexOf("/* ── 8."),
);

const EXPORTED_COMPONENTS = Object.entries(Icons).filter(
  ([key, val]) => typeof val === "function" && key !== "iconByName" && key !== "lineFor",
) as [string, Icons.IconComponent][];

test("icons.tsx and alevr-glyphs.ts have zero lucide-react imports and remain Server-Component safe", () => {
  assert.doesNotMatch(ICONS_SRC, /lucide-react/, "icons.tsx must not import lucide-react");
  assert.doesNotMatch(GLYPHS_SRC, /lucide-react/, "alevr-glyphs.ts must not import lucide-react");
  assert.doesNotMatch(ICONS_SRC, /["']use client["']/, "icons.tsx must be Server-Component safe");
  assert.doesNotMatch(GLYPHS_SRC, /["']use client["']/, "alevr-glyphs.ts must be Server-Component safe");
  assert.doesNotMatch(ICONS_SRC, /\buse(?:State|Effect|Memo|Callback|Ref|Context|Id)\b/);
});

test("every exported icon and BY_NAME entry resolves to a valid bespoke svg.ag glyph", () => {
  assert.ok(EXPORTED_COMPONENTS.length >= 240, `expected >= 240 icon exports, got ${EXPORTED_COMPONENTS.length}`);
  assert.ok(Object.keys(Icons.BY_NAME).length >= 170, `expected >= 170 BY_NAME entries`);

  for (const [name, Component] of EXPORTED_COMPONENTS) {
    const html = renderToStaticMarkup(h(Component, { className: "size-4" }));
    assert.match(html, /^<svg\b[^>]*class="icon ag size-4"/, `${name} renders svg.ag`);
    assert.match(html, /viewBox="0 0 24 24"/, `${name} uses 24x24 viewBox`);
    assert.match(html, /stroke-linecap="round"/, `${name} uses round linecap`);
    assert.match(html, /stroke-linejoin="round"/, `${name} uses round linejoin`);
    assert.match(html, /fill="none"/, `${name} uses fill=none`);
    assert.match(html, /stroke="currentColor"/, `${name} inherits currentColor`);
    assert.match(html, /<(?:path|circle|rect)\b/, `${name} has non-empty SVG geometry`);
    assert.doesNotMatch(html, /\b(?:NaN|Infinity|undefined)\b/, `${name} has clean numeric geometry`);
    assert.doesNotMatch(html, /<mask\b|\bid="/, `${name} avoids DOM ID / mask collisions`);
  }

  for (const [key, Component] of Object.entries(Icons.BY_NAME)) {
    assert.equal(Icons.iconByName(key), Component, `iconByName("${key}") matches BY_NAME`);
    const html = renderToStaticMarkup(h(Component, { size: 16 }));
    assert.match(html, /class="icon ag"/, `BY_NAME["${key}"] renders svg.ag`);
    assert.match(html, /<(?:path|circle|rect)\b/, `BY_NAME["${key}"] has non-empty geometry`);
  }
});

test("optical stroke ladder keeps screen stroke crisp and consistent across sizes", () => {
  const screenStroke = (px: number) => Math.round(((Icons.lineFor(px) * px) / 24) * 100) / 100;
  for (const px of [10, 12, 13]) {
    assert.equal(screenStroke(px), 1.25, `${px}px -> 1.25px`);
  }
  for (const px of [14, 16, 17]) {
    assert.equal(screenStroke(px), 1.38, `${px}px -> 1.38px`);
  }
  for (const px of [18, 20]) {
    assert.equal(screenStroke(px), 1.45, `${px}px -> 1.45px`);
  }
  for (const px of [21, 24, 28]) {
    assert.equal(screenStroke(px), 1.65, `${px}px -> 1.65px`);
  }
  assert.ok(screenStroke(32) > 2 && screenStroke(32) <= 2.15, "32px scales proportionally");
  assert.equal(screenStroke(48), 2.15, "48px caps at 2.15px");

  // Class size parsing supports Tailwind scale, arbitrary px, and rem.
  assert.match(renderToStaticMarkup(h(Icons.Search, { className: "size-3" })), /width="12" height="12"/);
  assert.match(renderToStaticMarkup(h(Icons.Search, { className: "size-[18px]" })), /width="18" height="18"/);
  assert.match(renderToStaticMarkup(h(Icons.Search, { className: "size-[1.125rem]" })), /width="18" height="18"/);
});

test("all glyph coordinates stay cleanly inside the 24x24 optical frame with valid SVG markup", () => {
  const allEntries: [string, Glyph][] = [
    ...Object.entries(GLYPHS).map(([k, g]): [string, Glyph] => [`GLYPHS.${k}`, g]),
    ...Object.entries(DISPLAY_OVERRIDES).map(([k, g]): [string, Glyph] => [`DISPLAY_OVERRIDES.${k}`, g]),
  ];

  for (const [label, g] of allEntries) {
    for (const [variant, markup] of [
      ["b", g.b],
      ...(g.on ? ([["on", g.on]] as const) : []),
    ]) {
      assert.ok(markup.length > 0, `${label}.${variant} is non-empty`);
      assert.doesNotMatch(markup, /\b(?:NaN|Infinity|undefined)\b/, `${label}.${variant} has valid numbers`);
      assert.doesNotMatch(markup, /<mask\b|\bid="/, `${label}.${variant} has no colliding SVG IDs`);

      // Check circle bounds
      for (const m of markup.matchAll(/<circle\b[^>]*cx="([^"]+)"[^>]*cy="([^"]+)"[^>]*r="([^"]+)"/g)) {
        const [cx, cy, r] = [Number(m[1]), Number(m[2]), Number(m[3])];
        assert.ok(cx - r >= 2.2 && cx + r <= 21.8, `${label}.${variant} circle x out of frame: ${cx}±${r}`);
        assert.ok(cy - r >= 2.2 && cy + r <= 21.8, `${label}.${variant} circle y out of frame: ${cy}±${r}`);
      }

      // Check rect bounds
      for (const m of markup.matchAll(/<rect\b[^>]*x="([^"]+)"[^>]*y="([^"]+)"[^>]*width="([^"]+)"[^>]*height="([^"]+)"/g)) {
        const [x, y, w, ht] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
        assert.ok(x >= 2.5 && x + w <= 21.5, `${label}.${variant} rect x out of frame: ${x}..${x + w}`);
        assert.ok(y >= 2.5 && y + ht <= 21.5, `${label}.${variant} rect y out of frame: ${y}..${y + ht}`);
      }

      // Balanced <g> tags
      const opens = (markup.match(/<g\b/g) ?? []).length;
      const closes = (markup.match(/<\/g>/g) ?? []).length;
      assert.equal(opens, closes, `${label}.${variant} has balanced <g> tags`);
    }
  }
});

test("every declared hover gesture is wired in signature.css §6 and every hero icon carries per-part motion", () => {
  const wiredMotions = new Set([...SECTION_6.matchAll(/\[data-m="([\w-]+)"\]/g)].map((m) => m[1]));

  const allGlyphs = [...Object.values(GLYPHS), ...Object.values(DISPLAY_OVERRIDES)];
  const animatedCount = allGlyphs.filter((g) => g.m != null).length;
  assert.ok(animatedCount >= 120, `expected >= 120 animated bespoke glyphs, got ${animatedCount}`);

  for (const [key, g] of [...Object.entries(GLYPHS), ...Object.entries(DISPLAY_OVERRIDES)]) {
    if (!g.m) continue;
    assert.ok(wiredMotions.has(g.m), `${key} uses gesture "${g.m}" which must exist in signature.css §6`);
  }

  const heroChecks: [Icons.IconComponent, GlyphMotion, RegExp][] = [
    [Icons.MessageSquarePlus, "write", /class="gink".*class="gm"/],
    [Icons.Pencil, "write", /class="gink".*class="gm"/],
    [Icons.Search, "tilt", /class="gm"/],
    [Icons.JunoActivity, "beat", /class="gm"/],
    [Icons.Activity, "beat", /class="gm"/],
    [Icons.JunoProjects, "open", /class="gm"/],
    [Icons.Folder, "open", /class="gm"/],
    [Icons.JunoLibrary, "lean", /class="gm"/],
    [Icons.SlidersHorizontal, "slide", /class="gtrack".*class="gm".*class="gm2"/],
    [Icons.JunoOrbit, "orbit", /class="gm"/],
    [Icons.JunoAgents, "hop", /class="gm"/],
    [Icons.Users, "hop", /class="gm"/],
    [Icons.JunoCode, "spread", /class="gm".*class="gm2"/],
    [Icons.Code2, "spread", /class="gm".*class="gm2"/],
    [Icons.JunoDesign, "peel", /class="gm2".*class="gm"/],
    [Icons.PanelLeftOpen, "divide-r", /class="gm"/],
    [Icons.PanelLeftClose, "divide-l", /class="gm"/],
    [Icons.PanelRightOpen, "divide-l", /class="gm"/],
    [Icons.PanelRightClose, "divide-r", /class="gm"/],
    [Icons.Plus, "turn", /class="gm"/],
    [Icons.Send, "ne", /class="gm"/],
    [Icons.ArrowUp, "u", /class="gm"/],
    [Icons.Copy, "peel", /class="gm2".*class="gm"/],
    [Icons.Check, "draw", /class="gdraw"/],
    [Icons.Bell, "swing", /class="gm".*class="gm2"/],
    [Icons.Trash2, "lid", /class="gm"/],
    [Icons.AudioLines, "wave", /class="gw" style="--i:0"/],
    [Icons.Volume2, "ripple", /class="gw" style="--i:0"/],
    [Icons.MoreHorizontal, "dots", /class="gw" style="--i:0"/],
    [Icons.RefreshCw, "spin", /class="gm"/],
    [Icons.RotateCcw, "ccw", /class="gm"/],
    [Icons.Pin, "tilt", /class="gm"/],
    [Icons.Star, "pop", /class="gm"/],
    [Icons.Sparkles, "pop", /class="gm"/],
    [Icons.Brain, "pop", /class="gm"/],
    [Icons.Telescope, "tilt", /class="gm"/],
    [Icons.Plug, "ne", /class="gm"/],
    [Icons.Settings, "turn", /class="gm"/],
  ];

  for (const [Icon, expectedMotion, partPattern] of heroChecks) {
    const html = renderToStaticMarkup(h(Icon, { className: "size-4" }));
    assert.match(html, new RegExp(`data-m="${expectedMotion}"`), `${Icon.displayName} has data-m="${expectedMotion}"`);
    assert.match(html, partPattern, `${Icon.displayName} has animated moving parts`);
  }

  // motion="none" suppresses data-m on that instance.
  const quiet = renderToStaticMarkup(h(Icons.Plus, { motion: "none" }));
  assert.doesNotMatch(quiet, /data-m=/);
});

test("stateful icons provide true filled 'on' drawings and honor accessibility & mirroring props", () => {
  const stateful: Icons.IconComponent[] = [
    Icons.Pin,
    Icons.Star,
    Icons.BookmarkPlus,
    Icons.ThumbsUp,
    Icons.ThumbsDown,
    Icons.Play,
    Icons.Pause,
    Icons.CallStop,
    Icons.Square,
    Icons.Circle,
    Icons.JunoChat,
    Icons.MessageCircle,
    Icons.MessageSquare,
    Icons.MessageSquareText,
    Icons.ShieldCheck,
    Icons.Bell,
    Icons.CheckCircle2,
  ];

  for (const Icon of stateful) {
    const offHtml = renderToStaticMarkup(h(Icon));
    const onHtml = renderToStaticMarkup(h(Icon, { weight: "fill" }));
    const clsOnHtml = renderToStaticMarkup(h(Icon, { className: "size-4 fill-current" }));
    assert.doesNotMatch(offHtml, /data-on=/, `${Icon.displayName} is outlined at rest`);
    assert.match(onHtml, /data-on=""/, `${Icon.displayName} activates on weight="fill"`);
    assert.match(onHtml, /class="gf"/, `${Icon.displayName} renders filled .gf cut`);
    assert.match(clsOnHtml, /data-on=""/, `${Icon.displayName} activates on fill-current class`);
  }

  // Accessibility
  const decorative = renderToStaticMarkup(h(Icons.Search));
  assert.match(decorative, /aria-hidden="true"/);
  assert.doesNotMatch(decorative, /role="img"/);

  const labelled = renderToStaticMarkup(h(Icons.Search, { "aria-label": "Search messages" }));
  assert.match(labelled, /role="img"/);
  assert.match(labelled, /aria-label="Search messages"/);
  assert.doesNotMatch(labelled, /aria-hidden="true"/);

  // Mirroring
  const mirrored = renderToStaticMarkup(h(Icons.ArrowRight, { mirrored: true }));
  assert.match(mirrored, /transform:scaleX\(-1\)/);
});
