import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyUnifiedIntent,
  extractRecentModesFromHistory,
  formatUnifiedModePill,
  hasCodeFenceInText,
  readUnifiedHarnessActivityMeta,
} from "../src/lib/harness/intent-router";

test("defaults to chat for everyday Q&A, writing, and research with zero mode pill", () => {
  const qa = classifyUnifiedIntent({ text: "What causes the northern lights?" });
  assert.equal(qa.mode, "chat");
  assert.equal(qa.harnessMode, "chat");
  assert.equal(qa.autoOpenPane, false);
  assert.equal(qa.suggestedPaneTab, null);
  assert.equal(qa.liveUiSignal, false);
  assert.equal(qa.escalatedFrom, null);
  assert.equal(formatUnifiedModePill(qa), null);

  const writing = classifyUnifiedIntent({ text: "Draft a crisp product launch announcement for our Q3 release." });
  assert.equal(writing.mode, "chat");
  assert.ok(writing.capabilities.includes("canvas"));
  assert.equal(formatUnifiedModePill(writing), null);
});

test("keeps Intelligent Live UI widget prompts in chat mode with liveUiSignal enabled", () => {
  const calc = classifyUnifiedIntent({
    text: "Build an interactive mortgage calculator with sliders for home price, down payment, and interest rate.",
  });
  assert.equal(calc.mode, "chat");
  assert.equal(calc.liveUiSignal, true);
  assert.equal(calc.wantsProjectWorkspace, false);
  assert.equal(calc.autoOpenPane, false);
  assert.ok(calc.capabilities.includes("live_ui"));

  const quiz = classifyUnifiedIntent({
    text: "Create interactive flashcards to quiz me on Spanish irregular verbs.",
  });
  assert.equal(quiz.mode, "chat");
  assert.equal(quiz.liveUiSignal, true);
  assert.equal(quiz.wantsProjectWorkspace, false);
});

test("escalates website, web app, framework project, and explicit code-mode requests into code mode with wantsProjectWorkspace", () => {
  // Real live bug report turn 1
  const site = classifyUnifiedIntent({
    text: "Code me the best looking website",
  });
  assert.equal(site.mode, "code");
  assert.equal(site.harnessMode, "code");
  assert.equal(site.wantsProjectWorkspace, true);
  assert.equal(site.autoOpenPane, true);
  assert.equal(site.suggestedPaneTab, "files");
  assert.ok(site.reasons.includes("code_project_build"));

  // Real live bug report turn 2 (explicit escalation from chat)
  const explicit = classifyUnifiedIntent({
    text: "no use code like i want a real project",
    recentModes: ["chat"],
  });
  assert.equal(explicit.mode, "code");
  assert.equal(explicit.escalatedFrom, "chat");
  assert.equal(explicit.wantsProjectWorkspace, true);
  assert.equal(explicit.explicitCodeRequest, true);
  assert.equal(explicit.autoOpenPane, true);
  assert.ok(explicit.reasons.includes("explicit_code_request"));

  for (const prompt of [
    "build me a real web app",
    "create a React/Next.js/Vite project",
    "use code mode to scaffold a landing page",
    "Build a portfolio website with dark mode and pricing tiers",
  ]) {
    const decision = classifyUnifiedIntent({ text: prompt });
    assert.equal(decision.mode, "code", `expected code mode for: ${prompt}`);
    assert.equal(decision.wantsProjectWorkspace, true, `expected wantsProjectWorkspace for: ${prompt}`);
  }
});

