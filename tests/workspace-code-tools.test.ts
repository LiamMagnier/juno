import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { portableSchemaProblem } from "../src/lib/tools/types";
import {
  WORKSPACE_CODE_TOOL_IDS,
  WORKSPACE_CODE_TOOL_SCHEMAS,
  createMemoryWorkspaceCodeStore,
  createWorkspaceCodeTools,
} from "../src/lib/tools/workspace-code-tools";
import { toAdditiveActivityEvent, type UnifiedAdditiveActivityEvent } from "../src/lib/harness/unified-runtime";
import { foldActivityStreamEvents } from "../src/lib/workspace/stream-events";
import {
  applyStreamedPatchToSession,
  rollbackPatchSession,
  type PatchSession,
} from "../src/lib/workspace/patch-session";
import {
  assembleWorkspacePreviewDocument,
  canPreviewPatchSession,
} from "../src/lib/workspace/project-preview";
import { WorkspaceProjectPreview } from "../src/components/workspace/workspace-project-preview";
import type { ClientActivityEvent } from "../src/types/chat";

const scope = globalThis as { React?: typeof React };
scope.React ??= React;

const ROOT = process.cwd();
const readSource = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

test("every workspace code tool schema strictly adheres to the portable JSON-schema subset", () => {
  for (const id of WORKSPACE_CODE_TOOL_IDS) {
    const schema = WORKSPACE_CODE_TOOL_SCHEMAS[id];
    assert.equal(portableSchemaProblem(schema), null, `${id} schema must be portable`);
  }
});

