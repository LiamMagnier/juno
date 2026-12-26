import { NextResponse, after } from "next/server";
import { getCurrentUser } from "@/lib/session";
import { refundMessage } from "@/lib/usage";
import { DurableFirstSubmissionStartError } from "@/lib/chat-responses";
import { appendVolatileTail, buildTurnContextTail } from "@/lib/chat/turn-context-tail";
import { liveViewsSection } from "@/lib/live-ui/view-state";
import { REQUEST_ID_HEADER } from "@/lib/request-id";
import { DRAIN_RETRY_AFTER_SECONDS, DRAINING_RESPONSE, isDraining } from "@/lib/shutdown";
import { resolveTurnContext } from "@/lib/chat/turn/admission";
import { resolveAccount } from "@/lib/chat/turn/account";
import { resolveAssistantIdentity } from "@/lib/chat/turn/identity";
import { resolveModel } from "@/lib/chat/turn/model";
import { resolveTurnTokens } from "@/lib/chat/turn/context";
import { runPrivateTurn } from "@/lib/chat/turn/private-turn";
import { acceptTurn } from "@/lib/chat/turn/accept";
import { resolveHistory } from "@/lib/chat/turn/history";
import { semanticArtifactContext } from "@/lib/chat/turn/semantic";
import { resolveMemory } from "@/lib/chat/turn/memory";
import { resolveProjectContext } from "@/lib/chat/turn/project-context";
import { resolveCapabilities, turnCarriesUntrustedContent } from "@/lib/chat/turn/capabilities";
import { resolveSkills } from "@/lib/chat/turn/skills";
import { scopeTurnToSkill, skillKeepsUnlistedSurfaces } from "@/lib/chat/skills";
import { resolveApprovals } from "@/lib/chat/turn/approvals";
import { detectTeachIntent } from "@/lib/chat/skill-draft-tool";
import { resolveTools } from "@/lib/chat/turn/tools";
import { extractRecentModesFromHistory } from "@/lib/harness";
import { composeTurnSystem } from "@/lib/chat/turn/prompt";
import { runTurn } from "@/lib/chat/turn/run-turn";
import { finalizeOutputs } from "@/lib/chat/turn/finalize";
import { failDurableReceiptAtStart } from "@/lib/chat/turn/durable-receipt";
import { createTurnTrace } from "@/lib/chat/turn/trace";
import { emitTurnTrace } from "@/lib/chat/turn/trace-sink";
import { isRefusal } from "@/lib/chat/turn/types";
import { resolveProviderIdleTimeoutMs } from "@/lib/chat-stall";
import { resolveCrossConversation, withCrossConversationSection } from "@/lib/chat/turn/cross";
import { markCrossAnswered } from "@/lib/cross-conversation/store";

export const runtime = "nodejs";
// Self-hosted (a plain `next start` Node process on the VM) has NO per-request
// function timeout — the generation runs until the model finishes thinking.
// `maxDuration` is a Vercel-only directive that `next start` ignores, so we no
// longer set it: that is what removes the old 300s wall. The only remaining
// ceiling is nginx's proxy_read_timeout (3600s in deploy/nginx.conf.template),
// which the 15s SSE heartbeat below keeps resetting so it effectively never
// fires. Keep RECOVERY_WINDOW_MS in use-chat.ts in sync with that nginx value.

/*
 * POST /api/chat — THE TURN ORCHESTRATOR.
 *
 * This route sequences the chat turn pipeline (src/lib/chat/turn/, described
 * in docs/rework/program/ORCHESTRATION.md) and owns nothing else. Each stage
 * returns its resolution or the Response that ends the request:
 *
 *   resolveTurnContext → resolveAccount → resolveAssistantIdentity →
 *   resolveModel → resolveTurnTokens → (private: runPrivateTurn) →
 *   acceptTurn → resolveHistory → resolveMemory ∥ resolveProjectContext →
 *   resolveCapabilities → resolveSkills → resolveApprovals → resolveTools →
 *   composeTurnSystem → runTurn → finalizeOutputs (after the response)
 *
 * Provider-specific code lives behind `streamChat` (src/lib/llm.ts); every
 * permission decision is a deterministic function of the account, the plan,
 * the model's verified capabilities and the project assistant — never of the
 * model's output. Behaviour is pinned by tests/chat-turn-pipeline.integration.test.ts.
 */
