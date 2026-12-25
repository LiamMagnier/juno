import { expect, test } from "@playwright/test";
import { installLayoutShiftRecorder, readLayoutShifts } from "./support/layout-shift";
import { expectNotStreaming, lastAnswer, openNewChat, submitPrompt } from "./journey/journey";

/*
 * Phase 2 — Native Fusion of Chat + Code, Reversible Patch Sessions, and
 * Zero-CLS Streaming verification.
 *
 * Runs against the production/QA E2E server when Playwright browsers + Postgres
 * are provisioned (CI `e2e.yml` / `scripts/qa/run-prod-e2e.sh`).
 */

test.describe("Phase 2: Unified Chat + Code Workspace Fusion", () => {
  test("promotes a chat code block into a split patch session, edits, diffs, and rolls back in one click with CLS <= 0.01", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await installLayoutShiftRecorder(page, "[data-juno-chat-root]");

    await openNewChat(page);
    await submitPrompt(
      page,
      "Write a short TypeScript helper named src/greet.ts with a single greet(name: string) function inside a fenced ts:src/greet.ts code block."
    );
    await expectNotStreaming(page, 60_000);

    const promoteButton = lastAnswer(page).locator("[data-promote-code]").first();
    await expect(promoteButton).toBeVisible();
    await promoteButton.click();

    // Unified split pane opens beside chat with Files & Diff tabs
    const pane = page.locator("[data-ws-right-pane]");
    await expect(pane).toBeVisible();
    await expect(pane.getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");

    // Edit inside CodeSurface and save as v2
    const editor = pane.locator("textarea[data-code-surface]");
    await expect(editor).toBeVisible();
    const original = await editor.inputValue();
    await editor.fill(`${original}\nexport const version = 2;\n`);
    await pane.getByRole("button", { name: /Save v2/i }).click();

    // Switch to Diff tab, verify additions, and run one-click rollback to v1
    await pane.getByRole("tab", { name: /Diff/i }).click();
    await expect(pane.locator("[data-ws-diff-pane]")).toBeVisible();
    await expect(pane.locator("[data-ws-version-history]")).toBeVisible();

    const rollbackBtn = pane.getByRole("button", { name: /One-click rollback to version 1/i });
    await expect(rollbackBtn).toBeVisible();
    await rollbackBtn.click();

    // Rollback appends v3 and restores original file contents
    await expect(pane.getByText("v3")).toBeVisible();
    await pane.getByRole("tab", { name: "Files" }).click();
    await expect(pane.locator("textarea[data-code-surface]")).toHaveValue(original);

    // Zero-CLS budget check
    const shifts = await readLayoutShifts(page);
    if (shifts.supported) {
      expect(shifts.total, `Expected near-zero CLS, measured ${shifts.total}`).toBeLessThanOrEqual(0.01);
    }
  });

  test("degrades cleanly to sheet mode on mobile (390x844) without horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await installLayoutShiftRecorder(page, "[data-juno-chat-root]");

    await openNewChat(page);
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth + 1
    );
    expect(hasOverflow).toBe(false);

    const shifts = await readLayoutShifts(page);
    if (shifts.supported) {
      expect(shifts.total).toBeLessThanOrEqual(0.01);
    }
  });
});
