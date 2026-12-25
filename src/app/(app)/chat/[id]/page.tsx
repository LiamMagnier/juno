import { notFound, redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { getConversationThreadPage } from "@/lib/queries";
import { ChatView } from "@/components/chat/chat-view";
import { agentForThread, pendingAgentStarter } from "@/lib/agents/store";
import { loadRoomDetail } from "@/lib/agents/room-store";
import { PageRoot } from "@/components/app/page-root";

export default async function ConversationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  // `m` is global search landing on the message it matched (see
  // src/lib/search/engine.ts); `artifact` is the library's canvas deep link.
  searchParams: Promise<{ artifact?: string; m?: string; researchRun?: string; q?: string; surface?: string }>;
}) {
  const user = await requireUser();
  const { id } = await params;
  const { artifact, m, researchRun, q, surface } = await searchParams;
  // The newest page of the conversation, not all of it: older turns load as the
  // reader scrolls back (lib/chat/history-page.ts). A ?m= deep link widens the
  // page to reach its message, so the jump needs no second request.
  const thread = await getConversationThreadPage(user.id, id, { focusMessageId: typeof m === "string" && m ? m : null });
  if (!thread) notFound();

  // Unified Chat + Code + Work harness: `/chat/[id]` renders unified `ChatView`
  // seamlessly for ALL conversations (including legacy `kind === "code"` sessions),
  // auto-engaging workspace/diff/terminal capabilities via `classifyUnifiedIntent`.
  // Only an explicit `?surface=v2` deep link routes out to `/code/[id]`.
  const codeSessionHasTarget =
    !!thread.conversation.codeWorkspacePath || !!thread.conversation.codeWorkspaceKey;
  if (surface === "v2" && thread.conversation.kind === "code" && codeSessionHasTarget) {
    redirect(`/code/${id}`);
  }

  // An agent's thread (docs/design/AGENTS.md §5.3) draws the agent above the
  // transcript. Null for every other chat, and for a retired agent's thread,
  // which reads as the ordinary chat it now is.
  const agent = await agentForThread(user.id, thread.conversation.id);
  // A room is an ordinary chat with member agents; its members, turns and the
  // turn waiting to run come with the page, so reloading resumes the plan
  // without a second responder (src/lib/agents/rooms.ts).
  const room = agent ? null : await loadRoomDetail(user.id, thread.conversation.id).catch(() => null);
  // Agents home opens a new agent's empty thread with the job as `?q=`; it is sent
  // as the thread's first message, once. Any other thread ignores it.
  const firstMessage =
    agent && thread.messages.length === 0 && typeof q === "string" && q.trim() ? q.trim().slice(0, 4000) : undefined;

  const chat = (
    <ChatView
      conversationId={thread.conversation.id}
      conversationKind={thread.conversation.kind === "code" ? "code" : "chat"}
      codeWorkspaceName={thread.conversation.codeWorkspaceName ?? undefined}
      codeWorkspacePath={thread.conversation.codeWorkspacePath ?? undefined}
      codeWorkspaceKey={thread.conversation.codeWorkspaceKey ?? undefined}
      agent={agent ?? undefined}
      initialPrompt={firstMessage ?? (agent ? await pendingAgentStarter(user.id, agent.id) ?? undefined : undefined)}
      initialMessages={thread.messages}
      initialHistory={thread.history}
      initialArtifacts={thread.artifacts}
      initialModel={thread.conversation.model}
      initialResearchRun={researchRun}
      projectId={thread.conversation.projectId ?? undefined}
      initialConnectors={thread.conversation.activeConnectors}
      initialArtifactIdentifier={typeof artifact === "string" && artifact ? artifact : undefined}
      initialFocusMessageId={typeof m === "string" && m ? m : undefined}
      initialRoom={room}
    />
  );
  return <PageRoot>{chat}</PageRoot>;
}
