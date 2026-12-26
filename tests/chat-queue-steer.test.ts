import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  MAX_STEER_NOTES_PER_TURN,
  MAX_STEER_TEXT_CHARS,
  enqueueMidTurnSteer,
  formatMidTurnSteerPrompt,
  hasActiveTurnSteer,
  registerActiveTurnSteer,
  resetMidTurnSteerForTests,
} from "@/lib/chat/mid-turn-steer";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ComposerQueueTray, type QueuedFollowUp } from "@/components/chat/composer-queue-tray";

(globalThis as { React?: typeof React }).React = React;

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8");
const h = React.createElement;

test("mid-turn steer registers, accepts FIFO notes, drains, and unregisters cleanly", () => {
  resetMidTurnSteerForTests();
  const channel = registerActiveTurnSteer("conv-1", "user-1", "run-1");

  assert.equal(hasActiveTurnSteer("conv-1", "user-1"), true);
  assert.equal(hasActiveTurnSteer("conv-1", "user-2"), false);
  assert.equal(channel.peekSteerCount(), 0);

  const first = enqueueMidTurnSteer({ conversationId: "conv-1", userId: "user-1", text: "  Use TypeScript  " });
  const second = enqueueMidTurnSteer({ conversationId: "conv-1", userId: "user-1", text: "Keep it concise" });
  assert.deepEqual(first, { accepted: true, queuedCount: 1 });
  assert.deepEqual(second, { accepted: true, queuedCount: 2 });
  assert.equal(channel.peekSteerCount(), 2);

  const drained = channel.drainSteerMessages();
  assert.equal(drained.length, 2);
  assert.equal(drained[0]?.text, "Use TypeScript");
  assert.equal(drained[1]?.text, "Keep it concise");
  assert.equal(channel.peekSteerCount(), 0);
  assert.deepEqual(channel.drainSteerMessages(), []);

  const prompt = formatMidTurnSteerPrompt(drained);
  assert.match(prompt, /Live follow-up from the user while you are working/);
  assert.ok(prompt.includes("Use TypeScript"));
  assert.ok(prompt.includes("Keep it concise"));

  channel.unregister();
  assert.equal(hasActiveTurnSteer("conv-1", "user-1"), false);
  assert.deepEqual(
    enqueueMidTurnSteer({ conversationId: "conv-1", userId: "user-1", text: "Late note" }),
    { accepted: false, reason: "no_active_turn" },
  );
});

test("mid-turn steer enforces ownership, empty rejection, per-turn cap, char cap, and runId isolation", () => {
  resetMidTurnSteerForTests();
  const run1 = registerActiveTurnSteer("conv-2", "owner-1", "run-a");

  assert.deepEqual(
    enqueueMidTurnSteer({ conversationId: "conv-2", userId: "owner-1", text: "   \n  " }),
    { accepted: false, reason: "empty" },
  );
  assert.deepEqual(
    enqueueMidTurnSteer({ conversationId: "conv-2", userId: "other-user", text: "Sneaky" }),
    { accepted: false, reason: "unauthorized" },
  );

  // Oversized text is truncated cleanly to MAX_STEER_TEXT_CHARS
  const huge = "x".repeat(MAX_STEER_TEXT_CHARS + 500);
  const res = enqueueMidTurnSteer({ conversationId: "conv-2", userId: "owner-1", text: huge });
  assert.equal(res.accepted, true);
  const [hugeNote] = run1.drainSteerMessages();
  assert.equal(hugeNote?.text.length, MAX_STEER_TEXT_CHARS);

  // Remaining slots up to MAX_STEER_NOTES_PER_TURN are accepted, then rejected
  for (let i = 1; i < MAX_STEER_NOTES_PER_TURN; i += 1) {
    assert.equal(
      enqueueMidTurnSteer({ conversationId: "conv-2", userId: "owner-1", text: `note-${i}` }).accepted,
      true,
    );
  }
  const overflow = enqueueMidTurnSteer({ conversationId: "conv-2", userId: "owner-1", text: "too-many" });
  assert.equal(overflow.accepted, false);
  assert.equal(overflow.reason, "queue_full");

  // Newer run replaces older run; stale unregister must not clear newer run
  const run2 = registerActiveTurnSteer("conv-2", "owner-1", "run-b");
  run1.unregister();
  assert.equal(hasActiveTurnSteer("conv-2", "owner-1"), true);
  assert.equal(
    enqueueMidTurnSteer({ conversationId: "conv-2", userId: "owner-1", text: "For run 2" }).accepted,
    true,
  );
  assert.equal(run1.drainSteerMessages().length, 0);
  assert.equal(run2.drainSteerMessages().length, 1);

  run2.unregister();
  assert.equal(hasActiveTurnSteer("conv-2", "owner-1"), false);
});

