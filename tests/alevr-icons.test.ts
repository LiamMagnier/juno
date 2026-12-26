import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { DISPLAY_OVERRIDES, GLYPHS, type Glyph } from "@/components/ui/alevr-glyphs";
import * as Icons from "@/components/ui/icons";

(globalThis as { React?: typeof React }).React = React;

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");
const h = React.createElement;

const ICONS_SRC = read("src/components/ui/icons.tsx");
const GLYPHS_SRC = read("src/components/ui/alevr-glyphs.ts");
const SIGNATURE_CSS = read("src/components/ui/signature.css");
const SECTION_6 = SIGNATURE_CSS.slice(
  SIGNATURE_CSS.indexOf("/* ── 6."),
  SIGNATURE_CSS.indexOf("/* ── 8."),
);

const EXPORTED_COMPONENTS = Object.entries(Icons).filter(
  ([key, val]) => typeof val === "function" && key !== "iconByName" && key !== "lineFor",
) as [string, Icons.IconComponent][];

const stripComments = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

test("icons.tsx and alevr-glyphs.ts have zero lucide-react imports and remain Server-Component safe", () => {
  const importPattern = /\bfrom\s+["']lucide-react|require\(\s*["']lucide-react|import\s*\(\s*["']lucide-react|import\s+["']lucide-react/;
  assert.doesNotMatch(ICONS_SRC, importPattern, "icons.tsx must not import lucide-react");
  assert.doesNotMatch(GLYPHS_SRC, importPattern, "alevr-glyphs.ts must not import lucide-react");
  assert.doesNotMatch(stripComments(ICONS_SRC), /lucide-react/, "icons.tsx code must not reference lucide-react");
  assert.doesNotMatch(stripComments(GLYPHS_SRC), /lucide-react/, "alevr-glyphs.ts code must not reference lucide-react");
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
    assert.match(html, /<(?:path|circle|rect|ellipse)\b/, `${name} has non-empty SVG geometry`);
    assert.doesNotMatch(html, /\b(?:NaN|Infinity|undefined)\b/, `${name} has clean numeric geometry`);
    assert.doesNotMatch(html, /<mask\b|\bid="/, `${name} avoids DOM ID / mask collisions`);
    assert.doesNotMatch(html, /\bdata-m="/, `${name} omits hover motion attribute`);
  }

  for (const [key, Component] of Object.entries(Icons.BY_NAME)) {
    assert.equal(Icons.iconByName(key), Component, `iconByName("${key}") matches BY_NAME`);
    const html = renderToStaticMarkup(h(Component, { size: 16 }));
    assert.match(html, /class="icon ag"/, `BY_NAME["${key}"] renders svg.ag`);
    assert.match(html, /<(?:path|circle|rect|ellipse)\b/, `BY_NAME["${key}"] has non-empty geometry`);
  }
});

test("optical stroke ladder keeps screen stroke crisp and consistent across sizes", () => {
  const screenStroke = (px: number) => Math.round(((Icons.lineFor(px) * px) / 24) * 100) / 100;
  for (const px of [10, 12, 13]) {
    assert.equal(screenStroke(px), 1.25, `${px}px -> 1.25px`);
  }
  for (const px of [14, 16, 17]) {
    assert.equal(screenStroke(px), 1.35, `${px}px -> 1.35px`);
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

      // Check circle bounds (Lucide 24x24 grid sits within 2..22)
      for (const m of markup.matchAll(/<circle\b[^>]*cx="([^"]+)"[^>]*cy="([^"]+)"[^>]*r="([^"]+)"/g)) {
        const [cx, cy, r] = [Number(m[1]), Number(m[2]), Number(m[3])];
        assert.ok(cx - r >= 1.5 && cx + r <= 22.5, `${label}.${variant} circle x out of frame: ${cx}±${r}`);
        assert.ok(cy - r >= 1.5 && cy + r <= 22.5, `${label}.${variant} circle y out of frame: ${cy}±${r}`);
      }

      // Check rect bounds (supports x/y/width/height in either order)
      for (const m of markup.matchAll(/<rect\b([^>]+)\/>/g)) {
        const attrs = m[1];
        const x = Number(attrs.match(/\bx="([^"]+)"/)?.[1]);
        const y = Number(attrs.match(/\by="([^"]+)"/)?.[1]);
        const w = Number(attrs.match(/\bwidth="([^"]+)"/)?.[1]);
        const ht = Number(attrs.match(/\bheight="([^"]+)"/)?.[1]);
        assert.ok(x >= 1.5 && x + w <= 22.5, `${label}.${variant} rect x out of frame: ${x}..${x + w}`);
        assert.ok(y >= 1.5 && y + ht <= 22.5, `${label}.${variant} rect y out of frame: ${y}..${y + ht}`);
      }

      // Check ellipse bounds
      for (const m of markup.matchAll(/<ellipse\b([^>]+)\/>/g)) {
        const attrs = m[1];
        const cx = Number(attrs.match(/\bcx="([^"]+)"/)?.[1]);
        const cy = Number(attrs.match(/\bcy="([^"]+)"/)?.[1]);
        const rx = Number(attrs.match(/\brx="([^"]+)"/)?.[1]);
        const ry = Number(attrs.match(/\bry="([^"]+)"/)?.[1]);
        assert.ok(cx - rx >= 1.5 && cx + rx <= 22.5, `${label}.${variant} ellipse x out of frame: ${cx}±${rx}`);
        assert.ok(cy - ry >= 1.5 && cy + ry <= 22.5, `${label}.${variant} ellipse y out of frame: ${cy}±${ry}`);
      }

      assert.doesNotMatch(markup, /class="g(?:m|m2|w|ink|track)"/, `${label}.${variant} has no hover-motion wrappers`);

      // Balanced <g> tags
      const opens = (markup.match(/<g\b/g) ?? []).length;
      const closes = (markup.match(/<\/g>/g) ?? []).length;
      assert.equal(opens, closes, `${label}.${variant} has balanced <g> tags`);
    }
  }
});