test("workspace code tools create, list, read, edit, delete, stream patches, and support 1-click rollback", async () => {
  const store = createMemoryWorkspaceCodeStore();
  const streamedEvents: ClientActivityEvent[] = [];
  const enteredEvents: Array<{ title: string; stack: string | null; fileCount: number }> = [];
  let seq = 0;

  const tools = createWorkspaceCodeTools({
    conversationId: "conv_ws_1",
    title: "Atelier Kōji",
    store,
    onWorkspaceEntered: (info) => enteredEvents.push({ title: info.title, stack: info.stack, fileCount: info.fileCount }),
    onPatchActivity: (ev: UnifiedAdditiveActivityEvent) => {
      seq += 1;
      streamedEvents.push({
        ...toAdditiveActivityEvent(ev),
        id: `evt_${seq}`,
        createdAt: `2026-12-25T12:00:0${seq}.000Z`,
      });
    },
  });

  const byName = new Map(tools.map((t) => [t.tool.function.name, t]));
  assert.deepEqual([...byName.keys()], [...WORKSPACE_CODE_TOOL_IDS]);

  // 0. enter_code_workspace validates title & notifies runtime
  const badEnter = await byName.get("enter_code_workspace")!.execute({});
  assert.equal(badEnter.ok, false);
  assert.equal(badEnter.error?.code, "invalid_args");

  const entered = await byName.get("enter_code_workspace")!.execute({
    title: "Atelier Kōji",
    stack: "HTML/CSS/JS",
  });
  assert.equal(entered.ok, true);
  assert.match(entered.text, /Code Workspace "Atelier Kōji" is ready/);
  assert.equal(enteredEvents.length, 1);
  assert.equal(enteredEvents[0].title, "Atelier Kōji");
  assert.equal(enteredEvents[0].stack, "HTML/CSS/JS");

  // 1. Empty workspace list
  const emptyList = await byName.get("workspace_list_files")!.execute({});
  assert.equal(emptyList.ok, true);
  assert.match(emptyList.text, /empty \(0 files\)/);

  // 2. Reject path traversal & absolute paths
  for (const badPath of ["../secret.env", "/etc/passwd", "C:\\Windows\\win.ini", "src/../../x.ts", "bad\0.js"]) {
    const res = await byName.get("workspace_write_file")!.execute({ path: badPath, content: "x" });
    assert.equal(res.ok, false, `expected path rejection for ${badPath}`);
    assert.equal(res.error?.code, "invalid_args");
  }

  // 3. Write real multi-file web project (index.html + styles/main.css + src/app.js)
  const w1 = await byName.get("workspace_write_file")!.execute({
    path: "index.html",
    content: [
      "<!doctype html>",
      "<html>",
      "<head>",
      '  <meta charset="utf-8">',
      "  <title>Atelier Kōji</title>",
      '  <link rel="stylesheet" href="./styles/main.css">',
      "</head>",
      "<body>",
      '  <h1 id="title">Atelier Kōji</h1>',
      '  <script src="./src/app.js"></script>',
      "</body>",
      "</html>",
    ].join("\n"),
  });
  assert.equal(w1.ok, true);
  assert.match(w1.text, /Created index\.html/);

  const w2 = await byName.get("workspace_write_file")!.execute({
    path: "styles/main.css",
    content: "body { background: #0e0e11; color: #f6f4ef; }\n",
  });
  assert.equal(w2.ok, true);

  const w3 = await byName.get("workspace_write_file")!.execute({
    path: "src/app.js",
    content: 'console.log("Atelier booted");\nconst greeting = "hello";\n',
  });
  assert.equal(w3.ok, true);

  // 4. List & read with line slice
  const listed = await byName.get("workspace_list_files")!.execute({});
  assert.equal(listed.ok, true);
  assert.match(listed.text, /index\.html/);
  assert.match(listed.text, /styles\/main\.css/);
  assert.match(listed.text, /src\/app\.js/);

  const readSlice = await byName.get("workspace_read_file")!.execute({
    path: "index.html",
    start_line: 4,
    end_line: 6,
  });
  assert.equal(readSlice.ok, true);
  assert.match(readSlice.text, /5 \|   <title>Atelier Kōji<\/title>/);

  // 5. Targeted edit (and refusal when missing)
  const badEdit = await byName.get("workspace_edit_file")!.execute({
    path: "styles/main.css",
    old_string: "nonexistent",
    new_string: "x",
  });
  assert.equal(badEdit.ok, false);

  const goodEdit = await byName.get("workspace_edit_file")!.execute({
    path: "styles/main.css",
    old_string: "background: #0e0e11;",
    new_string: "background: #141418;",
  });
  assert.equal(goodEdit.ok, true);
  assert.match(goodEdit.text, /Edited styles\/main\.css/);

  // 6. Delete file (reversible!)
  const del = await byName.get("workspace_delete_file")!.execute({ path: "src/app.js" });
  assert.equal(del.ok, true);
  assert.match(del.text, /Deleted src\/app\.js/);

  // 7. Fold streamed additive patch events into live frontend PatchSession
  const folded = foldActivityStreamEvents(streamedEvents);
  assert.equal(folded.hasTechnicalContent, true);
  assert.equal(folded.patches.length, 5);

  let liveSession: PatchSession | null = null;
  for (const patch of folded.patches) {
    liveSession = applyStreamedPatchToSession(liveSession, patch, {
      conversationId: "conv_ws_1",
      messageId: "msg_1",
    });
  }
  assert.ok(liveSession);
  assert.equal(liveSession.currentVersion, 5);
  assert.deepEqual(Object.keys(liveSession.workingFiles).sort(), ["index.html", "styles/main.css"]);
  assert.match(liveSession.workingFiles["styles/main.css"].content, /#141418/);

  // 8. One-click rollback to v3 restores src/app.js and original CSS non-destructively
  const rolled = rollbackPatchSession(liveSession, 3);
  assert.equal(rolled.ok, true);
  if (rolled.ok) {
    assert.equal(rolled.session.currentVersion, 6);
    assert.deepEqual(Object.keys(rolled.session.workingFiles).sort(), ["index.html", "src/app.js", "styles/main.css"]);
    assert.match(rolled.session.workingFiles["styles/main.css"].content, /#0e0e11/);
  }
});

test("assembleWorkspacePreviewDocument bundles multi-file HTML/CSS/JS and React/TSX projects safely", () => {
  // Multi-file HTML + CSS + ES module JS
  const htmlFiles = {
    "index.html": {
      path: "index.html",
      language: "html",
      content:
        '<!doctype html><html><head><meta charset="utf-8"><title>Demo Site</title><link rel="stylesheet" href="./styles/site.css"></head><body><main id="app"></main><script type="module" src="./src/main.js"></script></body></html>',
    },
    "styles/site.css": {
      path: "styles/site.css",
      language: "css",
      content: "body { color: #222; }",
    },
    "src/main.js": {
      path: "src/main.js",
      language: "javascript",
      content: 'import { label } from "./utils.js"; document.getElementById("app").textContent = label;',
    },
    "src/utils.js": {
      path: "src/utils.js",
      language: "javascript",
      content: 'export const label = "Multi-file works";',
    },
  };

  assert.equal(canPreviewPatchSession(htmlFiles), true);
  const assembledHtml = assembleWorkspacePreviewDocument(htmlFiles, "private");
  assert.ok(assembledHtml);
  assert.equal(assembledHtml.mode, "html");
  assert.equal(assembledHtml.entryPath, "index.html");
  assert.equal(assembledHtml.fileCount, 4);
  assert.match(assembledHtml.html, /Content-Security-Policy/);
  assert.match(assembledHtml.html, /data-ws-file="styles\/site\.css"/);
  assert.match(assembledHtml.html, /body \{ color: #222; \}/);
  assert.match(assembledHtml.html, /__ws_js_files/);
  assert.match(assembledHtml.html, /Multi-file works/);
  // Policy meta must appear BEFORE any inlined styles or scripts
  assert.ok(
    assembledHtml.html.indexOf("Content-Security-Policy") < assembledHtml.html.indexOf("data-ws-file"),
    "CSP meta must precede inlined head assets",
  );

  // Multi-file React + TypeScript + CSS project
  const reactFiles = {
    "index.html": {
      path: "index.html",
      language: "html",
      content:
        '<!doctype html><html><head><title>Atelier React</title></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>',
    },
    "src/styles/globals.css": {
      path: "src/styles/globals.css",
      language: "css",
      content: "@tailwind base;\nbody { background: #111; }",
    },
    "src/components/Hero.tsx": {
      path: "src/components/Hero.tsx",
      language: "tsx",
      content: 'export function Hero() { return <section><h1>Atelier</h1></section>; }',
    },
    "src/App.tsx": {
      path: "src/App.tsx",
      language: "tsx",
      content: 'import { Hero } from "./components/Hero"; export default function App() { return <Hero />; }',
    },
  };

  assert.equal(canPreviewPatchSession(reactFiles), true);
  const assembledReact = assembleWorkspacePreviewDocument(reactFiles, "private");
  assert.ok(assembledReact);
  assert.equal(assembledReact.mode, "react");
  assert.equal(assembledReact.entryPath, "src/App.tsx");
  assert.match(assembledReact.html, /<title>Atelier React<\/title>/);
  assert.doesNotMatch(assembledReact.html, /@tailwind base;/, "strips @tailwind directives for CDN runtime");
  assert.match(assembledReact.html, /src\/components\/Hero\.tsx/);
  assert.match(assembledReact.html, /Content-Security-Policy/);
});

test("WorkspaceProjectPreview renders through SandboxDocumentFrame with zero srcDoc and zero allow-same-origin", () => {
  const session: PatchSession = {
    id: "ps_preview",
    conversationId: "conv_1",
    title: "Atelier Kōji",
    targetKind: "virtual_workspace",
    baseVersion: 1,
    currentVersion: 1,
    revisions: [],
    workingFiles: {
      "index.html": {
        path: "index.html",
        language: "html",
        content: "<!doctype html><html><head><title>Atelier</title></head><body><h1>Hi</h1></body></html>",
        checksum: "abc",
      },
    },
    hunkDecisions: {},
    dirty: false,
    status: "idle",
    conflictVersion: null,
    createdAt: "2026-12-25T12:00:00.000Z",
    updatedAt: "2026-12-25T12:00:00.000Z",
  };

  const markup = renderToStaticMarkup(React.createElement(WorkspaceProjectPreview, { session }));
  assert.match(markup, /data-ws-project-preview/);
  assert.match(markup, /<iframe\b/);
  assert.doesNotMatch(markup, /\bsrcdoc=/i);
  assert.doesNotMatch(markup, /allow-same-origin/i);
  assert.match(markup, /\ballow-scripts\b/);
});

test("workspace code tools & DB store enforce approval-dispatch and ownership-guard invariants", () => {
  const toolsSrc = readSource("src/lib/tools/workspace-code-tools.ts");
  assert.doesNotMatch(toolsSrc, /client\.callTool\(/);
  assert.doesNotMatch(toolsSrc, /spec\.execute\(/);
  assert.doesNotMatch(toolsSrc, /\btool\.execute\(/);

  const storeSrc = readSource("src/lib/tools/workspace-code-store.ts");
  assert.doesNotMatch(storeSrc, /prismaUnguarded/);
  assert.match(storeSrc, /ownedArtifactWhere\(userId/);
  assert.match(storeSrc, /where:\s*\{\s*id:\s*conversationId,\s*userId\s*\}/);
});