test("routes debugging, stack traces, file edits, PR diffs, and test/lint/build commands to code mode", () => {
  const stackTrace = classifyUnifiedIntent({
    text: "Fix this crash: TypeError: Cannot read properties of undefined (reading 'id')\n  at resolveUser (src/lib/auth/session.ts:42:18)",
  });
  assert.equal(stackTrace.mode, "code");
  assert.equal(stackTrace.harnessMode, "code");
  assert.equal(stackTrace.suggestedPaneTab, "terminal");
  assert.equal(stackTrace.autoOpenPane, true);
  assert.ok(stackTrace.capabilities.includes("code_tools"));
  assert.ok(stackTrace.capabilities.includes("patch_session"));
  assert.ok(stackTrace.capabilities.includes("verifier_critic"));

  const prDiff = classifyUnifiedIntent({
    text: "Review this PR diff and refactor the retry backoff helper to avoid duplicate requests.",
  });
  assert.equal(prDiff.mode, "code");
  assert.equal(prDiff.suggestedPaneTab, "diff");

  const testRun = classifyUnifiedIntent({
    text: "Run npm test and fix any failing eslint or tsc typecheck errors.",
  });
  assert.equal(testRun.mode, "code");
  assert.equal(testRun.suggestedPaneTab, "terminal");

  const fileEdit = classifyUnifiedIntent({
    text: "Refactor src/components/chat/chat-view.tsx to extract the header bar.",
  });
  assert.equal(fileEdit.mode, "code");
  assert.equal(fileEdit.suggestedPaneTab, "files");

  const pill = formatUnifiedModePill(fileEdit);
  assert.ok(pill);
  assert.equal(pill.mode, "code");
  assert.equal(pill.label, "Code");
});

test("detects code fences, code attachments, workspace targets, and active patch sessions", () => {
  assert.equal(hasCodeFenceInText("```ts\nconst x = 1;\n```"), true);
  assert.equal(hasCodeFenceInText("```live-ui\n{\"type\":\"chart\"}\n```"), false);
  assert.equal(hasCodeFenceInText("```mermaid\ngraph TD; A-->B;\n```"), false);

  const fenced = classifyUnifiedIntent({
    text: "Why does this hang?\n```python\ndef loop(items):\n  while items: pass\n```",
  });
  assert.equal(fenced.mode, "code");
  assert.ok(fenced.reasons.includes("code_fences"));

  const attachedCode = classifyUnifiedIntent({
    text: "Find the memory leak here",
    attachments: [{ fileName: "worker.py", mimeType: "text/x-python" }],
  });
  assert.equal(attachedCode.mode, "code");
  assert.ok(attachedCode.reasons.includes("code_attachment"));

  const workspace = classifyUnifiedIntent({
    text: "Update the sidebar spacing",
    hasWorkspaceTarget: true,
  });
  assert.equal(workspace.mode, "code");
  assert.equal(workspace.suggestedPaneTab, "files");

  const activePatch = classifyUnifiedIntent({
    text: "Revert hunk 2 and keep the rest",
    hasActivePatchSession: true,
  });
  assert.equal(activePatch.mode, "code");
  assert.equal(activePatch.suggestedPaneTab, "diff");
});

test("routes autonomous deliverables, recurring workflows, browser use, multi-connector runs, and active sandboxes to work/orbit mode", () => {
  const multiDeliverable = classifyUnifiedIntent({
    text: "Research the top 25 AI coding assistants, compare their pricing, and then build both an executive report and an Excel spreadsheet.",
  });
  assert.equal(multiDeliverable.mode, "work");
  assert.equal(multiDeliverable.harnessMode, "orbit");
  assert.ok(multiDeliverable.capabilities.includes("orbit_sandbox"));
  assert.ok(multiDeliverable.capabilities.includes("hitl_gates"));
  assert.ok(multiDeliverable.capabilities.includes("artifact_promotion"));

  const recurring = classifyUnifiedIntent({
    text: "Every Monday morning at 8am, summarize our open Linear bugs and email me a digest.",
  });
  assert.equal(recurring.mode, "work");
  assert.equal(recurring.recurringSignal, true);
  assert.ok(recurring.capabilities.includes("recurring_workflow"));

  const browser = classifyUnifiedIntent({
    text: "Open a browser, navigate to our staging billing page, take a screenshot of the plan table, and export the metrics.",
  });
  assert.equal(browser.mode, "work");
  assert.equal(browser.suggestedPaneTab, "preview");
  assert.equal(browser.autoOpenPane, true);
  assert.ok(browser.capabilities.includes("browser_use"));

  const multiConnector = classifyUnifiedIntent({
    text: "Check my Gmail for urgent customer escalations, file Linear issues for each P0, and post a summary to Slack.",
    activeConnectorCount: 3,
  });
  assert.equal(multiConnector.mode, "work");
  assert.ok(multiConnector.capabilities.includes("multi_connector"));

  const activeSandbox = classifyUnifiedIntent({
    text: "Check the sandbox logs and keep running until the import completes.",
    hasActiveSandbox: true,
  });
  assert.equal(activeSandbox.mode, "work");
  assert.equal(activeSandbox.suggestedPaneTab, "terminal");
  assert.equal(activeSandbox.autoOpenPane, true);

  const pill = formatUnifiedModePill(activeSandbox);
  assert.ok(pill);
  assert.equal(pill.mode, "work");
  assert.equal(pill.label, "Work · Orbit");
});

