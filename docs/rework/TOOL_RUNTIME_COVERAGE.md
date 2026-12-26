# Tool runtime coverage

What has been proven about running tools, code and skills in Alevr, per model, per surface and
per runtime. The record is [`contracts/capabilities/tool-runtime-coverage.json`](../../contracts/capabilities/tool-runtime-coverage.json).
The design is [TOOL_RUNTIME_DESIGN.md](TOOL_RUNTIME_DESIGN.md) §6.11 and §6.12. This page is
reviewed in Git and holds no secrets.

Status on 2026-10-02: **nothing is verified yet.** No provider keys are present in the lanes
(`.env.development.local` holds only `AUTH_SECRET`), no execution host or hosted sandbox exists,
and agent computers are disabled in production. So every model cell and every real-run surface
cell says `untested`, and no model is marked compatible. The surfaces themselves are built and
tested against fixtures, which the matrix records separately as "presentation fixture-tested".

## How to read it

| Verdict | Meaning |
|---|---|
| `verified` | A live run recorded evidence (a probe run id, a test name or a `ToolRun` id) on a date. |
| `failed` | A live run recorded that it does not work, with the same evidence. |
| `untested` | Nobody has exercised it. Never read as "probably works". |
| `unsupported` | It cannot work by design, and a test proves the product says so (the realtime voice relay). |
| `n/a` | The surface never reaches that runtime, or the model has no vision (tool images). |

**Compatible** means `roundTrip` verified and `runCodeE2E` verified, by probe version 2 or later.
Nothing else makes a model compatible. The catalog's `agenticTools` flag is a guess, kept in the
JSON as `catalogAgenticTools` for context, and never counts as evidence. The capability contract
(`contracts/capabilities/juno-capabilities-v1.json` v4) carries the matching degradations:
`tool_calling_unverified` when a turn asks to run code on a model that is not verified, and
`code_execution_unavailable` when the sandbox is missing or the chat or plan does not allow it.

## Recording evidence

- **Model cells** come from the tool round-trip probe (tool-contract lane: `multiply(a, b)`, two
  parallel calls, an image in a tool result) and from the V1 to V3 acceptance runs (`runCodeE2E`,
  `skillE2E`). Record with `recordModelVerdict` (`src/lib/tool-runtime-coverage.ts`): a verified or
  failed cell must carry a date and evidence.
- **Matrix cells** come from the V7 acceptance run: a real run shown on that surface from that
  runtime, captured settled.
- Then run `npx tsx scripts/generate-tool-runtime-coverage.ts`. It rebuilds the model list from
  the catalog (new models arrive untested, departed models leave), carries every recorded verdict
  over and rewrites the tables below. `--check` fails on drift, on a current model with no row and
  on a model marked compatible without evidence, and `tests/tool-runtime-coverage.test.ts` runs
  the same rules under `npm test`.

## Models

<!-- coverage:models:start -->
64 current chat models; 0 compatible. Every other cell is untested until a live probe or acceptance run records evidence.

