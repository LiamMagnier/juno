import "server-only";
import { isExecConfigured } from "@/lib/exec/config";
import { isArtifactAiEnabled, isToneCharacteristicsEnabled } from "@/lib/env";
import { legacyChatClientForOrigin } from "@/lib/chat-origin";
import { buildSemanticEditPrompt } from "@/lib/artifact-ops";
import { isSemanticArtifactType } from "@/lib/work/deliverables/semantic";
import { safeOutline } from "./semantic";
import { backgroundWorkHint, detectBackgroundWork, recurringWorkHint } from "@/lib/chat/work-intent";
import { detectImageIntent } from "@/lib/router/image-intent";
import { IMAGE_INTENT_HINT } from "@/lib/tools/specs/generate-image.prompt";
import { buildSystemPromptSections } from "@/lib/anthropic";
import { DEFAULT_PERSONALITY } from "@/lib/personalities";
import { buildArtifactEditPrompt, type ArtifactSourceForEdit } from "@/lib/artifact-edit";
import { appendSkillBlock, composeSystemPrompt } from "@/lib/chat/prompt-sections";
import { skillKeepsUnlistedSurfaces } from "@/lib/chat/skills";
import { appendAgentBlock } from "@/lib/agents/prompt";
import type { RoomTurnSetup } from "@/lib/agents/room-store";
import type { ChatRequestBody } from "@/lib/chat/request";
import type { TurnSettings } from "./account";
import type { TurnMemory } from "./memory";
import type { TurnApprovals } from "./approvals";
import type { TurnSkill } from "./skills";
import { roomPromptBlock } from "./identity";
import { localFolderPromptSection, type LocalFolderGrant } from "@/lib/chat/local-folder";
import {
  buildVolatileHarnessGuidance,
  classifyUnifiedIntent,
  hasCodeFenceInText,
  mergeDynamicContextWithHarness,
  type UnifiedIntentDecision,
  type UnifiedMode,
} from "@/lib/harness";
import type { TurnUser } from "./types";

/*
 * Pipeline — the saved turn's system prompt, composed from what the earlier
 * stages decided. Composition only: every section's content is owned by
 * src/lib/chat/system-prompt.ts and prompt-sections.ts.
 */

/**
 * Compose the turn's volatile per-request context (date/time zone + mode-aware
 * unified harness guidance) WITHOUT mutating `baseSystemSections.stable`.
 *
 * Keeping mode guidance strictly in the volatile dynamic context guarantees
 * that mid-conversation escalation (`chat -> code -> work`) never invalidates
 * Anthropic's 1h cached system prefix or OpenAI/Gemini prompt-prefix caches.
 */
export function composeVolatileHarnessContext(input: {
  baseDynamicContext: string;
  decision: UnifiedIntentDecision;
  workspaceName?: string | null;
  hasLocalFolder?: boolean;
  hasActiveSandbox?: boolean;
  workspaceToolsOn?: boolean;
  taskToolOn?: boolean;
  routineToolOn?: boolean;
}): string {
  const guidance = buildVolatileHarnessGuidance(input.decision, {
    workspaceName: input.workspaceName,
    hasLocalFolder: input.hasLocalFolder,
    hasActiveSandbox: input.hasActiveSandbox,
    workspaceToolsOn: input.workspaceToolsOn,
    taskToolOn: input.taskToolOn,
    routineToolOn: input.routineToolOn,
  });
  return mergeDynamicContextWithHarness(input.baseDynamicContext, guidance);
}

/**
 * A regenerate's one-shot steering ("more concise", "add details"), appended
 * to the system prompt for this generation only. Only honoured on a
 * regenerate so a stray field on a normal send cannot shape the answer; the
 * instruction is user-authored UI copy, not free text, but it is still fenced
 * as an instruction block so it cannot pose as content.
 */
export function withRegenerateInstruction(system: string, input: { regenerate?: boolean; regenerateInstruction?: string }): string {
  if (!input.regenerate || !input.regenerateInstruction) return system;
  return `${system}\n\n# Regeneration request\nThe user asked for this answer to be regenerated with the following adjustment: ${input.regenerateInstruction}`;
}

