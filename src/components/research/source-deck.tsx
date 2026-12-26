"use client";

import * as React from "react";
import { BadgeCheck, ExternalLink } from "@/components/ui/icons";
import { staggerDelay } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { SourceFavicon, hostOf, isRenderableSourceUrl, titleOf } from "@/components/chat/source-chip";
import type { ResearchSourceView } from "@/components/research/use-research-run";

/**
 * The corpus, arranged as clean domain cards — read first, leads after.
 *
 * Read-versus-lead is communicated ONCE by the group heading. Cards keep a
 * quiet verification check mark when a source was read, and an external-link
 * glyph on hover, avoiding repetitive badge capsules.
 */

const DECK_COPY = {
  read: "Read sources",
  leads: "Found leads",
  leadsNote: "Discovered, not yet read",
  empty: "No sources yet",
  emptyNote: "Sources appear here as the research finds them.",
  showAll: "Show all",
  showFewer: "Show fewer",
} as const;

const PREVIEW = 6;

function SourceCard({ source }: { source: ResearchSourceView }) {
  const linkable = isRenderableSourceUrl(source.url);
  const title = titleOf({ title: source.title, url: source.url, snippet: "" });
  const host = hostOf(source.url);

  const cardContent = (
    <>
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <SourceFavicon
            url={source.url}
            variant="list"
            className={cn("size-4 shrink-0 rounded-xs", !source.read && "opacity-60")}
          />
          <bdi translate="no" className="truncate font-mono text-caption text-muted-foreground">
            {host}
          </bdi>
          {source.read && (
            <BadgeCheck
              className="size-3.5 shrink-0 text-success-ink"
              aria-hidden="true"
            />
          )}
        </div>

        {linkable && (
          <ExternalLink
            className="size-3 shrink-0 text-ink-tertiary opacity-70 transition-opacity duration-fast ease-out-soft group-hover:opacity-100"
            aria-hidden="true"
          />
        )}
      </div>

      <span className="mt-2 line-clamp-2 text-ui font-medium leading-snug text-foreground">
        {title}
      </span>

      {(source.sourceType || source.publishedAt) && (
        <div className="rf-rule-t mt-2.5 flex items-center justify-between gap-2 pt-2 text-caption text-muted-foreground">
          {source.sourceType ? (
            <span className="capitalize">{source.sourceType.replace(/_/g, " ")}</span>
          ) : (
            <span />
          )}
          {source.publishedAt && <span className="tabular-nums">{source.publishedAt.slice(0, 10)}</span>}
        </div>
      )}
    </>
  );

  const shell = "rf-source-card group";

  return linkable ? (
    <a
      href={source.url}
      target="_blank"
      rel="noopener noreferrer"
      title={title}
      className={cn(shell, "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring")}
    >
      {cardContent}
    </a>
  ) : (
    <div className={shell} title={title}>
      {cardContent}
    </div>
  );
}

function Group({
  heading,
  note,
  sources,
}: {
  heading: string;
  note?: string;
  sources: ResearchSourceView[];
}) {
  const [expanded, setExpanded] = React.useState(false);
  if (sources.length === 0) return null;
  const shown = expanded ? sources : sources.slice(0, PREVIEW);
  const hidden = sources.length - shown.length;

  return (
    <section>
      <div className="flex items-baseline gap-2">
        <h4 className="text-ui font-medium text-foreground">{heading}</h4>
        <span className="font-mono text-caption tabular-nums text-muted-foreground">
          {sources.length}
        </span>
        {note && <span className="min-w-0 truncate text-caption text-muted-foreground">{note}</span>}
      </div>
      <div className="rf-source-grid mt-2.5">
        {shown.map((source, index) => (
          <div
            key={source.id}
            className="min-w-0 [animation-fill-mode:backwards] motion-safe:animate-rise-in"
            style={staggerDelay(index, "tight")}
          >
            <SourceCard source={source} />
          </div>
        ))}
      </div>
      {(hidden > 0 || expanded) && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="pressable mt-2.5 rounded-control px-2 py-1 text-caption font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline motion-reduce:transition-[color,background-color,border-color,opacity,box-shadow,filter] motion-reduce:active:scale-100"
        >
          {expanded ? DECK_COPY.showFewer : `${DECK_COPY.showAll} (${sources.length})`}
        </button>
      )}
    </section>
  );
}

export function SourceDeck({
  sources,
  className,
}: {
  sources: ResearchSourceView[];
  className?: string;
}) {
  const read = sources.filter((source) => source.read);
  const leads = sources.filter((source) => !source.read);

  if (sources.length === 0) {
    return (
      <div className={cn("py-4 text-center", className)}>
        <p className="text-ui font-medium text-foreground">{DECK_COPY.empty}</p>
        <p className="mt-1 text-caption text-muted-foreground">{DECK_COPY.emptyNote}</p>
      </div>
    );
  }

  return (
    <div className={cn("space-y-5", className)}>
      <Group heading={DECK_COPY.read} sources={read} />
      <Group heading={DECK_COPY.leads} note={DECK_COPY.leadsNote} sources={leads} />
    </div>
  );
}