| Model | Adapter | roundTrip | parallel | toolImages | runCodeE2E | skillE2E | Compatible |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `anthropic:claude-fable-5-2` | anthropic-native | untested | untested | untested | untested | untested | no |
| `anthropic:claude-opus-5-6` | anthropic-native | untested | untested | untested | untested | untested | no |
| `anthropic:claude-sonnet-5-6` | anthropic-native | untested | untested | untested | untested | untested | no |
| `anthropic:claude-haiku-5-5` | anthropic-native | untested | untested | untested | untested | untested | no |
| `openai:gpt-6.3-astra` | openai-responses | untested | untested | untested | untested | untested | no |
| `openai:gpt-6.2-sol` | openai-responses | untested | untested | untested | untested | untested | no |
| `openai:gpt-6-luna` | openai-responses | untested | untested | untested | untested | untested | no |
| `openai:gpt-6.1-terra` | openai-responses | untested | untested | untested | untested | untested | no |
| `openai:gpt-5.5-pro` | openai-responses | untested | untested | untested | untested | untested | no |
| `openai:gpt-5.4-mini` | openai-responses | untested | untested | untested | untested | untested | no |
| `google:gemini-helium` | gemini-native | untested | untested | untested | untested | untested | no |
| `google:gemini-4-neon` | gemini-native | untested | untested | untested | untested | untested | no |
| `google:gemini-4-carbon` | gemini-native | untested | untested | untested | untested | untested | no |
| `google:gemini-3.8-flash` | gemini-native | untested | untested | untested | untested | untested | no |
| `google:gemini-3.1-pro-preview` | gemini-native | untested | untested | untested | untested | untested | no |
| `google:gemini-3.5-flash-lite` | gemini-native | untested | untested | untested | untested | untested | no |
| `meta:muse-ember-1.1` | openai-compatible | untested | untested | untested | untested | untested | no |
| `meta:muse-wonder-1.0` | openai-compatible | untested | untested | untested | untested | untested | no |
| `meta:muse-spark-1.3` | openai-compatible | untested | untested | untested | untested | untested | no |
| `meta:muse-spark-1.3-contributor` | openai-compatible | untested | untested | untested | untested | untested | no |
| `zhipu:glm-5.4` | openai-compatible | untested | untested | untested | untested | untested | no |
| `zhipu:glm-5.3-flash` | openai-compatible | untested | untested | untested | untested | untested | no |
| `zhipu:glm-5.3-flashx` | openai-compatible | untested | untested | untested | untested | untested | no |
| `zhipu:glm-5.3-flashx-legal` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `zhipu:glm-4.7-flash` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `zhipu:glm-4.7-flashx` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `zhipu:glm-4.6v-flashx` | openai-compatible | untested | untested | untested | untested | untested | no |
| `zhipu:glm-4.6v-flash` | openai-compatible | untested | untested | untested | untested | untested | no |
| `moonshot:kimi-k3.2-flash` | openai-compatible | untested | untested | untested | untested | untested | no |
| `moonshot:kimi-k3.1-pro` | openai-compatible | untested | untested | untested | untested | untested | no |
| `moonshot:kimi-k3.1-pro-highspeed` | openai-compatible | untested | untested | untested | untested | untested | no |
| `moonshot:kimi-k2.7-code` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `moonshot:kimi-k2.7-code-highspeed` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `deepseek:deepseek-flash` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `deepseek:deepseek-v4-pro` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `mistral:mistral-5-flash` | openai-compatible | untested | untested | untested | untested | untested | no |
| `mistral:mistral-5-nano` | openai-compatible | untested | untested | untested | untested | untested | no |
| `mistral:mistral-medium-latest` | openai-compatible | untested | untested | untested | untested | untested | no |
| `mistral:mistral-large-4` | openai-compatible | untested | untested | untested | untested | untested | no |
| `mistral:mistral-large-latest` | openai-compatible | untested | untested | untested | untested | untested | no |
| `mistral:mistral-small-latest` | openai-compatible | untested | untested | untested | untested | untested | no |
| `mistral:codestral-latest` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `mistral:ministral-14b-latest` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `mistral:ministral-8b-latest` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `mistral:ministral-3b-latest` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `xai:grok-4.7` | xai-responses | untested | untested | untested | untested | untested | no |
| `xai:grok-4.3` | xai-responses | untested | untested | untested | untested | untested | no |
| `xai:grok-build-0.1` | xai-responses | untested | untested | untested | untested | untested | no |
| `xai:grok-4.20-multi-agent-0309` | xai-responses | untested | untested | untested | untested | untested | no |
| `minimax:MiniMax-M4` | openai-compatible | untested | untested | untested | untested | untested | no |
| `minimax:MiniMax-M3.1-Flash` | openai-compatible | untested | untested | untested | untested | untested | no |
| `mimo:mimo-v2.6-pro` | openai-compatible | untested | untested | untested | untested | untested | no |
| `mimo:mimo-v2.6-pro-ultraspeed` | openai-compatible | untested | untested | untested | untested | untested | no |
| `mimo:mimo-v2.6-flash` | openai-compatible | untested | untested | untested | untested | untested | no |
| `qwen:qwen4-max` | openai-compatible | untested | untested | untested | untested | untested | no |
| `qwen:qwen4-35b-a3b` | openai-compatible | untested | untested | untested | untested | untested | no |
| `qwen:qwen3.7-plus` | openai-compatible | untested | untested | untested | untested | untested | no |
| `qwen:qwen3.8-omni-flash` | openai-compatible | untested | untested | untested | untested | untested | no |
| `qwen:qwen3.8-27b` | openai-compatible | untested | untested | untested | untested | untested | no |
| `qwen:qwen3.8-2.4t-a95b` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `qwen:qwen3.8-flash` | openai-compatible | untested | untested | untested | untested | untested | no |
| `qwen:qwen-long` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `longcat:LongCat-2.0` | openai-compatible | untested | untested | n/a | untested | untested | no |
| `longcat:LongCat-2.5-Preview` | openai-compatible | untested | untested | untested | untested | untested | no |
<!-- coverage:models:end -->

