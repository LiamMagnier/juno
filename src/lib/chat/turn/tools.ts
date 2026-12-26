import "server-only";
import type { Plan } from "@prisma/client";
import { canUseModel } from "@/lib/plans";
import { MODEL_LIST, type ModelInfo } from "@/lib/models";
import { isProviderConfigured } from "@/lib/providers";
import { modelToolCallingVerdict, type loadModelCapabilityMap } from "@/lib/model-capability";
import { supportsProMode } from "@/lib/model-metrics";
import type { NativeChatTool } from "@/lib/llm";
import { executionEntitlements } from "@/lib/tools/entitlements";
import { openGrantedProviders, providerAvailability, toolProviders } from "@/lib/tools/providers";
import type { ToolTurn } from "@/lib/tools/types";
import { codeExecutionNote } from "@/lib/chat/prompt-sections";
import { narrowRuntimeToolsForSkill, skillKeepsUnlistedSurfaces } from "@/lib/chat/skills";
import { createStartTaskTool } from "@/lib/chat/task-tool";
import { createProposeRoutineTool, routineProposalActivity } from "@/lib/chat/routine-tool";
import { createDraftSkillTool, skillDraftActivity } from "@/lib/chat/skill-draft-tool";
import { createGenerateImageTool } from "@/lib/chat/image-tool";
import { createHandoffTool } from "@/lib/chat/handoff-tool";
import { createAgentConfigTools } from "@/lib/chat/agent-config-tools";
import { createSetupChangeTool } from "@/lib/chat/setup-change-tool";
import { createAskRoomMemberTool, createCreateRoomTool } from "@/lib/chat/room-tools";
import { createCrossConversationTools } from "@/lib/chat/cross-conversation-tools";
import { createPaymentTools } from "@/lib/chat/payment-tools";
import { arePaymentsConfigured } from "@/lib/payments/config";
import type { CrossTurn } from "./cross";
import { computerAccessFor } from "@/lib/computer/access";
import { createLocalFolderTools } from "@/lib/chat/local-folder-tools";
import type { LocalFolderGrant } from "@/lib/chat/local-folder";
import {
  createDefaultWorkspaceCommandRunner,
  createWorkspaceCodeTools,
  type WorkspaceCommandRunner,
} from "@/lib/tools/workspace-code-tools";
import { createDbWorkspaceCodeStore } from "@/lib/tools/workspace-code-store";
import { toAdditiveActivityEvent } from "@/lib/harness";
import { agentApprovalMode } from "@/lib/agents/domain";
import { agentHiringGate } from "@/lib/agents/plan-gate";
import { parseChatTaskMode } from "@/lib/chat/task-approval-mode";
import type { RoomTurnSetup } from "@/lib/agents/room-store";
import type { WorkspaceConfig } from "@/lib/projects/workspace-config";
import type { ActiveConnector } from "@/lib/mcp";
import type { ChatRequestBody } from "@/lib/chat/request";
import type { SseSender } from "@/lib/chat-stream";
import type { ClientActionApproval } from "@/lib/action-approval";
import type { ReasoningEffort } from "@/types/chat";
import type { ClientWorkSession } from "@/lib/work/serializers";
import type { TurnSettings } from "./account";
import type { TurnApprovals } from "./approvals";
import { roomMayAsk } from "./identity";
import type { TurnSkill } from "./skills";
import type { TurnUser } from "./types";

/*
 * Pipeline stage — resolveTools: the execution and skill tools this turn is
 * granted (from the model's VERIFIED tool calling, never its claim), and the
 * native acting tools (`buildNativeTools`) the approvals stage opened.
 */