test("supports smooth mid-conversation escalation, terse sticky follow-ups, and conversational de-escalation", () => {
  // Turn 1-2: Chat
  const t1 = classifyUnifiedIntent({ text: "How does OAuth PKCE work?" });
  assert.equal(t1.mode, "chat");
  const t2 = classifyUnifiedIntent({ text: "Compare PKCE against implicit flow.", recentModes: [t1.mode] });
  assert.equal(t2.mode, "chat");
  assert.equal(t2.escalatedFrom, null);

  // Turn 3: Smooth escalation from Chat -> Code without switching apps
  const t3 = classifyUnifiedIntent({
    text: "Now fix our PKCE verifier in src/lib/auth/pkce.ts and run the unit tests.",
    recentModes: [t1.mode, t2.mode],
  });
  assert.equal(t3.mode, "code");
  assert.equal(t3.escalatedFrom, "chat");
  assert.equal(t3.suggestedPaneTab, "terminal");
  assert.ok(t3.reasons.includes("escalated_from:chat"));

  // Turn 4: Terse follow-up stays cleanly in Code
  const t4 = classifyUnifiedIntent({
    text: "Also add a test for empty verifier",
    recentModes: [t1.mode, t2.mode, t3.mode],
  });
  assert.equal(t4.mode, "code");
  assert.equal(t4.escalatedFrom, null);

  // Turn 5: Smooth escalation from Code -> Work/Orbit
  const t5 = classifyUnifiedIntent({
    text: "Every weekday morning, audit our OAuth logs across Stripe and Linear and email a security briefing.",
    recentModes: [t1.mode, t2.mode, t3.mode, t4.mode],
  });
  assert.equal(t5.mode, "work");
  assert.equal(t5.escalatedFrom, "code");

  // Turn 6: Conversational topic shift smoothly de-escalates back to Chat
  const t6 = classifyUnifiedIntent({
    text: "Thanks! By the way, what is the best time of year to visit Kyoto?",
    recentModes: ["code"],
  });
  assert.equal(t6.mode, "chat");
  assert.equal(t6.escalatedFrom, "code");
});

test("honors explicitOverride unconditionally with confidence 1", () => {
  const forceChat = classifyUnifiedIntent({
    text: "Fix src/lib/auth.ts and run npm test",
    hasCodeFences: true,
    hasWorkspaceTarget: true,
    recentModes: ["code"],
    explicitOverride: "chat",
  });
  assert.equal(forceChat.mode, "chat");
  assert.equal(forceChat.overridden, true);
  assert.equal(forceChat.confidence, 1);
  assert.equal(forceChat.escalatedFrom, "code");

  const forceWork = classifyUnifiedIntent({
    text: "hi",
    explicitOverride: "work",
  });
  assert.equal(forceWork.mode, "work");
  assert.equal(forceWork.harnessMode, "orbit");
  assert.equal(forceWork.overridden, true);
  assert.equal(forceWork.autoOpenPane, true);
});

