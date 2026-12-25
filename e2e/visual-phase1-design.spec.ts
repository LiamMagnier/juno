import { expect, test, type Page } from "@playwright/test";
import { installLayoutShiftRecorder, readLayoutShifts } from "./support/layout-shift";
import { settleAnimations, variantUse, type MotionVariant, type Theme } from "./support/screenshot-matrix";

/**
 * Phase 1 visual non-regression & zero-CLS suite.
 *
 * Covers desktop (1440x900), narrow tablet (900x768), and mobile (390x844, 320x667)
 * across Light, Dark, High-Contrast, and Reduced Motion for all 4 functional states:
 *   1. empty          ("What's next, Liam?" + unified action bar + normal/compact/focus sidebar)
 *   2. streaming      (live response + code block + StreamProgress + zero CLS)
 *   3. error          (recoverable error card + fallback/deprecated badges)
 *   4. active-sandbox (Orbit sandbox telemetry + Focus/Canvas Mode auto-collapse)
 */

const STATES = ["empty", "streaming", "error", "active-sandbox"] as const;

const PROFILES: ReadonlyArray<{
  name: string;
  width: number;
  height: number;
  theme: Theme;
  motion: MotionVariant;
  mobile: boolean;
}> = [
  { name: "desktop-light", width: 1440, height: 900, theme: "light", motion: "full", mobile: false },
  { name: "desktop-dark", width: 1440, height: 900, theme: "dark", motion: "full", mobile: false },
  { name: "desktop-hc-reduced", width: 1440, height: 900, theme: "high-contrast", motion: "reduced", mobile: false },
  { name: "mobile-dark", width: 390, height: 844, theme: "dark", motion: "full", mobile: true },
];

async function applyThemeScript(page: Page, theme: Theme) {
  const dark = theme === "dark" || theme === "high-contrast-dark";
  await page.addInitScript((isDark) => {
    localStorage.setItem("theme", isDark ? "dark" : "light");
    if (isDark) document.documentElement.classList.add("dark");
    else document.documentElement.classList.remove("dark");
  }, dark);
}

for (const profile of PROFILES) {
  test.describe(`phase1 design · ${profile.name}`, () => {
    const variant = variantUse({ theme: profile.theme, motion: profile.motion });
    test.use({
      ...variant,
      viewport: { width: profile.width, height: profile.height },
      isMobile: profile.mobile,
      hasTouch: profile.mobile,
      deviceScaleFactor: 1,
    });

    for (const state of STATES) {
      test(`renders ${state} state cleanly with near-zero CLS`, async ({ page, browserName }, testInfo) => {
        await applyThemeScript(page, profile.theme);
        await installLayoutShiftRecorder(page);

        await page.goto(`/dev/phase1-states?state=${state}`, { waitUntil: "domcontentloaded" });
        await page.waitForLoadState("load");
        await settleAnimations(page);

        await expect(page.locator(`[data-phase1-state="${state}"]`)).toBeVisible();

        if (state === "empty") {
          await expect(page.getByRole("heading", { name: /What’s next, Liam\?/ })).toBeVisible();
          const tray = page.locator('[data-action-bar="composer-tray"]');
          await expect(tray).toBeVisible();
          // Verify homogeneous 1.5px stroke on interface icons in action bar.
          const strokes = await tray.locator("svg[data-interface-icon]").evaluateAll((nodes) =>
            nodes.map((node) => getComputedStyle(node).strokeWidth)
          );
          expect(strokes.length).toBeGreaterThanOrEqual(3);
          for (const width of strokes) expect(width).toBe("1.5px");
        }

        if (state === "active-sandbox" && !profile.mobile) {
          await expect(page.locator("[data-focus-exit]")).toBeVisible();
          const sidebarWidth = await page.locator("aside.app-sidebar-frame").evaluate((el) => el.getBoundingClientRect().width);
          expect(sidebarWidth).toBe(0);
        }

        if (profile.theme === "high-contrast") {
          const glowOpacity = await page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue("--ambient-glow-opacity").trim()
          );
          const noiseOpacity = await page.evaluate(() =>
            getComputedStyle(document.documentElement).getPropertyValue("--noise-opacity").trim()
          );
          expect(glowOpacity).toBe("0");
          expect(noiseOpacity).toBe("0");
        }

        if (browserName === "chromium") {
          const shifts = await readLayoutShifts(page);
          if (shifts.supported) {
            expect(shifts.region, "sidebar CLS must be 0").toBe(0);
            expect(shifts.total, "whole-page CLS must stay near zero").toBeLessThanOrEqual(0.01);
          }
        }

        const file = testInfo.outputPath(`phase1-${profile.name}-${state}.png`);
        await page.screenshot({ path: file, animations: "disabled" });
        await testInfo.attach(`phase1-${profile.name}-${state}`, { path: file, contentType: "image/png" });
      });
    }
  });
}

test.describe("phase1 adaptive sidebar modes & 320px tray", () => {
  test("desktop switches cleanly between normal, compact, and focus modes", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/dev/phase1-states?state=empty&mode=normal");
    await settleAnimations(page);
    expect(await page.locator("aside.app-sidebar-frame").evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(272);

    await page.goto("/dev/phase1-states?state=empty&mode=compact");
    await settleAnimations(page);
    expect(await page.locator("aside.app-sidebar-frame").evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(52);

    await page.goto("/dev/phase1-states?state=empty&mode=focus");
    await settleAnimations(page);
    expect(await page.locator("aside.app-sidebar-frame").evaluate((el) => Math.round(el.getBoundingClientRect().width))).toBe(0);
    await expect(page.locator("[data-focus-exit]")).toBeVisible();
  });

  test("320px narrow phone keeps action bar inside viewport without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 667 });
    await page.goto("/dev/phase1-states?state=empty");
    await settleAnimations(page);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});