## Surfaces and runtimes

A cell's verdict is about a **real run** shown on that surface. "Presentation fixture-tested"
means the surface renders every phase of a run from fixtures in tests and in the `/dev/tool-runs`
gallery, which is necessary but is not evidence that a run happened.

<!-- coverage:matrix:start -->
| Surface | Alevr's sandbox (juno-exec) | An agent's computer | The task's container (Cloud Code) | Your Mac |
| --- | --- | --- | --- | --- |
| Web chat | untested (presentation fixture-tested) | n/a | n/a | n/a |
| Orbit agent thread | untested (presentation fixture-tested) | n/a | n/a | n/a |
| Orbit agent task (Work run) | untested (presentation fixture-tested) | untested (presentation fixture-tested) | n/a | untested (presentation fixture-tested) |
| Web Code activity | n/a | n/a | untested (presentation fixture-tested) | untested (presentation fixture-tested) |
| Voice-mode chat turn | untested (presentation fixture-tested) | n/a | n/a | n/a |
| Realtime voice call (relay) | unsupported | unsupported | unsupported | unsupported |
| macOS ChatKit | untested (presentation fixture-tested) | n/a | n/a | untested (presentation not built) |
| iOS ChatKit | untested (presentation fixture-tested) | n/a | n/a | n/a |
<!-- coverage:matrix:end -->

The realtime voice relay runs no code. A call with no tools says it cannot run code, make files,
browse or use tools, and that it can be done in the chat (`relay/src/session.ts`,
`VOICE_TOOL_LIMIT`; `relay/tests/voice-tool-limit.test.ts`). A call in a chat may use the chat's
search, past-chats, clock, calculator and connector tools, run on Juno through the chat's
dispatcher and approval broker (`src/lib/voice-tools.ts`, `relay/src/tools.ts`), and is never
given an execution tool, so it still says it cannot run code (`VOICE_TOOL_LIMIT_WITH_TOOLS`). Voice-mode
chat turns go through the chat route and can run code there; they speak the outcome, never the
code or raw output, say one phase for a run longer than four seconds, and name produced files
once (`src/lib/chat/tool-run-speech.ts`).

## What the surfaces read

The surfaces read whatever the producing lanes send, tolerantly, through `readToolRun`
(`src/lib/chat/tool-run.ts`) on the web and `NativeActivityWire` plus
`NativeToolRunPresentation` in JunoChatKit. Two shapes are accepted, field by field, and a value
of the wrong type costs that field, never the row:

1. **The tool contract's shape** (rf/tools-L1-tool-contract): the fields ride on the row's
   `tool` detail (`ClientToolDetail`). This is what the chat route sends.

   ```ts
   tool: {
     server, name,             // name: "run_code" | "check_run" | "use_skill" | "read_skill_file" ("code_interpreter" is an alias)
     args?, result?, status?, resultNote?, durationMs?,   // the existing redacted detail
     callId?, timeoutMs?,
     phase?: "queued" | "awaiting_approval" | "running",  // live only
     progress?: { lines: { stream, text }[], stdoutBytes?, stderrBytes? },   // live only
     outcome?: "succeeded" | "failed" | "denied" | "expired" | "cancelled" | "outcome_unknown",
     errorCode?,               // "timeout" | "cancelled" | "unavailable" | "outcome_unknown" | ...
     run?: { runId, context, language?, status, exitCode?, durationMs?, stdoutBytes?, stderrBytes?,
             files: { attachmentId, name, mime, bytes }[], skill?: { slug, versionId?, bundleDigest? } }
   }
   ```

   `outcome_unknown` also arrives as `status: "failed"` with `errorCode: "outcome_unknown"`;
   both read as unknown, never as a failure or a success. A run record status of `timed_out`
   reads as a time-out.

2. **The typed record** `call` (chat-rework SPEC §2.4, which native already decodes), with
   `call.run`, `call.progress` and `error.code: "outcome_unknown"` meaning the same things. The
   run record may also carry `stdout` / `stderr` heads and tails with `omittedBytes`, the program
   `code`, `filesDiscarded`, `logUrl` (same-origin only) and `finishedLater`; when it carries no
   streams, the run detail shows the call's `result` text, which is what the model read.

Facts the producers should know:

- **File links.** The contract's run files carry no URL. Images open through
  `/api/attachments/{id}`; other files show as cards that say they are in the conversation's
  files, without a link, until the record carries a same-origin `url` or the reply is saved and
  the message's own attachment tiles take over (the run strip then stops drawing them, so a
  file is never shown twice). "Image" means what that route serves: PNG, JPEG, WebP and GIF,
  the four types the upload plan stores as `IMAGE`. A TIFF, BMP or HEIC the program wrote is a
  `FILE` there (the route answers 404), so it is drawn as a file card; a file whose record says
  `kind: "FILE"` (`ExecOutputFile.kind`) is always one.
- **Orbit task runs** use `workToolStartedPayload`, `workToolFinishedEvents` and
  `workRunCapabilityDegraded` (`src/lib/work/tool-run-events.ts`): the existing event kinds
  `tool_started`, `tool_finished`, `artifact_created` and `degraded` (`capability_unavailable`)
  with additive `summary`, `run` and `runPhase` keys, so shipped clients keep decoding. Each
  finished-run draft carries an idempotency `key` (`run:<callId>:finished`,
  `run:<callId>:file:<attachmentId>`); the runner must pass it to `appendEvents` as the event's
  `key`, so a retried append or a replayed outcome files the ending and its files once. Today
  the execution lane's Work path (`toWorkExecResult`) hands agent-core only `isError`, so an
  Orbit task reads an unknown or stopped run as "Code failed" until it emits these drafts.
- **Names.** Only the bare ids `run_code`, `code_interpreter`, `check_run`, `use_skill` and
  `read_skill_file` are runs. A namespaced `connector__run_code` is a connector's tool (a
  custom MCP server may name one that) and keeps the connector receipt on every surface. A
  row's bare `detail` text is read as a tool name only on the chat's own call row (`title:
  "Using X"`): elsewhere it is free text (a task title the model chose, a connector's label, a
  Code command's output) and never makes a row a run.
- **Names a person reads.** File, skill, path and agent names, a run's reason and its error
  detail lose control characters and bidirectional overrides (U+202E would turn
  "report<RLO>fdp.exe" into what reads as "reportexe.pdf"); line breaks become spaces.
- **Links.** `url` and `logUrl` must be same-origin paths; a backslash, a control character or
  anything resolving to another origin is dropped (`sameOriginPath`, native
  `NativeToolRunWire.path`). Attachment ids are encoded as one path segment.
- **Bounds.** Each stream part is drawn to 16,000 characters and 400 lines and the program to
  1,000 lines; what is cut is added to `omittedBytes`, so "not shown" stays true. The server
  should still bound what it sends (the run record is persisted at 8,192 characters a part).
- **Spellings.** The execution runtime's `ExecRunFacts` names (`finishedLate`, `skippedFiles`,
  `skillSlug`) and its error codes (`timed_out`, `invalid_arguments`, `capability_unavailable`)
  are read as the contract's (`finishedLater`, `filesDiscarded`, `skill.slug`, `timeout`,
  `invalid_args`, `unavailable`). The dispatcher should still translate them; this is only a
  floor.