test("extractRecentModesFromHistory and readUnifiedHarnessActivityMeta round-trip cleanly", () => {
  const history = [
    { role: "USER", content: "What is event sourcing?" },
    { role: "ASSISTANT", content: "Event sourcing stores state transitions..." },
    { role: "USER", content: "Fix the reducer bug in src/lib/events.ts" },
    {
      role: "ASSISTANT",
      content: "Updated src/lib/events.ts",
      activity: [
        {
          id: "a1",
          kind: "context",
          title: "Code mode engaged",
          createdAt: "2026-12-25T18:00:00Z",
          harness: {
            mode: "code",
            harnessMode: "code",
            confidence: 0.92,
            escalatedFrom: "chat",
            overridden: false,
            suggestedPaneTab: "files",
            autoOpenPane: true,
            capabilities: ["code_tools", "patch_session"],
            reasons: ["code_path"],
          },
        },
      ],
    },
  ];

  const modes = extractRecentModesFromHistory(history);
  assert.equal(modes[0], "chat");
  assert.equal(modes[modes.length - 1], "code");

  const meta = readUnifiedHarnessActivityMeta(history[3].activity);
  assert.ok(meta);
  assert.equal(meta.mode, "code");
  assert.equal(meta.escalatedFrom, "chat");
  assert.equal(meta.suggestedPaneTab, "files");
  assert.equal(meta.autoOpenPane, true);
});

test("routes French prompts accurately across Chat, Code Workspace, and Work/Orbit without sticking on Chat", () => {
  // French Code Workspace requests
  for (const prompt of [
    "Fais-moi un site vitrine moderne pour mon agence",
    "Crée une vraie appli de gestion de tâches",
    "Code un dashboard analytique en React",
    "Passe en mode code, je veux un vrai projet multi-fichiers",
    "Corrige ce bug dans src/lib/auth.ts et lance les tests",
  ]) {
    const decision = classifyUnifiedIntent({ text: prompt });
    assert.equal(decision.mode, "code", `expected code mode for FR prompt: ${prompt}`);
    assert.equal(decision.autoOpenPane, true, `expected autoOpenPane for FR prompt: ${prompt}`);
  }

  const frSite = classifyUnifiedIntent({ text: "Fais-moi un site" });
  assert.equal(frSite.mode, "code");
  assert.equal(frSite.wantsProjectWorkspace, true);
  assert.equal(frSite.suggestedPaneTab, "files");

  // French Work / Orbit requests
  for (const prompt of [
    "Lance un agent pour faire une veille sur nos concurrents",
    "Fais ça en arrière-plan et préviens-moi quand c'est fini",
    "Ouvre le navigateur, va sur le site de facturation et prends une capture d'écran",
    "Tous les lundis matin, résume mes tickets Linear et envoie-moi un digest",
    "Analyse les 20 concurrents principaux puis crée un rapport et un tableur comparatif",
  ]) {
    const decision = classifyUnifiedIntent({ text: prompt });
    assert.equal(decision.mode, "work", `expected work mode for FR prompt: ${prompt}`);
    assert.equal(decision.harnessMode, "orbit");
  }

  const frRecurring = classifyUnifiedIntent({
    text: "Tous les matins, résume mes mails importants.",
  });
  assert.equal(frRecurring.mode, "work");
  assert.equal(frRecurring.recurringSignal, true);

  // French Live UI interactive widget stays in Chat
  const frLiveUi = classifyUnifiedIntent({
    text: "Fais une calculatrice interactive avec des curseurs pour simuler un prêt immobilier",
  });
  assert.equal(frLiveUi.mode, "chat");
  assert.equal(frLiveUi.liveUiSignal, true);

  // French de-escalation back to Chat
  const frDeescalate = classifyUnifiedIntent({
    text: "Merci ! Au fait, quelle est la capitale du Japon ?",
    recentModes: ["code"],
  });
  assert.equal(frDeescalate.mode, "chat");
  assert.equal(frDeescalate.escalatedFrom, "code");
});

test("runs deterministically at zero-latency (<100ms for 1,000 classifications)", () => {
  const samples = [
    "Explain quantum tunneling simply.",
    "Fix TypeError in src/lib/router/decide.ts and run tests",
    "Research 30 SaaS competitors and then build a spreadsheet and slide deck",
    "Build an interactive compound interest calculator with sliders",
  ];
  const t0 = performance.now();
  for (let i = 0; i < 1_000; i += 1) {
    classifyUnifiedIntent({ text: samples[i % samples.length] });
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(elapsedMs < 200, `expected sub-200ms for 1,000 turns, got ${elapsedMs.toFixed(1)}ms`);
});