export async function resolveTools({
  user,
  input,
  plan,
  settings,
  modelInfo,
  capabilityProbes,
  useProMode,
  generationId,
  conversation,
  appliedSkill,
  artifactEdit,
  workspaceConfig,
  functionToolsReachModel,
  attachmentToolToggles,
}: {
  user: TurnUser;
  input: ChatRequestBody;
  plan: Plan;
  settings: TurnSettings;
  modelInfo: ModelInfo;
  capabilityProbes: Awaited<ReturnType<typeof loadModelCapabilityMap>>;
  useProMode: boolean;
  generationId: string;
  conversation: { id: string; projectId: string | null };
  appliedSkill: TurnSkill["appliedSkill"];
  artifactEdit: boolean;
  workspaceConfig: WorkspaceConfig;
  functionToolsReachModel: boolean;
  /** Mutated: the legacy code interpreter is an execution tool (verified models only). */
  attachmentToolToggles: { documents: boolean; code: boolean; images: boolean };
}) {
  const taskGate = { functionToolsReachModel };
  /*
   * ── Execution and skill tools ─────────────────────────────────────────────
   *
   * Which of `run_code`, `check_run`, `use_skill` and `read_skill_file` this
   * turn carries, from one table of rows keyed to the providers that serve
   * them (src/lib/tools/entitlements.ts), and what the model is told when it
   * carries none. The decisive fact is the model's VERIFIED tool calling
   * (the round-trip probe's evidence on the capability row): an untested
   * model gets no execution tool, only a plain-language note, so it never
   * writes code and implies it ran. The legacy `code_interpreter` is gated
   * the same way. No provider is installed until the execution and skill
   * lanes land, so today every turn gets the note and no execution tool.
   */
  const toolCallingVerdict = modelToolCallingVerdict(modelInfo, capabilityProbes, new Date(), { proMode: useProMode });
  const installedToolProviders = toolProviders();
  const toolTurn: ToolTurn = {
    userId: user.id,
    surface: input.voiceMode ? "voice" : "chat",
    sessionId: generationId,
    conversationId: conversation.id,
    projectId: conversation.projectId,
    plan,
    modelId: modelInfo.id,
    vision: modelInfo.vision,
    // The skill that actually APPLIED, never the raw slug the request named:
    // a blocked, unscanned or consent-pending skill is not armed, and the
    // providers must not be told it is.
    skillSlug: appliedSkill?.candidate.slug ?? null,
  };
  const execution = executionEntitlements({
    plan,
    private: false,
    lockdown: !!settings?.lockdownMode,
    artifactEdit,
    workspaceRestrictsTools: workspaceConfig.allowedTools !== undefined,
    toolsReachModel: taskGate.functionToolsReachModel,
    modelVerdict: toolCallingVerdict,
    providers: installedToolProviders.length > 0 ? await providerAvailability(installedToolProviders, toolTurn) : {},
    legacySandboxConfigured: attachmentToolToggles.code,
  });
  // The old code tool is an execution tool: a verified model only.
  attachmentToolToggles.code = execution.legacyCodeInterpreter;
  // A skill narrows the grant and can never widen it, as it does every tool.
  const executionGrant = {
    exec: narrowRuntimeToolsForSkill(execution.granted.exec, appliedSkill),
    skills: narrowRuntimeToolsForSkill(execution.granted.skills, appliedSkill),
  };
  const toolProviderSessions =
    executionGrant.exec.length + executionGrant.skills.length > 0
      ? await openGrantedProviders(installedToolProviders, toolTurn, executionGrant)
      : null;
  const verifiedAlternatives =
    execution.codeExecution === "unverified_model"
      ? MODEL_LIST.filter(
          (candidate) =>
            candidate.modality === "chat" &&
            candidate.status === "current" &&
            !candidate.comingSoon &&
            candidate.id !== modelInfo!.id &&
            isProviderConfigured(candidate.provider) &&
            canUseModel(plan, candidate.id) &&
            modelToolCallingVerdict(candidate, capabilityProbes, new Date(), {
              proMode: useProMode && supportsProMode(candidate),
            }) === "verified",
        ).map((candidate) => candidate.name)
      : [];
  const executionSections =
    toolProviderSessions && toolProviderSessions.specs.length > 0
      ? toolProviderSessions.promptSections
      : [codeExecutionNote(execution.codeExecution, verifiedAlternatives)].filter((note): note is string => !!note);

  return { toolProviderSessions, executionSections };
}

