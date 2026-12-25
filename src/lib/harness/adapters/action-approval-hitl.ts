import "server-only";

import type { ClientActionApproval } from "@/lib/action-approval";
import {
  authorizeExternalAction,
  completeExternalAction,
  type ResolvedActionPolicy,
} from "@/lib/action-approval-store";
import type { HitlApprovalRequest, HitlDecision, HitlGate } from "../types";

export interface ActionApprovalHitlOptions {
  userId: string;
  surface?: "chat" | "work" | "code" | "orbit" | "voice";
  resolvedPolicy?: ResolvedActionPolicy | null;
  onApprovalRequest?: (approval: ClientActionApproval) => void;
  unattended?: boolean;
}

/**
 * Binds `HitlGate` to Juno's durable cryptographic approval broker
 * (`src/lib/action-approval-store.ts`), preserving SHA-256 action receipts,
 * atomic one-time consumption, and userId ownership enforcement.
 */
export function createActionApprovalHitlGate(options: ActionApprovalHitlOptions): HitlGate {
  return {
    async authorize(req: HitlApprovalRequest, signal: AbortSignal): Promise<HitlDecision> {
      const auth = await authorizeExternalAction({
        userId: options.userId,
        surface: options.surface ?? "chat",
        sessionId: req.sessionId,
        conversationId: req.conversationId ?? null,
        projectId: req.projectId ?? null,
        connectorId: req.connectorId,
        connectorLabel: req.connectorLabel,
        toolName: req.toolName,
        functionName: req.toolName,
        args: req.redactedArgs,
        callId: req.callId,
        provenance: {
          source: `harness:${req.runId}`,
          sourceKind: "harness_tool_call",
          derivedFromUntrusted: true,
        },
        signal,
        onApprovalRequest: options.onApprovalRequest,
        unattended: options.unattended ?? req.unattended,
        resolvedPolicy: options.resolvedPolicy,
      });

      if (auth.kind === "authorized") {
        return { kind: "allow", receiptId: auth.receiptId, scope: "one_time", by: "policy" };
      }
      if (auth.kind === "replay") {
        return {
          kind: "replay",
          receiptId: auth.receiptId,
          outcome: {
            callId: req.callId,
            name: req.toolName,
            status: auth.failed ? "failed" : "succeeded",
            text: auth.result,
            body: auth.result,
            isError: auth.failed,
            ...(auth.failed ? { errorCode: "tool_error" as const } : {}),
            attempts: 0,
            replayed: true,
          },
        };
      }
      const status =
        auth.status === "denied"
          ? "denied"
          : auth.status === "expired"
            ? "expired"
            : auth.status === "superseded"
              ? "superseded"
              : "blocked";
      return {
        kind: "deny",
        receiptId: auth.receiptId,
        status,
        by: status === "denied" ? "user" : status === "expired" ? "timeout" : "policy",
        reason: auth.reason,
      };
    },

    async complete(receiptId: string | null, ok: boolean, sanitizedSummary: string): Promise<void> {
      await completeExternalAction({
        userId: options.userId,
        receiptId,
        ok,
        result: sanitizedSummary,
      });
    },
  };
}