export function composeTurnSystem({
  user,
  input,
  settings,
  memory: { memoryEnabled, memoryProfile },
  canvasOn,
  promptContext,
  untrustedContentInTurn,
  taskToolOn,
  routineToolOn = false,
  imageToolOn = false,
  skillDraftToolOn = false,
  skillDraftUnavailable = false,
  useWebSearch,
  useAlevrSearch,
  attachmentToolToggles,
  executionSections,
  artifactEditTarget,
  semanticArtifactSection,
  appliedSkill,
  agentContext,
  roomSetup,
  roomMessageId,
  localFolder = null,
  workspaceCodeToolsOn = false,
  recentModes,
  explicitModeOverride = null,
}: {
  user: TurnUser;
  input: ChatRequestBody;
  settings: TurnSettings;
  memory: TurnMemory;
  canvasOn: boolean;
  promptContext: string;
  untrustedContentInTurn: boolean;
  taskToolOn: boolean;
  /** `propose_routine` is attached (src/lib/chat/routine-tool.ts). */
  routineToolOn?: boolean;
  /** `generate_image` is attached (src/lib/chat/image-tool.ts). */
  imageToolOn?: boolean;
  /** `draft_skill` is attached (src/lib/chat/skill-draft-tool.ts). */
  skillDraftToolOn?: boolean;
  /** The person asked to teach something and `draft_skill` is not attached. */
  skillDraftUnavailable?: boolean;
  useWebSearch: boolean;
  useAlevrSearch: boolean;
  attachmentToolToggles: { documents: boolean; code: boolean; images: boolean };
  executionSections: string[];
  artifactEditTarget: (ArtifactSourceForEdit & { id: string }) | null;
  /** This chat's workbooks, documents and decks as addressable outlines (semantic.ts). */
  semanticArtifactSection: string | null;
  appliedSkill: TurnSkill["appliedSkill"];
  agentContext: TurnApprovals["agentContext"];
  roomSetup: RoomTurnSetup | null;
  roomMessageId: string | null;
  /** The Mac folder this turn works in, when it carries the folder tools. */
  localFolder?: LocalFolderGrant | null;
  /** True when multi-file Code Workspace tools are available for model-driven escalation. */
  workspaceCodeToolsOn?: boolean;
  /** Prior turn modes for smooth mid-conversation escalation in the unified harness. */
  recentModes?: readonly UnifiedMode[];
  /** Optional explicit override when a surface requests a specific unified mode. */
  explicitModeOverride?: UnifiedMode | null;
}) {
  const baseSystemSections = buildSystemPromptSections({
    userName: user.name,
    customInstructions: settings?.customInstructions ?? "",
    personality: settings?.personality ?? DEFAULT_PERSONALITY,
    // The row itself: the builder reads only the tone* columns, leniently.
    // Only while the server has them on (TONE_CHARACTERISTICS_ENABLED).
    characteristics: isToneCharacteristicsEnabled() ? settings : null,
    responseLanguage: settings?.responseLanguage ?? "auto",
    // The ranked notes are per-question and ride the tail (route.ts turnTail);
    // the consolidated summary is stable and stays in the cached system tier.
    memories: [],
    memorySummary: memoryProfile.summary ?? undefined,
    memoryScope: memoryProfile.summaryScope,
    memoryEnabled,
    canvas: canvasOn,
    // Installed macOS/iOS builds cannot show semantic artifacts yet.
    semanticArtifacts: legacyChatClientForOrigin(input) === "web",
    voiceMode: input.voiceMode,
    projectContext: promptContext,
    untrustedContent: untrustedContentInTurn,
    taskHandoff: taskToolOn,
    workspaceCodeTools: workspaceCodeToolsOn && legacyChatClientForOrigin(input) === "web",
    routineProposals: routineToolOn,
    imageGeneration: imageToolOn,
    skillDrafts: skillDraftToolOn,
    skillDraftsUnavailable: skillDraftUnavailable && !skillDraftToolOn,
    // An agent's thread sets its own routines up and saves the methods it is
    // taught (`propose_setup_change`, and its brief says so), so it is never
    // told routines or skills cannot be made here.
    agentThread: agentContext !== null && agentContext !== undefined,
    // Interactive views: the web always renders them; a native build only
    // when it says so (shipped builds would show raw JSON).
    liveUi: legacyChatClientForOrigin(input) === "web" || (input.clientFeatures?.includes("live_ui") ?? false),
    liveUiExercise: legacyChatClientForOrigin(input) === "web" || (input.clientFeatures?.includes("live_ui_exercise") ?? false),
    liveUiDo: legacyChatClientForOrigin(input) === "web",
    codeRun: legacyChatClientForOrigin(input) === "web" || (input.clientFeatures?.includes("code_run") ?? false),
    codeSandbox: isExecConfigured(),
    // `window.alevr` in artifacts (ARTIFACT_AI_RULE): only while the server
    // has it on (ARTIFACT_AI_ENABLED) and only for the web, whose sandbox
    // carries the bridge.
    artifactAi: isArtifactAiEnabled() && legacyChatClientForOrigin(input) === "web",
  });
  const baseSystem = baseSystemSections.variable
    ? `${baseSystemSections.stable}\n\n${baseSystemSections.variable}`
    : baseSystemSections.stable;
  const targetedArtifactEditPrompt =
    artifactEditTarget && input.artifactEdit
      ? isSemanticArtifactType(artifactEditTarget.type)
        ? buildSemanticEditPrompt(
            artifactEditTarget,
            input.artifactEdit,
            safeOutline(artifactEditTarget.type, artifactEditTarget.content, 16_000)
          )
        : buildArtifactEditPrompt(artifactEditTarget, input.artifactEdit)
      : null;
  // Work as an internal runtime (src/lib/chat/work-intent.ts): a message that
  // reads as a long multi-deliverable job gets one line telling the model so,
  // only when it can actually start a task this turn.
  // A schedule ("every weekday at 8") is a routine, never a task: its own
  // verdict, and a hint only when the turn can propose one.
  const workVerdict = !input.regenerate && (taskToolOn || routineToolOn) ? detectBackgroundWork(input.message) : null;
  const backgroundHint = workVerdict
    ? (taskToolOn ? backgroundWorkHint(workVerdict) : null) ?? recurringWorkHint(workVerdict, routineToolOn)
    : null;
  const systemBase = withRegenerateInstruction(
    appendAgentBlock(
      appendSkillBlock(
        composeSystemPrompt({
          base: semanticArtifactSection ? `${baseSystem}\n\n${semanticArtifactSection}` : baseSystem,
          webSearch: useWebSearch && !useAlevrSearch,
          alevrSearch: useAlevrSearch,
          documentTool: attachmentToolToggles.documents,
          imageTool: attachmentToolToggles.images,
          codeTool: attachmentToolToggles.code,
          executionSections,
          targetedArtifactEditPrompt,
          canvasOn,
        }),
        appliedSkill
      ),
      agentContext?.block
        ? roomSetup
          ? `${agentContext.block}\n\n${roomPromptBlock(
              roomSetup,
              user.name,
              roomMessageId,
              skillKeepsUnlistedSurfaces(appliedSkill)
            )}`
          : agentContext.block
        : null
    ),
    input
  );
  // A clear picture request (Auto's intent detection, src/lib/router/image-intent.ts)
  // gets one line saying so, only when the turn can actually make one.
  const imageHint = imageToolOn && !input.regenerate && detectImageIntent(input.message) ? IMAGE_INTENT_HINT : null;
  const hints = [backgroundHint, imageHint].filter((hint): hint is string => !!hint);
  const withHint = hints.length > 0 ? `${systemBase}\n\n${hints.join("\n\n")}` : systemBase;
  const system = localFolder ? `${withHint}\n\n${localFolderPromptSection(localFolder)}` : withHint;
  // Classify unified intent for this turn and compute mode-aware execution
  // guidance strictly as a separate VOLATILE string — never appended into
  // `baseSystemSections.stable` so the cached system prefix stays immutable.
  const unifiedIntent = classifyUnifiedIntent({
    text: input.message,
    hasWorkspaceTarget: !!localFolder,
    hasLocalFolder: !!localFolder,
    hasCodeFences: hasCodeFenceInText(input.message),
    recentModes,
    explicitOverride: explicitModeOverride,
    activeConnectorCount: input.connectors?.length ?? 0,
  });
  const volatileHarnessContext = buildVolatileHarnessGuidance(unifiedIntent, {
    hasLocalFolder: !!localFolder,
    workspaceToolsOn: workspaceCodeToolsOn && !localFolder && !artifactEditTarget,
    taskToolOn,
    routineToolOn,
  });
  return { baseSystemSections, system, unifiedIntent, volatileHarnessContext };
}
