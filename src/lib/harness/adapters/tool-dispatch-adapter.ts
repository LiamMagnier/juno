import "server-only";

import { executeToolBatch, type ToolBatchContext } from "@/lib/tools/dispatch";
import type { ChatToolset, ToolCallInput } from "@/lib/tools/types";
import type { LlmEvent } from "@/types/llm";
import type { ToolCallRequest, ToolExecutionOutcome } from "../types";

export interface DispatchedToolBatchResult {
  outcomes: ToolExecutionOutcome[];
  events: LlmEvent[];
}

/**
 * Bridges harness tool call batches directly through Juno's audited,
 * broker-gated dispatcher (`src/lib/tools/dispatch.ts`).
 *
 * Intentionally delegates to `executeToolBatch` rather than invoking any raw
 * tool or MCP client directly, keeping `scripts/check-approval-dispatch.mjs`
 * invariants strictly intact.
 */
export async function dispatchThroughChatToolset(input: {
  calls: readonly ToolCallRequest[];
  toolset: ChatToolset;
  batchContext: Omit<ToolBatchContext, "toolset">;
  signal: AbortSignal;
  onLlmEvent?: (ev: LlmEvent) => void;
}): Promise<DispatchedToolBatchResult> {
  const mapped: ToolCallInput[] = input.calls.map((c) => ({
    name: c.name,
    callId: c.callId,
    ...(c.providerCallId !== undefined ? { providerCallId: c.providerCallId } : {}),
    round: c.round,
    index: c.index,
    argsText: c.argsText,
  }));

  const events: LlmEvent[] = [];
  const gen = executeToolBatch(mapped, input.signal, {
    ...input.batchContext,
    toolset: input.toolset,
  });

  let batchResults: Awaited<ReturnType<typeof gen.next>> extends IteratorResult<LlmEvent, infer R> ? R : never;
  for (;;) {
    const step = await gen.next();
    if (step.done) {
      batchResults = step.value;
      break;
    }
    events.push(step.value);
    input.onLlmEvent?.(step.value);
  }

  const outcomes: ToolExecutionOutcome[] = batchResults.map((r) => ({
    callId: r.callId,
    ...(r.providerCallId !== undefined ? { providerCallId: r.providerCallId } : {}),
    name: r.name,
    status: r.status,
    text: r.text,
    body: r.text,
    isError: r.isError,
    ...(r.errorCode ? { errorCode: r.errorCode } : {}),
    attempts: 1,
  }));

  return { outcomes, events };
}
