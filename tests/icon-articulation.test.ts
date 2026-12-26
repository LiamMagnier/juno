import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/*
 * G46: icon hover articulation plays on destinations only.
 *
 * For a day every link, button, tab and menu row played its glyph's gesture,
 * so a pointer crossing a menu or a message's action row set glyphs moving
 * with no state change behind them. The gesture now answers only controls
 * marked `data-jicon-articulate` (or inside a `="within"` region).
 */

const root = process.cwd();
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, "");
const icons = strip(read("src/components/ui/juno-icons/icons.css"));

/** A selector list split at its top-level commas (not those inside `:is(…)`). */
function splitList(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < list.length; i += 1) {
    if (list[i] === "(") depth += 1;
    else if (list[i] === ")") depth -= 1;
    else if (list[i] === "," && depth === 0) {
      out.push(list.slice(start, i));
      start = i + 1;
    }
  }
  return [...out, list.slice(start)];
}

/** Every selector that contains `:hover` and styles a part of the glyph. */
function hoverSelectors(css: string): string[] {
  const out: string[] = [];
  for (const match of css.matchAll(/([^{}]+)\{/g)) {
    const prelude = match[1].trim();
    if (prelude.startsWith("@")) continue;
    for (const selector of splitList(prelude)) {
      if (selector.includes(":hover") && /\.ji\b/.test(selector)) out.push(selector.trim());
    }
  }
  return out;
}

test("juno-icons/icons.css has zero hover articulation or hover scale lift", () => {
  const selectors = hoverSelectors(icons);
  assert.deepEqual(selectors, [], `icons.css must keep icons calm and static on hover: ${selectors.join(", ")}`);
  assert.doesNotMatch(icons, /--ji-amp|scale:\s*1\.08/, "icons.css removes hover lift and articulation amp");
});

test("the icon motion runs on the product's duration and curve tokens", () => {
  for (const literal of ["120ms", "160ms", "220ms", "360ms", "70ms", "cubic-bezier("]) {
    assert.ok(!icons.includes(literal), `icons.css still hard-codes ${literal}`);
  }
  assert.match(icons, /--ji-soft: var\(--ease-out-soft\)/);
});

test("the dead svg.icon[data-motion] rules and the unused juno-glyphs renderer are gone", () => {
  assert.doesNotMatch(strip(read("src/app/globals.css")), /svg\.icon\[data-motion|\.juno-part/);
  assert.doesNotMatch(strip(read("src/components/design/host/editor.css")), /svg\.icon\[data-motion/);
  assert.equal(existsSync(path.join(root, "src/components/ui/juno-glyphs.tsx")), false);
});

test("destinations opt in: sidebar destination rows and empty-state actions", () => {
  const sidebar = read("src/components/app/app-sidebar.tsx");
  assert.match(sidebar, /const articulate = moves \? "" : undefined;/);
  assert.equal((sidebar.match(/data-jicon-articulate=\{articulate\}/g) ?? []).length, 2, "link and button forms of NavRow");
  assert.match(read("src/components/ui/empty-state.tsx"), /data-jicon-articulate="within"/);
  // The product switch is two labelled segments in the header (owner, 17 Nov
  // 2026), with no glyph to articulate: only its thumb moves.
  assert.doesNotMatch(read("src/components/app/product-switch.tsx"), /data-jicon-articulate/);
});

/*
 * The live family. Every product glyph is an Alevr Line drawing (`svg.ag`,
 * icons.tsx) whose gesture signature.css §6 plays, and that section once
 * matched `:is(button, a, label, summary, [role^="menuitem"], …):hover`, so a
 * pointer crossing any menu set its glyphs moving. The owner's motion pass
 * (18 Nov 2026) plays a gesture on hover or keyboard focus of the control
 * that owns the glyph; these hold it to never a menu row, option or tab.
 */
const signatureRaw = read("src/components/ui/signature.css");
const section6 = strip(signatureRaw.slice(signatureRaw.indexOf("/* ── 6."), signatureRaw.indexOf("/* ── 8.")));

test("the live family keeps icons calm and static with zero hover motion in signature.css §6", () => {
  const posed: string[] = [];
  for (const match of section6.matchAll(/([^{}]+)\{/g)) {
    const prelude = match[1].trim();
    if (prelude.startsWith("@")) continue;
    for (const selector of splitList(prelude)) {
      if (/:hover|:focus-visible|\[data-m=/.test(selector)) posed.push(selector.trim());
    }
  }
  assert.deepEqual(posed, [], `signature.css §6 must not animate icons on hover or focus: ${posed.join(", ")}`);
  assert.ok(section6.includes(".ag .gf"), "retains filled optical mark helper");
  assert.ok(section6.includes(".ag .gdraw"), "retains non-hover confirmation draw helper");
});

test("signature.css §6 uses duration tokens and only prefers-reduced-motion: no-preference media blocks", () => {
  assert.ok(section6.length > 200, "found §6");
  assert.doesNotMatch(section6, /\b\d+ms\b/, "a literal duration");
  assert.doesNotMatch(section6, /cubic-bezier\(/);
  for (const block of section6.matchAll(/@media ([^{]+)\{/g)) assert.match(block[1], /prefers-reduced-motion: no-preference/, block[1]);
});

test("menus, the composer and message actions never opt in", () => {
  for (const file of [
    "src/components/ui/menu-recipe.ts",
    "src/components/ui/dropdown-menu.tsx",
    "src/components/chat/message-item.tsx",
    "src/components/chat/composer.tsx",
  ]) {
    if (!existsSync(path.join(root, file))) continue;
    assert.doesNotMatch(read(file), /data-jicon-articulate|jicon-hover/, file);
  }
});