test("ComposerQueueTray renders nothing when empty (0px CLS) and renders calm Steer/Edit/Remove actions when populated", () => {
  const emptyHtml = renderToStaticMarkup(
    h(
      TooltipProvider,
      null,
      h(ComposerQueueTray, {
        queuedMessages: [],
        isBusy: true,
        canSteerLive: true,
        onSteer: () => {},
        onEdit: () => {},
        onRemove: () => {},
      }),
    ),
  );
  assert.equal(emptyHtml, "");

  const items: QueuedFollowUp[] = [
    {
      id: "q-1",
      text: "Also include unit tests for edge cases",
      attachments: [],
      createdAt: Date.now(),
    },
    {
      id: "q-2",
      text: "Summarize the diff at the end",
      attachments: [],
      createdAt: Date.now() + 1,
    },
  ];
  const html = renderToStaticMarkup(
    h(
      TooltipProvider,
      null,
      h(ComposerQueueTray, {
        queuedMessages: items,
        isBusy: true,
        canSteerLive: true,
        onSteer: () => {},
        onEdit: () => {},
        onRemove: () => {},
      }),
    ),
  );
  assert.match(html, /data-composer-queue-tray/);
  assert.ok(html.includes("Queued · 2"));
  assert.ok(html.includes("Also include unit tests for edge cases"));
  assert.ok(html.includes("Summarize the diff at the end"));
  assert.match(html, /data-queue-action="steer"/);
  assert.match(html, /data-queue-action="edit"/);
  assert.match(html, /data-queue-action="remove"/);
  // Zero backdrop-filter or gradient slop
  assert.doesNotMatch(html, /backdrop-blur|bg-gradient/);
  assert.doesNotMatch(html, /data-jicon-articulate|jicon-hover/);
});

test("POST /api/chat/steer route validates auth, Zod schema, ownership, rate limit, and graceful client_queue fallback", () => {
  const route = read("src/app/api/chat/steer/route.ts");
  assert.match(route, /getCurrentUser\(\)/);
  assert.match(route, /prisma\.conversation\.findFirst\(/);
  assert.match(route, /rateLimit\(/);
  assert.match(route, /enqueueMidTurnSteer\(/);
  assert.match(route, /mode:\s*"injected"/);
  assert.match(route, /mode:\s*"client_queue"/);
});

test("run-turn.ts wires active turn steer registration, draining, activity event, and unregister cleanup", () => {
  const runTurn = read("src/lib/chat/turn/run-turn.ts");
  assert.match(runTurn, /registerActiveTurnSteer\(conversationId, user\.id, generationId\)/);
  assert.match(runTurn, /steerChannel\.drainSteerMessages\(\)/);
  assert.match(runTurn, /title:\s*"Incorporated follow-up"/);
  assert.match(runTurn, /formatMidTurnSteerPrompt\(/);
  assert.match(runTurn, /steerChannel\.unregister\(\)/);
  assert.match(runTurn, /stallIdleMs\?:\s*number/);
  assert.match(runTurn, /turn\.stallIdleMs/);
});

test("Composer and ChatView keep textarea enabled while busy, show Queue beside Stop, and auto-drain cleanly on turn completion", () => {
  const composer = read("src/components/chat/composer.tsx");
  const chatView = read("src/components/chat/chat-view.tsx");

  // Textarea stays enabled while streaming (only draftLocked freezes it)
  assert.match(composer, /disabled=\{draftLocked\}/);
  // Queue button appears beside Stop (never replacing Stop)
  assert.match(composer, /data-composer-queue-action=""/);
  assert.match(composer, /if \(canMidTurnQueue\)/);
  assert.match(composer, /e\.metaKey \|\| e\.ctrlKey \? "steer" : "queue"/);
  // Never adds hover articulation to composer
  assert.doesNotMatch(composer, /data-jicon-articulate|jicon-hover/);

  // ChatView calls /api/chat/steer, isolates queue per conversation, and guards auto-drain against manual stop
  assert.match(chatView, /fetch\("\/api\/chat\/steer"/);
  assert.match(chatView, /manualStopRef\.current = true/);
  assert.match(chatView, /lastFinishReasonRef\.current === "user_stopped"/);
  assert.match(chatView, /queuedMessages=\{queuedFollowUps\}/);
  assert.match(chatView, /onQueueMessage=\{onComposerQueue\}/);
  assert.match(chatView, /onSteerLive=\{onComposerSteerLive\}/);
});
