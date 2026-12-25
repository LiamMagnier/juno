"use client";

import type { ComponentType, ReactNode, Ref } from "react";
import { ChevronRight, FileText, Globe, PanelRight, Plug, Terminal, Wrench } from "@/components/ui/icons";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { ToolCallRecord } from "@/types/run";
import { cn } from "@/lib/utils";

export const receiptChip =
  "inline-flex min-h-7 min-w-0 items-center gap-1.5 rounded-full px-2.5 text-label font-medium text-muted-foreground";

type Receipt = { label: string; Icon: ComponentType<{ className?: string }> };

function receiptFor(call: ToolCallRecord): Receipt {
  if (call.tool === "run_code") {
    const language = typeof call.args?.language === "string" ? call.args.language.toLowerCase() : "";
    return { label: language === "python" ? "Ran Python" : "Ran code", Icon: Terminal };
  }
  if (call.tool === "read_document") {
    return { label: typeof call.args?.file === "string" ? call.args.file : "Read a document", Icon: FileText };
  }
  if (call.origin === "connector") return { label: call.connectorLabel || call.title, Icon: Plug };
  if (call.tool === "web_search" || call.tool === "provider_web_search") return { label: "Searched the web", Icon: Globe };
  return { label: call.title, Icon: Wrench };
}

/**
 * Completed turn disclosure — ONE harmonious hairline editorial row.
 *
 * Replaces the former pair of sharp-cornered grey boxes (`Thought for …` with
 * an Activity squiggle next to a boxed `Memory` chip) with borderless editorial
 * typography that surfaces softly into a whisper `--surface-2` pill on hover or
 * when expanded, with inline muted metadata and an optional one-click panel icon.
 */
export function TurnReceipt({
  calls,
  fallback,
  duration,
  memory,
  expanded,
  controls,
  onToggle,
  triggerRef,
  onOpenFull,
  fullOpen,
  fullControls,
}: {
  calls: readonly ToolCallRecord[];
  fallback: ReactNode;
  duration: string | null;
  memory?: ReactNode;
  expanded: boolean;
  controls: string;
  onToggle: () => void;
  triggerRef: Ref<HTMLButtonElement>;
  onOpenFull?: () => void;
  fullOpen?: boolean;
  fullControls?: string;
}) {
  const unique = new Map<string, Receipt>();
  for (const call of calls) {
    const item = receiptFor(call);
    unique.set(item.label, item);
  }
  const shown = Array.from(unique.values()).slice(0, 3);
  const more = unique.size - shown.length;

  return (
    <div
      className={cn(
        "inline-flex max-w-full flex-wrap items-center gap-y-1",
        expanded ? "mb-1" : "mb-2",
      )}
      data-turn-receipts=""
    >
      {fallback && (
        <button
          type="button"
          ref={triggerRef}
          aria-expanded={expanded}
          aria-controls={controls}
          onClick={onToggle}
          className={cn(
            "thinking-pill-rest group/receipt -ml-2.5 inline-flex min-h-7 max-w-full items-center gap-1.5 rounded-full px-2.5 text-start text-nav tabular-nums",
            "focus-visible:outline-offset-2 coarse:min-h-11",
          )}
        >
          {shown.length ? (
            <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
              {shown.map(({ label, Icon }, i) => (
                <span key={label} title={label} className="inline-flex max-w-48 min-w-0 items-center gap-1.5">
                  {i > 0 && (
                    <span aria-hidden="true" className="text-ink-tertiary">
                      ·
                    </span>
                  )}
                  <Icon className="size-3.5 shrink-0 opacity-75" aria-hidden="true" />
                  <span className="truncate">{label}</span>
                </span>
              ))}
              {more > 0 && (
                <span className="font-mono text-label tabular-nums text-muted-foreground" aria-label={`${more} more`} translate="no">
                  +{more}
                </span>
              )}
            </span>
          ) : (
            <span className="truncate">{fallback}</span>
          )}
          {duration && (
            <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-label tabular-nums text-muted-foreground" translate="no">
              <span aria-hidden="true" className="text-ink-tertiary">
                ·
              </span>
              <span>{duration}</span>
            </span>
          )}
          <span className="sr-only">, run details</span>
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3.5 shrink-0 text-muted-foreground transition-transform duration-base ease-in-out motion-reduce:transition-none",
              expanded && "rotate-90",
            )}
          />
        </button>
      )}
      {memory && (
        <>
          {fallback && (
            <span aria-hidden="true" className="mx-0.5 select-none text-label text-ink-tertiary">
              ·
            </span>
          )}
          {memory}
        </>
      )}
      {!fallback && duration && (
        <span className="ps-1.5 font-mono text-label tabular-nums text-muted-foreground" translate="no">
          {duration}
        </span>
      )}
      {onOpenFull && (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onOpenFull}
              aria-label="Open thought process"
              aria-expanded={fullOpen}
              aria-controls={fullOpen ? fullControls : undefined}
              data-open={fullOpen ? "true" : undefined}
              className="thinking-panel-btn ml-0.5 inline-flex size-7 shrink-0 items-center justify-center rounded-full coarse:size-11"
            >
              <PanelRight className="size-3.5" aria-hidden="true" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top">Thought process</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
}
