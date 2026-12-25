import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { Badge, CAPABILITY_BADGE_VARIANT, badgeVariants } from "@/components/ui/badge";
import { AgentStatusBadge, type OrbitSandboxStatus } from "@/components/ui/agent-status-badge";

(globalThis as { React?: typeof React }).React = React;

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const h = React.createElement;

test("Phase 1 token schema defines 5-rung surface scale, hairline borders, micro-noise, ambient glow, and shared workspace/Orbit classes", () => {
  const globals = read("src/app/globals.css");
  const tailwind = read("tailwind.config.ts");

  for (const token of [
    "--surface-0",
    "--surface-1",
    "--surface-2",
    "--surface-3",
    "--surface-4",
    "--border-hairline",
    "--border-subtle",
    "--border-strong",
    "--border-sheen",
    "--elev-1",
    "--elev-2",
    "--elev-3",
    "--noise-opacity",
    "--surface-noise-image",
    "--ambient-glow-color",
    "--ambient-glow-opacity",
    "--ambient-glow-active-opacity",
  ]) {
    assert.ok(globals.includes(token), `globals.css defines ${token}`);
  }

  for (const cls of [
    ".surface-textured",
    ".canvas-ambient-glow",
    ".workspace-pane",
    ".workspace-pane-header",
    ".workspace-code-surface",
    ".sandbox-telemetry-pill",
    ".focus-mode-reveal",
  ]) {
    assert.ok(globals.includes(cls), `globals.css defines ${cls}`);
  }

  // Zero backdrop-filter in product chrome (wave2/no-backdrop-filter)
  assert.doesNotMatch(globals, /\.surface-textured[\s\S]*?backdrop-filter:/);
  assert.doesNotMatch(globals, /\.canvas-ambient-glow[\s\S]*?backdrop-filter:/);

  // Tailwind exposes surface 0-4, hairline/subtle/strong, and elev-1..3
  assert.match(tailwind, /surface:\s*\{[\s\S]*?0:\s*"hsl\(var\(--surface-0\)/);
  assert.match(tailwind, /"elev-1":\s*"var\(--elev-1\)"/);
  assert.match(tailwind, /"elev-2":\s*"var\(--elev-2\)"/);
  assert.match(tailwind, /"elev-3":\s*"var\(--elev-3\)"/);
});

test("signature.css removes legacy warm-palette literals and off-ladder durations", () => {
  const sig = read("src/components/ui/signature.css").replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(sig, /hsl\(30 8% 14%/, "no warm-palette light literal left in signature.css");
  assert.doesNotMatch(sig, /hsl\(40 10% 96%/, "no warm-palette dark literal left in signature.css");
  assert.doesNotMatch(sig, /\b(?:200|240|260|400)ms\b/, "no off-ladder durations left in signature.css");
  assert.doesNotMatch(sig, /\b(?:1\.4|0\.7)s\b/, "no off-ladder loop literals left in signature.css");
});

test("composer action bar unifies contour weight, icon stroke homogeneity, focus, and disabled states", () => {
  const sig = read("src/components/ui/signature.css");
  const tray = read("src/components/chat/composer-tray.tsx");
  const loading = read("src/app/(app)/chat/loading.tsx");

  const dockBlock = sig.slice(sig.indexOf(".composer-tray.composer-tray--dock"));
  // Consistent 1px subtle contour and elevation tokens
  assert.match(dockBlock, /border:\s*1px solid hsl\(var\(--border-subtle\)\)/);
  assert.match(dockBlock, /background-color:\s*hsl\(var\(--surface-3\)\)/);
  assert.match(dockBlock, /background-color:\s*hsl\(var\(--surface-2\)\)/);
  assert.match(dockBlock, /box-shadow:\s*var\(--elev-1\)/);
  // No 15px/12px override fighting icons.tsx optical stroke calculation
  assert.doesNotMatch(dockBlock, /width:\s*15px;/);
  assert.doesNotMatch(dockBlock, /width:\s*12px;/);
  // Explicit disabled & unclipped focus ring states
  assert.match(dockBlock, /\.composer-tray\.composer-tray--dock\[data-disabled\]/);
  assert.match(dockBlock, /outline-offset:\s*2px;/);

  // Disabled state propagated to tray and Mac app link
  assert.match(tray, /data-action-bar="composer-tray"/);
  assert.match(tray, /aria-disabled=\{disabled \|\| undefined\}/);

  // Skeleton matches live --dock geometry (0px CLS)
  assert.match(loading, /className="composer-tray composer-tray--dock"/);
  assert.match(loading, /h-\[34px\]/);
});

test("Badge exposes WCAG semantic capability variants on the 12px label rung for models-lead", () => {
  for (const variant of ["capability", "reasoning", "fresh", "deprecated", "fallback"] as const) {
    const cls = badgeVariants({ variant });
    assert.match(cls, /\btext-label\b/, `${variant} uses 12px text-label rung`);
    assert.doesNotMatch(cls, /\btext-caption\b|\btext-micro\b/);
    const html = renderToStaticMarkup(h(Badge, { variant }, variant));
    assert.ok(html.includes(variant));
  }
  assert.equal(CAPABILITY_BADGE_VARIANT.vision, "capability");
  assert.equal(CAPABILITY_BADGE_VARIANT.reasoning, "reasoning");
  assert.equal(CAPABILITY_BADGE_VARIANT.newly_synced, "fresh");
  assert.equal(CAPABILITY_BADGE_VARIANT.deprecated, "deprecated");
  assert.equal(CAPABILITY_BADGE_VARIANT.fallback, "fallback");
});

test("AgentStatusBadge supports all Orbit sandbox statuses on >=12px text-label rung", () => {
  const sandboxStates: OrbitSandboxStatus[] = [
    "isolated_awake",
    "resting",
    "paused",
    "starting",
    "egress_locked",
    "quota_warning",
    "killed",
    "offline",
  ];
  for (const status of sandboxStates) {
    const html = renderToStaticMarkup(h(AgentStatusBadge, { status, subtext: "2 vCPU · 1.2 GB" }));
    assert.match(html, /role="status"/);
    assert.match(html, new RegExp(`data-status="${status}"`));
    assert.match(html, /\btext-label\b/);
    assert.doesNotMatch(html, /\btext-micro\b|\btext-caption\b/);
  }
});