export type TurnTools = Awaited<ReturnType<typeof resolveTools>>;

/**
 * The native acting tools this turn carries: `start_task`, `hand_off_to_teammate`,
 * the agent configuration tools, setup-by-conversation and the room tools.
 * Built inside the stream because each reports through it.
 */
export async function buildNativeTools({
  user,
  input,
  conversationId,
  conversation,
  userMessageId,
  approvals: {
    taskToolOn,
    routineToolOn = false,
    imageToolOn = false,
    skillDraftToolOn = false,
    agentConfigToolsOn,
    agentContext,
  },
  appliedSkill,
  conversationModelId,
  requestedEffort,
  contextAttachmentIds,
  activeConnectors,
  untrustedContentInTurn,
  allAttachments,
  generationId,
  requestApproval,
  send,
  sendActivity,
  roomSetup,
  roomMessageId,
  clarificationVisibleContent,
  preflightVisibleContent,
  crossConversation,
  localFolder = null,
  workspaceCodeToolsOn = false,
  workspaceTitle = null,
  workspaceCommandRunner,
  onWorkspaceEntered,
  onOrbitMissionStarted,
  plan,
  generatedAttachmentIds,
  onImageModel,
  liveTaint,
}: {
  user: TurnUser;
  input: ChatRequestBody;
  conversationId: string;
  conversation: { projectId: string | null; taskApprovalMode?: string | null };
  userMessageId: string | null;
  approvals: Pick<TurnApprovals, "taskToolOn" | "agentConfigToolsOn" | "agentContext"> &
    Partial<Pick<TurnApprovals, "routineToolOn" | "imageToolOn" | "skillDraftToolOn">>;
  appliedSkill: TurnSkill["appliedSkill"];
  conversationModelId: string;
  requestedEffort: ReasoningEffort | undefined;
  contextAttachmentIds: string[];
  activeConnectors: ActiveConnector[];
  untrustedContentInTurn: boolean;
  allAttachments: readonly unknown[];
  generationId: string;
  requestApproval: (approval: ClientActionApproval) => void;
  send: SseSender["send"];
  sendActivity: SseSender["sendActivity"];
  roomSetup: RoomTurnSetup | null;
  roomMessageId: string | null;
  clarificationVisibleContent: string | null;
  preflightVisibleContent: string | null;
  crossConversation?: CrossTurn | null;
  /** The Mac folder this turn works in (`resolveApprovals`), or null. */
  localFolder?: LocalFolderGrant | null;
  /** Attach real multi-file Code project workspace tools (`workspace_*`) for unified Chat->Code turns. */
  workspaceCodeToolsOn?: boolean;
  /** Initial title hint for a newly created multi-file Code workspace. */
  workspaceTitle?: string | null;
  /** Optional isolated command runner powering `workspace_run_command`. */
  workspaceCommandRunner?: WorkspaceCommandRunner;
  /** Called when the model explicitly invokes `enter_code_workspace`. */
  onWorkspaceEntered?: (info: {
    title: string;
    stack: string | null;
    summary: string | null;
    fileCount: number;
  }) => void;
  /** Called when `start_task` launches a live Orbit/Work session. */
  onOrbitMissionStarted?: (session: ClientWorkSession) => void;
  /** The account's plan, for the image tool's model choice. */
  plan?: Plan;
  /** Filled with every attachment `generate_image` made, for linking to the answer. */
  generatedAttachmentIds?: string[];
  /** The image model that made a picture, for Auto's receipt. */
  onImageModel?: (model: { id: string; name: string; auto: boolean }) => void;
  /**
   * The turn's taint as it stands when a tool is called (`turnTaintReader`),
   * when the turn keeps one. Read by `draft_skill` only.
   */
  liveTaint?: () => { untrusted: boolean; hostile?: boolean };
}): Promise<NativeChatTool[]> {
  let taskAnnounced = false;
  const taskTool =
    taskToolOn && !agentContext?.paused && userMessageId
      ? createStartTaskTool({
          user,
          conversation: { id: conversationId, projectId: conversation.projectId },
          userMessageId,
          userRequest: clarificationVisibleContent ?? preflightVisibleContent ?? input.message?.trim() ?? "",
          skillSlug: appliedSkill?.candidate.slug ?? null,
          model: conversationModelId,
          reasoningEffort: requestedEffort,
          attachmentIds: [...(input.attachmentIds ?? []), ...contextAttachmentIds],
          connectorIds: activeConnectors.map((connector) => connector.id),
          // Wider than the memory rule's flag: any file in the window
          // counts, pictures included. A screenshot of an email reaches a
          // vision model as pixels with no envelope around them, and
          // starting a task is the one tool whose whole effect is to act
          // later with nobody watching, so it asks first.
          untrustedContent: untrustedContentInTurn || allAttachments.length > 0,
          agent: agentContext
            ? {
                id: agentContext.agent.id,
                approvalMode: agentApprovalMode(agentContext.agent.approvalMode),
                status: agentContext.agent.status,
                executionTarget: agentContext.agent.executionTarget,
                preferredHostId: agentContext.agent.preferredHostId,
              }
            : null,
          // The composer's mode for this chat: what this request carried, else
          // what the conversation saved (accept.ts writes one into the other).
          approvalMode: parseChatTaskMode(input.taskApprovalMode ?? conversation.taskApprovalMode),
          generationId,
          onApprovalRequest: requestApproval,
          // The panel appears as soon as the run exists rather than on the
          // client's next discovery poll. Once per generation.
          onStarted: (session) => {
            if (taskAnnounced) return;
            taskAnnounced = true;
            send({ type: "work", session });
            onOrbitMissionStarted?.(session);
          },
        })
      : null;
  // No `onStarted` here, on purpose: the task a handoff starts lives in the
  // teammate's thread, and announcing it would pull it into this one's panel.
  const handoffTool =
    agentContext?.handoff && userMessageId
      ? createHandoffTool({
          user,
          conversation: { id: conversationId, projectId: conversation.projectId },
          fromAgent: {
            id: agentContext.agent.id,
            name: agentContext.agent.name,
            status: agentContext.agent.status,
          },
          userMessageId,
          userRequest: clarificationVisibleContent ?? preflightVisibleContent ?? input.message?.trim() ?? "",
          // The same reading as the task's: any file in the window counts.
          untrustedContent: untrustedContentInTurn || allAttachments.length > 0,
          generationId,
          onApprovalRequest: requestApproval,
        })
      : null;
  const agentConfigTools =
    agentConfigToolsOn && userMessageId
      ? createAgentConfigTools({
          user,
          conversation: { id: conversationId, projectId: conversation.projectId },
          agent: agentContext
            ? {
                id: agentContext.agent.id,
                name: agentContext.agent.name,
                role: agentContext.agent.role,
                style: agentContext.agent.style,
                instructions: agentContext.agent.instructions,
                approvalMode: agentContext.agent.approvalMode,
                notify: (agentContext.agent as { notify?: string | null }).notify ?? "results",
                proactive: agentContext.agent.proactive,
                status: agentContext.agent.status,
                model: agentContext.agent.model,
                reasoningEffort: agentContext.agent.reasoningEffort,
                connectorIds: agentContext.agent.connectorIds,
              }
            : null,
          userMessageId,
          untrustedContent: untrustedContentInTurn,
          timeZone: input.timeZone,
          generationId,
          onApprovalRequest: requestApproval,
          onAgentChange: (change) => {
            sendActivity({
              kind: "tool",
              title: change.summary,
              agentChange: change,
            });
          },
          // Off, or not open to this account (rollout, plan, host), no
          // declaration mentions a computer (PRODUCT_REFOUNDATION §7,
          // docs/design/agents-v2/COMPUTERS_2026-10.md §S1.4).
          ...(await computerAccessFor(user.id)
            .then((access) => ({ computerConfigured: access.ok, computerAccessMessage: access.ok ? null : access.message }))
            .catch(() => ({ computerConfigured: false, computerAccessMessage: null }))),
          // A plan without agents: create_agent says so before any approval card.
          ...(plan ? { hiringRefusal: agentHiringGate(plan).message } : {}),
        })
      : [];
  // Setup by conversation (src/lib/chat/setup-change-tool.ts): only in a
  // crew member's own thread, on the same gate as the other config tools.
  const setupChangeTool =
    agentConfigToolsOn && userMessageId && agentContext && !agentContext.paused
      ? createSetupChangeTool({
          user,
          conversation: { id: conversationId, projectId: conversation.projectId },
          agent: { id: agentContext.agent.id, name: agentContext.agent.name },
          userMessageId,
          untrustedContent: untrustedContentInTurn,
          timeZone: input.timeZone,
          generationId,
          onApprovalRequest: requestApproval,
          onAgentChange: (change) => {
            sendActivity({
              kind: "tool",
              title: change.summary,
              agentChange: change,
            });
          },
        })
      : null;
  // One-time payment cards (src/lib/chat/payment-tools.ts): only in a crew
  // member's own thread (never a room's turn), on the configuration tools'
  // gate, and only when this server has a payment provider. Every payment
  // still waits on its own approval card.
  const paymentTools =
    agentConfigToolsOn && userMessageId && agentContext && !agentContext.paused && !roomSetup && arePaymentsConfigured(process.env)
      ? createPaymentTools({
          user,
          conversation: { id: conversationId, projectId: conversation.projectId },
          agent: { id: agentContext.agent.id, name: agentContext.agent.name },
          userMessageId,
          untrustedContent: untrustedContentInTurn || allAttachments.length > 0,
          generationId,
          onApprovalRequest: requestApproval,
          onReceipt: (title) => {
            sendActivity({ kind: "tool", title });
          },
        })
      : [];
  // Rooms (src/lib/agents/rooms.ts). `create_room` rides the same gate as
  // the configuration tools; `ask_room_member` is offered only to a room's
  // answering member, and the store holds the cap and the loop guard.
  const createRoomTool =
    agentConfigToolsOn && userMessageId
      ? createCreateRoomTool({
          user,
          untrustedContent: untrustedContentInTurn,
          onReceipt: (change, url) => {
            sendActivity({ kind: "tool", title: change.summary, url, agentChange: change });
          },
        })
      : null;
  const askRoomMemberTool =
    roomSetup &&
    roomMessageId &&
    agentContext &&
    !agentContext.paused &&
    roomMayAsk(roomSetup, roomMessageId, skillKeepsUnlistedSurfaces(appliedSkill))
      ? createAskRoomMemberTool({
          user,
          conversationId,
          userMessageId: roomMessageId,
          self: { agentId: roomSetup.speaker.agentId, name: roomSetup.speaker.name },
          members: roomSetup.room.members,
          untrustedContent: untrustedContentInTurn || allAttachments.length > 0,
          onAsked: (sentence) => {
            sendActivity({ kind: "tool", title: sentence });
          },
        })
      : null;
  // Conversations messaging each other: on only where the person (or their
  // account setting) let this conversation, never in a room's agent turn.
  const crossTools = crossConversation?.enabled && !roomSetup
    ? createCrossConversationTools({
        user,
        conversation: { id: conversationId, projectId: conversation.projectId },
        trigger: crossConversation.trigger,
        untrustedContent: untrustedContentInTurn || allAttachments.length > 0,
        generationId,
        onApprovalRequest: requestApproval,
        onSent: (sent) => {
          sendActivity({ kind: "tool", title: `Sent to ${sent.title}` });
        },
      })
    : [];
  // The folder tools run on the Mac: each call goes out on this stream as a
  // `local_tool` frame and waits for the Mac's answer
  // (src/lib/chat/local-folder-tools.ts).
  const folderTools = localFolder
    ? createLocalFolderTools({ folder: localFolder, userId: user.id, generationId, send })
    : [];
  // Real multi-file Code project workspace tools for unified Chat->Code turns
  // when no Mac folder is mounted. Every write/edit/delete persists an owned
  // reversible PatchSession revision, and `workspace_run_command` executes
  // bounded verification commands against a materialized copy of the workspace.
  const workspaceCodeTools =
    workspaceCodeToolsOn && !localFolder && userMessageId
      ? createWorkspaceCodeTools({
          conversationId,
          title: workspaceTitle,
          store: createDbWorkspaceCodeStore({
            userId: user.id,
            conversationId,
            projectId: conversation.projectId,
            sourceMessageId: userMessageId,
          }),
          commandRunner: workspaceCommandRunner ?? createDefaultWorkspaceCommandRunner(),
          onPatchActivity: (event) => sendActivity(toAdditiveActivityEvent(event)),
          onWorkspaceEntered,
        })
      : [];
  // A recurring routine drafted for the person to confirm
  // (src/lib/chat/routine-tool.ts). It creates nothing: the card it puts
  // under the reply has the only Schedule button.
  const routineTool =
    routineToolOn && userMessageId
      ? createProposeRoutineTool({
          user,
          userMessageId,
          timeZone: input.timeZone,
          activeConnectors: activeConnectors.map((connector) => ({ id: connector.id, label: connector.label })),
          model: conversationModelId,
          untrustedContent: untrustedContentInTurn || allAttachments.length > 0,
          onProposal: (proposal) => {
            sendActivity(routineProposalActivity(proposal));
          },
        })
      : null;
  // A skill the person is teaching, drafted for them to review
  // (src/lib/chat/skill-draft-tool.ts). It creates nothing: the card under the
  // reply opens the Teach page, whose Save is the only write. `untrustedNow`
  // reads the turn's live taint (Alevr Search's page reads mark it, hostile
  // included), so a draft asked for after a hostile page is refused.
  const skillDraftTool =
    skillDraftToolOn && userMessageId
      ? createDraftSkillTool({
          user,
          userMessageId,
          conversationId,
          activeConnectors: activeConnectors.map((connector) => ({ id: connector.id, label: connector.label })),
          untrustedContent: untrustedContentInTurn || allAttachments.length > 0,
          ...(liveTaint ? { untrustedNow: liveTaint } : {}),
          onDraft: (draft) => {
            sendActivity(skillDraftActivity(draft));
          },
        })
      : null;
  // Pictures in chat (src/lib/chat/image-tool.ts): one activity row per call,
  // re-sent in place as it moves; the files are linked to the answer on save.
  const imageTool =
    imageToolOn && userMessageId && plan
      ? createGenerateImageTool({
          user: { id: user.id, email: user.email },
          conversation: { id: conversationId, projectId: conversation.projectId },
          plan,
          userRequest: clarificationVisibleContent ?? preflightVisibleContent ?? input.message?.trim() ?? "",
          turnAttachmentIds: [...(input.attachmentIds ?? []), ...contextAttachmentIds],
          untrustedContent: untrustedContentInTurn,
          sendActivity: (event) => sendActivity(event),
          resendActivity: (entry) => send({ type: "activity", event: entry }),
          generatedAttachmentIds: generatedAttachmentIds ?? [],
          onImageModel,
        })
      : null;
  const nativeTools = [
    taskTool,
    routineTool,
    skillDraftTool,
    imageTool,
    handoffTool,
    ...agentConfigTools,
    setupChangeTool,
    createRoomTool,
    askRoomMemberTool,
    ...crossTools,
  ].filter(
    (tool): tool is NativeChatTool => tool !== null
  );
  // The payment tools follow the rest (each is already gated above).
  const withPayments = paymentTools.length > 0 ? [...nativeTools, ...paymentTools] : nativeTools;
  const withWorkspace = workspaceCodeTools.length > 0 ? [...workspaceCodeTools, ...withPayments] : withPayments;
  return folderTools.length > 0 ? [...folderTools, ...withWorkspace] : withWorkspace;
}
