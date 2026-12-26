"use client";

import * as React from "react";
import { ArrowUp, Clock, CornerDownRight, Pencil, X } from "@/components/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { SendOptions } from "@/hooks/use-chat";
import type { ClientAttachment } from "@/types/chat";
import { cn } from "@/lib/utils";

/** Maximum queued follow-up messages per conversation on the client. */
export const MAX_CLIENT_QUEUED_FOLLOW_UPS = 8;

export interface QueuedFollowUp {
  id: string;
  text: string;
  attachments: ClientAttachment[];
  options?: SendOptions;
  createdAt: number;
  /** True while an in-flight `/api/chat/steer` call is attempting live injection for this item. */
  steering?: boolean;
}

export interface ComposerQueueTrayProps {
  queuedMessages: readonly QueuedFollowUp[];
  isBusy: boolean;
  canSteerLive?: boolean;
  onSteer?: (id: string) => void;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  className?: string;
}

function previewForQueued(item: QueuedFollowUp): string {
  const singleLine = item.text.replace(/\s+/g, " ").trim();
  if (singleLine) return singleLine;
  if (item.attachments.length === 1) return item.attachments[0]?.fileName ?? "Attachment";
  if (item.attachments.length > 1) return `${item.attachments.length} attachments`;
  return "Follow-up";
}

/**
 * Calm, minimalist hairline tray tucked directly above the composer surface
 * while follow-up messages are queued (Codex-style Queue & Steer).
 *
 * Returns null when empty for zero DOM footprint and zero layout shift.
 */
export function ComposerQueueTray({
  queuedMessages,
  isBusy,
  canSteerLive = false,
  onSteer,
  onEdit,
  onRemove,
  className,
}: ComposerQueueTrayProps) {
  if (queuedMessages.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Queued follow-up messages"
      data-composer-queue-tray=""
      className={cn(
        "mb-2 rounded-field border border-hairline bg-surface-2 px-2.5 py-2 shadow-elev-1",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 px-1">
        <div className="flex min-w-0 items-center gap-1.5 text-label text-muted-foreground">
          <Clock aria-hidden="true" className="size-3.5 shrink-0" motion="none" />
          <span className="font-medium text-foreground">
            {queuedMessages.length === 1 ? "Queued" : `Queued · ${queuedMessages.length}`}
          </span>
          <span aria-hidden="true" className="opacity-50">·</span>
          <span className="truncate">
            {isBusy ? "Sends automatically when this reply finishes" : "Waiting to send"}
          </span>
        </div>
      </div>

      <ul className="mt-1.5 space-y-1">
        {queuedMessages.map((item) => {
          const preview = previewForQueued(item);
          const showSteer = isBusy && canSteerLive && !!onSteer && item.attachments.length === 0;
          return (
            <li
              key={item.id}
              data-queued-item={item.id}
              className="flex items-center gap-2 rounded-control px-1.5 py-1 hover:bg-surface-3"
            >
              <CornerDownRight
                aria-hidden="true"
                className="size-3.5 shrink-0 text-muted-foreground"
                motion="none"
              />
              <span className="min-w-0 flex-1 truncate text-ui text-foreground" title={item.text || preview}>
                {preview}
              </span>
              {item.text.trim() && item.attachments.length > 0 ? (
                <span className="shrink-0 font-mono text-label text-muted-foreground">
                  +{item.attachments.length}
                </span>
              ) : null}

              <div className="flex shrink-0 items-center gap-1">
                {showSteer ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        disabled={item.steering}
                        onClick={() => onSteer(item.id)}
                        aria-label="Steer live now"
                        data-queue-action="steer"
                        className="pressable inline-flex h-7 items-center gap-1 rounded-full border border-subtle bg-surface-3 px-2.5 text-label font-medium text-foreground hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
                      >
                        <ArrowUp aria-hidden="true" className="size-3" motion="none" />
                        <span>{item.steering ? "Steering…" : "Steer"}</span>
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>Inject into the active turn right away</TooltipContent>
                  </Tooltip>
                ) : null}

                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => onEdit(item.id)}
                      aria-label="Edit queued message"
                      data-queue-action="edit"
                      className="pressable grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <Pencil aria-hidden="true" className="size-3.5" motion="none" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Edit in composer</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => onRemove(item.id)}
                      aria-label="Remove queued message"
                      data-queue-action="remove"
                      className="pressable grid size-7 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <X aria-hidden="true" className="size-3.5" motion="none" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>Remove from queue</TooltipContent>
                </Tooltip>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