- **Unknown, by whom.** `outcome_unknown` from the server reads "the server restarted while
  this ran"; a row the reader finds still open when the stream ended reads "the reply ended
  before this run reported back"; a name-only row reads "how this run ended was not recorded".
- **Wire status.** Until the contract lands on the trunk, `contracts/chat/juno-chat-wire-v1.status.json`
  lists the eight `ClientToolDetail` keys native decodes under `nativeOnly`. When the contract
  lands, those entries move into `fields` as `native` (the check fails until they do).

## V7 acceptance status

| Scenario | Status (2026-10-02) |
|---|---|
| Every phase settled (queued, running with progress, waiting for approval, succeeded with files, failed, JavaScript exit 3, timed out, stopped, outcome unknown, unavailable, missing package, skill read and script, long output, the pre-rework row, and the tool contract's shapes) in web chat rows, the run strip and its files, the Thought process dock, web Code activity, the Orbit task feed and the voice sentences | Built and fixture-tested; captured in `/dev/tool-runs` light and dark, Reduced Motion on and off, and at phone width with no sideways scroll (screenshots kept outside the repository in `juno/.claude/local-tools/refoundation-artifacts/shots/tool-surfaces`) |
| macOS and iOS ChatKit decoding, words and file cards | `NativeToolRunTests` (decoding of both wire shapes, words, malformed records) and offscreen snapshots of the run detail at the Mac panel width (360 pt) and the iPhone width (390 pt), light and dark; `NativeWorkToolRunTests` for the Orbit log |
| Mac Activity panel | Shows a run's context, exit and file cards (`ActivityPanel.swift`); the app target compiles. The Mac transcript snapshot suite cannot run on the trunk today: its test target does not compile (`DesktopShellContractTests` expects a shell action the contract no longer has, and the connections screen needs the native lane's repair bff7598b) |
| Reduced Motion and screen-reader announcements | Web: one polite announcement per phase change ("Running Python.", "Ran Python, 2 files."), none for progress, none for a stored turn, and only the working run when a live turn remounts; a second run that ends with the same sentence is announced again (the region re-mounts its text). The live mark is the in-tree orb until the Continuum ThinkingMark is swapped in, still under Reduced Motion. Native: the sentence exists (`NativeToolRunPresentation.announcement`) but nothing posts it yet, so VoiceOver hears no phase change on macOS or iOS |
| Voice | The voice-mode prompt says outcomes, never code, and names files once; read-aloud (`speechForReply`) names a turn's files once. The one spoken phase and the spoken outcome lines (`voiceRunCue`, `voiceRunOutcome`) are written and tested but no voice path calls them yet |
| Web Code | The run receipt renders for a row that carries the run record or the chat's call row. Real Code rows come from the agent protocol fold and carry neither today, so Code shows its ordinary command receipts until the protocol carries the run record |
| V1 to V4 shown in the authenticated web chat, an Orbit thread and task, web Code, a voice-mode turn | **Not run**: needs the tool-contract, execution and skill lanes merged, a sandbox and provider keys |
| Coverage per provider, runtime and surface | This page; every live cell untested |
