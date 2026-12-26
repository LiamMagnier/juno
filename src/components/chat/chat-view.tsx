"use client";

import * as React from "react";
import { GalaxyMark } from "@/components/brand/galaxy-mark";
import Link from "next/link";
import nextDynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { CallEnd, GitFork, GripVertical, PanelRightOpen } from "@/components/ui/icons";
import { ActionIcons, StatusIcons } from "@/lib/app-icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useChat, type ChatMessage } from "@/hooks/use-chat";
import { contextUsageFrom } from "@/lib/chat/context-usage";
import { ContextUsageMeter } from "@/components/chat/context-usage-meter";
import { ThreadHeader, threadProjectClass } from "@/components/chat/thread-header";
import { useSplitPane } from "@/hooks/use-split-pane";
// Type only: realtime voice is downloaded when voice is first opened
// (lazy-realtime-voice.tsx), never with the conversation.
import type { VoiceCallParts } from "@/components/voice/realtime-voice";
import type { VoiceTurnResult } from "@/hooks/use-realtime-voice";
import { useLazyRealtimeVoice } from "@/components/chat/lazy-realtime-voice";
import { getAudioContext } from "@/lib/audio-context";
import { useTts } from "@/hooks/use-tts";
import { useApp } from "@/components/app/app-provider";
import { focusTranscriptMessage } from "@/lib/chat/transcript-window";
import { MessageList } from "@/components/chat/message-list";
import { ConversationFind } from "@/components/chat/conversation-find";
import { Composer } from "@/components/chat/composer";
import { MAX_CLIENT_QUEUED_FOLLOW_UPS, type QueuedFollowUp } from "@/components/chat/composer-queue-tray";
import { createComposerDraftSession } from "@/lib/chat/composer-draft-session";
import { AnimatedTitle } from "@/components/app/animated-title";
import { EmptyGreeting, PrivateGreeting } from "@/components/chat/empty-state";
import { HomeArrivalFocus } from "@/components/chat/home-starters";
import { LiveUIHostProvider } from "@/components/chat/live-ui/host";
import { PrivateChatToggle } from "@/components/chat/private-chat-toggle";
import { IncognitoGlyph } from "@/components/chat/incognito-glyph";
import { PRODUCT_NAME } from "@/lib/brand/names";
/*
 * THE CANVAS AND THE VOICE PANEL ARE LOADED WHEN THEY OPEN, not before.
 *
 * Both are conditionally RENDERED already — the canvas only exists when an
 * artifact is open, the voice panel only when a call is running — but a static
 * import is not a conditional, so both were downloaded and compiled on every
 * /chat load. The canvas pulls the whole design editor (~234 KB raw); between
 * them they are most of what the Code → Chat switch had to fetch before it
 * could paint.
 *
 * `ssr: false` on both: neither renders on the server (the canvas reads the
 * window, the voice panel holds a live connection), so there is no HTML to
 * match and nothing is lost by deferring them to the click that opens them.
 */
const CanvasPanel = nextDynamic(
  () => import("@/components/canvas/canvas-panel").then((m) => m.CanvasPanel),
  { ssr: false },
);
/*
 * The document viewer, on the same terms: pdf.js alone is 1.6 MB, and a
 * conversation nobody opens a file in should never fetch a byte of it.
 */
const DocumentViewer = nextDynamic(
  () => import("@/components/documents/document-viewer").then((m) => m.DocumentViewer),
  { ssr: false },
);
const WorkspaceRightPane = nextDynamic(
  () => import("@/components/workspace/workspace-right-pane").then((m) => m.WorkspaceRightPane),
  { ssr: false },
);
const OrbitMachinePane = nextDynamic(
  () => import("@/components/agents/orbit-machine-pane").then((m) => m.OrbitMachinePane),
  { ssr: false },
);
import "@/components/workspace/workspace-pane.css";
import { PromoteCodeProvider, type PromoteCodeBlockRequest } from "@/components/chat/markdown";
import {
  addWorkingFile,
  applyStreamedPatchToSession,
  commitWorkingEdits,
  createPatchSessionFromArtifact,
  createPatchSessionFromCodeBlock,
  createPatchSessionFromMessage,
  discardWorkingEdits,
  isPatchSessionIdentifier,
  rollbackPatchSession,
  toggleHunkDecision,
  updateWorkingFile,
  type PatchHunkDecision,
  type PatchSession,
} from "@/lib/workspace/patch-session";
import {
  dispatchFocusMode,
  initialWorkspacePaneState,
  workspacePaneReducer,
  type WorkspacePaneTab,
} from "@/lib/workspace/workspace-pane-state";
import { foldActivityStreamEvents } from "@/lib/workspace/stream-events";
import {
  classifyUnifiedIntent,
  extractRecentModesFromHistory,
  formatUnifiedModePill,
  readUnifiedHarnessActivityMeta,
} from "@/lib/harness/intent-router";
import { ThoughtPanelProvider } from "@/components/chat/thought-panel-context";
import { dockNamesRow } from "@/lib/chat/thought-dock";
import { SPLIT_MIN_WIDTH, THOUGHT_DEFAULT_WIDTH, canvasWidthBounds, splitEngaged, thoughtWidthBounds } from "@/components/chat/split-layout";
import { HistoricalResearchRunPanel, ResearchRunPanel } from "@/components/chat/research-run-panel";
import { useConversationResearch } from "@/components/research/use-conversation-run";
import { useConversationWorkSessions, type ConversationWork } from "@/components/chat/use-conversation-work";
import { ConversationTaskPanel } from "@/components/chat/conversation-task-panel";
import type { ClientAgent } from "@/lib/agents/types";
import { AgentGreeting, AgentThreadHeader, threadAgentState } from "@/components/agents/agent-thread-header";
import { AgentPanel, normalizeAgentPanelTab, type AgentPanelTab } from "@/components/agents/agent-panel";
import { AgentComputerOverlay, AgentComputerPip } from "@/components/agents/agent-computer";
import { useRoom } from "@/components/chat/use-room";
import { roomMembersLine } from "@/lib/agents/room-client";
import type { ClientRoomDetail } from "@/lib/agents/room-types";
import { AgentThreadContext, type AgentThreadIdentity } from "@/components/agents/agent-thread-context";
import { AGENTS_CHANGED_EVENT, fetchAgentDetail } from "@/components/agents/agents-transport";
import { SessionOutputs } from "@/components/chat/session-outputs";
import { PendingSteers } from "@/components/work/steering/pending-steers";
import { GuideModeSwitch, type GuideMode } from "@/components/research/guide-mode-switch";
import { delegatedComposerPlaceholder } from "@/lib/work/delegation";
import { composerTaskId } from "@/lib/work/conversation-tasks";
import { isTerminalStatus } from "@/lib/work/domain";
import { WORK_SYNC_EVENT } from "@/components/work/work-transport";
import type { ClientWorkSession } from "@/lib/work/serializers";
import { ShareDialog } from "@/components/share/share-dialog";
import { SessionExpiredDialog } from "@/components/chat/session-expired-dialog";
import { IncognitoLeaveDialog } from "@/components/chat/incognito-leave-dialog";
import { inAppLeaveHref, incognitoLeaveConfirmOff, incognitoLeaveNeedsConfirm } from "@/components/chat/incognito-leave";
import {
  CHAT_EXPORT_EVENT,
  ConversationMoreMenu,
  downloadTextFile,
  isChatExportKind,
  type ChatExportKind,
} from "@/components/chat/conversation-export-menu";
import {
  conversationExportFileName,
  conversationExportTurns,
  conversationMarkdown,
  type ExportTurn,
} from "@/components/chat/conversation-export";
import { ConversationPrint } from "@/components/chat/conversation-print";
import { resolveModel, type ModelId } from "@/lib/models";
import { initialChatModel, mayRedecideInitialModel } from "@/lib/chat/initial-model";
import { PLANS, cheapestPlanWith } from "@/lib/plans";
import { parseStreamingArtifact, stripMemoryTags } from "@/lib/message-content";
import type { LiveArtifactSource } from "@/components/canvas/canvas-panel";
import { speechForReply } from "@/lib/chat/tool-run-speech";
import { MAX_CHAT_CONNECTORS } from "@/lib/connector-intent";
import { VOICE_ATTACHMENT_LIMIT } from "@/lib/voice-attachment-context";
import { voicePhaseOf } from "@/lib/voice-phase";
import { cn } from "@/lib/utils";
import { liveArtifacts } from "@/lib/artifact-card-state";
import { replaceArtifactById } from "@/lib/chat-client-state";
import { serializeQuote, type AnswerQuote, type ComposerQuote, type DocumentQuote } from "@/lib/quote-context";
import { AnswerSelectionBar } from "@/components/chat/answer-selection-bar";
import { fileExtension } from "@/lib/documents/viewer-kind";
import type { DocumentAsk } from "@/components/documents/types";
import type { ClientArtifact, ClientAttachment, ClientMemoryWrite, ClientMessage, ClientConversation, ConversationHistory, ReasoningEffort, TitleSource } from "@/types/chat";
import { Pressable } from "@/components/ui/pressable";
import { announceReplyFinished } from "@/lib/ui-prefs";
import { cachedJson } from "@/lib/client-cache";
import { useLatestHandler } from "@/hooks/use-latest-handler";
import { CrossMessageRow } from "@/components/chat/cross-message-row";
import { useCrossMessages } from "@/components/chat/use-cross-messages";
import { prefersReducedMotion } from "@/lib/motion-preference";
import { TaskModeChip } from "@/components/chat/task-mode-chip";
import { MemoryOffMark } from "@/components/chat/memory-off-mark";
import { MemoryUpdatedAnnouncement, MemoryUpdatedNotice } from "@/components/chat/memory-updated-notice";
import { PHONE_QUERY, useMediaQuery } from "@/hooks/use-media-query";
import { useConversationTaskMode } from "@/hooks/use-conversation-task-mode";
import { useConversationMemory } from "@/hooks/use-conversation-memory";
import type { ChatTaskMode } from "@/lib/chat/task-approval-mode";
import { OPEN_ARTIFACT_EVENT, type OpenArtifactDetail } from "@/lib/artifact-events";

interface ChatViewProps {
  conversationId: string | null;
  /** Conversation kind (`code` threads open inside unified ChatView with workspace context). */
  conversationKind?: "chat" | "code";
  codeWorkspaceName?: string;
  codeWorkspacePath?: string;
  codeWorkspaceKey?: string;
  initialMessages: ClientMessage[];
  /** `initialMessages` is the newest page of a longer conversation; see useChat. */
  initialHistory?: ConversationHistory;
  initialArtifacts: ClientArtifact[];
  initialModel: string;
  projectId?: string;
  /**
   * The agent whose thread this is (docs/design/AGENTS.md §5.3). The view
   * gains one header row and greets in the agent's voice; everything else is
   * the chat, unchanged — the server makes the replies the agent's.
   */
  agent?: ClientAgent;
  initialPrompt?: string;
  /** Auto-send the initial prompt as a deep-research turn (?research=1). */
  initialPromptResearch?: boolean;
  initialResearchRun?: string;
  /** Seed the reasoning slider when starting a chat from a deep-link (e.g. project page). */
  initialReasoningEffort?: ReasoningEffort | null;
  initialConnectors?: string[];
  /** Open this artifact's canvas on arrival (?artifact= deep link from the library). */
  initialArtifactIdentifier?: string;
  /** Scroll to and briefly mark this message on arrival (?m= deep link from search). */
  initialFocusMessageId?: string;
  /** Set when this conversation is a room (src/lib/agents/rooms.ts): its members, turns and next turn. */
  initialRoom?: ClientRoomDetail | null;
}

type AutoTitlePhase = "first_user" | "thinking" | "writing" | "completed" | "stopped";
const CANVAS_WIDTH_KEY = "juno:canvas-width";

/**
 * Whether the system keyboard conventions are Apple's. Only used to decide
 * whether Ctrl+F belongs to the OS (macOS binds it to "move caret forward" in
 * any text field) rather than to us.
 */
function isApplePlatform() {
  if (typeof navigator === "undefined") return false;
  return /mac|iphone|ipad|ipod/i.test(navigator.userAgent);
}

/* The width the SERVER renders. Unreachable in practice — the canvas is opened
 * by a click, so it is never in the first HTML — but the column's whole width is
 * an inline custom property, and a property with no value is not a narrow panel,
 * it is a full-bleed one. */
const CANVAS_SSR_WIDTH = 560;
/** How often the canvas's live blueprint is handed the rewritten source. */
const LIVE_SOURCE_INTERVAL_MS = 200;

const THOUGHT_WIDTH_KEY = "juno:thought-width";

// A fork carries the transcript up to the fork point into a fresh, unsaved
// branch. It rides the private-mode transport (full history is sent with each
// request) so the model keeps context without any server-side copy.
const FORK_STORAGE_KEY = "juno:fork";
type ForkPayload = { title: string; messages: ClientMessage[] };

/** "a.pdf", "a.pdf and b.docx", "a.pdf, b.docx and c.txt". */
function listFileNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

/**
 * Say what stopped the turn. A refusal the caller cannot act on is the same
 * as no message at all, so each branch names the thing to change.
 */
function voiceTurnRefusalMessage(result: VoiceTurnResult): string {
  if (result.message) return result.message;
  switch (result.refusal) {
    case "no-vision":
      return "This voice provider can\u2019t view images. Switch to OpenAI, Gemini, or Qwen.";
    case "not-live":
      return "The voice session ended before that turn could be sent.";
    case "empty":
      return "Nothing to send.";
    default:
      return "Voice could not send that turn.";
  }
}

function titleMessages(messages: ClientMessage[]): { role: "USER" | "ASSISTANT"; content: string }[] {
  return messages
    .filter((m) => (m.role === "USER" || m.role === "ASSISTANT") && m.content.trim())
    .slice(0, 8)
    .map((m) => ({ role: m.role as "USER" | "ASSISTANT", content: m.content.slice(0, 4000) }));
}