test("all icons are calm, static Lucide-grade geometry with zero hover rotation or motion", () => {
  const allEntries: [string, Glyph][] = [
    ...Object.entries(GLYPHS).map(([k, g]): [string, Glyph] => [`GLYPHS.${k}`, g]),
    ...Object.entries(DISPLAY_OVERRIDES).map(([k, g]): [string, Glyph] => [`DISPLAY_OVERRIDES.${k}`, g]),
  ];
  for (const [label, g] of allEntries) {
    assert.equal(g.m, undefined, `${label} must not declare hover motion`);
  }

  // Flagship Lucide silhouettes exist and render cleanly without data-m.
  const flagship: Icons.IconComponent[] = [
    Icons.Telescope,
    Icons.Image,
    Icons.ImagePlus,
    Icons.ImageOff,
    Icons.Sparkles,
    Icons.Video,
    Icons.Film,
    Icons.MessageSquarePlus,
    Icons.Search,
    Icons.Activity,
    Icons.JunoActivity,
    Icons.Folder,
    Icons.FolderOpen,
    Icons.JunoProjects,
    Icons.JunoLibrary,
    Icons.SlidersHorizontal,
    Icons.JunoOrbit,
    Icons.Users,
    Icons.JunoAgents,
    Icons.Code2,
    Icons.JunoCode,
    Icons.Plug,
    Icons.Plus,
    Icons.Settings,
    Icons.Bot,
    Icons.Mic,
    Icons.MicOff,
    Icons.Volume2,
    Icons.Send,
    Icons.ArrowUp,
    Icons.Eye,
    Icons.EyeOff,
    Icons.Trash2,
    Icons.Copy,
    Icons.Check,
    Icons.Bell,
  ];
  for (const Icon of flagship) {
    const html = renderToStaticMarkup(h(Icon, { className: "size-4" }));
    assert.doesNotMatch(html, /data-m=/, `${Icon.displayName} stays static with no data-m`);
  }

  // Verify signature.css §6 contains zero hover/focus transforms or data-m rules.
  const section6Stripped = SECTION_6.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(section6Stripped, /:hover|:focus-visible|\[data-m=/, "signature.css §6 has zero icon hover motion");
  assert.doesNotMatch(section6Stripped, /alv-(?:wiggle|swing|clapper|pop|blink|wave|beat|hop|dots|ripple)/);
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

  // BookmarkPlus.on paints the filled body before the background cutout plus strokes.
  const bookmarkOn = DISPLAY_OVERRIDES.BookmarkPlus.on ?? "";
  assert.ok(
    bookmarkOn.indexOf('class="gf"') < bookmarkOn.indexOf('stroke="hsl(var(--background'),
    "BookmarkPlus.on paints filled body beneath cutout plus strokes",
  );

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