async function handleChat(req: Request) {
  // The turn trace's `serverPrepMs` and `requestTtftMs` start here: everything
  // below, up to the provider request, is preparation the reader waits through.
  const requestStartedAt = Date.now();
  // A process that has been told to stop takes no new generations: whatever
  // it started now it would have to abort in a few seconds anyway. Answered
  // before auth so the retry costs nothing; the client backs off and lands on
  // the replacement process.
  if (isDraining()) {
    return NextResponse.json(DRAINING_RESPONSE, {
      status: 503,
      headers: { "Retry-After": String(DRAIN_RETRY_AFTER_SECONDS) },
    });
  }
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const request = await resolveTurnContext(req, user);
  if (isRefusal(request)) return request;
  const { input } = request;

  const account = await resolveAccount(user);
  if (isRefusal(account)) return account;
  const { settings, plan, period, effective, toolDetailEnabled } = account;

  const identity = await resolveAssistantIdentity({ user, input });
  if (isRefusal(identity)) return identity;
  const { roomSetup, workspaceConfig, selectedKnowledgeFileIds, threadAgent } = identity;

  const model = await resolveModel({
    user,
    input,
    plan,
    settings,
    workspaceConfig,
    selectedKnowledgeFileIds,
    preserveLastAssistant: !!input.crossReply || roomSetup?.mode.kind === "follow_up",
    threadAgent,
    privateHistory: request.privateHistory,
    deterministicSmokeProviderEnabled: request.deterministicSmokeProviderEnabled,
    period,
    effective,
  });
  if (isRefusal(model)) return model;
  const { modelInfo } = model;

  const tokens = await resolveTurnTokens({ user, input, settings, workspaceConfig, modelInfo });
  const { turnContext, activeConnectors: offeredConnectors } = tokens;

  if (input.privateMode) {
    return runPrivateTurn({ req, user, request, settings, plan, period, effective, model, tokens, toolDetailEnabled, requestStartedAt });
  }

  const accepted = await acceptTurn({
    user,
    input,
    plan,
    period,
    effective,
    account: account.account,
    firstSubmissionHash: request.firstSubmissionHash,
    legacyOrphanConversationId: request.legacyOrphanConversationId,
    requestedConnectorIDs: tokens.requestedConnectorIDs,
    conversationModelId: model.conversationModelId,
    answeringModelId: model.modelId,
    deterministicSmokeProviderEnabled: request.deterministicSmokeProviderEnabled,
    turnContext,
    roomSetup,
  });
  if (isRefusal(accepted)) return accepted;
  const { conversation, userMessageId, durableGenerationId, artifactEditTarget, roomMessageId } = accepted;

  try {
    const turnHistory = await resolveHistory({
      userId: user.id,
      conversationId: conversation.id,
      staleAssistantId: accepted.staleAssistantId,
      roomSetup,
      userMessageId,
      hiddenUserContent: accepted.clarificationModelContent ?? accepted.preflightClarificationModelContent,
      modelInfo,
    });
    // Memory and project context are independent reads of different tables;
    // they used to run one after the other on the path to the first token.
    const [memory, context] = await Promise.all([
      resolveMemory({
        userId: user.id,
        settings,
        workspaceConfig,
        projectId: conversation.projectId,
        latestUserMessage: [...turnHistory.baseHistory].reverse().find((m) => m.role === "USER")?.content,
        agentId: roomSetup ? roomSetup.speaker.agentId : conversation.agentId,
        chatMemoryOff: conversation.memoryOff,
        conversationProvider: modelInfo.provider,
      }),
      resolveProjectContext({
        user,
        input,
        settings,
        modelInfo,
        workspaceConfig,
        selectedKnowledgeFileIds,
        conversation,
        turnHistory,
        turnContext,
        contextPort: tokens.contextPort,
        userMessageId,
      }),
    ]);
    const { attachmentToolToggles } = context;

    const capabilities = resolveCapabilities({ input, plan, modelInfo, workspaceConfig });
    const {
      researchActive: offeredResearch,
      useWebSearch: offeredWebSearch,
      useAlevrSearch: offeredAlevrSearch,
      useProMode,
      canvasOn: offeredCanvas,
    } = capabilities;

    const skill = await resolveSkills({
      userId: user.id,
      input,
      turnSkillSlug: tokens.turnSkillSlug,
      projectId: conversation.projectId,
      grant: {
        webSearch: offeredWebSearch || offeredAlevrSearch,
        canvas: offeredCanvas,
        documents: attachmentToolToggles.documents,
        images: attachmentToolToggles.images,
        connectors: offeredConnectors.map((connector) => connector.id),
      },
      turnContext,
      durableGenerationId,
    });
    const { appliedSkill } = skill;
    // What the turn keeps once the skill has narrowed it (never more than it
    // had): a taught skill connects only the apps it names, and keeps web
    // search, deep research and the canvas only when it lists them
    // (`scopeTurnToSkill`). Everything below — the prompt, the provider
    // request, the native tools, the trace — reads these.
    const {
      webSearch: useWebSearch,
      alevrSearch: useAlevrSearch,
      research: researchActive,
      canvas: canvasOn,
      connectors: activeConnectors,
    } = scopeTurnToSkill(appliedSkill, {
      webSearch: offeredWebSearch,
      alevrSearch: offeredAlevrSearch,
      research: offeredResearch,
      canvas: offeredCanvas,
      connectors: offeredConnectors,
    });

    const untrustedContentInTurn = turnCarriesUntrustedContent({
      connectors: activeConnectors.length,
      useWebSearch,
      useAlevrSearch,
      researchActive,
      projectKnowledge: !!context.projectKnowledge,
      attachmentKnowledge: !!context.attachmentKnowledge,
      projectReferenceFiles: context.projectReferenceFiles !== "",
      historyCarriesAttachmentText: context.historyCarriesAttachmentText,
      untrustedSkill: !!appliedSkill?.untrusted,
      documentTool: attachmentToolToggles.documents,
      historyHasToolNotes: context.historyHasToolNotes,
      contextTokensUntrusted: turnContext.untrusted,
      // Only a Mac that runs the folder tools names a folder; the gate in
      // resolveApprovals decides whether this turn really carries them.
      localFolder: !!input.localFolder && !!input.clientFeatures?.includes("local_folder"),
    });

    const approvals = await resolveApprovals({
      user,
      input,
      plan,
      settings,
      modelInfo,
      useWebSearch,
      useProMode,
      researchActive,
      userMessageId,
      artifactEdit: !!artifactEditTarget,
      conversation,
      roomSetup,
      appliedSkill,
      // Teaching runs over several messages ("let me show you how I…", then
      // the steps), so the person's last few messages are read, not only this one.
      teachIntent: detectTeachIntent([
        ...turnHistory.baseHistory.filter((m) => m.role === "USER").map((m) => m.content),
        input.message,
      ]),
    });
    const { agentContext } = approvals;

    /*
     * The referenced-context block, and the history the model reads with it.
     * Decided here because a named crew member's ask goes to
     * `hand_off_to_teammate` only when this turn carries that tool — the agent
     * context above says whether it does, and the handoff tool below exists
     * only with a user message to key it on.
     */
    const contextBlock = turnContext.turnBlock({ handoffAvailable: !!agentContext?.handoff && !!userMessageId });
    /*
     * The per-generation tail: the memory notes ranked for this question, the
     * extracts retrieved for it, and the references the user named. After the
     * conversation, never in the system prompt, so the cached prefix (system +
     * history) survives a question that ranks or retrieves differently — see
     * src/lib/chat/turn-context-tail.ts.
     */
    const turnTail = buildTurnContextTail({
      memoryNotes: memory.memoryEnabled ? memory.memoryProfile.recent : [],
      memoryScope: memory.memoryProfile.summaryScope,
      hasMemorySummary: !!memory.memoryProfile.summary,
      retrieved: context.retrievedContext,
      references: contextBlock,
      liveViews: input.regenerate ? "" : liveViewsSection(input.liveViews),
    });
    const turnHistoryForModel = appendVolatileTail(context.modelHistory, turnTail);
    const generationId = durableGenerationId ?? input.generationId ?? crypto.randomUUID();

    const tools = await resolveTools({
      user,
      input,
      plan,
      settings,
      modelInfo,
      capabilityProbes: model.capabilityProbes,
      useProMode,
      generationId,
      conversation,
      appliedSkill,
      artifactEdit: !!artifactEditTarget,
      workspaceConfig,
      functionToolsReachModel: approvals.taskGate.functionToolsReachModel,
      attachmentToolToggles,
    });

    // The CURRENT versions of this chat's workbooks, documents and decks, as
    // addressable outlines, so an edit is a few operations rather than a
    // regenerated body (src/lib/artifact-ops.ts).
    const semanticArtifactSection =
      canvasOn && !artifactEditTarget ? await semanticArtifactContext(conversation.id, user.id) : null;
    // Conversations messaging each other (src/lib/cross-conversation).
    const crossConversation = await resolveCrossConversation({
      userId: user.id,
      conversationId: conversation.id,
      crossTrigger: accepted.crossTrigger,
      crossLinkIds: accepted.crossLinkIds,
      // A taught skill that lists what it uses runs without them.
      skillPermits: skillKeepsUnlistedSurfaces(appliedSkill),
    });
    const priorHistory =
      context.modelHistory.length > 0 && context.modelHistory[context.modelHistory.length - 1]?.role === "USER"
        ? context.modelHistory.slice(0, -1)
        : context.modelHistory;
    const recentModes = extractRecentModesFromHistory(priorHistory, {
      conversationKind: conversation.kind === "code" ? "code" : "chat",
    });
    const { system: composedSystem, baseSystemSections } = composeTurnSystem({
      user,
      input,
      settings,
      memory,
      canvasOn,
      promptContext: context.promptContext,
      untrustedContentInTurn,
      taskToolOn: approvals.taskToolOn,
      routineToolOn: approvals.routineToolOn,
      imageToolOn: approvals.imageToolOn,
      skillDraftToolOn: approvals.skillDraftToolOn,
      skillDraftUnavailable: approvals.skillDraftUnavailable,
      useWebSearch,
      useAlevrSearch,
      attachmentToolToggles,
      executionSections: tools.executionSections,
      artifactEditTarget,
      semanticArtifactSection,
      appliedSkill,
      agentContext,
      roomSetup,
      roomMessageId,
      localFolder: approvals.localFolder,
      workspaceCodeToolsOn: approvals.workspaceCodeToolsOn,
      recentModes,
    });
    const system = withCrossConversationSection(composedSystem, crossConversation);

    const trace = createTurnTrace({
      runId: generationId,
      requestId: req.headers.get(REQUEST_ID_HEADER),
      accountId: user.id,
      conversationId: conversation.id,
      surface: "saved",
      client: request.legacyClient,
      agentId: approvals.turnAgentId ?? null,
      model: { id: modelInfo.id, provider: modelInfo.provider },
      requestedModel: model.requestedId,
      rerouted: !!model.routingWarning,
      reasoningEffort: model.autoReasoningEffort ?? model.requestedEffort,
      features: {
        webSearch: useWebSearch || useAlevrSearch,
        research: researchActive,
        connectors: activeConnectors.length,
        actingTools: Number(approvals.taskToolOn) + Number(!!agentContext?.handoff) + Number(approvals.agentConfigToolsOn),
        skill: !!appliedSkill,
        artifactEdit: !!artifactEditTarget,
        regenerate: !!input.regenerate,
      },
      requestStartedAt,
    }, emitTurnTrace);

    const run = await runTurn({
      req,
      user,
      input,
      plan,
      period,
      effective,
      budget: accepted.budget,
      legacyClient: request.legacyClient,
      doneArtifacts: request.doneArtifacts,
      deterministicSmokeProviderEnabled: request.deterministicSmokeProviderEnabled,
      toolDetailEnabled,
      generationId,
      durableGenerationId,
      conversation,
      conversationModelId: model.conversationModelId,
      userMessageId,
      staleAssistantId: accepted.staleAssistantId,
      answersMessageId: accepted.answersMessageId,
      artifactEditTarget,
      contextAttachmentIds: accepted.contextAttachmentIds,
      clarificationVisibleContent: accepted.clarificationVisibleContent,
      preflightVisibleContent: accepted.preflightVisibleContent,
      consumed: accepted.consumed,
      roomSetup,
      roomTurnId: accepted.roomTurnId,
      roomMessageId,
      modelInfo,
      modelId: model.modelId,
      requestedId: model.requestedId,
      requestedEffort: model.requestedEffort,
      autoReasoningEffort: model.autoReasoningEffort,
      routingNote: model.routingNote,
      routingWarning: model.routingWarning,
      routingReceipt: model.routingReceipt,
      routingTelemetryBase: model.routingTelemetryBase,
      autoRetry: model.autoRetry,
      turnContext,
      activeConnectors,
      memory,
      projectContext: context.projectContext,
      attachmentContext: context.attachmentContext,
      projectKnowledge: context.projectKnowledge,
      attachmentKnowledge: context.attachmentKnowledge,
      allAttachments: context.allAttachments,
      attachmentToolToggles,
      modelHistory: context.modelHistory,
      turnHistory: turnHistoryForModel,
      researchActive,
      researchRequested: capabilities.researchRequested,
      researchWithheldBySkill: offeredResearch && !researchActive,
      useWebSearch,
      useAlevrSearch,
      useFastMode: capabilities.useFastMode,
      useProMode,
      skill,
      untrustedContentInTurn,
      approvals,
      tools,
      system,
      baseSystemSections,
      trace,
      crossConversation,
      stallIdleMs: resolveProviderIdleTimeoutMs({
        workspaceCodeToolsOn: approvals.workspaceCodeToolsOn,
        reasoningEffort: model.autoReasoningEffort ?? model.requestedEffort,
      }),
    });

    // `after` runs once the response is settled — including when the client
    // disconnects. finalizeOutputs awaits the detached generation before any
    // work that needs its answer.
    after(async () => {
      await finalizeOutputs({
        user,
        moderate: request.moderate,
        moderationTexts: request.moderationTexts,
        memoryEnabled: memory.memoryEnabled,
        modelInfo,
        conversation,
        conversationId: conversation.id,
        outcome: run.outcome,
        generation: run.generation,
      });
      // The turn that handled messages from other conversations has ended:
      // their senders see "answered", and one that asked gets its idle notice.
      if (crossConversation.linkIds.length) {
        await markCrossAnswered(user.id, crossConversation.linkIds).catch((error) =>
          console.error("[chat] cross-conversation answer report failed", error instanceof Error ? error.message : error)
        );
      }
    });

    return run.response;
  } catch (error) {
    if (!durableGenerationId || !userMessageId || !conversation) throw error;
    await failDurableReceiptAtStart(user.id, durableGenerationId);
    await refundMessage(user.id, plan).catch(() => {});
    throw new DurableFirstSubmissionStartError(error, {
      generationId: durableGenerationId,
      conversationId: conversation.id,
      userMessageId,
    });
  }
}