export function ChatView({ conversationId, conversationKind, codeWorkspaceName, codeWorkspacePath, codeWorkspaceKey, initialMessages, initialHistory, initialArtifacts, initialModel, projectId, agent: initialAgent, initialPrompt, initialPromptResearch, initialResearchRun, initialReasoningEffort, initialConnectors, initialArtifactIdentifier, initialFocusMessageId, initialRoom }: ChatViewProps) {
  const {
    settings,
    quota,
    setQuota,
    conversations,
    upsertConversation,
    updateConversation,
    activeConversationId,
    setActiveConversationId,
    composerPrefs,
    setComposerPrefs,
    models,
    spend,
    features,
  } = useApp();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [agent, setAgent] = React.useState<ClientAgent | null>(initialAgent ?? null);
  React.useEffect(() => {
    setAgent(initialAgent ?? null);
  }, [initialAgent]);
  const [agentPanelTab, setAgentPanelTab] = React.useState<AgentPanelTab | null>(() =>
    normalizeAgentPanelTab(searchParams?.get("agent"))
  );
  const [computerFullscreenOpen, setComputerFullscreenOpen] = React.useState(false);
  React.useEffect(() => {
    setAgentPanelTab(normalizeAgentPanelTab(searchParams?.get("agent")));
  }, [searchParams]);
  React.useEffect(() => {
    if (!agentPanelTab) setComputerFullscreenOpen(false);
  }, [agentPanelTab]);
  React.useEffect(() => {
    setComputerFullscreenOpen(false);
  }, [agent?.id]);

  const setAgentTab = React.useCallback((next: AgentPanelTab | null) => {
    setAgentPanelTab(next);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (next) url.searchParams.set("agent", next);
      else url.searchParams.delete("agent");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    }
  }, []);

  // The URL is written outside the state updater: Next patches replaceState
  // and updates its router, which must not happen while React is rendering.
  const toggleAgentTab = React.useCallback(
    (target: AgentPanelTab) => setAgentTab(agentPanelTab === target ? null : target),
    [agentPanelTab, setAgentTab]
  );

  const refreshThreadAgent = React.useCallback(() => {
    if (!agent?.id) return;
    void fetchAgentDetail(agent.id).then((outcome) => {
      if (outcome.kind === "ok") {
        setAgent(outcome.value.agent);
      }
    });
  }, [agent?.id]);

  React.useEffect(() => {
    if (!agent?.id) return;
    window.addEventListener(AGENTS_CHANGED_EVENT, refreshThreadAgent);
    window.addEventListener("juno:agent-updated", refreshThreadAgent);
    return () => {
      window.removeEventListener(AGENTS_CHANGED_EVENT, refreshThreadAgent);
      window.removeEventListener("juno:agent-updated", refreshThreadAgent);
    };
  }, [agent?.id, refreshThreadAgent]);

  const tts = useTts();
  const layoutRef = React.useRef<HTMLDivElement>(null);
  // A browser-visible mount marker makes route/remount regressions observable
  // without coupling tests to React internals. It is assigned after hydration
  // so the server and client HTML stay identical.
  const [chatMountId, setChatMountId] = React.useState("pending");
  React.useEffect(() => {
    setChatMountId(
      `chat-mount-${typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2)}`
    );
  }, []);
  React.useEffect(() => () => { window.__junoSoftRoutePath = null; }, []);
  // Tracks a conversation created on the new-chat page so we can switch to its
  // real /chat/[id] route once the first reply finishes streaming.
  const createdIdRef = React.useRef<string | null>(null);
  /** The conversation this view created, kept after the URL sync clears `createdIdRef`. */
  const ownedConversationIdRef = React.useRef<string | null>(null);
  // Existing conversations keep their recorded choice and fail honestly if
  // that provider is unavailable. A brand-new chat must not start on a stale
  // unconfigured default that the old server path would silently replace, nor
  // on a default the live catalog marks unavailable: that one starts on Auto
  // with a one-line notice (src/lib/chat/initial-model.ts).
  const initialChoice = (catalog: typeof models) =>
    initialChatModel({
      conversationModelId: resolveModel(initialModel)?.id,
      defaultModelId: resolveModel(settings.defaultModel)?.id,
      models: catalog,
    });
  const [model, setModelState] = React.useState<ModelId>(() => initialChoice(models).modelId);
  const [modelNotice, setModelNotice] = React.useState<string | null>(() => initialChoice(models).notice);
  /** The reader picked a model in this view: from then on nothing here changes it. */
  const modelChosenRef = React.useRef(false);
  const setModel = React.useCallback((next: ModelId) => {
    modelChosenRef.current = true;
    setModelNotice(null);
    setModelState(next);
  }, []);
  // The bundled catalog at mount carries no availability; the live one does.
  // Re-decide when it arrives, only for a new chat nobody has touched yet:
  // once a turn is sent, its model is the conversation's (`chat` is read when
  // the effect runs, after render).
  React.useEffect(() => {
    const untouched = mayRedecideInitialModel({
      conversationId,
      initialModel,
      createdConversationId: createdIdRef.current,
      ownedConversationId: ownedConversationIdRef.current,
      messageCount: chat.messages.length,
      chosen: modelChosenRef.current,
    });
    if (!untouched) return;
    const decision = initialChoice(models);
    setModelState((current) => (current === decision.modelId ? current : decision.modelId));
    setModelNotice(decision.notice);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-decided on the catalog alone; `initialChoice` reads props fixed for this view, and the message count only gates it
  }, [models]);
  // Deep-link reasoning (project page → /chat?reasoning=…) must win on the first
  // render so the auto-sent prompt uses it. After the user moves the slider we
  // hand control back to sticky composer prefs.
  const [deepLinkReasoningActive, setDeepLinkReasoningActive] = React.useState(
    () => initialReasoningEffort !== undefined
  );
  const [openArtifactId, setOpenArtifactId] = React.useState<string | null>(null);
  // Quoted canvas selection waiting in the composer ("select → modify/ask").
  const [composerQuote, setComposerQuote] = React.useState<ComposerQuote | null>(null);
  // Holds the last artifact while the canvas plays its slide-out exit.
  const [closingArtifact, setClosingArtifact] = React.useState<ClientArtifact | null>(null);
  // The file open in the side viewer — by id, derived below from the
  // transcript exactly as `openArtifact` is from the artifacts, so anything
  // that replaces the transcript closes it for free.
  const [openDocumentId, setOpenDocumentId] = React.useState<string | null>(null);
  const [closingDocument, setClosingDocument] = React.useState<ClientAttachment | null>(null);
  const [fullscreen, setFullscreen] = React.useState(false);
  // Phase 2 unified Split/Canvas Code & Diff Patch Session state.
  const [patchSession, setPatchSession] = React.useState<PatchSession | null>(null);
  const [workspacePane, dispatchWorkspacePane] = React.useReducer(
    workspacePaneReducer,
    undefined,
    initialWorkspacePaneState
  );
  const [savingPatch, setSavingPatch] = React.useState(false);
  const [rollingBackPatch, setRollingBackPatch] = React.useState(false);
  // The docked thought panel: which message's run is open, and the column its
  // panel is portalled into. Only the ID is lifted — the run model and its one
  // clock stay in ActivityTimeline. See thought-panel-context.
  const [thoughtOpenId, setThoughtOpenId] = React.useState<string | null>(null);
  /* Holds the last-open message id while the dock plays its slide-out, exactly
   * as `closingArtifact` does for the canvas. Without it the column vanished in
   * one frame and the chat snapped 480px wider while the canvas beside it — the
   * same gesture, the neighbouring panel — played a 160ms fade-and-slide. Two
   * docked right columns, two different products. */
  const [closingThoughtId, setClosingThoughtId] = React.useState<string | null>(null);
  const [thoughtContainer, setThoughtContainer] = React.useState<HTMLDivElement | null>(null);
  // Entrance animation, armed on mount and disarmed by the first drag.
  const [animateDock, setAnimateDock] = React.useState(true);
  // "Memory updated" (G20): one notice at a time, keyed so a newer update
  // replaces an older one with its own timer (memory-updated-notice.tsx).
  const [memoryNotice, setMemoryNotice] = React.useState<{ key: number; write: ClientMemoryWrite | null } | null>(null);
  const dismissMemoryNotice = React.useCallback(() => setMemoryNotice(null), []);
  /** Phone width: the notice is never drawn over the conversation there. */
  const phoneWidth = useMediaQuery(PHONE_QUERY);
  const [voiceOpen, setVoiceOpen] = React.useState(false);
  const [voiceSaving, setVoiceSaving] = React.useState(false);
  const [voiceSaveError, setVoiceSaveError] = React.useState<string | null>(null);
  const [voiceTurnSending, setVoiceTurnSending] = React.useState(false);
  const voiceSavingRef = React.useRef(voiceSaving);
  voiceSavingRef.current = voiceSaving;
  const voiceTurnSendingRef = React.useRef(voiceTurnSending);
  voiceTurnSendingRef.current = voiceTurnSending;
  // The idle stand-in until voice is first opened, then the live call. The
  // call bar and its notices arrive with it (`voiceUi`).
  const { voice: realtimeVoice, ui: voiceUi, load: loadVoice, engine: voiceEngine } = useLazyRealtimeVoice();
  const realtimeVoiceRef = React.useRef(realtimeVoice);
  realtimeVoiceRef.current = realtimeVoice;
  const voiceOpenRef = React.useRef(voiceOpen);
  voiceOpenRef.current = voiceOpen;
  const voiceSessionIdRef = React.useRef<string | null>(null);
  const voiceUnloadPayloadRef = React.useRef<string | null>(null);
  const voiceSaveDetachedRef = React.useRef(false);
  const [shareOpen, setShareOpen] = React.useState(false);
  // Sticky composer toggles live in AppProvider so they survive ChatView remounts
  // (e.g. the new-chat → /chat/[id] navigation after the first reply) and refreshes.
  const webSearchEnabled = composerPrefs.webSearch;
  const reasoningEffort =
    deepLinkReasoningActive && initialReasoningEffort !== undefined
      ? initialReasoningEffort
      : composerPrefs.reasoningEffort;
  const fastMode = composerPrefs.fastMode;
  const ultraFast = composerPrefs.ultraFast;
  const proMode = composerPrefs.proMode;
  const setWebSearchEnabled = React.useCallback((v: boolean) => setComposerPrefs({ webSearch: v }), [setComposerPrefs]);
  // Fast and Ultrafast are two premiums for the same thing: choosing one
  // clears the other, so a request never asks for both.
  const setFastMode = React.useCallback((v: boolean) => setComposerPrefs(v ? { fastMode: true, ultraFast: false } : { fastMode: false }), [setComposerPrefs]);
  const setUltraFast = React.useCallback((v: boolean) => setComposerPrefs(v ? { ultraFast: true, fastMode: false } : { ultraFast: false }), [setComposerPrefs]);
  const setProMode = React.useCallback((v: boolean) => setComposerPrefs({ proMode: v }), [setComposerPrefs]);
  const setReasoningEffort = React.useCallback(
    (e: ReasoningEffort | null) => {
      setDeepLinkReasoningActive(false);
      setComposerPrefs({ reasoningEffort: e });
    },
    [setComposerPrefs]
  );
  // Persist deep-link reasoning into sticky prefs so the /chat → /chat/[id]
  // remount keeps the same effort without needing the query string again.
  React.useEffect(() => {
    if (!deepLinkReasoningActive || initialReasoningEffort === undefined) return;
    setComposerPrefs({ reasoningEffort: initialReasoningEffort });
  }, [deepLinkReasoningActive, initialReasoningEffort, setComposerPrefs]);
  // Tool connectors (GitHub/Figma…) enabled for the next message.
  // Seeded from the conversation's persisted set so connectors turned on earlier
  // stay on across sends, remounts (the post-first-message /chat/[id] redirect),
  // and reopening the chat later — no re-toggling per prompt.
  const [enabledConnectors, setEnabledConnectors] = React.useState<string[]>(initialConnectors ?? []);
  const toggleConnector = React.useCallback(
    (id: string) => setEnabledConnectors((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])),
    []
  );
  // Prompt-intent auto-enable: only adds (never removes). One cap, shared with
  // the composer and the detector (connector-intent.ts) — a literal here had
  // already drifted from it once.
  const enableConnectors = React.useCallback((ids: string[]) => {
    if (!ids.length) return;
    setEnabledConnectors((prev) => {
      const next = [...prev];
      for (const id of ids) {
        if (next.includes(id)) continue;
        if (next.length >= MAX_CHAT_CONNECTORS) break;
        next.push(id);
      }
      return next;
    });
  }, []);
  const [privateMode, setPrivateMode] = React.useState(false);
  // One in-memory draft through the landing → dock handoff. A new route or
  // privacy mode creates a separate session; incognito never uses storage.
  const composerDraftSession = React.useMemo(
    () => createComposerDraftSession(`${privateMode ? "private" : "saved"}:${conversationId ?? "new"}`),
    [conversationId, privateMode],
  );
  /*
   * The control that switches incognito leaves with the mode it switched: the
   * header toggle unmounts with the title row, and the incognito band's close
   * goes inert as the band folds. Focus went to <body> both ways, so a
   * keyboard user's next Tab started over at the top of the page. Hand it to
   * the counterpart instead, and only when it was actually lost.
   */
  const incognitoBandRef = React.useRef<HTMLDivElement>(null);
  const leaveIncognitoRef = React.useRef<HTMLButtonElement>(null);
  const privateModeShownRef = React.useRef(privateMode);
  React.useEffect(() => {
    if (privateModeShownRef.current === privateMode) return;
    privateModeShownRef.current = privateMode;
    const active = document.activeElement;
    const lost = !active || active === document.body || !!incognitoBandRef.current?.contains(active);
    if (!lost) return;
    if (privateMode) {
      leaveIncognitoRef.current?.focus({ preventScroll: true });
    } else {
      layoutRef.current?.querySelector<HTMLElement>("[data-incognito-toggle]")?.focus({ preventScroll: true });
    }
  }, [privateMode]);
  React.useEffect(() => {
    window.dispatchEvent(new CustomEvent("juno:incognito", { detail: privateMode }));
    if (privateMode) {
      document.documentElement.setAttribute("data-private-mode", "true");
    } else {
      document.documentElement.removeAttribute("data-private-mode");
    }
    return () => {
      document.documentElement.removeAttribute("data-private-mode");
    };
  }, [privateMode]);
  /**
   * Tell the shell incognito is over when this view goes away.
   *
   * `data-private-mode` is dropped by the cleanup above, but the EVENT was not,
   * and the Chat/Work switcher in the shell outlives this component — it is
   * rendered by AppShell for /chat and /work alike. So leaving an incognito chat
   * by any door that is not the toggle (the sidebar, the command palette, a
   * link) left the switcher mirroring a private mode that no longer existed:
   * dimmed and unavailable on /work, with nothing on that route able to correct
   * it. Its own dedicated effect rather than a line in the cleanup above, which
   * runs on every toggle and would announce a false the very next line retracts.
   */
  React.useEffect(
    () => () => {
      window.dispatchEvent(new CustomEvent("juno:incognito", { detail: false }));
    },
    []
  );
  // Set when this view is an unsaved branch forked from another conversation.
  const [forkedFrom, setForkedFrom] = React.useState<{ title: string; count: number } | null>(null);
  // The project this chat belongs to. For a brand-new chat it's the target the
  // first message will be created in; for an existing chat, changes are PATCHed.
  const [activeProjectId, setActiveProjectId] = React.useState<string | null>(projectId ?? null);
  // Resolved name for the scope indicator (ChatView only holds the id).
  const [projectMeta, setProjectMeta] = React.useState<{ id: string; name: string } | null>(null);
  const localGenerationSeenRef = React.useRef(false);
  const scheduleAutoTitleRef = React.useRef<(phase: AutoTitlePhase, delay?: number) => void>(() => {});
  // The task hook is created below the chat hook (it follows the conversation
  // id the chat hook learns), so the stream reaches it through a ref.
  const adoptWorkRef = React.useRef<(session: ClientWorkSession) => void>(() => {});
  // Tracks whether the last turn ended via Stop so auto-drain never fires after
  // a manual cancel.
  const manualStopRef = React.useRef(false);
  const lastFinishReasonRef = React.useRef<ClientMessage["finishReason"] | null>(null);

  React.useEffect(() => {
    setActiveConversationId(conversationId);
  }, [conversationId, setActiveConversationId]);

  // The composer's task mode reaches the request through a getter: the hook
  // that holds it follows the conversation id this chat learns from useChat.
  const taskModeRef = React.useRef<ChatTaskMode | null>(null);
  const readTaskMode = React.useCallback(() => taskModeRef.current, []);
  // "Memory off for this chat" reaches the request, the new chat's sidebar row
  // and a voice call the same way, for the same reason.
  const chatMemoryOffRef = React.useRef(false);
  const readMemoryOff = React.useCallback(() => chatMemoryOffRef.current, []);

  const chat = useChat({
    conversationId,
    initialMessages,
    initialHistory,
    initialArtifacts,
    model,
    projectId: activeProjectId ?? undefined,
    webSearch: webSearchEnabled,
    reasoningEffort: reasoningEffort ?? undefined,
    fastMode,
    ultraFast,
    proMode,
    connectors: enabledConnectors,
    taskApprovalMode: readTaskMode,
    memoryOff: readMemoryOff,
    privateMode,
    onQuota: setQuota,
    onTitle: (id, title, titleSource) => updateConversation(id, { title, titleSource: titleSource ?? "ai" }),
    onMeta: ({ conversationId: id, title, titleSource, isNew }) => {
      localGenerationSeenRef.current = true;
      if (isNew) {
        // Don't navigate mid-stream (it would remount and drop the stream).
        // Remember the id; we switch to /chat/[id] once the reply completes.
        createdIdRef.current = id;
        ownedConversationIdRef.current = id;
        setActiveConversationId(id);
        if (typeof window !== "undefined") {
          window.history.replaceState(null, "", `/chat/${id}`);
          window.__junoSoftRoutePath = `/chat/${id}`;
        }
        const convo: ClientConversation = {
          id,
          title,
          titleSource,
          model,
          kind: "chat",
          pinned: false,
          folderId: null,
          projectId: activeProjectId ?? null,
          activeConnectors: enabledConnectors,
          memoryOff: chatMemoryOffRef.current,
          lastMessageAt: new Date().toISOString(),
          createdAt: new Date().toISOString(),
        };
        upsertConversation(convo);
      } else {
        updateConversation(id, { title, titleSource, lastMessageAt: new Date().toISOString() });
      }
    },
    onDone: (_assistant, meta) => {
      lastFinishReasonRef.current = meta?.finishReason ?? null;
      const id = createdIdRef.current ?? conversationId;
      // Settings › Notifications: a system notification and/or chime when the
      // reply finished while the reader was in another tab or app.
      if (meta?.finishReason !== "user_stopped") {
        announceReplyFinished(meta?.title ?? "Open the chat to read it.");
      }
      if (!privateMode && id && meta?.title) {
        updateConversation(id, { title: meta.title, lastMessageAt: new Date().toISOString() });
      }
      if (!privateMode && id) {
        scheduleAutoTitleRef.current(meta?.finishReason === "user_stopped" ? "stopped" : "completed", 80);
      }
      if (meta?.projectId && meta.projectName) {
        window.dispatchEvent(new CustomEvent("projects:sync"));
      }
      // First reply of a brand-new chat finished and is persisted — sync the
      // address bar without a destructive Next.js App Router remount.
      if (privateMode) return;
      if (conversationId === null && createdIdRef.current) {
        const id = createdIdRef.current;
        createdIdRef.current = null;
        if (typeof window !== "undefined") {
          window.history.replaceState(null, "", `/chat/${id}`);
          window.__junoSoftRoutePath = `/chat/${id}`;
        }
      }
    },
    onWorkStarted: (session) => {
      // The model started a task from this turn. Drawn at once rather than on
      // the next discovery poll, and every other Work surface (the sidebar's
      // list, an open task page) is told to refetch.
      adoptWorkRef.current(session);
      window.dispatchEvent(new CustomEvent(WORK_SYNC_EVENT));
    },
    onMemoryUpdated: (write) => {
      setMemoryNotice((previous) => ({ key: (previous?.key ?? 0) + 1, write }));
    },
  });
  // A paged conversation (lib/chat/history-page.ts): how much of it is here,
  // and the reader for the rest.
  const { history: chatHistory, loadOlderMessages } = chat;

  // A FAILED first generation still leaves a real conversation behind: the
  // server creates it before streaming, onMeta puts it in the sidebar, and the
  // messages are persisted. Sync the URL seamlessly without unmounting the SPA.
  React.useEffect(() => {
    if (privateMode || chat.status !== "error" || conversationId !== null) return;
    const id = createdIdRef.current;
    if (!id) return;
    createdIdRef.current = null;
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", `/chat/${id}`);
      window.__junoSoftRoutePath = `/chat/${id}`;
    }
  }, [chat.status, privateMode, conversationId]);

  // The route's own id first. `activeConversationId` is app-wide state that a
  // mount effect updates, so on the first render after moving from thread A to
  // thread B it still names A — and every per-conversation read below (research
  // run, tasks) fired once for A and again for B (measured: 3 wasted requests
  // per conversation switch). It only adds information for a chat created in
  // this view, where the route id is null — and then only when it names the
  // chat this view created, not the thread the reader just left (/chat/B →
  // /chat used to read B's research run and tasks once more on the way in).
  const currentConversationId =
    conversationId ??
    (activeConversationId && activeConversationId === ownedConversationIdRef.current ? activeConversationId : createdIdRef.current);

  // How often a task this chat starts stops to ask (G15). Offered where a
  // turn can start a task at all: a saved chat on a plan with agents.
  const tasksPossible = !privateMode && PLANS[quota.plan].agents;
  const taskMode = useConversationTaskMode(currentConversationId, tasksPossible);
  React.useEffect(() => {
    taskModeRef.current = tasksPossible ? taskMode.chosen : null;
  }, [taskMode.chosen, tasksPossible]);
  // Memoised like the composer's other props: the composer is `React.memo`, and
  // a fresh element on every streamed token would re-render it for each one.
  const taskModeControl = React.useMemo(
    () =>
      tasksPossible ? (
        <TaskModeChip
          chosen={taskMode.chosen}
          effective={taskMode.effective}
          narrowedBy={taskMode.narrowedBy}
          onChange={taskMode.change}
        />
      ) : undefined,
    [tasksPossible, taskMode.chosen, taskMode.effective, taskMode.narrowedBy, taskMode.change],
  );

  // "Memory off for this chat" (src/lib/chat/memory-off.ts): the composer's +
  // and the header's More menu flip it, the header and the dock's footnote
  // say so. Never in incognito, which keeps out of memory already and writes
  // no row to keep a switch on.
  const knownMemoryOff = currentConversationId
    ? conversations.find((c) => c.id === currentConversationId)?.memoryOff
    : undefined;
  // Only while the server lets the switch be set (CHAT_MEMORY_OFF_ENABLED):
  // off, nothing is read or drawn and the + Memory row is the account's again.
  const chatMemoryAvailable = features.chatMemoryOff === true && !privateMode;
  const chatMemorySwitch = useConversationMemory(
    chatMemoryAvailable ? currentConversationId : null,
    chatMemoryAvailable,
    knownMemoryOff,
    // The id arrived while this view's route names no chat: it made it.
    conversationId === null,
  );
  const chatMemoryOff = chatMemorySwitch.off;
  const changeChatMemorySwitch = chatMemorySwitch.change;
  React.useEffect(() => {
    chatMemoryOffRef.current = chatMemoryOff;
  }, [chatMemoryOff]);
  const chatMemory = React.useMemo(
    () =>
      !chatMemoryAvailable
        ? undefined
        : {
            off: chatMemoryOff,
            onChange: (off: boolean) => {
              changeChatMemorySwitch(off);
              // The sidebar's row too, so coming back to this chat shows the
              // switch it was left at before the read answers.
              if (currentConversationId) updateConversation(currentConversationId, { memoryOff: off });
            },
          },
    [chatMemoryAvailable, chatMemoryOff, changeChatMemorySwitch, currentConversationId, updateConversation],
  );

  // A room: who answers each message, and the bounded follow-up turns the
  // server planned. Null in every other chat (nothing is fetched for them).
  const room = useRoom({
    conversationId,
    initialRoom: initialRoom ?? null,
    privateMode,
    busy: chat.isBusy,
    continueRoomTurn: chat.continueRoomTurn,
  });
  const roomSpeakers = room.speakers;
  const roomLive = room.live;
  const roomSpeakerFor = React.useCallback(
    (message: ChatMessage, isLast: boolean) =>
      roomSpeakers.get(message.id) ?? (isLast && message.streaming ? roomLive : null),
    [roomSpeakers, roomLive]
  );

  /**
   * The durable research run attached to this conversation, if there is one.
   *
   * Owned here rather than inside ResearchRunPanel because two components now
   * read the same row: the panel draws it, and the composer steers and stops it.
   * One hook, one event cursor — see use-conversation-run.ts. Never in
   * incognito: that mode writes no rows to point at.
   */
  const research = useConversationResearch(privateMode ? null : currentConversationId, privateMode ? undefined : initialResearchRun);
  const researchSteering = research.steering;
  const [researchGuideMode, setResearchGuideMode] = React.useState<GuideMode>("ask");
  React.useEffect(() => setResearchGuideMode("ask"), [research.runId]);
  const guidingResearch = researchSteering?.accepting && researchGuideMode === "guide";

  /**
   * Every task on this conversation: the person's, a routine that fired in a
   * crew member's thread, a hand-off it took. Each draws its own card, which
   * follows its own task (one stream, one cursor per task) and reports it here,
   * because the composer answers or steers ONE of them (`composerTaskId`: the
   * one waiting on the person, else the newest live one) and the face in a
   * crew member's thread reads all of them. Never in incognito, which writes no
   * rows for a `WorkSession.conversationId` to point at.
   */
  const workTasks = useConversationWorkSessions(privateMode ? null : currentConversationId);
  // Messages to and from the person's other conversations, as compact rows,
  // and the reply this chat owes one of them (src/lib/cross-conversation).
  const crossMessages = useCrossMessages(currentConversationId, {
    busy: chat.isBusy,
    privateMode,
    continueCrossReply: chat.continueCrossReply,
  });
  adoptWorkRef.current = workTasks.adopt;
  const [taskWork, setTaskWork] = React.useState<Record<string, ConversationWork>>({});
  const reportTask = React.useCallback((id: string, next: ConversationWork | null) => {
    setTaskWork((current) => {
      if (next === null) {
        if (!(id in current)) return current;
        const rest = { ...current };
        delete rest[id];
        return rest;
      }
      return current[id] === next ? current : { ...current, [id]: next };
    });
  }, []);
  // Each task as the freshest read has it: the card's stream when it has
  // spoken, else the row discovery found.
  const taskSessions = React.useMemo(
    () => workTasks.sessions.map((session) => taskWork[session.id]?.session ?? session),
    [workTasks.sessions, taskWork]
  );
  const liveTaskCount = taskSessions.filter((session) => !isTerminalStatus(session.status)).length;
  const composerTask = React.useMemo<ConversationWork | null>(() => {
    const reports = workTasks.sessions.flatMap((row) => {
      const followed = taskWork[row.id];
      const session = followed?.session;
      if (!followed || !session) return [];
      return [
        {
          sessionId: session.id,
          createdAt: session.createdAt,
          live: !isTerminalStatus(session.status),
          waiting: followed.questions.length > 0 || followed.openApprovals.length > 0 || session.needsAttention,
        },
      ];
    });
    const id = composerTaskId(reports);
    return id ? taskWork[id] ?? null : null;
  }, [workTasks.sessions, taskWork]);
  const workSteering = composerTask?.steering ?? null;

  const latestConversationsRef = React.useRef(conversations);
  const latestMessagesRef = React.useRef(chat.messages);
  const titleDebounceRef = React.useRef<number | null>(null);
  const titleRequestSeqRef = React.useRef(0);
  const titlePhaseMapRef = React.useRef<Map<string, Set<AutoTitlePhase>>>(new Map());

  React.useEffect(() => {
    latestConversationsRef.current = conversations;
  }, [conversations]);

  React.useEffect(() => {
    latestMessagesRef.current = chat.messages;
  }, [chat.messages]);

  // Navigation/page-close fallback. The normal End button awaits the same
  // idempotent endpoint; sendBeacon protects finalized turns when the view is
  // torn down before that interaction can happen.
  React.useEffect(() => {
    // Once End is pressed, keep the exact payload available until the explicit
    // save succeeds (or the user discards it). Unmount/new-chat can then retry
    // the same idempotent session with sendBeacon instead of losing the turn.
    if (!voiceOpen) return;
    if (privateMode || !voiceSessionIdRef.current) {
      voiceUnloadPayloadRef.current = null;
      return;
    }
    const turns = realtimeVoice.transcript
      .filter((line) => line.text.trim())
      .map((line) => ({
        role: line.role === "assistant" ? "ASSISTANT" : "USER",
        content: line.text,
        attachmentIds: line.attachments.map((attachment) => attachment.id),
        // The exchange this line belongs to. The route stamps createdAt from
        // it, so a reload replays the conversation as it was spoken rather
        // than as the array happened to be built.
        turn: line.turn,
      }));
    voiceUnloadPayloadRef.current = turns.length
      ? JSON.stringify({
          sessionId: voiceSessionIdRef.current,
          conversationId: currentConversationId,
          model,
          projectId: activeProjectId,
          connectors: enabledConnectors,
          ...(chatMemoryOffRef.current ? { memoryOff: true } : {}),
          turns,
        })
      : null;
  }, [activeProjectId, currentConversationId, enabledConnectors, model, privateMode, realtimeVoice.transcript, voiceOpen]);

  React.useEffect(
    () => () => {
      voiceSaveDetachedRef.current = true;
      const payload = voiceUnloadPayloadRef.current;
      if (!payload || typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") return;
      navigator.sendBeacon("/api/voice/transcript", new Blob([payload], { type: "application/json" }));
    },
    []
  );

  const runAutoTitle = React.useCallback(
    async (phase: AutoTitlePhase) => {
      const id = currentConversationId;
      if (!id || privateMode) return;
      const latest = latestConversationsRef.current.find((c) => c.id === id);
      if (latest?.titleSource === "manual") return;
      const messages = titleMessages(latestMessagesRef.current);
      if (!messages.some((m) => m.role === "USER")) return;

      const requestId = ++titleRequestSeqRef.current;
      try {
        const res = await fetch(`/api/conversations/${id}/title`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phase, messages }),
        });
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as
          | { title?: unknown; titleSource?: unknown; projectId?: unknown; projectName?: unknown }
          | null;
        if (requestId !== titleRequestSeqRef.current || !data || typeof data.title !== "string") return;

        const current = latestConversationsRef.current.find((c) => c.id === id);
        if (!current || current.titleSource === "manual") return;
        const titleSource: TitleSource =
          data.titleSource === "default" || data.titleSource === "manual" || data.titleSource === "ai" ? data.titleSource : "ai";
        if (data.title && (data.title !== current.title || titleSource !== current.titleSource)) {
          updateConversation(id, { title: data.title, titleSource });
        }
        if (typeof data.projectId === "string" && typeof data.projectName === "string" && data.projectName) {
          window.dispatchEvent(new CustomEvent("projects:sync"));
        } else if (typeof data.projectId === "string") {
          window.setTimeout(() => window.dispatchEvent(new CustomEvent("projects:sync")), 1800);
        }
      } catch {
        // Title generation is best-effort and must never affect the active stream.
      }
    },
    [currentConversationId, privateMode, updateConversation]
  );

  const scheduleAutoTitle = React.useCallback(
    (phase: AutoTitlePhase, delay = 240) => {
      const id = currentConversationId;
      if (!id || privateMode) return;
      const latest = latestConversationsRef.current.find((c) => c.id === id);
      if (latest?.titleSource === "manual") return;
      if (!localGenerationSeenRef.current && latest?.titleSource !== "default") return;
      const phases = titlePhaseMapRef.current.get(id) ?? new Set<AutoTitlePhase>();
      if (phases.has(phase)) return;
      phases.add(phase);
      titlePhaseMapRef.current.set(id, phases);
      if (titleDebounceRef.current != null) window.clearTimeout(titleDebounceRef.current);
      titleDebounceRef.current = window.setTimeout(() => {
        titleDebounceRef.current = null;
        void runAutoTitle(phase);
      }, delay);
    },
    [currentConversationId, privateMode, runAutoTitle]
  );

  React.useEffect(() => {
    scheduleAutoTitleRef.current = scheduleAutoTitle;
  }, [scheduleAutoTitle]);

  React.useEffect(() => {
    if (!currentConversationId || privateMode) return;
    if (chat.messages.some((m) => m.role === "USER" && m.content.trim())) scheduleAutoTitle("first_user", 160);
    // Keyed on messages.LENGTH, not the array: titling should fire when a turn
    // is added, not on every streamed delta that replaces the array identity.
    // chat.messages is read for its current contents at that moment.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.messages.length, currentConversationId, privateMode, scheduleAutoTitle]);

  React.useEffect(() => {
    if (!currentConversationId || privateMode) return;
    if (chat.status === "thinking") scheduleAutoTitle("thinking", 240);
    if (chat.status === "writing") {
      const latestAssistant = [...chat.messages].reverse().find((m) => m.role === "ASSISTANT");
      if ((latestAssistant?.content.length ?? 0) >= 24) scheduleAutoTitle("writing", 360);
    }
    if (chat.status === "idle") {
      const latestAssistant = [...chat.messages].reverse().find((m) => m.role === "ASSISTANT");
      if (latestAssistant && !latestAssistant.streaming && (latestAssistant.content || latestAssistant.reasoning)) {
        scheduleAutoTitle(latestAssistant.finishReason === "user_stopped" ? "stopped" : "completed", 420);
      }
    }
    // Same reason as above: chat.messages is read fresh inside, but re-running
    // on every delta would re-schedule the title on each streamed character.
    // The status edge and the turn count are the real triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chat.status, chat.messages.length, currentConversationId, privateMode, scheduleAutoTitle]);

  React.useEffect(() => {
    return () => {
      if (titleDebounceRef.current != null) window.clearTimeout(titleDebounceRef.current);
      titleRequestSeqRef.current += 1;
    };
  }, []);

  /*
   * Leaving an incognito chat that has something in it asks first
   * (incognito-leave.ts, spec §6.1). Every in-app door goes through
   * `askBeforeLeavingIncognito`: New chat (the `juno:new-chat` event below),
   * the band's Leave incognito, the header toggle, and a link click (the
   * capture listener after `exitPrivateMode`). The doors read the live state
   * from a ref, so a long-lived listener never decides on an old render's.
   * `leavingIncognitoRef` is up while a leave runs: ending the chat fires
   * `juno:new-chat` itself, and that must not ask a second time.
   */
  const [leaveIncognito, setLeaveIncognito] = React.useState<{ proceed: () => void } | null>(null);
  const incognitoGuardRef = React.useRef({ privateMode, hasContent: false });
  incognitoGuardRef.current = { privateMode, hasContent: chat.messages.length > 0 };
  const leavingIncognitoRef = React.useRef(false);
  const askBeforeLeavingIncognito = React.useCallback((proceed: () => void) => {
    const guard = incognitoGuardRef.current;
    const ask = incognitoLeaveNeedsConfirm({
      privateMode: guard.privateMode,
      hasContent: guard.hasContent,
      suppressed: incognitoLeaveConfirmOff(),
    });
    if (leavingIncognitoRef.current || !ask) {
      proceed();
      return;
    }
    setLeaveIncognito({ proceed });
  }, []);

  // When the sidebar (or any other UI) fires "juno:new-chat", reset the
  // ChatView even if the URL didn't change (Next.js ignores push to the
  // same route, so the component won't remount on its own).
  React.useEffect(() => {
    const reset = () => {
      if (voiceSavingRef.current) voiceSaveDetachedRef.current = true;
      const payload = voiceUnloadPayloadRef.current;
      if (payload && typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon("/api/voice/transcript", new Blob([payload], { type: "application/json" }));
      }
      if (voiceOpenRef.current) {
        realtimeVoiceRef.current.end();
        setVoiceOpen(false);
      }
      realtimeVoiceRef.current.clearTranscript();
      voiceSessionIdRef.current = null;
      voiceUnloadPayloadRef.current = null;
      setVoiceSaveError(null);
      setVoiceTurnSending(false);
      createdIdRef.current = null;
      ownedConversationIdRef.current = null;
      localGenerationSeenRef.current = false;
      forkPayloadRef.current = null;
      chat.reset();
      setOpenArtifactId(null);
      setComposerQuote(null);
      setFullscreen(false);
      setPrivateMode(false);
      setForkedFrom(null);
      setEnabledConnectors([]);
      setActiveProjectId(null);
      setProjectMeta(null);
      setActiveConversationId(null);
    };
    // A non-empty incognito chat asks before New chat ends it.
    const handler = () => askBeforeLeavingIncognito(reset);
    window.addEventListener("juno:new-chat", handler);
    return () => window.removeEventListener("juno:new-chat", handler);
    // chat.reset is stable (useCallback with no deps); safe to omit from deps
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askBeforeLeavingIncognito, setActiveConversationId]);

  /** Ends incognito and goes to `destination` (a new chat unless a link said otherwise). */
  const exitPrivateMode = React.useCallback((destination: string = "/chat") => {
    setPrivateMode(false);
    setForkedFrom(null);
    chat.reset();
    setActiveConversationId(null);
    createdIdRef.current = null;
    ownedConversationIdRef.current = null;
    forkPayloadRef.current = null;
    setOpenArtifactId(null);
    setComposerQuote(null);
    setFullscreen(false);
    document.documentElement.removeAttribute("data-private-mode");
    router.push(destination);
    if (destination !== "/chat") return;
    // This IS the leave, already answered: the reset it fires never asks.
    // It also restores focus to the privacy control, so the home must not
    // take it as a New chat press and pull focus back on the next frame.
    leavingIncognitoRef.current = true;
    try {
      window.dispatchEvent(new CustomEvent("juno:new-chat", { detail: { focusComposer: false } }));
    } finally {
      leavingIncognitoRef.current = false;
    }
  }, [chat, router, setActiveConversationId]);

  /*
   * A link that leaves the page (a sidebar row, the product switch, a link in
   * an answer) asks too, while a non-empty incognito chat is open. Captured on
   * the window before the link's own handler and Next's router see the click;
   * a modified click, a new tab, a download or another site goes through
   * untouched (`inAppLeaveHref`).
   */
  const incognitoHasContent = privateMode && chat.messages.length > 0;
  React.useEffect(() => {
    if (!incognitoHasContent) return;
    const onClick = (event: MouseEvent) => {
      if (leavingIncognitoRef.current) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement) || anchor.closest("[data-incognito-leave]")) return;
      const href = inAppLeaveHref(
        event,
        { href: anchor.getAttribute("href"), target: anchor.getAttribute("target"), download: anchor.hasAttribute("download") },
        window.location
      );
      if (!href || incognitoLeaveConfirmOff()) return;
      event.preventDefault();
      event.stopPropagation();
      setLeaveIncognito({ proceed: () => exitPrivateMode(href) });
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [exitPrivateMode, incognitoHasContent]);

  const togglePrivateMode = React.useCallback(() => {
    if (chat.isBusy || voiceOpen || voiceSaving || voiceSaveError || voiceTurnSending) return;
    if (privateMode) {
      askBeforeLeavingIncognito(() => exitPrivateMode());
      return;
    }
    const next = true;
    createdIdRef.current = null;
    ownedConversationIdRef.current = null;
    forkPayloadRef.current = null;
    setPrivateMode(next);
    setForkedFrom(null);
    chat.reset();
    setActiveConversationId(null);
    setOpenArtifactId(null);
    setComposerQuote(null);
    setFullscreen(false);
    // Connectors reach third-party servers, so never carry them into incognito.
    setEnabledConnectors([]);
    if (conversationId) router.push("/chat");
  }, [askBeforeLeavingIncognito, chat, conversationId, exitPrivateMode, privateMode, router, setActiveConversationId, voiceOpen, voiceSaveError, voiceSaving, voiceTurnSending]);

  // Pick (or clear) the project for this chat. Existing chat → PATCH immediately;
  // brand-new chat → remember it so the first message is created in that project.
  //
  // Branches on the LIVE id, not the `conversationId` prop. A chat started on
  // /chat keeps a null prop for its whole session (the URL is only
  // replaceState'd once the first reply lands), so a pick made after that
  // reply used to take the brand-new branch, toast "will be saved to the
  // project", and PATCH nothing — and useChat only forwards `projectId` on the
  // request that CREATES a conversation. The pick was simply dropped.
  const handlePickProject = React.useCallback(
    async (pid: string | null) => {
      if (currentConversationId) {
        const prev = activeProjectId;
        setActiveProjectId(pid);
        try {
          const res = await fetch(`/api/conversations/${currentConversationId}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ projectId: pid }),
          });
          if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? "Couldn’t update project.");
          toast.success(pid ? "Added to project." : "Removed from project.");
        } catch (err) {
          setActiveProjectId(prev);
          toast.error(err instanceof Error ? err.message : "Couldn’t update project.");
        }
      } else {
        setActiveProjectId(pid);
        if (pid) toast.success("This chat will be saved to the project.");
      }
    },
    [currentConversationId, activeProjectId]
  );

  // Resolve the project name for the scope indicator whenever the id changes.
  React.useEffect(() => {
    if (!activeProjectId) {
      setProjectMeta(null);
      return;
    }
    if (projectMeta?.id === activeProjectId) return;
    let cancelled = false;
    // The sidebar has almost always read this list already; reuse it.
    cachedJson<{ projects?: { id: string; name: string }[] }>("/api/projects")
      .catch(() => null)
      .then((d) => {
        if (cancelled) return;
        const p = ((d?.projects ?? []) as { id: string; name: string }[]).find((x) => x.id === activeProjectId);
        setProjectMeta(p ? { id: p.id, name: p.name } : null);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activeProjectId, projectMeta?.id]);

  // Seed a forked branch: private-mode transport + the sliced transcript.
  const applyFork = React.useCallback(
    (payload: ForkPayload) => {
      createdIdRef.current = null;
      ownedConversationIdRef.current = null;
      setPrivateMode(true);
      setEnabledConnectors([]);
      setOpenArtifactId(null);
      setComposerQuote(null);
      setFullscreen(false);
      chat.setMessages(
        payload.messages.map((m) => ({ ...m, streaming: false, pending: false }))
      );
      setForkedFrom({ title: payload.title, count: payload.messages.length });
    },
    // chat.setMessages is a stable state setter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handleFork = React.useCallback(
    async (messageId: string) => {
      if (chat.isBusy) return;
      // A fork carries the transcript up to the message, so the part of it
      // still on the server comes first.
      const transcript = chatHistory.hasOlder ? await loadOlderMessages({ all: true }) : chat.messages;
      if (!transcript) {
        toast.error("Couldn’t fork. The start of this chat didn’t load.");
        return;
      }
      const idx = transcript.findIndex((m) => m.id === messageId);
      if (idx === -1) return;
      const sliced = transcript
        .slice(0, idx + 1)
        .filter((m) => !m.error && (m.role === "USER" || m.role === "ASSISTANT") && m.content.trim())
        .map(({ streaming: _s, pending: _p, error: _e, ...m }) => m as ClientMessage);
      if (sliced.length === 0) return;
      const title = conversations.find((c) => c.id === currentConversationId)?.title ?? "this chat";
      const payload: ForkPayload = { title, messages: sliced };
      if (conversationId) {
        try {
          sessionStorage.setItem(FORK_STORAGE_KEY, JSON.stringify(payload));
        } catch {
          toast.error("Couldn’t fork. The transcript is too large to carry over.");
          return;
        }
        router.push("/chat");
      } else {
        applyFork(payload);
      }
      toast.success(`Forked from message ${idx + 1}`);
    },
    [applyFork, chat.isBusy, chat.messages, chatHistory.hasOlder, loadOlderMessages, conversationId, conversations, currentConversationId, router]
  );

  // Pick up a pending fork after navigating to the new-chat route. The payload
  // is kept in a ref and re-applied on every pass because useChat's own reset
  // effect (registered earlier, same deps) clears messages on each run — in
  // dev, StrictMode's double-invoke would otherwise wipe the seeded branch.
  const forkPayloadRef = React.useRef<ForkPayload | null>(null);
  React.useEffect(() => {
    if (conversationId !== null) return;
    if (!forkPayloadRef.current) {
      try {
        const raw = sessionStorage.getItem(FORK_STORAGE_KEY);
        if (!raw) return;
        sessionStorage.removeItem(FORK_STORAGE_KEY);
        const parsed = JSON.parse(raw) as ForkPayload;
        if (!parsed || !Array.isArray(parsed.messages) || parsed.messages.length === 0) return;
        forkPayloadRef.current = parsed;
      } catch {
        // A malformed stash should never block the new-chat page.
        return;
      }
    }
    applyFork(forkPayloadRef.current);
  }, [conversationId, applyFork]);

  // Auto-send a prompt passed via the URL (used when starting a chat from a project).
  const autoSentRef = React.useRef(false);
  React.useEffect(() => {
    if (initialPrompt && !autoSentRef.current) {
      autoSentRef.current = true;
      chat.send(initialPrompt, [], initialPromptResearch ? { deepResearch: true } : undefined);
      // Clear ?q= so a refresh doesn't resend. An agent's brand new thread keeps
      // its own path: the sentence from Agents home is that thread's first message.
      if (conversationId) {
        const url = new URL(window.location.href);
        url.searchParams.delete("q");
        window.history.replaceState({}, "", `${url.pathname}${url.search}${url.hash}`);
      } else {
        window.history.replaceState({}, "", "/chat");
        window.__junoSoftRoutePath = null;
      }
    }
    // Deliberately fires only on the prompt arriving. autoSentRef already makes
    // this once-only, and depending on `chat` would re-run it every time the
    // hook's identity changed — i.e. re-send the prompt mid-conversation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialPrompt]);

  /*
   * What this chat can OPEN: its artifacts minus Recently deleted.
   *
   * The transcript keeps the trashed ones — `chat.artifacts` still carries
   * them, so a card can say where its artifact went and offer it back — but
   * every way INTO an artifact reads this list instead: the canvas, the
   * `?artifact=` deep link, opening by identifier, and SessionOutputs. Each
   * route behind the canvas answers 404 for a trashed row, and a canvas that
   * cannot save is a trap. Deriving the canvas from it also closes one whose
   * artifact is trashed while it is open, the same self-heal the transcript
   * gets from `openArtifact` being derived at all.
   */
  const openableArtifacts = React.useMemo(
    () => liveArtifacts(chat.artifacts).filter((a) => !isPatchSessionIdentifier(a.identifier)),
    [chat.artifacts]
  );

  const openArtifact = React.useMemo(
    () => openableArtifacts.find((a) => a.id === openArtifactId) ?? null,
    [openableArtifacts, openArtifactId]
  );

  /*
   * The open artifact's new source while the streaming reply rewrites it, for
   * the canvas's live blueprint. Read from the reply's tail at most every
   * LIVE_SOURCE_INTERVAL_MS, so a token does not re-render the canvas.
   */
  const lastMessage = chat.messages[chat.messages.length - 1];
  const replyText = lastMessage?.role === "ASSISTANT" && lastMessage.streaming ? lastMessage.content : null;
  const openIdentifier = openArtifact?.identifier ?? null;
  const [canvasLiveSource, setCanvasLiveSource] = React.useState<LiveArtifactSource | null>(null);
  const liveSourceReadAt = React.useRef(0);
  React.useEffect(() => {
    const read = () => {
      liveSourceReadAt.current = performance.now();
      const open = replyText && openIdentifier ? parseStreamingArtifact(replyText) : null;
      setCanvasLiveSource(
        open && open.identifier === openIdentifier ? { content: open.content, type: open.type, language: open.language ?? null } : null
      );
    };
    const wait = replyText ? liveSourceReadAt.current + LIVE_SOURCE_INTERVAL_MS - performance.now() : 0;
    if (wait <= 0) {
      read();
      return;
    }
    const timer = window.setTimeout(read, wait);
    return () => window.clearTimeout(timer);
  }, [replyText, openIdentifier]);

  // Every file in the transcript, once each, in the order it arrived — the
  // viewer's switcher, and where the open file is looked up.
  const conversationFiles = React.useMemo(() => {
    const seen = new Set<string>();
    const out: ClientAttachment[] = [];
    for (const m of chat.messages) {
      for (const a of m.attachments) {
        if (seen.has(a.id)) continue;
        seen.add(a.id);
        out.push(a);
      }
    }
    return out;
  }, [chat.messages]);
  const openDocument = React.useMemo(
    () => conversationFiles.find((a) => a.id === openDocumentId) ?? null,
    [conversationFiles, openDocumentId]
  );

  // Unified Harness live technical stream + automatic Chat / Code / Work capability state.
  const foldedTechnical = React.useMemo(
    () => foldActivityStreamEvents(lastMessage?.activity),
    [lastMessage?.activity]
  );
  const streamedHarnessMeta = React.useMemo(() => {
    for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
      const m = chat.messages[i];
      if (m.role !== "ASSISTANT") continue;
      const meta = readUnifiedHarnessActivityMeta(m.activity);
      if (meta) return meta;
    }
    return null;
  }, [chat.messages]);
  const derivedUnifiedIntent = React.useMemo(() => {
    let lastUserIndex = -1;
    for (let i = chat.messages.length - 1; i >= 0; i -= 1) {
      if (chat.messages[i].role === "USER") {
        lastUserIndex = i;
        break;
      }
    }
    const lastUser = lastUserIndex >= 0 ? chat.messages[lastUserIndex] : undefined;
    const recentModes =
      lastUserIndex > 0
        ? extractRecentModesFromHistory(chat.messages.slice(0, lastUserIndex), { conversationKind })
        : [];
    return classifyUnifiedIntent({
      text: lastUser?.content ?? "",
      attachments: lastUser?.attachments,
      hasWorkspaceTarget: Boolean(codeWorkspacePath || codeWorkspaceKey || conversationKind === "code"),
      hasActivePatchSession: Boolean(patchSession),
      hasActiveSandbox: liveTaskCount > 0,
      recentModes,
      activeConnectorCount: enabledConnectors.length,
      conversationKind,
    });
  }, [
    chat.messages,
    codeWorkspaceKey,
    codeWorkspacePath,
    conversationKind,
    enabledConnectors.length,
    liveTaskCount,
    patchSession,
  ]);
  const unifiedModePill = React.useMemo(() => {
    if (streamedHarnessMeta && streamedHarnessMeta.mode !== "chat") {
      return formatUnifiedModePill({
        ...derivedUnifiedIntent,
        mode: streamedHarnessMeta.mode,
        harnessMode: streamedHarnessMeta.harnessMode,
        escalatedFrom: streamedHarnessMeta.escalatedFrom,
        suggestedPaneTab: streamedHarnessMeta.suggestedPaneTab,
        autoOpenPane: streamedHarnessMeta.autoOpenPane,
      });
    }
    return formatUnifiedModePill(derivedUnifiedIntent);
  }, [derivedUnifiedIntent, streamedHarnessMeta]);

  const hasWorkspacePaneContent = Boolean(
    patchSession || foldedTechnical.hasTechnicalContent || streamedHarnessMeta?.mode === "code"
  );
  const orbitMachineOpen = Boolean(
    agent &&
      !privateMode &&
      !openArtifact &&
      !openDocument &&
      !workspacePane.open &&
      (agentPanelTab === "machine" || agentPanelTab === "computer")
  );
  /** A panel holds the right column: the canvas, a file, the unified workspace pane, or the Orbit live machine pane. */
  const sidePanelOpen =
    !!openArtifact || !!openDocument || (workspacePane.open && hasWorkspacePaneContent) || orbitMachineOpen;

  // Reset patch workspace and auto-open gate when navigating across conversations,
  // then hydrate any persisted multi-file PatchSession for this conversation.
  const autoOpenedWorkspaceKeyRef = React.useRef<string | null>(null);
  const appliedStreamPatchIdsRef = React.useRef<Set<string>>(new Set());
  React.useEffect(() => {
    setPatchSession(null);
    autoOpenedWorkspaceKeyRef.current = null;
    appliedStreamPatchIdsRef.current = new Set();
    dispatchWorkspacePane({ type: "conversation_changed", conversationId });

    if (!conversationId || privateMode) return;
    let cancelled = false;
    void fetch(`/api/workspace/patch-sessions?conversationId=${encodeURIComponent(conversationId)}`, {
      cache: "no-store",
    })
      .then(async (res) => {
        if (!res.ok || cancelled) return;
        const data = (await res.json()) as { sessions?: PatchSession[] };
        const latest = data.sessions?.[0];
        if (!latest || cancelled) return;
        setPatchSession((cur) => cur ?? latest);
      })
      .catch(() => {
        /* Persisted patch-session hydration is best-effort. */
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, privateMode]);

  // Fold live streamed multi-file patch events (workspace_write_file / edit / delete)
  // directly into PatchSession in real time and auto-open WorkspaceRightPane cleanly.
  React.useEffect(() => {
    if (!lastMessage || lastMessage.role !== "ASSISTANT") return;
    if (foldedTechnical.patches.length === 0) return;

    const unseen = foldedTechnical.patches.filter((p) => !appliedStreamPatchIdsRef.current.has(p.callId));
    if (unseen.length > 0) {
      for (const p of unseen) appliedStreamPatchIdsRef.current.add(p.callId);
      const hasRichFilePayload = unseen.some((p) =>
        p.files.some((f) => typeof f.content === "string" || f.change === "delete" || f.diff.trim().length > 0)
      );
      if (hasRichFilePayload) {
        setPatchSession((cur) => {
          let next = cur;
          for (const patch of unseen) {
            next = applyStreamedPatchToSession(next, patch, {
              conversationId: currentConversationIdRef.current,
              messageId: lastMessage.id,
              defaultTitle: codeWorkspaceName || "Code Project",
            });
          }
          return next;
        });
      } else if (!patchSession) {
        const latestPatch = unseen[unseen.length - 1];
        const firstFile = latestPatch.files[0];
        const hydrated = lastMessage.content.includes("```")
          ? createPatchSessionFromMessage({
              conversationId: currentConversationIdRef.current,
              messageId: lastMessage.id,
              content: lastMessage.content,
              title: codeWorkspaceName || firstFile?.path || "Workspace",
            })
          : createPatchSessionFromCodeBlock({
              conversationId: currentConversationIdRef.current,
              messageId: lastMessage.id,
              code: firstFile?.diff || "",
              filename: firstFile?.path ?? "patch.diff",
              title: codeWorkspaceName || firstFile?.path || "Workspace",
            });
        setPatchSession(hydrated);
      }
    }
  }, [codeWorkspaceName, foldedTechnical.patches, lastMessage, patchSession]);

  // Auto-open WorkspaceRightPane cleanly on the right tab (`files` / `diff` / `terminal` / `preview`)
  // when a Code patch or Orbit sandbox/verification event streams in during a unified turn.
  React.useEffect(() => {
    if (privateMode || openArtifact || openDocument || thoughtOpenId || voiceOpen) return;
    if (!lastMessage || lastMessage.role !== "ASSISTANT") return;
    if (!splitEngaged(layoutRef.current)) return;

    const hasStreamedPatch = foldedTechnical.patches.length > 0;
    const hasStreamedVerification = foldedTechnical.verifications.length > 0;
    const hasModelCodeEscalation = Boolean(
      streamedHarnessMeta?.mode === "code" && streamedHarnessMeta.autoOpenPane
    );
    const hasOrbitAutoOpen = liveTaskCount > 0 && Boolean(streamedHarnessMeta?.autoOpenPane);
    if (!hasStreamedPatch && !hasStreamedVerification && !hasModelCodeEscalation && !hasOrbitAutoOpen) return;

    const turnKey = `${conversationId ?? "new"}:${lastMessage.id}`;
    if (autoOpenedWorkspaceKeyRef.current === turnKey) return;
    autoOpenedWorkspaceKeyRef.current = turnKey;

    if (hasStreamedPatch) {
      const latestPatch = foldedTechnical.patches[foldedTechnical.patches.length - 1];
      const firstFile = latestPatch.files[0];
      const isModifyDiff =
        firstFile?.change === "modify" && latestPatch.files.some((f) => f.diff.trim().length > 0);
      const nextFilePath: string | null = firstFile?.path ?? null;

      const targetTab: WorkspacePaneTab =
        isModifyDiff && !streamedHarnessMeta?.wantsProjectWorkspace
          ? "diff"
          : streamedHarnessMeta?.suggestedPaneTab === "terminal"
            ? "terminal"
            : "files";
      dispatchWorkspacePane({
        type: "open_workspace",
        tab: targetTab,
        filePath: nextFilePath,
        conversationId: currentConversationIdRef.current,
        focusReason: "code",
      });
      return;
    }

    if (hasModelCodeEscalation) {
      dispatchWorkspacePane({
        type: "open_workspace",
        tab: streamedHarnessMeta?.suggestedPaneTab ?? "files",
        conversationId: currentConversationIdRef.current,
        focusReason: "code",
      });
      return;
    }

    const targetTab: WorkspacePaneTab =
      streamedHarnessMeta?.suggestedPaneTab === "preview" ? "preview" : "terminal";
    dispatchWorkspacePane({
      type: "open_workspace",
      tab: targetTab,
      conversationId: currentConversationIdRef.current,
      focusReason: "code",
    });
  }, [
    codeWorkspaceName,
    conversationId,
    foldedTechnical.patches,
    foldedTechnical.verifications,
    lastMessage,
    liveTaskCount,
    openArtifact,
    openDocument,
    privateMode,
    streamedHarnessMeta,
    thoughtOpenId,
    voiceOpen,
  ]);

  const closeWorkspacePane = React.useCallback(() => {
    dispatchWorkspacePane({ type: "close" });
    setFullscreen(false);
  }, []);

  const currentConversationIdRef = React.useRef<string | null>(conversationId);
  const privateModeRef = React.useRef(false);

  const handlePromoteCodeBlock = React.useCallback(
    (req: PromoteCodeBlockRequest) => {
      if (voiceOpenRef.current && !splitEngaged(layoutRef.current)) {
        toast.error("End voice mode before opening the workspace on this screen.");
        return;
      }
      const convId = currentConversationIdRef.current;
      const local = createPatchSessionFromCodeBlock({
        conversationId: convId,
        code: req.code,
        language: req.language,
        filename: req.filename ?? null,
      });
      const firstPath = Object.keys(local.workingFiles)[0] ?? null;
      setPatchSession(local);
      setOpenArtifactId(null);
      setClosingArtifact(null);
      setOpenDocumentId(null);
      setClosingDocument(null);
      setThoughtOpenId(null);
      setClosingThoughtId(null);
      dispatchWorkspacePane({
        type: "open_workspace",
        tab: req.isDiff ? "diff" : "files",
        filePath: firstPath,
        conversationId: convId,
        focusReason: "code",
      });

      if (privateModeRef.current) return;
      void fetch("/api/artifacts/promote", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId: convId,
          filename: req.filename ?? firstPath,
          language: req.language,
          content: req.code,
          title: local.title,
        }),
      })
        .then(async (res) => {
          if (!res.ok) return;
          const data = (await res.json()) as { artifact?: ClientArtifact };
          if (!data.artifact) return;
          const promoted = data.artifact;
          chat.setArtifacts((prev) => [promoted, ...prev.filter((a) => a.id !== promoted.id)]);
          setPatchSession((cur) =>
            cur && cur.id === local.id
              ? {
                  ...cur,
                  targetKind: "artifact",
                  artifactId: promoted.id,
                  artifactIdentifier: promoted.identifier,
                }
              : cur
          );
        })
        .catch(() => {
          /* Local patch session stays fully usable even if persistence is offline. */
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  const handlePromoteMessage = React.useCallback((detail: { messageId?: string; content: string; title?: string }) => {
    if (voiceOpenRef.current && !splitEngaged(layoutRef.current)) {
      toast.error("End voice mode before opening the workspace on this screen.");
      return;
    }
    const convId = currentConversationIdRef.current;
    const local = createPatchSessionFromMessage({
      conversationId: convId,
      messageId: detail.messageId ?? null,
      content: detail.content,
      title: detail.title,
    });
    const firstPath = Object.keys(local.workingFiles)[0] ?? null;
    setPatchSession(local);
    setOpenArtifactId(null);
    setClosingArtifact(null);
    setOpenDocumentId(null);
    setClosingDocument(null);
    setThoughtOpenId(null);
    setClosingThoughtId(null);
    dispatchWorkspacePane({
      type: "open_workspace",
      tab: "files",
      filePath: firstPath,
      conversationId: convId,
      focusReason: "code",
    });

    if (privateModeRef.current) return;
    const files = Object.values(local.workingFiles).map((f) => ({
      path: f.path,
      language: f.language ?? null,
      content: f.content,
    }));
    void fetch("/api/workspace/patch-sessions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId: convId,
        sourceMessageId: detail.messageId ?? null,
        title: local.title,
        targetKind: "virtual_workspace",
        files,
      }),
    })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { session?: PatchSession };
        if (!data.session) return;
        setPatchSession((cur) => (cur && cur.id === local.id && !cur.dirty ? data.session! : cur));
      })
      .catch(() => {
        /* Local virtual patch session stays interactive offline. */
      });
  }, []);

  React.useEffect(() => {
    const onPromoteMsg = (event: Event) => {
      const detail = (event as CustomEvent<{ messageId?: string; content: string; title?: string }>).detail;
      if (detail && typeof detail.content === "string") handlePromoteMessage(detail);
    };
    const onOpenPane = (event: Event) => {
      const detail = (event as CustomEvent<{ tab?: WorkspacePaneTab; path?: string }>).detail;
      if (!detail) return;
      if (patchSession) {
        setOpenArtifactId(null);
        setOpenDocumentId(null);
        setThoughtOpenId(null);
        dispatchWorkspacePane({
          type: "open_workspace",
          tab: detail.tab ?? "diff",
          filePath: detail.path ?? undefined,
          conversationId: currentConversationIdRef.current,
          focusReason: "code",
        });
      } else if (openableArtifactsRef.current.length > 0) {
        const latest = openableArtifactsRef.current[openableArtifactsRef.current.length - 1];
        const hydrated = createPatchSessionFromArtifact(latest, currentConversationIdRef.current);
        setPatchSession(hydrated);
        setOpenArtifactId(null);
        setOpenDocumentId(null);
        setThoughtOpenId(null);
        dispatchWorkspacePane({
          type: "open_workspace",
          tab: detail.tab ?? "diff",
          filePath: detail.path ?? Object.keys(hydrated.workingFiles)[0] ?? null,
          conversationId: currentConversationIdRef.current,
          focusReason: "code",
        });
      }
    };
    window.addEventListener("juno:promote-message", onPromoteMsg);
    window.addEventListener("juno:open-workspace-pane", onOpenPane);
    return () => {
      window.removeEventListener("juno:promote-message", onPromoteMsg);
      window.removeEventListener("juno:open-workspace-pane", onOpenPane);
    };
  }, [handlePromoteMessage, patchSession]);

  const handleEditPatchFile = React.useCallback((path: string, content: string) => {
    setPatchSession((cur) => (cur ? updateWorkingFile(cur, path, content) : cur));
  }, []);

  const handleAddPatchFile = React.useCallback((path: string) => {
    setPatchSession((cur) => (cur ? addWorkingFile(cur, path, "") : cur));
  }, []);

  const handleDiscardPatchWorking = React.useCallback(() => {
    setPatchSession((cur) => (cur ? discardWorkingEdits(cur) : cur));
  }, []);

  const handleTogglePatchHunk = React.useCallback(
    (path: string, hunkId: string, baseVersion: number, decision?: PatchHunkDecision) => {
      setPatchSession((cur) => (cur ? toggleHunkDecision(cur, path, hunkId, baseVersion, decision) : cur));
    },
    []
  );

  const handleSavePatchVersion = React.useCallback(async () => {
    if (!patchSession || !patchSession.dirty || savingPatch) return;
    const baseVersion = patchSession.currentVersion;
    const localCommit = commitWorkingEdits(patchSession, {
      origin: "manual_edit",
      expectedBaseVersion: baseVersion,
    });
    if (!localCommit.ok) {
      if (localCommit.reason === "conflict") toast.error("Patch session changed elsewhere. Review before saving.");
      return;
    }

    // Single-file persisted Artifact path
    if (!privateModeRef.current && patchSession.targetKind === "artifact" && patchSession.artifactId) {
      setSavingPatch(true);
      try {
        const firstFile = Object.values(patchSession.workingFiles)[0];
        const res = await fetch(`/api/artifacts/${patchSession.artifactId}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: firstFile?.content ?? "", origin: "edit", baseVersion }),
        });
        if (res.status === 409) {
          toast.error("Artifact changed elsewhere. Refresh before saving.");
          return;
        }
        if (!res.ok) throw new Error("Save failed");
        const data = (await res.json()) as { artifact: ClientArtifact };
        chat.setArtifacts((prev) => replaceArtifactById(prev, data.artifact));
        setPatchSession(createPatchSessionFromArtifact(data.artifact, currentConversationIdRef.current));
        toast.success(`Saved as v${data.artifact.currentVersion}.`);
        return;
      } catch {
        setPatchSession(localCommit.session);
        toast.success(`Saved locally as v${localCommit.revision.version}.`);
        return;
      } finally {
        setSavingPatch(false);
      }
    }

    // Multi-file persisted PatchSession path
    if (!privateModeRef.current && patchSession.artifactId && patchSession.artifactIdentifier?.startsWith("patch-session:")) {
      setSavingPatch(true);
      try {
        const files = Object.values(patchSession.workingFiles).map((f) => ({
          path: f.path,
          language: f.language ?? null,
          content: f.content,
        }));
        const res = await fetch(`/api/workspace/patch-sessions/${patchSession.artifactId}/revisions`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseVersion, origin: "manual_edit", files }),
        });
        if (res.status === 409) {
          const conflict = (await res.json().catch(() => null)) as { session?: PatchSession } | null;
          if (conflict?.session) setPatchSession(conflict.session);
          toast.error("Patch session changed elsewhere. Review latest version.");
          return;
        }
        if (!res.ok) throw new Error("Save failed");
        const data = (await res.json()) as { session: PatchSession };
        setPatchSession(data.session);
        toast.success(`Saved as v${data.session.currentVersion}.`);
        return;
      } catch {
        setPatchSession(localCommit.session);
        toast.success(`Saved locally as v${localCommit.revision.version}.`);
        return;
      } finally {
        setSavingPatch(false);
      }
    }

    setPatchSession(localCommit.session);
    toast.success(`Saved as v${localCommit.revision.version}.`);
  }, [patchSession, savingPatch, chat]);

  const handleRollbackPatch = React.useCallback(
    async (targetVersion: number) => {
      if (!patchSession || rollingBackPatch) return;
      const baseVersion = patchSession.currentVersion;
      const localResult = rollbackPatchSession(patchSession, targetVersion, {
        expectedBaseVersion: baseVersion,
      });
      if (!localResult.ok) {
        toast.error("Couldn’t roll back to that version.");
        return;
      }

      if (!privateModeRef.current && patchSession.targetKind === "artifact" && patchSession.artifactId) {
        setRollingBackPatch(true);
        try {
          const targetFile = Object.values(localResult.revision.files)[0];
          const res = await fetch(`/api/artifacts/${patchSession.artifactId}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ content: targetFile?.content ?? "", origin: "restore", baseVersion }),
          });
          if (!res.ok) throw new Error("Rollback failed");
          const data = (await res.json()) as { artifact: ClientArtifact };
          chat.setArtifacts((prev) => replaceArtifactById(prev, data.artifact));
          setPatchSession(createPatchSessionFromArtifact(data.artifact, currentConversationIdRef.current));
          toast.success(`Rolled back to v${targetVersion} as v${data.artifact.currentVersion}.`);
          return;
        } catch {
          setPatchSession(localResult.session);
          toast.success(`Rolled back to v${targetVersion} as v${localResult.revision.version}.`);
          return;
        } finally {
          setRollingBackPatch(false);
        }
      }

      if (!privateModeRef.current && patchSession.artifactId && patchSession.artifactIdentifier?.startsWith("patch-session:")) {
        setRollingBackPatch(true);
        try {
          const res = await fetch(`/api/workspace/patch-sessions/${patchSession.artifactId}/rollback`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetVersion, baseVersion }),
          });
          if (!res.ok) throw new Error("Rollback failed");
          const data = (await res.json()) as { session: PatchSession };
          setPatchSession(data.session);
          toast.success(`Rolled back to v${targetVersion} as v${data.session.currentVersion}.`);
          return;
        } catch {
          setPatchSession(localResult.session);
          toast.success(`Rolled back to v${targetVersion} as v${localResult.revision.version}.`);
          return;
        } finally {
          setRollingBackPatch(false);
        }
      }

      setPatchSession(localResult.session);
      toast.success(`Rolled back to v${targetVersion} as v${localResult.revision.version}.`);
    },
    [patchSession, rollingBackPatch, chat]
  );

  // ?artifact= deep link (library → "open in its conversation"): open the named
  // canvas once per identifier. Keyed by identifier, not a boolean — a client
  // -side navigation that only swaps ?artifact= re-renders this same mounted
  // ChatView, and the new target must still open; a plain "consumed" flag would
  // swallow it. Closing the canvas afterwards stays closed (same identifier).
  const deepLinkConsumedRef = React.useRef<string | null>(null);
  // App Router PRESERVES this component instance across /chat/A → /chat/B soft
  // navigations, so the ref must reset per conversation — identifiers repeat
  // across conversations ("pomodoro" here is not "pomodoro" there), and a
  // stale consumed mark would silently swallow the second deep link.
  React.useEffect(() => {
    deepLinkConsumedRef.current = null;
  }, [conversationId]);
  React.useEffect(() => {
    if (!initialArtifactIdentifier || deepLinkConsumedRef.current === initialArtifactIdentifier) return;
    const a = openableArtifacts.find((x) => x.identifier === initialArtifactIdentifier);
    if (!a) return;
    deepLinkConsumedRef.current = initialArtifactIdentifier;
    setOpenArtifactId(a.id);
    setThoughtOpenId(null);
  }, [openableArtifacts, initialArtifactIdentifier]);

  /**
   * ?m= deep link — global search landing on the exact message it matched.
   *
   * A search result that only opens the conversation makes the reader find the
   * line again themselves, in a transcript that can be hundreds of turns long;
   * finding it was the thing they asked for. The anchor is the per-message
   * wrapper MessageList renders (`data-message-id`), the same one
   * ConversationFind jumps to, so this stays independent of how a message is
   * laid out.
   *
   * The transcript mounts the requested row before centering it, including
   * targets outside its measured window. Wait for loaded message data first.
   */
  const focusedMessageRef = React.useRef<string | null>(null);
  React.useEffect(() => {
    focusedMessageRef.current = null;
  }, [conversationId]);
  React.useEffect(() => {
    if (!initialFocusMessageId || focusedMessageRef.current === initialFocusMessageId) return;
    if (!chat.messages.some((message) => message.id === initialFocusMessageId)) {
      // The route's page reaches back to it; a soft navigation that only
      // swapped ?m= may not have, so read back to it here.
      if (chatHistory.hasOlder) void loadOlderMessages({ throughMessageId: initialFocusMessageId });
      return;
    }
    const frame = window.requestAnimationFrame(() => {
      focusedMessageRef.current = initialFocusMessageId;
      focusTranscriptMessage(initialFocusMessageId);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [chat.messages, chatHistory.hasOlder, loadOlderMessages, initialFocusMessageId]);

  // Keep the panel mounted through its slide-out; reopening cancels the exit.
  const closeArtifact = React.useCallback(() => {
    setClosingArtifact(openArtifact);
    setOpenArtifactId(null);
    setFullscreen(false);
  }, [openArtifact]);

  React.useEffect(() => {
    if (openArtifact) {
      setClosingArtifact(null);
      return;
    }
    if (!closingArtifact) return;
    // Matches the duration-fast exit — long enough for the fade, short enough
    // that a reopen never waits on a stale panel.
    const t = window.setTimeout(() => setClosingArtifact(null), 200);
    return () => window.clearTimeout(t);
  }, [openArtifact, closingArtifact]);

  const openableArtifactsRef = React.useRef(openableArtifacts);
  openableArtifactsRef.current = openableArtifacts;
  const openArtifactByIdentifier = React.useCallback((identifier: string, opts?: { fullscreen?: boolean }) => {
    if (voiceOpenRef.current && !splitEngaged(layoutRef.current)) {
      toast.error("End voice mode before opening an artifact on this screen, so the microphone controls stay visible.");
      return;
    }
    const a = openableArtifactsRef.current.find((x) => x.identifier === identifier);
    if (a) {
      setOpenArtifactId(a.id);
      setFullscreen(!!opts?.fullscreen);
      // COEXISTENCE RULE: the canvas and the thought panel are both docked right
      // columns, and chat + canvas + panel does not fit — the canvas alone
      // already reserves CHAT_MIN_WIDTH for what is left. So they are mutually
      // exclusive: the newest request wins and the other yields. Whichever the
      // user just asked for is the one they want to look at.
      //
      // No exit animation on this path: a dock the canvas EVICTED must not
      // slide out across the canvas sliding in from the same edge. The reader
      // asked for one thing; they should see one thing move.
      setThoughtOpenId(null);
      setClosingThoughtId(null);
      setOpenDocumentId(null);
      setClosingDocument(null);
      dispatchWorkspacePane({ type: "close" });
    }
  }, []);

  // "Open in canvas" from a surface inside this chat that does not hold the
  // canvas itself (the research reader): src/lib/artifact-events.ts.
  React.useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<OpenArtifactDetail>).detail;
      // currentConversationId, not the route's: a chat begun at /chat has a
      // null route id but is this chat all the same.
      if (!detail || (detail.conversationId && detail.conversationId !== currentConversationId)) return;
      if (!openableArtifactsRef.current.some((x) => x.identifier === detail.identifier)) return;
      openArtifactByIdentifier(detail.identifier);
      detail.opened = true;
    };
    window.addEventListener(OPEN_ARTIFACT_EVENT, open);
    return () => window.removeEventListener(OPEN_ARTIFACT_EVENT, open);
  }, [currentConversationId, openArtifactByIdentifier]);

  const openThoughtPanel = React.useCallback(
    (id: string | null) => {
      // Closing arms the exit; reopening (or opening another row's) cancels it,
      // so a fast toggle never leaves a ghost column sliding out under the one
      // sliding in. Decided out here rather than inside the updater: React runs
      // an updater twice under StrictMode, and a setState in one runs twice too.
      setClosingThoughtId(id ? null : thoughtOpenId);
      setThoughtOpenId(id);
      if (id) {
        closeArtifact();
        setOpenDocumentId(null);
        setClosingDocument(null);
        dispatchWorkspacePane({ type: "close" });
      }
    },
    [closeArtifact, thoughtOpenId]
  );

  /*
   * A FILE OPENS IN THE CANVAS'S COLUMN — the same COEXISTENCE RULE as above,
   * with the file as a third party to it. Opening one closes the canvas and the
   * thought dock without an exit (one thing moves); opening either of them
   * closes the file. Stable (refs, not state, in the body) because it rides
   * every MessageItem, whose memo it must not break.
   */
  const openDocumentRef = React.useRef<ClientAttachment | null>(null);
  openDocumentRef.current = openDocument;
  const openAttachment = React.useCallback((attachment: ClientAttachment) => {
    if (voiceOpenRef.current && !splitEngaged(layoutRef.current)) {
      toast.error("End voice mode before opening a file on this screen, so the microphone controls stay visible.");
      return;
    }
    setOpenDocumentId(attachment.id);
    setClosingDocument(null);
    setOpenArtifactId(null);
    setClosingArtifact(null);
    setThoughtOpenId(null);
    setClosingThoughtId(null);
    dispatchWorkspacePane({ type: "close" });
    // A canvas left fullscreen is not a request to read this file fullscreen.
    setFullscreen(false);
  }, []);
  // Switching files inside the viewer keeps everything else as it is.
  const selectDocument = React.useCallback((attachment: ClientAttachment) => setOpenDocumentId(attachment.id), []);
  // An id that no longer names a file here (another conversation, a reset)
  // is dropped rather than left to match something later.
  React.useEffect(() => {
    if (openDocumentId && !openDocument && conversationFiles.length > 0) setOpenDocumentId(null);
  }, [openDocumentId, openDocument, conversationFiles.length]);

  const closeDocument = React.useCallback(() => {
    setClosingDocument(openDocumentRef.current);
    setOpenDocumentId(null);
    setFullscreen(false);
  }, []);

  React.useEffect(() => {
    if (openDocument) {
      setClosingDocument(null);
      return;
    }
    if (!closingDocument) return;
    const t = window.setTimeout(() => setClosingDocument(null), 200);
    return () => window.clearTimeout(t);
  }, [openDocument, closingDocument]);

  // Clears on a 180ms timer: --dur-exit is 160ms, plus a frame.
  React.useEffect(() => {
    if (!closingThoughtId || thoughtOpenId) return;
    const t = window.setTimeout(() => setClosingThoughtId(null), 180);
    return () => window.clearTimeout(t);
  }, [closingThoughtId, thoughtOpenId]);

  /**
   * PUT TEXT IN THE COMPOSER — the thought panel's "Ask to run again".
   *
   * Juno cannot dispatch a connector from the client, so the panel's honest
   * verb is to write the request and let the person send it. This rides the
   * composer's existing `juno:composer-seed` event rather than a new prop: that
   * listener already exists for the empty state's suggestion chips, it is the
   * house mechanism for exactly this, and an event has no stale-value problem —
   * seeding the same failed call twice fires twice, where a prop carrying the
   * same string would have to smuggle a nonce alongside it to be noticed.
   *
   * Below the split the dock covers the chat, so it has to hand the column back
   * before the composer it just filled can be seen — the same rule the canvas
   * quote flow follows.
   */
  const seedComposerDraft = React.useCallback((text: string) => {
    if (typeof window === "undefined") return;
    // The composer stays docked under the thought panel below the split, so
    // the dock no longer has to close for the filled draft to be seen.
    window.dispatchEvent(new CustomEvent("juno:composer-seed", { detail: text }));
  }, []);

  // SELF-HEAL. `openArtifact` is DERIVED from chat.artifacts, so every path that
  // replaces the transcript drops the canvas for free. `thoughtOpenId` is raw
  // state rendered directly, so it must be reconciled here or the dock outlives
  // the message it names: chat.reset() (new chat, private-mode toggle),
  // applyFork, switching conversations, and regenerate (which re-adds the answer
  // under a fresh id) all unmount the ActivityTimeline that portals the panel —
  // and with it the only close button. What is left is an empty bg-card column
  // that hides the whole chat below the split. One reconciliation covers them
  // all; clearing at each call site would keep missing the ones that are not
  // call sites at all.
  React.useEffect(() => {
    if (!thoughtOpenId) return;
    // By render key: a streamed answer keeps its key when its saved row
    // replaces the temporary one, so a dock opened mid-stream survives it.
    if (!dockNamesRow(chat.messages, thoughtOpenId)) {
      // Reconciliation, not a gesture: the run this dock named no longer exists,
      // so there is nothing to play an exit for.
      setThoughtOpenId(null);
      setClosingThoughtId(null);
    }
  }, [chat.messages, thoughtOpenId]);

  // Esc closes the dock. The Sheet used to give us this for free; a docked,
  // non-modal panel has to ask. Bound while open only, so it never competes
  // with the composer's own Esc handling when there is nothing to close.
  React.useEffect(() => {
    if (!thoughtOpenId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // ONLY IF NO NEARER LAYER CLAIMED IT. At lg the chat stays typeable beside
      // the dock, so the composer's slash palette and quote chip are live at the
      // same time; both preventDefault on their own Escape but the native event
      // still bubbles up to window. Without this check one Escape dismisses the
      // palette AND destroys the panel the user is reading next to it.
      if (e.key === "Escape" && !e.defaultPrevented) openThoughtPanel(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [thoughtOpenId, openThoughtPanel]);

  const thoughtPanel = React.useMemo(
    () => ({
      openId: thoughtOpenId,
      closingId: closingThoughtId,
      setOpenId: openThoughtPanel,
      container: thoughtContainer,
      seedDraft: seedComposerDraft,
      coversChat: () => !splitEngaged(layoutRef.current),
    }),
    [thoughtOpenId, closingThoughtId, openThoughtPanel, thoughtContainer, seedComposerDraft]
  );

  /* ─── The two docked columns ───────────────────────────────────────────────
   * Both are `useSplitPane` now (src/hooks/use-split-pane.ts), which is where
   * the ~180 lines this replaced went: two copies of pointer capture, cursor
   * and user-select save/restore, clamp-on-resize and persistence, sitting 700
   * lines apart in this file and already disagreeing about three things. The
   * Work rail is the same object again on a different page, which is what made
   * a third copy unthinkable.
   *
   * What each one still owns is exactly what differs: its bounds, whether it
   * has a CSS default to fall back to, and whether it may take the sidebar.
   */
  const canvas = useSplitPane({
    storageKey: CANVAS_WIDTH_KEY,
    containerRef: layoutRef,
    bounds: canvasWidthBounds,
    // 46% of the container, not a stored constant: the canvas has no CSS
    // default, so "reset" has to be a measurement.
    resetWidth: (containerWidth) => Math.round(containerWidth * 0.46),
    ssrWidth: CANVAS_SSR_WIDTH,
    applies: () => splitEngaged(layoutRef.current),
    active: sidePanelOpen && !fullscreen,
    // The canvas is the one pane with a legitimate "must be huge" case — it
    // holds documents being edited — so a drag past the max asks the shell for
    // the sidebar's width rather than simply refusing.
    onRequestRoom: () => {
      dispatchFocusMode(true, "canvas");
      window.dispatchEvent(new CustomEvent("juno:collapse-sidebar"));
    },
  });
  const reclampCanvas = canvas.reclamp;

  const thought = useSplitPane({
    storageKey: THOUGHT_WIDTH_KEY,
    containerRef: layoutRef,
    bounds: thoughtWidthBounds,
    // THE DEFAULT DOES NOT MOVE: null, not a recomputed number, so an undragged
    // dock keeps rendering `@[50rem]/split:w-[30rem]` itself and stays honest at a root font
    // size that is not 16px.
    resetWidth: () => null,
    cssWidth: THOUGHT_DEFAULT_WIDTH,
    applies: () => splitEngaged(layoutRef.current),
    active: thoughtOpenId != null,
    // Deliberately no `onRequestRoom`. The canvas escalates because of what it
    // holds; the dock is capped at 60% and reading receipts is never worth
    // eating the sidebar.
    onUserResize: () => setAnimateDock(false),
  });

  // Each open is a fresh mount of the dock, so the entrance is re-armed here
  // rather than left disarmed by a drag in a previous open. Separate from the
  // hook because it is about the dock's animation, not about its width.
  React.useEffect(() => setAnimateDock(true), [thoughtOpenId]);

  // Opening a canvas into a container too narrow for both columns buys the
  // sidebar's width first and re-measures on the next frame. The threshold is
  // the split's own switch point: below SPLIT_MIN_WIDTH the CSS puts the canvas
  // over the chat rather than beside it, and the sidebar's width is usually the
  // difference. A different question from the drag-time one above: this one
  // fires with no pointer anywhere near the handle.
  React.useEffect(() => {
    if (!sidePanelOpen || fullscreen) return;
    const availableWidth = layoutRef.current?.getBoundingClientRect().width;
    if (!availableWidth || availableWidth >= SPLIT_MIN_WIDTH) return;
    dispatchFocusMode(true, "canvas");
    window.dispatchEvent(new CustomEvent("juno:collapse-sidebar"));
    window.requestAnimationFrame(() => reclampCanvas());
    // `reclampCanvas`, not `canvas`: the hook hands back a fresh object every
    // render (its width changes on every pointer move), so depending on the
    // whole thing would re-run this on each of them — i.e. fire
    // `juno:collapse-sidebar` on repeat while a narrow layout stayed narrow.
  }, [fullscreen, sidePanelOpen, reclampCanvas]);

  // Keep non-destructive Focus Mode synchronized with Canvas/Document side panels.
  const canvasFocusRef = React.useRef(false);
  React.useEffect(() => {
    const active = Boolean(openArtifact || openDocument);
    if (active && !canvasFocusRef.current) {
      canvasFocusRef.current = true;
      dispatchFocusMode(true, "canvas");
    } else if (!active && canvasFocusRef.current) {
      canvasFocusRef.current = false;
      dispatchFocusMode(false, "canvas");
    }
  }, [openArtifact, openDocument]);
  React.useEffect(
    () => () => {
      if (canvasFocusRef.current) {
        canvasFocusRef.current = false;
        dispatchFocusMode(false, "canvas");
      }
    },
    []
  );

  // A canvas selection lands in the composer as a quote chip. Below the split
  // the canvas covers the chat, so close it to bring the composer back into view.
  const handleQuote = React.useCallback(
    (quote: ComposerQuote) => {
      setComposerQuote(quote);
      if (!splitEngaged(layoutRef.current)) closeArtifact();
    },
    [closeArtifact]
  );

  /*
   * ASKING ABOUT PART OF A FILE — the viewer's selection, into the composer.
   *
   * A passage becomes a quote chip, exactly as a canvas selection does. An
   * area is two things: the quote (which file, which page, where on it) and
   * the crop itself, which goes onto the composer's attachment row as an
   * ordinary image upload — so the person sees what they are sending, can
   * remove it, and the model receives a picture it can actually read.
   * "Explain" is the one stock question, sent at once rather than typed.
   */
  const handleDocumentAsk = React.useCallback(
    (attachment: ClientAttachment, ask: DocumentAsk) => {
      const quote: DocumentQuote = {
        source: "document",
        attachmentId: attachment.id,
        title: attachment.fileName,
        kind: ask.kind,
        text: ask.text,
        ...(ask.location ? { location: ask.location } : {}),
        ...(ask.kind === "area" ? { region: ask.region } : {}),
        mode: "ask",
      };
      const coversChat = !splitEngaged(layoutRef.current);
      if (ask.kind === "text" && ask.intent === "explain") {
        void sendFromComposerRef.current(serializeQuote(quote, "Explain this passage in plain terms."), []);
        if (coversChat) closeDocument();
        return;
      }
      if (ask.kind === "area") {
        // sanitizeFileName keeps [A-Za-z0-9._ -], so the name is built from those.
        const ext = fileExtension(attachment.fileName);
        const stem = (ext ? attachment.fileName.slice(0, -(ext.length + 1)) : attachment.fileName).slice(0, 60);
        const where = ask.location?.page != null ? ` p${ask.location.page}` : "";
        const file = new File([ask.image], `${stem}${where} area.png`, { type: "image/png" });
        window.dispatchEvent(new CustomEvent("juno:composer-add-files", { detail: [file] }));
      }
      setComposerQuote(quote);
      if (coversChat) closeDocument();
    },
    [closeDocument]
  );

  /*
   * A card changed its artifact through a route: restored from Recently
   * deleted, or Juno's suggestion applied or dismissed. Folded in by id with
   * the same merge a canvas save uses (replaceArtifactById). Stable, because
   * it rides every MessageItem and must not break that memo; it touches only
   * the list, never the canvas — a card restoring or applying is not the
   * reader asking to open anything.
   */
  const setChatArtifacts = chat.setArtifacts;
  const handleArtifactChanged = React.useCallback(
    (changed: ClientArtifact) => setChatArtifacts((prev) => replaceArtifactById(prev, changed)),
    [setChatArtifacts]
  );

  const handleArtifactUpdated = (updated: ClientArtifact) => {
    // `replaceArtifactById`, not a bare swap: a save response that did not
    // read suggestions must not erase one that is still waiting (see
    // mergeArtifactUpdate).
    chat.setArtifacts((prev) => replaceArtifactById(prev, updated));
    // Re-point the canvas at the saved artifact, but never RE-OPEN it. This
    // fires from fetch closures in CanvasPanel that resolve independently of
    // CanvasPanel's lifetime, so by the time a save lands the user may have
    // opened a thought dock — which closed the canvas on purpose (see the
    // COEXISTENCE RULE in openArtifactByIdentifier). Forcing it back open would
    // put both docked columns in flow at once and crush the chat to zero width.
    setOpenArtifactId((prev) => (prev ? updated.id : prev));
  };

  const voiceMessages = React.useMemo<ChatMessage[]>(() => {
    const lines: ChatMessage[] = realtimeVoice.transcript
      // A turn is opened the moment the caller starts speaking, before any
      // transcription exists, so its row is briefly empty. That row is an
      // ordering anchor, not something to draw — an empty bubble in the
      // transcript reads as a message that failed to send.
      .filter((line) => line.text.trim().length > 0)
      .map((line) => ({
      id: `voice-${line.id}`,
      role: line.role === "assistant" ? "ASSISTANT" : "USER",
      content: line.text,
      model: null,
      createdAt: line.createdAt,
      attachments: line.attachments,
      streaming: !line.final,
      voice: true,
    }));
    if (realtimeVoice.speechInterim.trim()) {
      lines.push({
        id: "voice-speech-interim",
        role: "USER",
        content: realtimeVoice.speechInterim,
        model: null,
        createdAt: new Date().toISOString(),
        attachments: [],
        streaming: true,
        voice: true,
      });
    }
    return lines;
  }, [realtimeVoice.speechInterim, realtimeVoice.transcript]);
  const displayMessages = React.useMemo(() => [...chat.messages, ...voiceMessages], [chat.messages, voiceMessages]);
  // Find and the outputs index read the whole conversation, so opening either
  // brings in whatever of it is still on the server. A no-op once it is all here.
  const loadWholeTranscript = React.useCallback(() => {
    void loadOlderMessages({ all: true });
  }, [loadOlderMessages]);
  // A task counts, the same way a research run does: a conversation whose only
  // content is a run is not an empty chat, and showing the greeting over a live
  // run would be the product denying the thing it is in the middle of doing.
  const hasMessages =
    displayMessages.length > 0 || voiceOpen || !!research.run || workTasks.sessions.length > 0;

  /*
   * Export (spec §6.15): Copy as Markdown, Download Markdown, Print or save as
   * PDF, from the header's More menu or an answer's More menu (the event).
   * The whole conversation, so whatever of it is still on the server is read
   * first; then conversation-export.ts builds what the transcript shows and
   * nothing it hides. With the transcript already whole there is no wait, so
   * Copy stays inside the click that asked for it, as clipboards require.
   */
  const [printJob, setPrintJob] = React.useState<{ key: number; title: string; turns: ExportTurn[]; exportedAt: Date } | null>(null);
  const exportChat = React.useCallback(
    async (kind: ChatExportKind) => {
      const transcript = chatHistory.hasOlder ? await loadOlderMessages({ all: true }) : chat.messages;
      if (!transcript) {
        toast.error("Couldn’t export. The start of this chat didn’t load.");
        return;
      }
      const conversation = currentConversationId ? conversations.find((c) => c.id === currentConversationId) : undefined;
      const titles = new Map(chat.artifacts.map((artifact) => [artifact.identifier, artifact.title]));
      const input = {
        title: conversation?.title?.trim() || (privateMode ? "Incognito chat" : ""),
        messages: transcript,
        assistantName: agent && !privateMode ? agent.name : undefined,
        exportedAt: new Date(),
        artifactTitle: (identifier: string) => titles.get(identifier),
      };
      if (kind === "print") {
        setPrintJob((previous) => ({
          key: (previous?.key ?? 0) + 1,
          title: input.title,
          turns: conversationExportTurns(input),
          exportedAt: input.exportedAt,
        }));
        return;
      }
      const markdown = conversationMarkdown(input);
      if (kind === "copy") {
        try {
          await navigator.clipboard.writeText(markdown);
          toast.success("Copied the chat as Markdown.");
        } catch {
          toast.error("Couldn’t copy. Try Download Markdown instead.");
        }
        return;
      }
      try {
        downloadTextFile(conversationExportFileName(input.title, input.exportedAt), markdown);
      } catch {
        toast.error("Couldn’t download the chat.");
      }
    },
    [agent, chat.artifacts, chat.messages, chatHistory.hasOlder, conversations, currentConversationId, loadOlderMessages, privateMode]
  );
  const exportChatRef = React.useRef(exportChat);
  React.useEffect(() => {
    exportChatRef.current = exportChat;
  }, [exportChat]);
  React.useEffect(() => {
    const onExport = (event: Event) => {
      const kind = (event as CustomEvent<unknown>).detail;
      if (isChatExportKind(kind)) void exportChatRef.current(kind);
    };
    window.addEventListener(CHAT_EXPORT_EVENT, onExport);
    return () => window.removeEventListener(CHAT_EXPORT_EVENT, onExport);
  }, []);

  /* ─── First-message handoff ────────────────────────────────────────────────
   * The centered empty-state composer and the transcript's bottom dock are two
   * different subtrees, so React swaps them in one commit and the composer
   * teleported. document.startViewTransition cannot make this a shared-element
   * move cheaply: the swap is committed from inside useChat's own state updates
   * — the optimistic append, sometimes seconds after Send while the clarify
   * preflight runs — so there is no single DOM-mutation callback to hand the
   * API without freezing a page snapshot across a network wait. The swap is
   * choreographed by hand on the token ladder instead:
   *
   *   "leaving"  — the empty branch stays mounted for one exit beat
   *                (--dur-exit) while the greeting plays title-out: up and out.
   *   "entering" — the branches swap; the dock composer plays a measured
   *                translate from where the centered composer stood
   *                (--dur-slow / --ease-out-expo: long travel, no overshoot)
   *                while the transcript fades in beneath it.
   *
   * Armed only by a send from the empty composer. `hasMessages` also flips when
   * messages arrive by other routes — voice opening, a fork seeding, the
   * preserved App Router instance switching conversations — and replaying a
   * "first message" ceremony there would be motion narrating nothing. Reduced
   * motion never arms: this is travel, Tier B collapses it to the plain swap.
   */
  const [handoff, setHandoff] = React.useState<"leaving" | "entering" | null>(null);
  const [handoffSeen, setHandoffSeen] = React.useState(hasMessages);
  const handoffArmedAtRef = React.useRef(0);
  const handoffFromTopRef = React.useRef<number | null>(null);
  const emptyComposerRef = React.useRef<HTMLDivElement>(null);
  const dockComposerRef = React.useRef<HTMLDivElement>(null);
  if (hasMessages !== handoffSeen) {
    // Render-phase adjustment (the documented React pattern), so the exit beat
    // is in place in the SAME commit that would otherwise unmount the greeting.
    setHandoffSeen(hasMessages);
    if (
      hasMessages &&
      handoffArmedAtRef.current !== 0 &&
      // Generous on purpose: the clarify preflight can hold the optimistic
      // append for ~3.5s before the transcript exists.
      Date.now() - handoffArmedAtRef.current < 8000 &&
      typeof window !== "undefined" &&
      !prefersReducedMotion()
    ) {
      setHandoff("leaving");
    }
  }

  React.useEffect(() => {
    if (handoff === null) return;
    if (!hasMessages) {
      // The transcript went away mid-ceremony (new chat, reset) — stand down.
      setHandoff(null);
      return;
    }
    if (handoff !== "leaving") return;
    handoffArmedAtRef.current = 0;
    // Measured now, not at send: the empty branch is still on screen during
    // the exit beat, and this is the composer's final resting place.
    handoffFromTopRef.current = emptyComposerRef.current?.getBoundingClientRect().top ?? null;
    const root = getComputedStyle(document.documentElement);
    const exitMs = parseFloat(root.getPropertyValue("--dur-exit")) || 160;
    const t = window.setTimeout(() => setHandoff("entering"), exitMs);
    return () => window.clearTimeout(t);
  }, [handoff, hasMessages]);

  // Layout effect so the travel's first painted frame already shows the dock
  // composer back at the centered position — an effect would flash it docked.
  React.useLayoutEffect(() => {
    if (handoff !== "entering") return;
    const el = dockComposerRef.current;
    const from = handoffFromTopRef.current;
    handoffFromTopRef.current = null;
    let travel: Animation | undefined;
    if (el && from != null && typeof el.animate === "function") {
      const dy = from - el.getBoundingClientRect().top;
      // Only when there is real distance to close — a sub-pixel "move" would
      // still cost a compositor layer and say nothing.
      if (Math.abs(dy) > 12) {
        const root = getComputedStyle(document.documentElement);
        travel = el.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }], {
          duration: parseFloat(root.getPropertyValue("--dur-slow")) || 360,
          easing: root.getPropertyValue("--ease-out-expo").trim() || "ease-out",
        });
      }
    }
    // Not a motion duration — just the moment the flag (and the transcript's
    // one-shot entrance class) can be dropped, safely past the longest strand.
    const t = window.setTimeout(() => setHandoff(null), 600);
    return () => {
      window.clearTimeout(t);
      travel?.cancel();
    };
  }, [handoff]);

  // NB: `quota.limit != null` is load-bearing and must not be "tidied" into a
  // truthiness check: a limit of 0 is a real (exhausted) limit. Every plan is
  // token-metered today (monthlyMessages is null throughout plans.ts), so this
  // gate only ever closes for a plan that reintroduces a message cap.
  const messageCapReached = quota.limit != null && quota.remaining != null && quota.remaining <= 0;
  // Free's allowance (~0.20 € of model cost a month on the fast models) is
  // used up. Only Free is gated here, from the bootstrap meter: a paid plan
  // that runs out meets the server's 402 with its own reset date, and a
  // composer that locked on a stale snapshot would be the worse failure.
  const freeAllowanceUsed =
    quota.plan === "FREE" &&
    spend.budgetMicroUsd != null &&
    spend.spentMicroUsd + spend.reservedMicroUsd >= spend.budgetMicroUsd;
  const quotaReached = messageCapReached || freeAllowanceUsed;
  const planAllowsVoice = PLANS[quota.plan].voice;
  // Below Pro the voice control stays on screen and says which plan has it,
  // rather than vanishing (a missing control reads as a missing product).
  const nudgeVoiceUpgrade = React.useCallback(() => {
    toast.message(`Voice mode is included from ${PLANS[cheapestPlanWith("voice")].name}.`);
    router.push("/upgrade");
  }, [router]);

  // Whether the composer — and so its Stop button — is on screen. The dock is
  // `hidden` behind a canvas or the thought dock below the split, and a
  // display:none box never intersects, which is exactly the case the shell's
  // sweep exists for. Both refs are observed: the composer lives in one or the
  // other depending on whether a transcript exists yet.
  const [composerOnScreen, setComposerOnScreen] = React.useState(true);
  React.useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const targets = [dockComposerRef.current, emptyComposerRef.current].filter((el): el is HTMLDivElement => !!el);
    if (targets.length === 0) return;
    const io = new IntersectionObserver((entries) => {
      setComposerOnScreen(entries.some((entry) => entry.isIntersecting));
    });
    for (const el of targets) io.observe(el);
    return () => io.disconnect();
    // Re-bind when the branches swap (the dock mounts with the transcript).
  }, [hasMessages, handoff]);

  // The shell's top progress line (app-shell.tsx) follows this one flag. It is
  // the "working" signal for when the Stop button is NOT in view; while it is,
  // the button is the signal, and a coral sweep above it was one more.
  const showStreamSweep = chat.isBusy && !composerOnScreen;
  // The face in an agent's thread: listening while a call is open, thinking
  // while a reply streams or the call composes one, else what its task says.
  const agentState = agent
    ? threadAgentState(agent, chat.isBusy, taskSessions, voiceOpen ? voicePhaseOf(realtimeVoice) : null)
    : null;
  const agentThreadIdentity = React.useMemo<AgentThreadIdentity | null>(
    () => (agent && !privateMode ? { name: agent.name, avatar: agent.avatar, state: agentState ?? "idle" } : null),
    [agent, privateMode, agentState]
  );
  const wasBusyRef = React.useRef(false);
  React.useEffect(() => {
    if (wasBusyRef.current && !chat.isBusy && agent?.id) {
      refreshThreadAgent();
    }
    wasBusyRef.current = chat.isBusy;
  }, [chat.isBusy, agent?.id, refreshThreadAgent]);
  React.useEffect(() => {
    window.dispatchEvent(new CustomEvent("juno:streaming", { detail: showStreamSweep }));
    return () => {
      window.dispatchEvent(new CustomEvent("juno:streaming", { detail: false }));
    };
  }, [showStreamSweep]);

  // ⌘⇧C (use-global-shortcuts) and the message row's Share glyph.
  React.useEffect(() => {
    const copyLast = () => {
      const last = [...latestMessagesRef.current].reverse().find((m) => m.role === "ASSISTANT" && m.content.trim());
      if (!last) {
        toast.message("No response to copy yet.");
        return;
      }
      navigator.clipboard
        .writeText(stripMemoryTags(last.content).trimEnd())
        .then(() => toast.success("Copied the last response."))
        .catch(() => toast.error("Couldn’t copy."));
    };
    const share = () => {
      if (!privateMode && currentConversationId) setShareOpen(true);
    };
    window.addEventListener("juno:copy-last-response", copyLast);
    window.addEventListener("juno:share-chat", share);
    return () => {
      window.removeEventListener("juno:copy-last-response", copyLast);
      window.removeEventListener("juno:share-chat", share);
    };
  }, [currentConversationId, privateMode]);

  // Read-aloud: clicking the active message again stops playback.
  const [speakingId, setSpeakingId] = React.useState<string | null>(null);

  // Find-in-conversation. Opens on Cmd/Ctrl+F, which is a deliberate override
  // of the browser's own find: the native one searches only what is painted,
  // and the transcript is a scroll container, so it silently misses most of the
  // conversation. Escape closes and returns focus to the page.
  const [findOpen, setFindOpen] = React.useState(false);
  React.useEffect(() => {
    // Every early return below shares one rule: never preventDefault unless the
    // find bar is genuinely about to appear and search what the user is looking
    // at. Suppressing the browser's own find and putting nothing usable in its
    // place is worse than not binding the key at all.
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "f") return;
      // Only take the shortcut when there is actually a transcript to search.
      // The find bar renders inside the `hasMessages` branch, so on an empty
      // chat preventDefault would suppress the BROWSER's find and show nothing
      // in its place.
      if (!hasMessages) return;
      // On macOS, Ctrl+F inside a text field is the system emacs binding for
      // "move the caret forward one character". Taking it there replaces a
      // keystroke people use continuously with a search bar.
      const target = e.target as HTMLElement | null;
      const editing =
        target?.isContentEditable ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLInputElement;
      if (isApplePlatform() && e.ctrlKey && !e.metaKey && editing) return;
      // The canvas code editor is a plain textarea with no find of its own, so
      // the browser's is the only one that searches the code on screen. This bar
      // would search the chat transcript instead — the wrong content entirely.
      if (target?.closest("[data-code-surface]")) return;
      // The document viewer has a find bar of its own, over the file.
      if (target?.closest("[data-document-viewer]")) return;
      // A modal is open: the bar renders behind the overlay, so the keystroke
      // would look like it did nothing while still killing native find.
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      e.preventDefault();
      setFindOpen(true);
      // Repeating the shortcut returns to the existing query as well as
      // opening Find. This also lets the reader replace it in one keystroke.
      requestAnimationFrame(() => document.querySelector<HTMLInputElement>("[data-conversation-find-input]")?.select());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasMessages]);
  const speechContextRef = React.useRef({ speakingId, tts, messages: chat.messages, voiceId: settings.voiceId });
  speechContextRef.current = { speakingId, tts, messages: chat.messages, voiceId: settings.voiceId };
  const handleSpeak = React.useCallback((id: string, text: string) => {
    const speech = speechContextRef.current;
    if (speech.speakingId === id) {
      speech.tts.stop();
      setSpeakingId(null);
      return;
    }
    setSpeakingId(id);
    // The reply as speech, plus the files its runs made, named once when the
    // reply did not already name them (lib/chat/tool-run-speech). Code and raw
    // output are never read aloud.
    const activity = speech.messages.find((m) => m.id === id)?.activity;
    speech.tts.speak(speechForReply(text, activity), speech.voiceId).finally(() => setSpeakingId((cur) => (cur === id ? null : cur)));
  }, []);

  const sendFromComposer = React.useCallback(
    async (text: string, attachments: import("@/types/chat").ClientAttachment[], options?: import("@/hooks/use-chat").SendOptions) => {
      if (voiceSavingRef.current || voiceSaveError) {
        toast.error(voiceSaveError ?? "Wait for the voice transcript to finish saving.");
        return { accepted: false };
      }
      // Arm the first-message handoff (see the choreography block above). The
      // send can still be refused downstream, in which case the transcript
      // never appears and the arm simply expires.
      if (!hasMessages) handoffArmedAtRef.current = Date.now();
      if (!voiceOpen) return chat.send(text, attachments, options);
      if (voiceTurnSendingRef.current) return { accepted: false };
      if (realtimeVoice.status !== "live") {
        toast.error("Voice is still connecting. Try again in a moment.");
        return { accepted: false };
      }
      if (attachments.length > VOICE_ATTACHMENT_LIMIT) {
        toast.error(`Voice mode accepts up to ${VOICE_ATTACHMENT_LIMIT} attachments in one turn.`);
        return { accepted: false };
      }
      voiceTurnSendingRef.current = true;
      setVoiceTurnSending(true);
      try {
        const result = await realtimeVoice.sendTurn(text, attachments);
        if (!result.accepted) {
          toast.error(voiceTurnRefusalMessage(result));
          return { accepted: false };
        }
        // The turn went, but a file whose text was not ready went with it as a
        // named gap rather than as content. The model is told; so is the
        // reader, who would otherwise take the answer for a reading of it.
        if (result.pendingFiles?.length) {
          toast.warning(
            `${listFileNames(result.pendingFiles)} ${result.pendingFiles.length === 1 ? "is" : "are"} still being indexed, so ${PRODUCT_NAME} answered without the text.`
          );
        }
        if (result.unavailableFiles?.length) {
          toast.warning(
            `${PRODUCT_NAME} could not read ${listFileNames(result.unavailableFiles)}. The answer does not draw on ${result.unavailableFiles.length === 1 ? "it" : "them"}.`
          );
        }
        return { accepted: true };
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Voice could not send that turn.");
        return { accepted: false };
      } finally {
        voiceTurnSendingRef.current = false;
        setVoiceTurnSending(false);
      }
    },
    [chat, hasMessages, realtimeVoice, voiceOpen, voiceSaveError]
  );
  // For callbacks declared above this one (the document viewer's Explain),
  // which must stay stable while this identity changes with the chat hook.
  const sendFromComposerRef = React.useRef(sendFromComposer);
  sendFromComposerRef.current = sendFromComposer;
  // A passage selected in an answer (answer-selection-bar.tsx): Ask makes it
  // the composer's quote chip, Quote writes it into the draft, Explain sends.
  const answerSelection = React.useMemo(
    () => ({
      onAsk: (quote: AnswerQuote) => {
        setComposerQuote(quote);
        window.dispatchEvent(new CustomEvent("juno:composer-focus"));
      },
      onQuote: (markdown: string) =>
        window.dispatchEvent(new CustomEvent("juno:composer-seed", { detail: { text: markdown, append: true } })),
      onExplain: (quote: AnswerQuote) =>
        void sendFromComposerRef.current(serializeQuote(quote, "Explain this passage in plain terms."), []),
    }),
    [],
  );
  // A Live UI view's prompt button sends through the same path as a follow-up
  // suggestion. Stable, so a view does not re-render on every chat change.
  const liveUIHost = React.useMemo(
    () => ({ onPrompt: (text: string) => void sendFromComposerRef.current(text, []) }),
    [],
  );

  const openVoice = React.useCallback(() => {
    if (privateMode || voiceOpenRef.current || chat.isBusy || chat.pendingClarification || voiceSavingRef.current || voiceSaveError) return;
    closeArtifact();
    setComposerQuote(null);
    realtimeVoice.clearTranscript();
    voiceSaveDetachedRef.current = false;
    voiceUnloadPayloadRef.current = null;
    const sessionId = crypto.randomUUID();
    voiceSessionIdRef.current = sessionId;
    // Safari lets audio start only inside the click that asked for it, and
    // the engine may still be downloading: wake the shared context now, as
    // the hook's own `start` does, rather than after the wait.
    getAudioContext();
    voiceOpenRef.current = true;
    setVoiceOpen(true);
    const history = chat.messages
      .filter((message) => (message.role === "USER" || message.role === "ASSISTANT") && message.content.trim())
      .map((message) => ({
        role: message.role === "ASSISTANT" ? ("assistant" as const) : ("user" as const),
        text: message.content,
      }));
    // The live controller, once the engine is here (at once after the first
    // call). Named as the chat's own `realtimeVoice`: it is the same call.
    void loadVoice().then((realtimeVoice) => {
      if (!realtimeVoice) {
        if (voiceSessionIdRef.current === sessionId) {
          voiceSessionIdRef.current = null;
          voiceOpenRef.current = false;
          setVoiceOpen(false);
          toast.error("Voice couldn’t load. Check your connection and try again.");
        }
        return;
      }
      // Closed, or a new chat started, while it loaded: nothing to start.
      if (voiceSessionIdRef.current !== sessionId || !voiceOpenRef.current) return;
      // What Juno remembers comes along — the same memory a typed turn in this
      // chat reads (this project's alone, in a project), and none in incognito
      // or in a chat with memory off for itself (the relay token refuses it
      // for a saved one as well). So does the thread: in an agent's, the
      // server makes the call that agent. And so do the chat's tools, with the
      // apps switched on here: the server decides what the call may use and
      // runs every call (src/lib/voice-tools.ts).
      void realtimeVoice.start(
        undefined,
        history,
        privateMode
          ? undefined
          : {
              memory: chatMemoryOffRef.current ? null : { projectId: activeProjectId },
              conversationId: currentConversationId ?? null,
              tools: { connectorIds: enabledConnectors },
            }
      );
    });
  }, [activeProjectId, chat.isBusy, chat.messages, chat.pendingClarification, closeArtifact, currentConversationId, enabledConnectors, loadVoice, privateMode, realtimeVoice, voiceSaveError]);

  const closeVoice = React.useCallback(() => {
    if (voiceSavingRef.current) return;
    if (voiceTurnSendingRef.current) {
      toast.error("Wait for the current voice turn to finish sending.");
      return;
    }
    setVoiceSaveError(null);
    const finalized = realtimeVoice.transcript
      .filter((line) => line.text.trim())
      .map((line) => ({ ...line, final: true }));
    const sessionId = voiceSessionIdRef.current ?? crypto.randomUUID();
    realtimeVoice.end();
    voiceOpenRef.current = false;
    setVoiceOpen(false);
    if (privateMode || finalized.length === 0) {
      realtimeVoice.clearTranscript();
      voiceSessionIdRef.current = null;
      voiceUnloadPayloadRef.current = null;
      return;
    }
    const savePayload = JSON.stringify({
      sessionId,
      conversationId: currentConversationId,
      model,
      projectId: activeProjectId,
      connectors: enabledConnectors,
      ...(chatMemoryOffRef.current ? { memoryOff: true } : {}),
      turns: finalized.map((line) => ({
        role: line.role === "assistant" ? "ASSISTANT" : "USER",
        content: line.text,
        attachmentIds: line.attachments.map((attachment) => attachment.id),
        turn: line.turn,
      })),
    });
    voiceUnloadPayloadRef.current = savePayload;
    voiceSavingRef.current = true;
    setVoiceSaving(true);

    void (async () => {
      try {
        // Fetch keepalive is capped by browsers at roughly 64 KiB. It protects
        // normal sessions during navigation; larger transcripts still retain
        // the same idempotent payload for retry/beacon fallback.
        const keepalive = new TextEncoder().encode(savePayload).byteLength <= 60_000;
        const response = await fetch("/api/voice/transcript", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: savePayload,
          keepalive,
          signal: AbortSignal.timeout(30_000),
        });
        const data = (await response.json().catch(() => ({}))) as { conversationId?: string; messages?: ClientMessage[]; error?: string };
        if (!response.ok || !data.conversationId || !data.messages) throw new Error(data.error ?? "Couldn’t save the voice transcript.");

        const detached = voiceSaveDetachedRef.current;
        if (!detached) {
          chat.setMessages((current) => {
            const known = new Set(current.map((message) => message.id));
            return [...current, ...data.messages!.filter((message) => !known.has(message.id))];
          });
        }
        realtimeVoice.clearTranscript();
        voiceSessionIdRef.current = null;
        voiceUnloadPayloadRef.current = null;
        setVoiceSaveError(null);
        const now = new Date().toISOString();
        if (!currentConversationId) {
          const title = finalized.find((line) => line.role === "user")?.text.slice(0, 48) || "Voice conversation";
          upsertConversation({
            id: data.conversationId,
            title,
            titleSource: "default",
            model,
            kind: "chat",
            pinned: false,
            folderId: null,
            projectId: activeProjectId,
            activeConnectors: enabledConnectors,
            lastMessageAt: now,
            createdAt: now,
          });
          if (!detached) {
            createdIdRef.current = data.conversationId;
            ownedConversationIdRef.current = data.conversationId;
            setActiveConversationId(data.conversationId);
            if (typeof window !== "undefined") {
              window.history.replaceState(null, "", `/chat/${data.conversationId}`);
              window.__junoSoftRoutePath = `/chat/${data.conversationId}`;
            }
          }
        } else {
          updateConversation(currentConversationId, { lastMessageAt: now });
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : "The voice transcript could not be saved.";
        setVoiceSaveError(message);
        if (voiceSaveDetachedRef.current) toast.error("An earlier voice transcript could not be saved.");
      } finally {
        voiceSavingRef.current = false;
        setVoiceSaving(false);
      }
    })();
  }, [activeProjectId, chat, currentConversationId, enabledConnectors, model, privateMode, realtimeVoice, setActiveConversationId, updateConversation, upsertConversation]);

  const discardFailedVoiceSave = React.useCallback(() => {
    if (voiceSavingRef.current) return;
    realtimeVoice.clearTranscript();
    voiceSessionIdRef.current = null;
    voiceUnloadPayloadRef.current = null;
    setVoiceSaveError(null);
  }, [realtimeVoice]);

  // A new chat whose default model is unavailable starts on Auto and says so
  // here, in one line, until the reader picks a model or sends.
  const modelNoticeLine = modelNotice ? (
    <p
      role="status"
      aria-live="polite"
      className="mx-auto mb-2 w-[calc(100%-1rem)] max-w-2xl rounded-field border border-border/70 bg-popover px-3 py-2 text-ui text-muted-foreground shadow-soft sm:w-full"
    >
      {modelNotice}
    </p>
  ) : null;

  const voiceSaveNotice = voiceSaveError ? (
    <div role="alert" className="mx-auto mb-2 flex max-w-2xl items-center gap-3 border-t border-border px-3 py-2 text-ui">
      <StatusIcons.error aria-hidden="true" className="size-4 shrink-0 text-destructive-ink" />
      <div className="min-w-0 flex-1">
        <p className="font-medium">Voice transcript couldn’t be saved</p>
        <p className="text-caption text-muted-foreground">{voiceSaveError}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          onClick={closeVoice}
          className="pressable inline-flex h-9 items-center gap-1.5 rounded-control px-2.5 text-caption font-medium text-primary hover:bg-primary/10 coarse:h-11 coarse:px-3"
        >
          <ActionIcons.refresh className="size-3.5" />
          Retry
        </button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Pressable
              kind="icon"
              size="lg"
              onClick={discardFailedVoiceSave}
              aria-label="Discard unsaved voice transcript"
              // danger-hover overrides the default accent fill: this one deletes.
              // It does that on its own — the selector is doubled (globals.css)
              // precisely so it outranks a variant's hover utility — so the
              // `hover:bg-transparent` that used to ride along here never painted
              // and only made it look as though two rules were fighting.
              className="danger-hover"
            >
              <ActionIcons.delete className="size-3.5" />
            </Pressable>
          </TooltipTrigger>
          <TooltipContent>Discard unsaved voice transcript</TooltipContent>
        </Tooltip>
      </div>
    </div>
  ) : null;

  // Stable identities for the composer, which is memoised (composer.tsx): it
  // used to re-render — all 3,000 lines of it — on every streamed token,
  // because these arrived as fresh closures each time (PERFORMANCE.md).
  const voiceCall: VoiceCallParts | undefined = voiceOpen
    ? voiceUi
      ? voiceUi.voiceCallParts({ voice: realtimeVoice, onClose: closeVoice, speakerName: agent?.name })
      : {
          state: "connecting",
          status: (
            <span role="status" className="flex items-center gap-2 text-ui text-muted-foreground">
              <GalaxyMark phase="working" size={16} /> Connecting…
            </span>
          ),
          controls: null,
          end: (
            <button
              type="button"
              onClick={closeVoice}
              aria-label="Cancel voice"
              className="grid size-9 place-items-center rounded-full bg-destructive text-destructive-foreground coarse:size-11"
            >
              <CallEnd className="size-4" />
            </button>
          ),
          stream: null,
          processing: false,
          paused: true,
          tone: "muted",
          level: () => 0,
          levels: { you: () => 0, alevr: () => 0 },
        }
    : undefined;

  const onComposerSend = useLatestHandler(sendFromComposer);

  // ——— Codex-style Queue & Steer: non-interrupting mid-turn follow-ups ———
  const [queuedFollowUps, setQueuedFollowUps] = React.useState<QueuedFollowUp[]>([]);
  const queuedFollowUpsRef = React.useRef<QueuedFollowUp[]>(queuedFollowUps);
  queuedFollowUpsRef.current = queuedFollowUps;

  // Isolate queued items per conversation / privacy mode.
  React.useEffect(() => {
    queuedFollowUpsRef.current = [];
    setQueuedFollowUps([]);
    manualStopRef.current = false;
    lastFinishReasonRef.current = null;
  }, [conversationId, privateMode]);

  const enqueueFollowUp = React.useCallback(
    (
      text: string,
      attachments: ClientAttachment[],
      options?: import("@/hooks/use-chat").SendOptions,
    ): import("@/hooks/use-chat").SendResult => {
      const trimmed = text.trim();
      if (!trimmed && attachments.length === 0) return { accepted: false };
      if (queuedFollowUpsRef.current.length >= MAX_CLIENT_QUEUED_FOLLOW_UPS) {
        toast.error(`Up to ${MAX_CLIENT_QUEUED_FOLLOW_UPS} follow-up messages can be queued at once.`);
        return { accepted: false };
      }
      const nextItem: QueuedFollowUp = {
        id:
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `queued-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        text: trimmed,
        attachments,
        options,
        createdAt: Date.now(),
      };
      const next = [...queuedFollowUpsRef.current, nextItem];
      queuedFollowUpsRef.current = next;
      setQueuedFollowUps(next);
      return { accepted: true, queued: true };
    },
    [],
  );

  const removeQueuedFollowUp = React.useCallback((id: string) => {
    const next = queuedFollowUpsRef.current.filter((item) => item.id !== id);
    queuedFollowUpsRef.current = next;
    setQueuedFollowUps(next);
  }, []);

  const requestMidTurnSteer = React.useCallback(
    async (text: string): Promise<"injected" | "client_queue"> => {
      if (privateMode || !currentConversationId) return "client_queue";
      try {
        const res = await fetch("/api/chat/steer", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ conversationId: currentConversationId, text }),
        });
        if (!res.ok) return "client_queue";
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          accepted?: boolean;
          mode?: "injected" | "client_queue";
        } | null;
        return data?.ok && data?.accepted && data?.mode === "injected" ? "injected" : "client_queue";
      } catch {
        return "client_queue";
      }
    },
    [currentConversationId, privateMode],
  );

  const steerLiveFromComposer = React.useCallback(
    async (
      text: string,
      attachments: ClientAttachment[],
      options?: import("@/hooks/use-chat").SendOptions,
    ): Promise<import("@/hooks/use-chat").SendResult> => {
      const trimmed = text.trim();
      if (!trimmed && attachments.length === 0) return { accepted: false };
      if (attachments.length > 0 || privateMode || !currentConversationId) {
        return enqueueFollowUp(text, attachments, options);
      }
      const mode = await requestMidTurnSteer(trimmed);
      if (mode === "injected") {
        toast.message("Live follow-up sent — incorporating on the next step.");
        return { accepted: true };
      }
      return enqueueFollowUp(text, attachments, options);
    },
    [currentConversationId, enqueueFollowUp, privateMode, requestMidTurnSteer],
  );

  const steerQueuedFollowUp = React.useCallback(
    (id: string) => {
      const target = queuedFollowUpsRef.current.find((item) => item.id === id);
      if (!target || target.steering || target.attachments.length > 0) return;
      const marked = queuedFollowUpsRef.current.map((item) =>
        item.id === id ? { ...item, steering: true } : item,
      );
      queuedFollowUpsRef.current = marked;
      setQueuedFollowUps(marked);

      void requestMidTurnSteer(target.text).then((mode) => {
        if (mode === "injected") {
          const remaining = queuedFollowUpsRef.current.filter((item) => item.id !== id);
          queuedFollowUpsRef.current = remaining;
          setQueuedFollowUps(remaining);
          toast.message("Live follow-up sent — incorporating on the next step.");
          return;
        }
        const current = queuedFollowUpsRef.current;
        const found = current.find((item) => item.id === id);
        if (!found) return;
        const reordered = [{ ...found, steering: false }, ...current.filter((item) => item.id !== id)];
        queuedFollowUpsRef.current = reordered;
        setQueuedFollowUps(reordered);
        toast.message("Finishing this reply — queued to send next.");
      });
    },
    [requestMidTurnSteer],
  );

  const onComposerQueue = useLatestHandler(enqueueFollowUp);
  const onComposerSteerLive = useLatestHandler(steerLiveFromComposer);

  // Auto-drain the first queued follow-up when a turn completes cleanly
  // (`isBusy` transitions true → false and was NOT manually stopped/errored).
  const wasBusyForQueueRef = React.useRef(chat.isBusy);
  React.useEffect(() => {
    const wasBusy = wasBusyForQueueRef.current;
    wasBusyForQueueRef.current = chat.isBusy;
    if (chat.isBusy) {
      if (!wasBusy) {
        manualStopRef.current = false;
        lastFinishReasonRef.current = null;
      }
      return;
    }
    if (!wasBusy) return;
    if (
      manualStopRef.current ||
      chat.status === "error" ||
      lastFinishReasonRef.current === "user_stopped" ||
      chat.pendingClarification ||
      voiceOpen ||
      voiceSaving ||
      !!voiceSaveError ||
      voiceTurnSending
    ) {
      return;
    }
    const queue = queuedFollowUpsRef.current;
    if (queue.length === 0) return;
    const [next, ...rest] = queue;
    queuedFollowUpsRef.current = rest;
    setQueuedFollowUps(rest);
    void sendFromComposerRef.current(next.text, next.attachments, next.options);
  }, [
    chat.isBusy,
    chat.status,
    chat.pendingClarification,
    voiceOpen,
    voiceSaving,
    voiceSaveError,
    voiceTurnSending,
  ]);
  const onSubmitClarification = useLatestHandler((answers: Parameters<typeof chat.resolvePendingClarification>[0]) => chat.resolvePendingClarification(answers));
  const onSkipClarification = useLatestHandler(() => chat.resolvePendingClarification([], true));
  const onOpenVoice = useLatestHandler(openVoice);
  const onClearQuote = React.useCallback(() => setComposerQuote(null), []);
  const composerFootnote = React.useMemo(
    () =>
      forkedFrom ? (
        <p className="py-1">This branch isn’t saved. It continues from the fork point with full context.</p>
      ) : privateMode ? (
        <p className="py-1">Incognito chats are not saved or added to memory.</p>
      ) : chatMemoryOff ? (
        // Shown at every width: below md there is no header band for the mark.
        <p className="py-1">Memory is off for this chat. Nothing in it is used from memory or saved to it.</p>
      ) : (
        <p className="hidden sm:block">{`${PRODUCT_NAME} can make mistakes. Check important info.`}</p>
      ),
    [forkedFrom, privateMode, chatMemoryOff],
  );

  const contextUsage = React.useMemo(() => {
    if (privateMode) return null;
    for (let i = chat.messages.length - 1; i >= 0; i--) {
      const message = chat.messages[i];
      if (message.role === "ASSISTANT" && !message.streaming && !message.pending && !message.error) {
        return contextUsageFrom(message.activity);
      }
    }
    return null;
  }, [chat.messages, privateMode]);
  const composer = (
    <Composer
      conversationId={conversationId}
      draftSession={composerDraftSession}
      // Armed only when there is NO prompt to auto-send. `?q=…&research=1`
      // goes out through chat.send with `deepResearch` set (the effect below),
      // never through the composer's own submit — so the composer's
      // `setResearch(false)` after a send never ran, and the pill it had been
      // seeded with quietly made the NEXT typed message a second research run.
      initialResearch={!!initialPromptResearch && !initialPrompt}
      model={model}
      onModelChange={setModel}
      onSend={onComposerSend}
      taskModeControl={taskModeControl}
      contextUsage={contextUsage ? <ContextUsageMeter usage={contextUsage} /> : undefined}
      chatMemory={chatMemory}
      modeControl={researchSteering?.accepting ? (
        <GuideModeSwitch mode={researchGuideMode} onModeChange={setResearchGuideMode} disabled={research.busy || research.disconnected || research.failed} className="mb-2" />
      ) : undefined}
      isBusy={chat.isBusy}
      status={chat.status}
      queuedMessages={queuedFollowUps}
      onQueueMessage={onComposerQueue}
      onSteerLive={onComposerSteerLive}
      canSteerLive={!privateMode && !!currentConversationId && !voiceOpen}
      onSteerQueued={steerQueuedFollowUp}
      onRemoveQueued={removeQueuedFollowUp}
      // Stopping a deep-research turn has to stop BOTH halves. The stream is
      // only the tail of it: cancel the generation without cancelling the run
      // and a worker keeps searching and keeps spending against a turn nobody
      // is waiting for any more. Order matters — the run first, so the money
      // stops even if the stream teardown throws.
      onStop={
        guidingResearch
          ? () => {
              manualStopRef.current = true;
              researchSteering.stop();
              chat.stop();
            }
          : // A live task and a streaming reply can both exist at once — the
            // clarification path suppresses `steerMode` and lets an ordinary
            // send through, and so does a follow-up chip — and Stop has to end
            // whichever of the two the reader is watching. The generation wins
            // while it is streaming: it is the thing moving on screen, and
            // reading "Stop" over a live stream as an offer to cancel a
            // twenty-minute task nobody mentioned is the more expensive misread.
            workSteering && !chat.isBusy
            ? // A task is not this conversation's generation, so there is no
              // stream to tear down beside it: Stop ends the attempt, the way
              // it already ends a research run.
              () => {
                manualStopRef.current = true;
                void workSteering.stop();
              }
            : () => {
                manualStopRef.current = true;
                chat.stop();
              }
      }
      steering={
        guidingResearch
          ? {
              active: true,
              standalone: true,
              placeholder: "Add direction for the next research round…",
              sendLabel: "Guide the research",
              stopLabel: "Stop the research",
              onSteer: research.guide,
            }
          : workSteering
            ? {
                active: true,
                // Nothing is streaming: the run was dispatched minutes ago and
                // `isBusy` is false for its whole life. See the prop's note.
                standalone: true,
                // With several tasks live, the field names the one it goes to.
                placeholder: delegatedComposerPlaceholder(
                  workSteering.mode,
                  liveTaskCount > 1 ? composerTask?.session?.title ?? null : null
                ),
                sendLabel:
                  workSteering.mode.kind === "answer"
                    ? "Answer the task’s question"
                    : "Add this to the running task",
                // Whatever `onStop` above will actually end. The two can be
                // live at once, and a button reading "Stop the task" that
                // cancels a stream — or the reverse — is the one word this
                // control can afford spent on the wrong thing.
                stopLabel: chat.isBusy ? "Stop generating" : "Stop the task",
                above: <PendingSteers steers={composerTask?.pendingSteers ?? []} />,
                onSteer: workSteering.send,
              }
            : null
      }
      pendingClarification={chat.pendingClarification}
      onSubmitClarification={onSubmitClarification}
      onSkipClarification={onSkipClarification}
      onCancelClarification={chat.cancelPendingClarification}
      voiceCall={voiceCall}
      onOpenVoiceMode={!privateMode && !voiceOpen && !voiceSaving && !voiceSaveError && !voiceTurnSending && !chat.pendingClarification ? (planAllowsVoice ? onOpenVoice : nudgeVoiceUpgrade) : undefined}
      quotaReached={quotaReached}
      freeAllowanceUsed={freeAllowanceUsed}
      webSearchEnabled={webSearchEnabled}
      onToggleWebSearch={setWebSearchEnabled}
      reasoningEffort={reasoningEffort}
      onReasoningChange={setReasoningEffort}
      fastMode={fastMode}
      onToggleFastMode={setFastMode}
      ultraFast={ultraFast}
      onToggleUltraFast={setUltraFast}
      proMode={proMode}
      onToggleProMode={setProMode}
      connectorsEnabled={enabledConnectors}
      onToggleConnector={toggleConnector}
      onEnableConnectors={enableConnectors}
      quote={composerQuote}
      onClearQuote={onClearQuote}
      privateMode={privateMode}
      voiceActive={voiceOpen}
      voiceCanSeeImages={realtimeVoice.capabilities?.videoInput ?? true}
      sendLocked={voiceSaving || !!voiceSaveError || voiceTurnSending}
      draftLocked={!!voiceSaveError || voiceTurnSending}
      placeholder={
        privateMode
          ? "Ask anything"
          : voiceSaveError
              ? "Retry or discard the unsaved voice transcript above."
              : voiceTurnSending
                ? "Sending this voice turn…"
                : voiceOpen
                  ? "Type while you talk…"
                  : agent
                    ? `Message ${agent.name}`
                    : hasMessages ? `Reply to ${PRODUCT_NAME}` : undefined
      }
      selectedProjectId={activeProjectId}
      onPickProject={handlePickProject}
      // One element serves both places the composer stands; the landing frame
      // matches the dock's width, so the first send moves it without resizing.
      frame={hasMessages && handoff !== "leaving" ? "dock" : "landing"}
      // The line under the dock. What is different about this chat outranks
      // the standing notice, which is hidden on phones, where the dock has no
      // room to spare (the slot keeps its height either way).
      footnote={composerFootnote}
    />
  );

  /* Share + the incognito ghost, at the right of the column header band below,
   * across from the conversation title.
   *
   * There used to be a second destination: a `#juno-top-actions-slot` node in
   * the app shell that this cluster portalled into when the shell rendered one.
   * The shell stopped rendering it when the header switcher was removed, so the
   * lookup returned null on every route, every `!topActionsSlot` term was
   * always true, and the portal never ran. Deleted rather than left as a seam
   * the next reader has to prove dead a second time. */
  const topActionsSlotOwner = pathname === "/" || !!pathname?.startsWith("/chat");
  const headerConversation = currentConversationId ? conversations.find((c) => c.id === currentConversationId) : undefined;
  const headerTitle = headerConversation?.title ?? "";

  // Subtle, calm Auto-Mode capability pill — shown ONLY when Code or Work/Orbit
  // auto-engages or the model escalates via tools (zero noisy switcher in plain chat).
  const unifiedModePillNode = !privateMode && unifiedModePill ? (
    <Tooltip>
      <TooltipTrigger asChild>
        {hasWorkspacePaneContent ? (
          <button
            type="button"
            data-unified-mode-pill={unifiedModePill.mode}
            onClick={() =>
              dispatchWorkspacePane({
                type: "open_workspace",
                tab: unifiedModePill.suggestedPaneTab ?? (patchSession ? "diff" : "terminal"),
                conversationId: currentConversationId,
                focusReason: "code",
              })
            }
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-surface-2 px-2.5 text-label font-medium text-muted-foreground shadow-elev-1 transition-colors duration-fast hover:border-border hover:text-foreground"
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                unifiedModePill.mode === "code" ? "bg-primary" : "bg-success"
              )}
            />
            <span>{unifiedModePill.label}</span>
          </button>
        ) : (
          <span
            data-unified-mode-pill={unifiedModePill.mode}
            className="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-hairline bg-surface-2 px-2.5 text-label font-medium text-muted-foreground shadow-elev-1"
          >
            <span
              aria-hidden="true"
              className={cn(
                "size-1.5 rounded-full",
                unifiedModePill.mode === "code" ? "bg-primary" : "bg-success"
              )}
            />
            <span>{unifiedModePill.label}</span>
          </span>
        )}
      </TooltipTrigger>
      <TooltipContent>{unifiedModePill.detail}</TooltipContent>
    </Tooltip>
  ) : null;

  const actionsContent = (
    <div
      className={cn(
        // In incognito the cluster is the toggle alone (everything else in it
        // is gated on `!privateMode`), and it stays visible: it is the "on"
        // state and the way out (private-chat-toggle.tsx).
        "conversation-actions flex items-center gap-1",
        (sidePanelOpen || thoughtOpenId) && "hidden"
      )}
    >
      {/* When a brand-new thread has no title yet, keep the auto-mode pill quiet here. */}
      {!headerTitle && unifiedModePillNode}
      {/* "Memory off for this chat", said quietly in the cluster that holds
          its switch (the More menu). First, as a fact about the chat rather
          than something in it. */}
      {!privateMode && chatMemoryOff && <MemoryOffMark />}
      {/* What this chat made, and what it used — see session-outputs.tsx. It
          leads the cluster because it is about the conversation itself, while
          Share and incognito are about who else can see it. Hidden in private
          mode with the rest of the cluster: an incognito turn writes no
          artifact and leaves no receipt, so the panel would be an index of
          nothing. */}
      {!privateMode && (
        <SessionOutputs
          artifacts={openableArtifacts}
          messages={chat.messages}
          onOpen={loadWholeTranscript}
          onOpenArtifact={(identifier) => openArtifactByIdentifier(identifier)}
          onOpenAttachment={openAttachment}
        />
      )}

      {hasWorkspacePaneContent && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Pressable
              kind="icon"
              size="lg"
              aria-label="Open split workspace"
              onClick={() =>
                dispatchWorkspacePane({
                  type: "open_workspace",
                  tab: unifiedModePill?.suggestedPaneTab ?? (patchSession ? "files" : "terminal"),
                  conversationId: currentConversationId,
                  focusReason: "code",
                })
              }
              className="h-9 w-auto gap-1.5 px-2.5 text-ui text-muted-foreground hover:text-foreground"
            >
              <PanelRightOpen className="size-4" />
              <span>Workspace</span>
            </Pressable>
          </TooltipTrigger>
          <TooltipContent>Open split code &amp; diff workspace</TooltipContent>
        </Tooltip>
      )}
      {/* Share — saved, non-private chats with at least one message. */}
      {!privateMode && currentConversationId && hasMessages && (
        <Tooltip>
          <TooltipTrigger asChild>
            {/* The header's one family (owner, 15 Nov 2026): every control a
                bare 36px target with an 18px glyph and a fill under the
                pointer. Share was a grey 32px pill beside them. */}
            <Pressable
              kind="icon"
              size="lg"
              aria-label="Share chat"
              onClick={() => setShareOpen(true)}
              className="h-9 w-auto gap-1.5 px-3 text-ui text-muted-foreground hover:text-foreground"
            >
              <ActionIcons.share className="size-4.5" />
              <span>Share</span>
            </Pressable>
          </TooltipTrigger>
          <TooltipContent>Share chat</TooltipContent>
        </Tooltip>
      )}
      {/* The conversation's own menu: Export (Copy as Markdown, Download,
          Print), Continue on iPhone / Mac, and Memory off — keeping the active
          chat top bar calm (3–4 controls max). */}
      {!privateMode && currentConversationId && hasMessages && (
        <ConversationMoreMenu
          onExport={(kind) => void exportChat(kind)}
          memory={chatMemory}
          continueOn={{
            conversationId: currentConversationId,
            title: headerTitle || undefined,
          }}
        />
      )}
      <PrivateChatToggle
        active={privateMode}
        disabled={chat.isBusy || voiceOpen || voiceSaving || !!voiceSaveError || voiceTurnSending}
        onToggle={togglePrivateMode}
      />
    </div>
  );

  // What the header band calls this conversation. Read from the app context
  // rather than a local copy so the AI rename lands here the moment the
  // sidebar gets it, on the same cross-fade.
  // The starter row is for the ordinary empty chat only: incognito already
  // carries its own two-line header, the clarify gate owns the column while it
  // is waiting for an answer, and the handoff needs the row to leave with the
  // greeting rather than blink out when the branch unmounts.

  currentConversationIdRef.current = currentConversationId;
  privateModeRef.current = privateMode;
  const showProjectCrumb = Boolean(activeProjectId && !privateMode && currentConversationId && projectMeta?.id === activeProjectId);
  const headerTitleSource = headerConversation?.titleSource;

  return (
    <ThoughtPanelProvider value={thoughtPanel}>
    <div
      ref={layoutRef}
      data-juno-chat-root
      data-juno-chat-mount-id={chatMountId}
      // `@container/split`: this box is the size class for everything docked
      // inside it (split-layout.ts). Every `@[50rem]/split:` step below, and
      // the ones the thought and canvas panels carry, reads its width — never
      // the window's, which the sidebar takes 304px of without telling anyone.
      // A `container-type` box is also the containing block for `position:
      // fixed` descendants, so a fullscreened canvas (`fixed inset-0` in
      // canvas-panel) fills this mount rather than `<main>`, the nearest
      // container before this one: the verify-email banner and the mobile top
      // bar the shell mounts above the page stay in view over it, where they
      // used to be covered. Kept on purpose — the shell's chrome is how the
      // user leaves a conversation, and a canvas is a view of one.
      className="@container/split relative flex h-full min-h-0 w-full overflow-hidden"
    >
      {/*
       * The chat column and the thought dock share one flex box, and THIS box
       * decides whether they sit side by side or stack. It has to be a child
       * of the `@container/split` mount: a container query only ever matches
       * against an ancestor, so the `@[50rem]/split:flex-row` this switch used
       * to carry on the mount itself never applied. The mount stayed a column
       * at every width, the dock took the full height and the chat column
       * collapsed to nothing — opening the thought process on a desktop
       * blanked the conversation and the composer.
       */}
      <div
        className={cn(
          "flex min-h-0 min-w-0 flex-1",
          // Below the split the dock stacks ABOVE the composer instead of
          // replacing the whole chat column; at the split it docks beside it.
          thoughtOpenId && !sidePanelOpen ? "flex-col @[50rem]/split:flex-row" : "flex-row",
          // Below the split the canvas covers the chat: nothing of this box shows.
          sidePanelOpen && "hidden @[50rem]/split:flex"
        )}
      >
        {/* Chat column */}
        {/* Below the split the canvas replaces the chat entirely — a split there
            leaves the chat column narrower than a phone. The thought dock keeps
            only the composer: transcript and header give way, the composer stays
            typeable under the dock. */}
        <div
          className={cn(
            "relative flex min-h-0 min-w-0 flex-col overflow-hidden",
            thoughtOpenId && !sidePanelOpen
              ? "h-auto flex-none @[50rem]/split:h-full @[50rem]/split:flex-1"
              : "h-full flex-1",
            sidePanelOpen && "hidden @[50rem]/split:flex"
          )}
        >
          {/* Kept in incognito, so the toggle that turned it on stays in place
              as its "on" pill and the way back out. Only a forked branch
              (also private transport) trades it for the band below. */}
          {topActionsSlotOwner && !forkedFrom && (
            <ThreadHeader
              className={thoughtOpenId ? "!hidden @[50rem]/split:!flex" : undefined}
              title={headerTitle ? (
                <>
                  <AnimatedTitle title={headerTitle} animate={headerTitleSource === "ai"} subject={currentConversationId} />
                  {room.detail && (
                    <span className="block truncate text-caption font-normal text-muted-foreground">{roomMembersLine(room.detail)}</span>
                  )}
                </>
              ) : undefined}
              project={
                showProjectCrumb && projectMeta ? (
                  <>
                    <Link href={`/projects/${projectMeta.id}`} className={threadProjectClass}>{projectMeta.name}</Link>
                    {unifiedModePillNode}
                  </>
                ) : (
                  unifiedModePillNode
                )
              }
              actions={actionsContent}
            />
          )}

          {memoryNotice && !phoneWidth && (
            <div className="flex justify-center px-4 pt-2">
              {/* Names what was saved and offers View, Edit and Undo; owns its
                  own timer, so a second update never inherits the first's. */}
              <MemoryUpdatedNotice key={memoryNotice.key} write={memoryNotice.write} onDismiss={dismissMemoryNotice} />
            </div>
          )}
          {/* A phone never gets it over the conversation: the answer's own
              chip says it, so only a screen reader is told (the unnamed write,
              which has no chip, is drawn above the composer instead). */}
          {memoryNotice && phoneWidth && memoryNotice.write && (
            <MemoryUpdatedAnnouncement key={memoryNotice.key} write={memoryNotice.write} onDismiss={dismissMemoryNotice} />
          )}

          {/* Private-transport band — grid-rows collapse keeps height animation
              smooth. A forked branch's header at every width. Plain incognito
              needs it only below md, where the header band (and the toggle
              in it) is not drawn: there it names the mode and is the way
              out. From md up the toggle does both, in place. */}
          <div
            ref={incognitoBandRef}
            // Folded, the band is invisible but its close button was still in
            // the tab order: `inert` takes it out (as dictation-swap does).
            inert={!privateMode}
            className={cn(
              "relative z-30 grid transition-[grid-template-rows,opacity] duration-base ease-out-soft motion-reduce:transition-none",
              privateMode ? "grid-rows-[1fr] opacity-100 pointer-events-auto" : "grid-rows-[0fr] opacity-0 pointer-events-none",
              !forkedFrom && "md:hidden"
            )}
          >
            <div className={cn("min-h-0 overflow-hidden", !privateMode && "pointer-events-none")}>
              <div className="conversation-header flex h-11 shrink-0 items-center justify-between border-b border-border/60 text-ui text-muted-foreground">
                {forkedFrom ? (
                  <div className="inline-flex min-w-0 items-center gap-2 font-medium">
                    <GitFork className="size-4 shrink-0 text-primary" />
                    <span className="min-w-0 truncate">
                      Branched from <span className="font-sans italic">&ldquo;{forkedFrom.title}&rdquo;</span>
                    </span>
                    <span className="shrink-0 font-mono text-label text-muted-foreground">
                      {forkedFrom.count} {forkedFrom.count === 1 ? "message" : "messages"}
                    </span>
                  </div>
                ) : (
                  <div className="inline-flex items-center gap-2 font-medium text-foreground">
                    {/* The toggle's own mark in its ON cut, so the band and the
                        control that set the mode name one state with one
                        drawing. It was a slashed eye, the set's "hide". */}
                    <IncognitoGlyph on size={18} />
                    Incognito chat
                  </div>
                )}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      ref={leaveIncognitoRef}
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        askBeforeLeavingIncognito(() => exitPrivateMode());
                      }}
                      // `.pressable` carries the tonal hover's timing and the dip
                      // on --dur-press; the stray `active:scale-95` ran the press
                      // at the colour's 120ms, to a deeper scale than any other
                      // control in the header.
                      className="pressable pointer-events-auto relative z-30 flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground coarse:size-11 motion-reduce:transition-[color,background-color,border-color,opacity,box-shadow,filter] motion-reduce:active:scale-100"
                      aria-label={forkedFrom ? "Discard branch" : "Leave incognito"}
                    >
                      <ActionIcons.dismiss className="size-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>{forkedFrom ? "Discard branch" : "Leave incognito"}</TooltipContent>
                </Tooltip>
              </div>
            </div>
          </div>

          {/* Main column — settles into a quiet framed card in a forked branch.
              Plain incognito is not framed: the whole panel takes the
              incognito ground instead (incognito.css), flat, as Graphite
              surfaces are. */}
          <div
            className={cn(
              // The frame fades in; its inset does not travel. This used to
              // transition `margin` and `border-radius`, which re-laid-out the
              // whole transcript column on every frame for 360ms: the windowed
              // transcript re-measured, the composer's width crept, and long
              // answers re-wrapped line by line (D27: only transform, opacity,
              // clip-path and grid rows animate). Now the inset lands in one
              // frame and the card's fill, edge and shadow cross-fade over it.
              // Those are Tier A, so they fade under reduced motion too.
              "flex min-h-0 flex-1 flex-col overflow-hidden transition-[border-color,background-color,box-shadow] duration-slow ease-out-soft",
              forkedFrom
                // `bg-card`, not `bg-card/50` — half a 6.5% fill over black is
                // ~3.3%, so the "quiet framed card" a branch settles into was a
                // rounded border with the page inside it.
                ? "m-2 rounded-popover border border-border/70 bg-card shadow-soft sm:m-3 sm:rounded-composer"
                : "m-0 rounded-none border border-transparent bg-transparent shadow-none"
            )}
          >
            {agent && !privateMode ? (
              <AgentThreadHeader
                agent={agent}
                state={agentState ?? "idle"}
                taskTitle={
                  composerTask?.session?.title ??
                  [...taskSessions].reverse().find((session) => !isTerminalStatus(session.status))?.title ??
                  taskSessions[taskSessions.length - 1]?.title ??
                  null
                }
                levelRef={voiceOpen ? realtimeVoice.levelRef : undefined}
                activePanelTab={agentPanelTab}
                onTogglePanel={toggleAgentTab}
              />
            ) : null}
            {/* `handoff === "leaving"` holds the empty branch through its one exit
                beat after the first message lands — see the handoff block above. */}
            {hasMessages && handoff !== "leaving" ? (
              // Message view
              <div className="flex min-h-0 flex-1 flex-col relative h-full">
                {findOpen && (
                  <ConversationFind
                    key={conversationId ?? "new"}
                    messages={displayMessages}
                    onSearch={loadWholeTranscript}
                    onClose={() => setFindOpen(false)}
                    loadingHistory={chat.loadingOlder}
                    hasOlderHistory={chatHistory.hasOlder}
                  />
                )}
                <AgentThreadContext.Provider value={agentThreadIdentity}>
                <LiveUIHostProvider value={liveUIHost}>
                <PromoteCodeProvider onPromote={handlePromoteCodeBlock}>
                {/* Below the split the thought dock covers the transcript; the
                    wrapper hides it without unmounting so the portalled panel's
                    owner (ActivityTimeline) and its clock keep running. */}
                <div className={cn("flex min-h-0 flex-1 flex-col", thoughtOpenId && "hidden @[50rem]/split:flex")}>
                <MessageList
                  /*
                   * KEYED ON THE ROUTE'S CONVERSATION, which does two things
                   * that were both missing.
                   *
                   * App Router preserves this ChatView across /chat/A → /chat/B
                   * (see the note on the deep-link ref above), so the transcript
                   * used to have the next conversation's messages pushed through
                   * the same mounted list. Two pieces of state that are only
                   * correct per thread came along with it: `prevRef`, which the
                   * follow reads to decide whether the reader was at the bottom
                   * — so a chat you had scrolled up in opened the NEXT chat at
                   * that same offset instead of at its last turn — and `seenRef`,
                   * which exists to stop an already-written conversation
                   * replaying its entrances, and which was seeded with the
                   * LENGTH OF THE PREVIOUS ONE, so opening a long thread after a
                   * short one cascaded every message past the short one's count.
                   * A fresh mount is the fix for both, and it is also what gives
                   * the switch something to animate.
                   *
                   * `conversationId`, the ROUTE's id — never `currentConversationId`.
                   * A brand-new chat gets its id from the first reply and rewrites
                   * its own URL with replaceState; keying on the live id would
                   * remount the list mid-stream and drop the reply being written
                   * into it. The route prop stays null through all of that.
                   */
                  key={conversationId ?? "new"}
                  history={chatHistory}
                  loadingOlder={chat.loadingOlder}
                  onLoadOlder={loadOlderMessages}
                  entrance={handoff === null}
                  className={handoff === "entering" ? "motion-safe:animate-fade-in" : undefined}
                  messages={displayMessages}
                  inlineRuns={privateMode ? [] : [
                    ...(research.run ? [{ id: research.run.id, createdAt: research.run.createdAt ?? "", node: <ResearchRunPanel runId={research.runId} run={research.run} events={research.events} busy={research.busy} notice={research.notice} post={research.post} disconnected={research.disconnected} failed={research.failed} reload={research.reload} fetchedAt={research.fetchedAt} className="mt-5" /> }] : []),
                    ...research.history.filter(run => run.id !== research.runId).map(run => ({ ...run, node: <HistoricalResearchRunPanel runId={run.id} /> })),
                    // Placed by its own createdAt, so it lands under the turn that
                    // asked for it rather than at the end of a transcript the
                    // reader has carried on adding to while it worked.
                    // Every task, stacked by its own createdAt, newest last.
                    // A task another crew member (or the person) owns speaks as
                    // Juno here rather than as this thread's member.
                    ...crossMessages.messages.map((row) => ({
                      id: `cross-${row.id}`,
                      createdAt: row.createdAt,
                      node: <CrossMessageRow row={row} />,
                    })),
                    ...workTasks.sessions.map((session) => ({
                      id: session.id,
                      createdAt: session.createdAt,
                      node: (
                        <ConversationTaskPanel
                          session={session}
                          onReport={reportTask}
                          className="mt-5"
                          actor={
                            agent && (session.agentId === undefined || session.agentId === agent.id)
                              ? agent.name
                              : undefined
                          }
                        />
                      ),
                    })),
                  ]}
                  busy={chat.isBusy}
                  status={chat.status}
                  artifacts={chat.artifacts}
                  onOpenArtifact={openArtifactByIdentifier}
                  onArtifactChanged={handleArtifactChanged}
                  onRegenerate={chat.regenerate}
                  onRegenerateAt={privateMode ? undefined : chat.regenerateAt}
                  onSelectBranch={privateMode ? undefined : chat.selectBranch}
                  onContinue={chat.continueResponse}
                  onEdit={chat.editAndResend}
                  onResend={chat.resendUnsent}
                  onFeedback={chat.setFeedback}
                  onFork={handleFork}
                  onSpeak={handleSpeak}
                  speakingId={speakingId}
                  privateMode={privateMode}
                  onImageEdit={chat.sendImageEdit}
                  onOpenAttachment={privateMode ? undefined : openAttachment}
                  currentModelId={model}
                  conversationTitle={privateMode ? "Incognito chat" : headerTitle || undefined}
                  // The header band above draws the visible h1 from md up,
                  // except in incognito, where the band is dropped — and only
                  // once it has a title. On the first send the messages exist
                  // before the new conversation reaches the app context's list,
                  // so `headerTitle` is "" and the band renders its spacer, not
                  // an <h1>; keying this on the band alone left the page with no
                  // h1 at all for that window. The list's hidden fallback stays
                  // until the band has something to show.
                  titleShownInHeader={topActionsSlotOwner && !privateMode && !!headerTitle}
                  speakerFor={room.detail ? roomSpeakerFor : undefined}
                />
                </div>
                </PromoteCodeProvider>
                </LiveUIHostProvider>
                </AgentThreadContext.Provider>
                <AnswerSelectionBar
                  scopeRef={layoutRef}
                  activeQuote={composerQuote}
                  canSend={!chat.isBusy && !voiceSaving && !voiceSaveError && !voiceTurnSending}
                  {...answerSelection}
                />
                <div
                  ref={dockComposerRef}
                  className={cn(
                    "relative isolate w-full",
                    privateMode && "px-2 sm:px-4"
                  )}
                >
                  {agent && !privateMode && agentPanelTab !== "computer" && agentPanelTab !== "machine" ? (
                    <div className="pointer-events-none absolute bottom-full right-4 z-10 mb-3 hidden @[50rem]/split:block">
                      <AgentComputerPip agent={agent} onOpen={() => setAgentTab("computer")} />
                    </div>
                  ) : null}
                  {voiceOpen && voiceUi && <voiceUi.VoiceCallNotices voice={realtimeVoice} />}
                  {voiceSaveNotice}
                  {memoryNotice && phoneWidth && !memoryNotice.write && (
                    <div className="mb-2 flex justify-center px-2">
                      <MemoryUpdatedNotice key={memoryNotice.key} write={null} onDismiss={dismissMemoryNotice} />
                    </div>
                  )}
                  {composer}
                </div>
              </div>
            ) : (
              // Empty / greeting view (V3 home): the composer at the panel's
              // optical centre, the greeting resting on it, at most three
              // suggestions from real state hanging beneath (composer.css,
              // `.chat-home`). overflow-x-clip so the composer aura can never put
              // a horizontal scrollbar over dead space.
              <div className="relative flex h-full min-h-0 flex-1 flex-col overflow-y-auto overflow-x-clip">
                {/*
                  `isolate` bounds where the aura is allowed to fall: it paints on
                  z-index -1, so without a floor here the bloom would drop to
                  whatever distant ancestor establishes a stacking context.
                */}
                <div className="chat-home page-gutter relative isolate">
                    {/* Headers cross-fade — opacity only; scale was causing a jump. */}
                    <div
                      className={cn(
                        "chat-home__greet grid w-full grid-cols-1 grid-rows-1 justify-items-center",
                        // The greeting's exit beat: up and out on title-out while
                        // the composer below holds still for its travel. Forwards
                        // fill, or the final frame would snap back before the swap
                        // — same pattern as the memory pill above.
                        handoff === "leaving" &&
                          "motion-safe:animate-title-out motion-safe:[animation-fill-mode:forwards]"
                      )}
                    >
                      <div
                        aria-hidden={Boolean(privateMode || chat.pendingClarification)}
                        inert={Boolean(privateMode || chat.pendingClarification)}
                        className={cn(
                          // The two greetings hand over rather than cross: the
                          // one leaving goes on the exit rung, the one arriving
                          // waits until it has all but gone (120ms) and takes
                          // the slow rung, so the two headlines (which share
                          // this cell) are never both half-there as a double
                          // exposure. An arbitrary property, not `delay-[…]`:
                          // tailwindcss-animate also claims `delay-*`, and
                          // Tailwind drops the ambiguous class without a rule.
                          "col-start-1 row-start-1 flex w-full flex-col items-center justify-center transition-opacity ease-out-soft",
                          privateMode || chat.pendingClarification
                            ? "pointer-events-none opacity-0 duration-exit"
                            : "opacity-100 duration-slow [transition-delay:120ms]"
                        )}
                      >
                        {agent ? (
                          <AgentGreeting
                            agent={agent}
                            onSelectSuggestion={(chip) => void sendFromComposer(chip, [])}
                          />
                        ) : (
                          <EmptyGreeting />
                        )}
                      </div>
                      <div
                        aria-hidden={Boolean(!privateMode || chat.pendingClarification)}
                        inert={Boolean(!privateMode || chat.pendingClarification)}
                        className={cn(
                          // Incognito's greeting rises the last 6px as it fades
                          // in, on the same rung as the ground turning under it,
                          // so the room, the headline and the toggle change as
                          // one, and sinks the same 6px as it leaves (the hand-
                          // over timing is the greeting's above). Reduced
                          // motion keeps only the fade.
                          "col-start-1 row-start-1 flex w-full flex-col items-center justify-center transition-[opacity,transform] ease-out-soft motion-reduce:transform-none",
                          privateMode && !chat.pendingClarification
                            ? "translate-y-0 opacity-100 duration-slow [transition-delay:120ms]"
                            : "pointer-events-none translate-y-1.5 opacity-0 duration-exit"
                        )}
                      >
                        <PrivateGreeting />
                      </div>
                    </div>

                    <div
                      ref={emptyComposerRef}
                      className={cn(
                        "chat-home__composer relative isolate w-full",
                        // Incognito draws no tray under the home composer
                        // (composer.tsx, `showTray`), and the track is centred,
                        // so the composer dropped half the tray's height in one
                        // frame as the room changed around it. Holding the
                        // tray's place (12px gap + 34px row, signature.css §12)
                        // keeps the one thing being typed into still.
                        privateMode && "pb-[46px]"
                      )}
                    >
                      {/* No dot field behind the home composer any more (Graphite §1:
                          no decorative drawing in the product). Masked to stay
                          clear of the greeting, the chips and the tray, what was
                          left on screen was broken arcs of dots beside the
                          composer, which read as a rendering fault, not a mark.
                          The construction stays on the marketing site. */}
                      {voiceOpen && voiceUi && <voiceUi.VoiceCallNotices voice={realtimeVoice} />}
                      {voiceSaveNotice}
                      {modelNoticeLine}
                      {composer}
                    </div>
                    {/* The third track balances the first, so the composer sits
                        at the panel's centre. It stays empty: the starter chips
                        (Code, Write, Plan, Learn) are gone from the home (owner,
                        7 Nov 2026); the composer's tray carries Project, Apps
                        and Skills. The arrival focus the chips carried (New
                        chat puts the caret in the composer) stays. */}
                    <div className="chat-home__suggest">
                      {!agent ? (
                        <HomeArrivalFocus
                          hidden={Boolean(privateMode || chat.pendingClarification || voiceOpen || handoff === "leaving")}
                        />
                      ) : null}
                    </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Thought dock — a real column, not an overlay. The chat narrows beside it
            and stays fully readable, scrollable and typeable: no backdrop, no
            dimming, no focus trap, no scroll lock. Sized like the canvas (shrink-0
            column at the split, full-bleed below it) and, since this session,
            resizable like it too — the handle below.
            ActivityTimeline portals the panel in here — see thought-panel-context.
            `duration-slow` sits on an `animate-*` element ON PURPOSE, exactly as
            the canvas does below: tailwindcss-animate makes it the slide's
            duration, which is the intent — so it must come off during a drag, or
            every pointer move would re-trigger a 400ms slide. */}
        {(thoughtOpenId ?? closingThoughtId) && (
          <div
            ref={setThoughtContainer}
            style={thought.width != null ? ({ "--juno-thought-width": `${thought.width}px` } as React.CSSProperties) : undefined}
            className={cn(
              // Below the split: fills the space above the composer (order-first,
              // flex-1). At the split: a full-height fixed-width column again.
              "relative z-40 order-first min-h-0 w-full flex-1 shrink-0 bg-card @[50rem]/split:order-none @[50rem]/split:h-full @[50rem]/split:flex-none",
              // min-w-0 replaces the old lg:min-w-[26rem]: that floor would have
              // silently overridden any drag below 416px and made the new minimum
              // unreachable. The real floor is enforced by thoughtWidthBounds.
              //
              // The left edge carries the resize affordance AT REST. The grip
              // inside the handle stays hidden until hover, which meant nothing on
              // screen ever said this column was draggable — and this is the one
              // panel in the product whose default width is most often wrong for
              // its content.
              "@[50rem]/split:min-w-0 @[50rem]/split:border-l @[50rem]/split:border-border/70 @[50rem]/split:hover:border-border",
              // Undragged: the default class, on the split's own step.
              thought.width == null ? "@[50rem]/split:w-[30rem]" : "@[50rem]/split:w-[var(--juno-thought-width)]",
              thoughtOpenId
                ? // The entrance is a MOUNT effect, so it is dropped for good the
                  // moment the user grabs the handle. Re-adding `animate-in` after
                  // a drag re-triggers it — the dock would replay its slide on
                  // every pointer-up.
                  //
                  // `slide-in-from-right-4` is tailwindcss-animate's hardcoded
                  // translate and `--motion-shift` cannot reach it, so the reduced
                  // tier needs its own fade or it gets the full 16px of travel.
                  animateDock &&
                  "duration-base ease-drawer motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-4 motion-reduce:animate-in motion-reduce:fade-in"
                : // Leaving: absolute, so the chat reflows underneath while the
                  // exit plays — the same recipe the canvas beside it uses.
                  "pointer-events-none absolute inset-y-0 right-0 duration-exit ease-in animate-out fade-out motion-safe:slide-out-to-right-4 fill-mode-forwards",
              thought.resizing && "select-none"
            )}
          >
            {/* Below the split the dock is full-bleed `w-full`, so there is nothing
                to resize and the handle is display:none — matching the canvas. */}
            <button
              type="button"
              {...thought.separatorProps}
              aria-label="Resize thought process panel"
              title="Drag to resize. Arrow keys adjust, Home resets."
              /* The hairline under the pointer tints BEFORE the grip appears, so
                 the edge itself reads as draggable rather than only the 12px the
                 grip happens to occupy. */
              className="group absolute inset-y-0 left-0 z-popper hidden w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-transparent before:transition-colors before:duration-fast before:ease-out-soft motion-reduce:before:transition-none @[50rem]/split:flex @[50rem]/split:hover:bg-primary/10 @[50rem]/split:hover:before:bg-primary/40"
            >
              {/* `bg-popover`. The grip was `bg-background/90` behind a blur — the
                  page colour, over the page, i.e. a handle whose only visible part
                  was its 1px border. It floats above two panels, so it takes the
                  floating rung. */}
              <span className="flex h-12 w-1.5 items-center justify-center rounded-full border border-border/70 bg-popover text-muted-foreground opacity-0 shadow-soft transition-opacity duration-fast ease-out-soft group-hover:opacity-100 group-focus-visible:opacity-100">
                <GripVertical className="size-3.5" />
              </span>
            </button>
          </div>
        )}
      </div>

      {/* Canvas — settles in from the right edge it docks against: a short
          16px slide + fade, not a full-width sweep, so opening reads as the
          card "handing off" to the workspace rather than a scene change. On
          close it lingers (absolute, so the chat reflows underneath) while the
          brief fade-out plays, then unmounts.

          The class strings are the thought dock's, verbatim, for the reasons
          written beside it: `slide-in-from-right-4` is a hardcoded translate
          that --motion-shift cannot reach, so the reduced tier needs its own
          fade or a reader who asked for no motion gets the full 16px; and an
          exit accelerates (`ease-in`, --dur-exit) where an entrance
          decelerates. The canvas had neither — it slid under the preference
          and left on the entrance curve, 40 lines from a panel on the same
          edge that did both right — and the two panels are open at once, so
          the difference was visible side by side. The entrance is the
          drawer curve (`ease-drawer`), the code session's DOCK_ENTER: a
          16px slide is short travel, and `ease-out-expo` made it read as a
          lurch that then hung. It sits in the entrance branch so the exit's
          curve does not depend on which utility Tailwind emits last. */}
      {(openArtifact ?? closingArtifact) && (
        <div
          style={{ "--juno-canvas-width": `${canvas.width ?? CANVAS_SSR_WIDTH}px` } as React.CSSProperties}
          className={cn(
            "relative z-40 size-full bg-background @[50rem]/split:w-[var(--juno-canvas-width)] @[50rem]/split:min-w-[420px] @[50rem]/split:shrink-0 @[50rem]/split:border-l",
            canvas.resizing && "select-none transition-none",
            openArtifact
              ? !canvas.resizing && "duration-base ease-drawer motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-4 motion-reduce:animate-in motion-reduce:fade-in"
              : "pointer-events-none absolute inset-y-0 right-0 duration-exit ease-in animate-out fade-out motion-safe:slide-out-to-right-4 fill-mode-forwards",
            openArtifact && !fullscreen && "@[50rem]/split:relative"
          )}
        >
          {/* The same separator contract the dock has, which this handle
              lacked: it was a focusable button labelled "Resize canvas" that
              answered no key at all, so a keyboard user could reach it, be told
              it resized the canvas, and find that nothing did. Arrows and Home
              work here too now — the drag, the persistence key and the sidebar
              escalation are untouched. */}
          {openArtifact && !fullscreen && (
            <button
              type="button"
              {...canvas.separatorProps}
              aria-label="Resize canvas"
              title="Drag to resize canvas. Arrow keys adjust, Home resets."
              // The dock's hover tint, so the two resizable edges answer the
              // pointer the same way when both are open side by side.
              className="group absolute inset-y-0 left-0 z-popper hidden w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-transparent before:transition-colors before:duration-fast before:ease-out-soft motion-reduce:before:transition-none @[50rem]/split:flex @[50rem]/split:hover:bg-primary/10 @[50rem]/split:hover:before:bg-primary/40"
            >
              <span className="flex h-12 w-1.5 items-center justify-center rounded-full border border-border/70 bg-popover text-muted-foreground opacity-0 shadow-soft transition-opacity duration-fast ease-out-soft group-hover:opacity-100 group-focus-visible:opacity-100">
                <GripVertical className="size-3.5" />
              </span>
            </button>
          )}
          <CanvasPanel
            artifact={(openArtifact ?? closingArtifact)!}
            onClose={closeArtifact}
            onArtifactUpdated={handleArtifactUpdated}
            fullscreen={fullscreen}
            onToggleFullscreen={() => setFullscreen((f) => !f)}
            onQuote={handleQuote}
            shareable={!privateMode}
            liveSource={openArtifact ? canvasLiveSource : null}
          />
        </div>
      )}

      {/* A file — the canvas's column, sizing, handle and motion, verbatim:
          the two are one slot with two occupants (see openAttachment). */}
      {(openDocument ?? closingDocument) && (
        <div
          style={{ "--juno-canvas-width": `${canvas.width ?? CANVAS_SSR_WIDTH}px` } as React.CSSProperties}
          className={cn(
            "relative z-40 size-full bg-background @[50rem]/split:w-[var(--juno-canvas-width)] @[50rem]/split:min-w-[420px] @[50rem]/split:shrink-0 @[50rem]/split:border-l",
            canvas.resizing && "select-none transition-none",
            openDocument
              ? !canvas.resizing && "duration-base ease-drawer motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-4 motion-reduce:animate-in motion-reduce:fade-in"
              : "pointer-events-none absolute inset-y-0 right-0 duration-exit ease-in animate-out fade-out motion-safe:slide-out-to-right-4 fill-mode-forwards",
            openDocument && !fullscreen && "@[50rem]/split:relative"
          )}
        >
          {openDocument && !fullscreen && (
            <button
              type="button"
              {...canvas.separatorProps}
              aria-label="Resize file viewer"
              title="Drag to resize. Arrow keys adjust, Home resets."
              className="group absolute inset-y-0 left-0 z-popper hidden w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-transparent before:transition-colors before:duration-fast before:ease-out-soft motion-reduce:before:transition-none @[50rem]/split:flex @[50rem]/split:hover:bg-primary/10 @[50rem]/split:hover:before:bg-primary/40"
            >
              <span className="flex h-12 w-1.5 items-center justify-center rounded-full border border-border/70 bg-popover text-muted-foreground opacity-0 shadow-soft transition-opacity duration-fast ease-out-soft group-hover:opacity-100 group-focus-visible:opacity-100">
                <GripVertical className="size-3.5" />
              </span>
            </button>
          )}
          <DocumentViewer
            attachment={(openDocument ?? closingDocument)!}
            files={conversationFiles}
            onSelectFile={selectDocument}
            onClose={closeDocument}
            onAsk={privateMode ? undefined : handleDocumentAsk}
            fullscreen={fullscreen}
            onToggleFullscreen={() => setFullscreen((f) => !f)}
          />
        </div>
      )}

      {/* Unified Split/Canvas Patch Session & Orbit Telemetry Workspace Pane */}
      {workspacePane.open && hasWorkspacePaneContent && !openArtifact && !openDocument && (
        <WorkspaceRightPane
          open={workspacePane.open}
          title={
            patchSession
              ? patchSession.title
              : unifiedModePill?.mode === "work"
                ? "Orbit workspace"
                : codeWorkspaceName || "Workspace"
          }
          subtitle={
            patchSession
              ? `v${patchSession.currentVersion} · ${Object.keys(patchSession.workingFiles).length} ${Object.keys(patchSession.workingFiles).length === 1 ? "file" : "files"}`
              : unifiedModePill?.mode === "work"
                ? "Isolated sandbox & live telemetry"
                : "Unified harness"
          }
          mode={splitEngaged(layoutRef.current) ? "column" : "sheet"}
          fullscreen={fullscreen}
          onToggleFullscreen={() => setFullscreen((f) => !f)}
          onClose={closeWorkspacePane}
          pane={canvas}
          ssrWidth={CANVAS_SSR_WIDTH}
          activeTab={workspacePane.tab}
          onTabChange={(tab) =>
            dispatchWorkspacePane({ type: "select_tab", tab, conversationId: currentConversationId })
          }
          focusReason={workspacePane.focusReason ?? "code"}
          patchSession={patchSession}
          selectedFilePath={workspacePane.activeFilePath}
          onSelectFilePath={(filePath) => dispatchWorkspacePane({ type: "select_file", filePath })}
          onEditFile={patchSession ? handleEditPatchFile : undefined}
          onAddFile={patchSession ? handleAddPatchFile : undefined}
          onSavePatchVersion={patchSession ? handleSavePatchVersion : undefined}
          onDiscardPatchWorking={patchSession ? handleDiscardPatchWorking : undefined}
          onToggleHunk={patchSession ? handleTogglePatchHunk : undefined}
          onRollbackPatch={patchSession ? handleRollbackPatch : undefined}
          savingPatch={savingPatch}
          rollingBackPatch={rollingBackPatch}
          technicalState={foldedTechnical}
          previewNode={
            patchSession?.artifactId
              ? (() => {
                  const backed = openableArtifacts.find((a) => a.id === patchSession.artifactId);
                  return backed ? (
                    <CanvasPanel
                      artifact={backed}
                      onClose={closeWorkspacePane}
                      onArtifactUpdated={(updated) => {
                        handleArtifactUpdated(updated);
                        setPatchSession(createPatchSessionFromArtifact(updated, currentConversationId));
                      }}
                      fullscreen={false}
                      onToggleFullscreen={() => setFullscreen((f) => !f)}
                      onQuote={handleQuote}
                      shareable={!privateMode}
                      embedded
                    />
                  ) : null;
                })()
              : null
          }
        />
      )}

      {/* Agent side panel — uses the same split slot as CanvasPanel and DocumentViewer
          (open artifact or document takes precedence). */}
      {agent && !privateMode && !openArtifact && !openDocument && !workspacePane.open && agentPanelTab === "profile" && (
        <div
          style={{ "--juno-canvas-width": `${canvas.width ?? CANVAS_SSR_WIDTH}px` } as React.CSSProperties}
          className={cn(
            "relative z-40 size-full bg-background @[50rem]/split:w-[var(--juno-canvas-width)] @[50rem]/split:min-w-[420px] @[50rem]/split:shrink-0 @[50rem]/split:border-l",
            canvas.resizing && "select-none transition-none",
            !canvas.resizing && "duration-base ease-drawer motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-4 motion-reduce:animate-in motion-reduce:fade-in",
            "@[50rem]/split:relative"
          )}
        >
          <button
            type="button"
            {...canvas.separatorProps}
            aria-label="Resize agent panel"
            title="Drag to resize. Arrow keys adjust, Home resets."
            className="group absolute inset-y-0 left-0 z-popper hidden w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-transparent before:transition-colors before:duration-fast before:ease-out-soft motion-reduce:before:transition-none @[50rem]/split:flex @[50rem]/split:hover:bg-primary/10 @[50rem]/split:hover:before:bg-primary/40"
          >
            <span className="flex h-12 w-1.5 items-center justify-center rounded-full border border-border/70 bg-popover text-muted-foreground opacity-0 shadow-soft transition-opacity duration-fast ease-out-soft group-hover:opacity-100 group-focus-visible:opacity-100">
              <GripVertical className="size-3.5" />
            </span>
          </button>
          <AgentPanel
            agentId={agent.id}
            onClose={() => setAgentTab(null)}
            onOpenComputer={() => setAgentTab("computer")}
          />
        </div>
      )}

      {/* Orbit live machine split pane — contextual 4-tab right column beside the thread */}
      {orbitMachineOpen && agent && (
        <div
          style={{ "--juno-canvas-width": `${canvas.width ?? CANVAS_SSR_WIDTH}px` } as React.CSSProperties}
          className={cn(
            "relative z-40 size-full bg-background @[50rem]/split:w-[var(--juno-canvas-width)] @[50rem]/split:min-w-[420px] @[50rem]/split:shrink-0 @[50rem]/split:border-l",
            canvas.resizing && "select-none transition-none",
            !canvas.resizing && "duration-base ease-drawer motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-right-4 motion-reduce:animate-in motion-reduce:fade-in",
            "@[50rem]/split:relative"
          )}
        >
          <button
            type="button"
            {...canvas.separatorProps}
            aria-label="Resize Orbit machine panel"
            title="Drag to resize. Arrow keys adjust, Home resets."
            className="group absolute inset-y-0 left-0 z-popper hidden w-3 -translate-x-1/2 cursor-col-resize touch-none items-center justify-center before:absolute before:inset-y-0 before:left-1/2 before:w-px before:-translate-x-1/2 before:bg-transparent before:transition-colors before:duration-fast before:ease-out-soft motion-reduce:before:transition-none @[50rem]/split:flex @[50rem]/split:hover:bg-primary/10 @[50rem]/split:hover:before:bg-primary/40"
          >
            <span className="flex h-12 w-1.5 items-center justify-center rounded-full border border-border/70 bg-popover text-muted-foreground opacity-0 shadow-soft transition-opacity duration-fast ease-out-soft group-hover:opacity-100 group-focus-visible:opacity-100">
              <GripVertical className="size-3.5" />
            </span>
          </button>
          <OrbitMachinePane
            agent={agent}
            initialTab={agentPanelTab === "computer" ? "live" : "activity"}
            onClose={() => {
              setComputerFullscreenOpen(false);
              setAgentTab(null);
            }}
            onExpandFullscreen={() => setComputerFullscreenOpen(true)}
          />
        </div>
      )}

      {agent && !privateMode && (agent.computer || computerFullscreenOpen) ? (
        <AgentComputerOverlay
          agent={agent}
          open={computerFullscreenOpen}
          onClose={() => setComputerFullscreenOpen(false)}
        />
      ) : null}

      {currentConversationId && (
        <ShareDialog kind="CHAT" conversationId={currentConversationId} open={shareOpen} onOpenChange={setShareOpen} />
      )}
      {/* A send that came back 401, and the unsent words handed back after sign-in. */}
      <SessionExpiredDialog />
      {/* Realtime voice, mounted once it is first opened and kept for the
          conversation's life (lazy-realtime-voice.tsx). Renders nothing. */}
      {voiceEngine}
      {/* "End this incognito chat?" (incognito-leave.ts). */}
      <IncognitoLeaveDialog
        open={leaveIncognito !== null}
        onKeep={() => setLeaveIncognito(null)}
        onEnd={() => {
          const proceed = leaveIncognito?.proceed;
          setLeaveIncognito(null);
          if (!proceed) return;
          leavingIncognitoRef.current = true;
          try {
            proceed();
          } finally {
            leavingIncognitoRef.current = false;
          }
        }}
      />
      {/* Print or save as PDF: mounted while the print dialog is up. */}
      {printJob && (
        <ConversationPrint
          key={printJob.key}
          title={printJob.title}
          turns={printJob.turns}
          exportedAt={printJob.exportedAt}
          onDone={() => setPrintJob(null)}
        />
      )}

    </div>
    </ThoughtPanelProvider>
  );
}