/**
 * What the client is told when the request fails before the stream starts.
 *
 * A fixed sentence plus the request id — never `err.message`. The detail used
 * to be echoed verbatim "so the client shows the real reason", and the real
 * reason was a Prisma error naming a column, a provider's account fault, or an
 * internal invariant ("Durable first-submission receipt could not enter the
 * running state"). None of that is for a browser. The request id is what lets
 * a support conversation find the full detail in the server log, where it is
 * still written.
 */
function chatStartFailureMessage(req: Request): string {
  const requestId = req.headers.get(REQUEST_ID_HEADER);
  return requestId
    ? `Couldn't start the chat. Please try again. (request ${requestId})`
    : "Couldn't start the chat. Please try again.";
}

export async function POST(req: Request) {
  // Everything before the SSE stream starts (auth, quota, DB writes for the
  // conversation/message, system-prompt build) runs here. If any of it throws —
  // e.g. a production database missing a migration/column — we must return a
  // JSON { error } so the client shows a real failure instead of an opaque 500
  // rendered as a generic "Something went wrong.". The detail stays in the log.
  try {
    return await handleChat(req);
  } catch (err) {
    const detail = err instanceof Error ? err.message : "Unexpected server error.";
    console.error("[chat] request failed before streaming", {
      requestId: req.headers.get(REQUEST_ID_HEADER),
      message: detail,
      stack: err instanceof Error ? err.stack : undefined,
    });
    if (err instanceof DurableFirstSubmissionStartError) {
      return NextResponse.json(
        {
          error: chatStartFailureMessage(req),
          code: err.failureCode,
          generationId: err.generationId,
          conversationId: err.conversationId,
          userMessageId: err.userMessageId,
          receiptState: "failed",
          failureCode: err.failureCode,
          retryable: false,
        },
        { status: 500 }
      );
    }
    return NextResponse.json({ error: chatStartFailureMessage(req) }, { status: 500 });
  }
}
