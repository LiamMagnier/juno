"use client";

import * as React from "react";
import {
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDashed,
  Eye,
  GitCompare,
  ListChecks,
  Loader2,
  PanelRightOpen,
  Terminal,
  XCircle,
} from "@/components/ui/icons";
import { OrbitInlineMissionCard } from "@/components/agents/orbit-inline-mission-card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  isBoilerplateStreamPlan,
  type FoldedStreamTechnicalState,
  type HarnessTransitionView,
  type PatchStreamView,
  type PlanStreamView,
  type VerificationStreamView,
  type WorkspaceCommandStreamView,
  type WorkspaceStepStreamView,
} from "@/lib/workspace/stream-events";

function formatDurationCompact(ms: number | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  return sec < 60
    ? `${sec.toFixed(sec < 10 ? 1 : 0)}s`
    : `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
}

function isPreviewablePath(filePath: string): boolean {
  return /\.(?:html?|tsx|jsx|svg)$/i.test(filePath);
}

function stepVerb(step: WorkspaceStepStreamView): string {
  if (step.operation === "command") {
    if (step.status === "running") return "Running";
    if (step.status === "error") return "Failed";
    return "Ran";
  }
  if (step.status === "running") {
    if (step.operation === "enter") return "Opening";
    if (step.operation === "list") return "Listing";
    if (step.operation === "read") return "Reading";
    if (step.operation === "modify") return "Editing";
    if (step.operation === "delete") return "Deleting";
    return "Creating";
  }
  if (step.status === "error") return "Failed";
  if (step.operation === "enter") return "Opened";
  if (step.operation === "list") return "Listed";
  if (step.operation === "read") return "Read";
  if (step.operation === "delete" || step.status === "deleted") return "Deleted";
  if (step.operation === "modify" || step.status === "modified") return "Edited";
  return "Created";
}

function CommandWorkLogRow({
  step,
  onOpenTerminal,
}: {
  step: WorkspaceStepStreamView;
  onOpenTerminal?: () => void;
}) {
  const isRunning = step.status === "running";
  const isError = step.status === "error";
  const outputText =
    step.output?.trim() ||
    [step.stdout?.trimEnd(), step.stderr?.trimEnd()].filter(Boolean).join("\n").trim() ||
    "";
  const hasDetail = Boolean(outputText);
  const [open, setOpen] = React.useState(isError && hasDetail);
  const dur = formatDurationCompact(step.durationMs);
  const commandText = step.command || step.path || step.label;
  const verb = stepVerb(step);

  const metaLabel = isRunning
    ? dur ?? "…"
    : isError
      ? `✕ exit ${step.exitCode ?? 1}${dur ? ` · ${dur}` : ""}`
      : step.detail === "static verification"
        ? "static"
        : `✓${dur ? ` ${dur}` : ""}`;

  return (
    <li data-ws-step-status={step.status} data-ws-command-row="" className="list-none">
      {hasDetail ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="ws-wl-row ws-wl-row-btn focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span
            className={cn(
              "ws-wl-verb",
              isRunning && "ws-wl-verb--live",
              isError && "ws-wl-verb--error",
            )}
          >
            {verb}
          </span>
          <code className="ws-wl-cmd" title={commandText}>
            {commandText}
          </code>
          <span className={cn("ws-wl-meta", isError && "ws-wl-meta--error")}>
            {metaLabel}
          </span>
          <ChevronRight className="ws-wl-chev size-3" aria-hidden />
        </button>
      ) : (
        <div className="ws-wl-row">
          <span
            className={cn(
              "ws-wl-verb",
              isRunning && "ws-wl-verb--live",
              isError && "ws-wl-verb--error",
            )}
          >
            {verb}
          </span>
          <code className="ws-wl-cmd" title={commandText}>
            {commandText}
          </code>
          <span className={cn("ws-wl-meta", isError && "ws-wl-meta--error")}>
            {metaLabel}
          </span>
          {onOpenTerminal && !isRunning && (
            <button
              type="button"
              onClick={onOpenTerminal}
              className="ml-1 shrink-0 text-caption text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Terminal
            </button>
          )}
        </div>
      )}

      {hasDetail && open && (
        <div className="ws-wl-detail-wrap" data-ws-command-output="">
          <pre
            role="region"
            aria-label={`Output for ${commandText}`}
            tabIndex={0}
            className="ws-wl-detail"
          >
            {outputText}
          </pre>
          <div className="ws-wl-detail-foot">
            <span className="font-mono tabular-nums">
              {step.cwd ? `${step.cwd} · ` : ""}
              {step.exitCode != null ? `exit ${step.exitCode}` : "static check"}
              {dur ? ` · ${dur}` : ""}
            </span>
            {onOpenTerminal && (
              <button
                type="button"
                onClick={onOpenTerminal}
                className="inline-flex items-center gap-1 font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span>Terminal</span>
                <ChevronRight className="size-3" aria-hidden />
              </button>
            )}
          </div>
        </div>
      )}
    </li>
  );
}

/**
 * Codex / macOS Code v2 chronological WorkLog:
 * Flush-left hairline vertical rail, one understated muted line per real action
 * (file create/edit/read/delete and command runs), clickable file links,
 * expandable monospace stdout/stderr, and tabular `+N −M` diff counts.
 * Zero boxy cards, zero colored dot pills.
 */
export function WorkspaceStepFeed({
  steps,
  onOpenFile,
  onOpenDiff,
  onOpenTerminal,
}: {
  steps: readonly WorkspaceStepStreamView[];
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path?: string) => void;
  onOpenTerminal?: () => void;
  compact?: boolean;
}) {
  const visibleSteps = steps.filter(
    (s) => s.operation !== "enter" || s.status === "running" || s.status === "error",
  );
  if (visibleSteps.length === 0) return null;

  return (
    <ul data-ws-step-feed="" className="ws-worklog-rail">
      {visibleSteps.map((step) => {
        if (step.operation === "command") {
          return (
            <CommandWorkLogRow
              key={step.id}
              step={step}
              onOpenTerminal={onOpenTerminal}
            />
          );
        }

        const isRunning = step.status === "running";
        const isError = step.status === "error";
        const hasPath = Boolean(step.path);
        const canOpen = Boolean(
          hasPath && step.operation !== "enter" && step.operation !== "list",
        );
        const isDeleted = step.status === "deleted" || step.operation === "delete";
        const added = step.addedLines ?? 0;
        const removed = step.removedLines ?? 0;
        const showDelta =
          !isRunning &&
          step.status !== "read" &&
          !isError &&
          (step.addedLines !== undefined || step.removedLines !== undefined);
        const verb = stepVerb(step);

        return (
          <li
            key={step.id}
            data-ws-step-status={step.status}
            className="ws-wl-row list-none"
          >
            <span
              className={cn(
                "ws-wl-verb",
                isRunning && "ws-wl-verb--live",
                isError && "ws-wl-verb--error",
              )}
            >
              {verb}
            </span>
            {canOpen && step.path ? (
              <button
                type="button"
                onClick={() =>
                  isDeleted ? onOpenDiff?.(step.path) : onOpenFile?.(step.path!)
                }
                className="ws-wl-file text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                title={step.path}
              >
                {step.path}
              </button>
            ) : (
              <span className="min-w-0 flex-1 truncate text-caption text-foreground">
                {step.path ?? step.label}
              </span>
            )}
            {showDelta && (
              <span className="ws-wl-counts">
                {added > 0 && <span className="ws-wl-add">+{added}</span>}
                {added > 0 && removed > 0 && <span> </span>}
                {removed > 0 && <span className="ws-wl-del">−{removed}</span>}
                {added === 0 && removed === 0 && (
                  <span className="text-muted-foreground">+0</span>
                )}
              </span>
            )}
            {isError && step.detail && (
              <span
                className="ws-wl-meta ws-wl-meta--error max-w-44 truncate"
                title={step.detail}
              >
                {step.detail}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Editorial Codex / Code v2 WorkLog surface rendered inline in the thread when
 * Code Workspace is engaged.
 * - Live turns show the flush-left hairline chronological WorkLog immediately.
 * - Settled turns fold cleanly behind one understated Codex line
 *   (`Worked on 4 files · 2 commands ›`) with a crisp compact hairline
 *   Changed files bar below (1-click Diff / Preview / Open workspace).
 */
export function LiveWorkspaceBuildCard({
  transition,
  steps,
  commands = [],
  patches = [],
  fileCount,
  hasPreviewable,
  onOpenWorkspace,
  onOpenFile,
  onOpenDiff,
  onOpenPreview,
  onOpenTerminal,
}: {
  transition?: HarnessTransitionView | null;
  steps: readonly WorkspaceStepStreamView[];
  commands?: readonly WorkspaceCommandStreamView[];
  patches?: readonly PatchStreamView[];
  fileCount: number;
  hasPreviewable: boolean;
  onOpenWorkspace: () => void;
  onOpenFile: (path: string) => void;
  onOpenDiff?: (path?: string) => void;
  onOpenPreview?: () => void;
  onOpenTerminal?: () => void;
}) {
  const isRunning =
    steps.some((s) => s.status === "running") ||
    commands.some((c) => c.status === "running");
  const hasError =
    steps.some((s) => s.status === "error") ||
    commands.some((c) => c.status === "failed");
  const visibleSteps = steps.filter(
    (s) => s.operation !== "enter" || s.status === "running" || s.status === "error",
  );
  const commandCount =
    commands.length > 0
      ? commands.length
      : visibleSteps.filter((s) => s.operation === "command").length;
  const settled = !isRunning && !hasError && visibleSteps.length > 0;

  // Live turns and failures stay open; settled turns fold cleanly behind one Codex line.
  const [userExpanded, setUserExpanded] = React.useState<boolean | null>(null);
  const expanded = userExpanded ?? !settled;

  const titleText = transition?.title || null;
  const stackText = transition?.stack || null;

  // Aggregate line counts and duration across the turn cleanly.
  let totalAdditions = 0;
  let totalDeletions = 0;
  if (patches.length > 0) {
    for (const p of patches) {
      totalAdditions += p.totalAdditions;
      totalDeletions += p.totalDeletions;
    }
  } else {
    for (const s of visibleSteps) {
      totalAdditions += s.addedLines ?? 0;
      totalDeletions += s.removedLines ?? 0;
    }
  }
  const totalDurationMs = visibleSteps.reduce((sum, s) => sum + (s.durationMs ?? 0), 0);
  const durationLabel = totalDurationMs >= 200 ? formatDurationCompact(totalDurationMs) : null;

  const foldParts: string[] = [];
  if (durationLabel) foldParts.push(`Worked for ${durationLabel}`);
  else foldParts.push(isRunning ? "Working" : "Worked");
  if (fileCount > 0) foldParts.push(`${fileCount} ${fileCount === 1 ? "file" : "files"}`);
  if (commandCount > 0) {
    foldParts.push(`${commandCount} ${commandCount === 1 ? "command" : "commands"}`);
  }
  const foldSummary = foldParts.join(" · ");

  const subtitleParts: string[] = [];
  if (titleText) subtitleParts.push(titleText);
  if (stackText) subtitleParts.push(stackText);
  const subtitle = subtitleParts.join(" · ");

  return (
    <section
      aria-label={titleText ? `Code Workspace: ${titleText}` : "Code Workspace"}
      data-ws-live-build-card=""
      data-ws-worklog=""
      data-ws-settled={settled ? "true" : "false"}
      data-ws-mode-transition={transition?.mode ?? "code"}
      data-model-chosen={transition?.modelChosen ? "true" : "false"}
      className="ws-worklog my-2"
    >
      {visibleSteps.length > 0 ? (
        <>
          <button
            type="button"
            className="ws-foldh focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-expanded={expanded}
            onClick={() => setUserExpanded(!expanded)}
          >
            <span
              className={cn(
                "shrink-0 font-medium tabular-nums",
                isRunning && "ws-wl-verb--live",
              )}
            >
              {foldSummary}
            </span>
            {subtitle && (
              <span className="min-w-0 truncate text-caption text-muted-foreground">
                · {subtitle}
              </span>
            )}
            <ChevronRight className="ws-foldh-chev size-3.5" aria-hidden />
            <span className="ws-foldh-rule" aria-hidden />
          </button>

          <div className="ws-fold-body" data-open={expanded ? "true" : "false"}>
            <div aria-hidden={!expanded}>
              <WorkspaceStepFeed
                steps={visibleSteps}
                onOpenFile={onOpenFile}
                onOpenDiff={onOpenDiff}
                onOpenTerminal={onOpenTerminal}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="ws-foldh">
          <span
            className={cn(
              "shrink-0 font-medium text-foreground",
              isRunning && "ws-wl-verb--live",
            )}
          >
            {transition?.label || "Code Workspace"}
          </span>
          {subtitle && (
            <span className="min-w-0 truncate text-caption text-muted-foreground">
              · {subtitle}
            </span>
          )}
          <span className="ws-foldh-rule" aria-hidden />
          <button
            type="button"
            onClick={onOpenWorkspace}
            className="ws-changed-action shrink-0"
          >
            <PanelRightOpen className="size-3.5" aria-hidden />
            <span>Open workspace</span>
          </button>
        </div>
      )}

      {/* Crisp compact hairline Changed-files bar */}
      {(fileCount > 0 || commandCount > 0) && (
        <div className="ws-changed-bar" data-ws-changed-bar="">
          <span className="font-medium text-foreground tabular-nums">
            {fileCount > 0
              ? `${fileCount} ${fileCount === 1 ? "file" : "files"} changed`
              : `${commandCount} ${commandCount === 1 ? "command" : "commands"} ran`}
          </span>
          {(totalAdditions > 0 || totalDeletions > 0) && (
            <span className="font-mono text-caption tabular-nums">
              <span className="ws-wl-add">+{totalAdditions}</span>{" "}
              <span className="ws-wl-del">−{totalDeletions}</span>
            </span>
          )}
          <span className="min-w-0 flex-1" />
          {fileCount > 0 && onOpenDiff && (
            <button
              type="button"
              onClick={() => onOpenDiff()}
              className="ws-changed-action"
            >
              <GitCompare className="size-3.5" aria-hidden />
              <span>Diff</span>
            </button>
          )}
          {commandCount > 0 && onOpenTerminal && (
            <button
              type="button"
              onClick={onOpenTerminal}
              className="ws-changed-action"
            >
              <Terminal className="size-3.5" aria-hidden />
              <span>Terminal</span>
            </button>
          )}
          {hasPreviewable && onOpenPreview && (
            <button
              type="button"
              onClick={onOpenPreview}
              className="ws-changed-action"
            >
              <Eye className="size-3.5" aria-hidden />
              <span>Preview</span>
            </button>
          )}
          <button
            type="button"
            onClick={onOpenWorkspace}
            className="ws-changed-action"
          >
            <PanelRightOpen className="size-3.5" aria-hidden />
            <span>Open workspace</span>
          </button>
        </div>
      )}
    </section>
  );
}

/**
 * Zero-CLS streaming Plan card: locked hairline header, `tabular-nums` step counter,
 * CSS Grid `0fr <-> 1fr` collapse, and deterministic step row height (`min-h-[26px]`).
 */
export function PlanStreamCard({
  plan,
  defaultOpen = true,
  onApprove,
  onDecline,
  className,
}: {
  plan: PlanStreamView;
  defaultOpen?: boolean;
  onApprove?: (planId: string) => void;
  onDecline?: (planId: string) => void;
  className?: string;
}) {
  const [open, setOpen] = React.useState(defaultOpen || Boolean(plan.awaitingApproval));
  const pct = plan.totalCount > 0 ? Math.round((plan.completedCount / plan.totalCount) * 100) : 0;

  return (
    <section
      aria-label={plan.title ? `Plan: ${plan.title}` : "Execution plan"}
      className={cn("ws-stream-card my-2.5", className)}
      data-ws-plan-card=""
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="ws-stream-card__header hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-fast motion-reduce:transition-none",
            open && "rotate-90",
          )}
          aria-hidden
        />
        <ListChecks className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-ui font-medium text-foreground">
          {plan.title || "Execution plan"}
        </span>
        <span className="shrink-0 font-mono text-label tabular-nums text-muted-foreground">
          {plan.completedCount}/{plan.totalCount}
        </span>
      </button>

      {/* Fixed 1.5px monochrome progress track so updates never alter vertical height */}
      <div className="h-[1.5px] w-full bg-border/40" aria-hidden>
        <div
          className="h-full bg-foreground/60 transition-[width] duration-base ease-out-soft motion-reduce:transition-none"
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="ws-stream-card__collapse" data-open={open ? "true" : "false"}>
        <div>
          <ol className="space-y-0.5 py-2 pl-3 text-ui">
            {plan.steps.map((step) => (
              <li key={step.id} className="ws-stream-step">
                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                  {step.status === "completed" ? (
                    <CheckCircle2 className="size-3.5 text-muted-foreground" aria-hidden />
                  ) : step.status === "in_progress" ? (
                    <Loader2
                      className="size-3.5 animate-spin text-foreground motion-reduce:animate-none"
                      aria-hidden
                    />
                  ) : step.status === "failed" ? (
                    <XCircle className="size-3.5 text-destructive" aria-hidden />
                  ) : step.status === "skipped" ? (
                    <CircleDashed className="size-3.5 text-muted-foreground" aria-hidden />
                  ) : (
                    <Circle className="size-3.5 text-muted-foreground" aria-hidden />
                  )}
                </span>
                <span
                  className={cn(
                    "min-w-0 flex-1 text-ui leading-snug",
                    step.status === "completed"
                      ? "text-muted-foreground"
                      : step.status === "failed"
                        ? "text-destructive"
                        : "text-foreground",
                  )}
                >
                  <span className="sr-only">{step.status}: </span>
                  {step.text}
                </span>
              </li>
            ))}
          </ol>

          {plan.awaitingApproval && (onApprove || onDecline) && (
            <div className="flex items-center justify-end gap-2 border-t border-border/50 py-2">
              {onDecline && (
                <Button type="button" variant="ghost" size="sm" onClick={() => onDecline(plan.planId)}>
                  Revise
                </Button>
              )}
              {onApprove && (
                <Button type="button" size="sm" onClick={() => onApprove(plan.planId)}>
                  Approve plan
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Zero-CLS Verification / Test Output row: bounded `max-h-[260px]` monospace
 * scroller prevents streaming logs from pushing surrounding prose off-screen.
 */
export function TestOutputCard({
  verification,
  defaultOpen,
  onOpenTerminal,
  className,
}: {
  verification: VerificationStreamView;
  defaultOpen?: boolean;
  onOpenTerminal?: () => void;
  className?: string;
}) {
  const [open, setOpen] = React.useState(defaultOpen ?? verification.status === "failed");
  const duration = formatDurationCompact(verification.durationMs);
  const hasOutput = Boolean(verification.output?.trim());

  const badgeLabel =
    verification.status === "passed"
      ? "Passed"
      : verification.status === "failed"
        ? "Failed"
        : verification.status === "skipped"
          ? "Skipped"
          : "Running";

  return (
    <section
      aria-label={`Verification ${verification.kind}: ${badgeLabel}`}
      className={cn("ws-stream-card my-2", className)}
      data-ws-test-card=""
      data-status={verification.status}
    >
      <div className="ws-stream-card__header">
        <button
          type="button"
          onClick={() => hasOutput && setOpen((v) => !v)}
          disabled={!hasOutput}
          aria-expanded={hasOutput ? open : undefined}
          className="flex min-w-0 flex-1 items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
        >
          {hasOutput && (
            <ChevronRight
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform duration-fast motion-reduce:transition-none",
                open && "rotate-90",
              )}
              aria-hidden
            />
          )}
          <span
            className={cn(
              "ws-wl-verb",
              verification.status === "running" && "ws-wl-verb--live",
              verification.status === "failed" && "ws-wl-verb--error",
            )}
          >
            {verification.status === "running"
              ? "Running"
              : verification.status === "failed"
                ? "Failed"
                : "Ran"}
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-caption text-foreground">
            {verification.summary}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-2 font-mono text-label tabular-nums">
          {verification.passed != null && (
            <span className="ws-wl-add">{verification.passed} passed</span>
          )}
          {verification.failed != null && verification.failed > 0 && (
            <span className="ws-wl-del">{verification.failed} failed</span>
          )}
          {verification.skipped != null && verification.skipped > 0 && (
            <span className="text-muted-foreground">{verification.skipped} skipped</span>
          )}
          {duration && <span className="text-muted-foreground">{duration}</span>}
          <span
            className={cn(
              "text-caption font-medium",
              verification.status === "passed"
                ? "ws-wl-add"
                : verification.status === "failed"
                  ? "ws-wl-del"
                  : "text-muted-foreground",
            )}
          >
            {badgeLabel}
          </span>
          {onOpenTerminal && (
            <button
              type="button"
              onClick={onOpenTerminal}
              className="ws-changed-action"
            >
              Terminal
            </button>
          )}
        </div>
      </div>

      {hasOutput && (
        <div className="ws-stream-card__collapse" data-open={open ? "true" : "false"}>
          <div className="ws-wl-detail-wrap">
            <pre
              role="region"
              aria-label="Verification output"
              tabIndex={0}
              className="ws-log-scroller whitespace-pre-wrap break-words px-3 py-2 text-foreground"
            >
              {verification.output}
            </pre>
          </div>
        </div>
      )}
    </section>
  );
}

/** Compact hairline patch summary rendered inline when harness emits standalone file diffs. */
export function PatchSummaryCard({
  patch,
  onOpenDiff,
}: {
  patch: PatchStreamView;
  onOpenDiff?: (path?: string) => void;
}) {
  return (
    <div className="ws-stream-card my-2" data-ws-patch-summary="">
      <div className="ws-stream-card__header">
        <GitCompare className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-ui font-medium text-foreground">
          {patch.files.length} {patch.files.length === 1 ? "file changed" : "files changed"}
        </span>
        <span className="shrink-0 font-mono text-caption tabular-nums">
          <span className="ws-wl-add">+{patch.totalAdditions}</span>{" "}
          <span className="ws-wl-del">−{patch.totalDeletions}</span>
        </span>
        {onOpenDiff && (
          <button
            type="button"
            onClick={() => onOpenDiff(patch.files[0]?.path)}
            className="ws-changed-action"
          >
            Inspect diff
          </button>
        )}
      </div>
      {patch.files.length > 0 && (
        <ul className="ws-worklog-rail">
          {patch.files.slice(0, 8).map((file) => (
            <li key={file.path} className="ws-wl-row list-none">
              <button
                type="button"
                onClick={() => onOpenDiff?.(file.path)}
                className="ws-wl-file text-left"
              >
                {file.path}
              </button>
              <span className="ws-wl-counts">
                <span className="ws-wl-add">+{file.additions}</span>{" "}
                <span className="ws-wl-del">−{file.deletions}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Understated hairline 1-line mode transition strip when the harness escalates into Code or Orbit. */
export function HarnessModeTransitionBar({
  transition,
  fileCount,
  onOpenWorkspace,
}: {
  transition: HarnessTransitionView;
  fileCount?: number;
  onOpenWorkspace?: () => void;
}) {
  const isCode = transition.mode === "code";
  return (
    <div
      data-ws-mode-transition={transition.mode}
      data-model-chosen={transition.modelChosen ? "true" : "false"}
      className="ws-changed-bar"
    >
      <span className="shrink-0 font-medium text-foreground">{transition.label}</span>
      <span aria-hidden="true" className="text-muted-foreground">·</span>
      <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">
        {fileCount && fileCount > 0 && isCode
          ? `${fileCount} ${fileCount === 1 ? "file" : "files"} in workspace`
          : transition.detail}
      </span>
      {isCode && onOpenWorkspace && (
        <button
          type="button"
          onClick={onOpenWorkspace}
          className="ws-changed-action shrink-0"
        >
          <PanelRightOpen className="size-3.5" aria-hidden />
          <span>Open workspace</span>
        </button>
      )}
    </div>
  );
}

/** Combined inline container for folded Mode / Orbit Mission / Plan / Test / Patch / Live WorkLog. */
export function StreamingTechnicalTray({
  state,
  variant = "chat",
  onApprovePlan,
  onDeclinePlan,
  onOpenFile,
  onOpenDiff,
  onOpenPreview,
  onOpenTerminal,
  className,
}: {
  state: FoldedStreamTechnicalState;
  variant?: "chat" | "pane";
  onApprovePlan?: (planId: string) => void;
  onDeclinePlan?: (planId: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenDiff?: (path?: string) => void;
  onOpenPreview?: () => void;
  onOpenTerminal?: () => void;
  className?: string;
}) {
  if (!state.hasTechnicalContent) return null;

  const orbitMissions = state.orbitMissions ?? [];
  const workspaceSteps = state.workspaceSteps ?? [];
  const workspaceCommands = state.commands ?? [];

  // Filter out static unstarted deterministic boilerplate 0/3 plans while keeping
  // all real model-authored plans, approval-gated plans, or progressed plans.
  const visiblePlans = state.plans.filter(
    (plan) => !isBoilerplateStreamPlan(plan) || plan.completedCount > 0 || Boolean(plan.awaitingApproval),
  );

  // Track unique live files across patches and workspace steps.
  const uniqueFiles = new Set<string>();
  for (const patch of state.patches) {
    for (const f of patch.files) {
      if (f.change !== "delete") uniqueFiles.add(f.path);
    }
  }
  for (const step of workspaceSteps) {
    if (
      step.path &&
      step.status !== "deleted" &&
      step.operation !== "delete" &&
      step.operation !== "enter" &&
      step.operation !== "list" &&
      step.operation !== "command"
    ) {
      uniqueFiles.add(step.path);
    }
  }

  const hasPreviewable = [...uniqueFiles].some(isPreviewablePath);
  const isCodeMode = state.modeTransition?.mode === "code";
  const hasRealWorkspaceToolSteps = workspaceSteps.some((s) => Boolean(s.toolName));
  const showChatBuildCard =
    variant === "chat" && (isCodeMode || hasRealWorkspaceToolSteps || workspaceCommands.length > 0);

  // Avoid duplicating patch summaries already shown inside the live WorkLog or pane activity log.
  const coveredStepPaths = new Set(
    workspaceSteps
      .filter((s) => s.path && (s.operation === "create" || s.operation === "modify" || s.operation === "delete"))
      .map((s) => s.path!),
  );
  const standalonePatches =
    showChatBuildCard || (variant === "pane" && workspaceSteps.length > 0)
      ? state.patches.filter((p) => !p.files.every((f) => coveredStepPaths.has(f.path)))
      : state.patches;

  // Avoid duplicating command verifications already rendered inside the chronological WorkLog.
  const coveredCommandIds = new Set<string>();
  const coveredCommandTexts = new Set<string>();
  if (showChatBuildCard || (variant === "pane" && workspaceSteps.length > 0)) {
    for (const step of workspaceSteps) {
      if (step.operation === "command") {
        coveredCommandIds.add(step.id);
        if (step.callId) coveredCommandIds.add(step.callId);
        if (step.command) coveredCommandTexts.add(step.command);
      }
    }
    for (const cmd of workspaceCommands) {
      coveredCommandIds.add(cmd.id);
      if (cmd.callId) coveredCommandIds.add(cmd.callId);
      coveredCommandTexts.add(cmd.command);
    }
  }
  const standaloneVerifications = state.verifications.filter(
    (v) => !coveredCommandIds.has(v.runId) && !(v.command && coveredCommandTexts.has(v.command)),
  );

  const dispatchPaneEvent = (
    tab: "files" | "diff" | "preview" | "terminal" | "activity",
    path?: string,
  ) => {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("juno:open-workspace-pane", { detail: { tab, path } }));
    }
  };

  const handleOpenFile = (path: string) => {
    if (onOpenFile) onOpenFile(path);
    else dispatchPaneEvent("files", path);
  };

  const handleOpenPreview = () => {
    if (onOpenPreview) onOpenPreview();
    else dispatchPaneEvent("preview");
  };

  const handleOpenTerminal = () => {
    if (onOpenTerminal) onOpenTerminal();
    else dispatchPaneEvent("terminal");
  };

  const openWorkspaceFromTray = () => {
    const latestFile =
      [...workspaceSteps]
        .reverse()
        .find((s) => s.path && s.operation !== "enter" && s.operation !== "delete" && s.operation !== "command")
        ?.path ?? state.patches[state.patches.length - 1]?.files[0]?.path;
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("juno:open-workspace-pane", {
          detail: { tab: state.modeTransition?.suggestedPaneTab ?? "files", path: latestFile },
        }),
      );
    } else {
      onOpenDiff?.(latestFile);
    }
  };

  // In the right pane Activity tab, suppress the duplicate mode-transition bar.
  const showWorkModeBar =
    variant === "chat" &&
    Boolean(state.modeTransition && state.modeTransition.mode === "work" && orbitMissions.length === 0);

  const paneVisibleSteps =
    variant === "pane"
      ? workspaceSteps.filter(
          (s) => s.operation !== "enter" || s.status === "running" || s.status === "error",
        )
      : [];

  const hasRenderableContent =
    showChatBuildCard ||
    showWorkModeBar ||
    paneVisibleSteps.length > 0 ||
    orbitMissions.length > 0 ||
    visiblePlans.length > 0 ||
    standalonePatches.length > 0 ||
    standaloneVerifications.length > 0;

  if (!hasRenderableContent) return null;

  return (
    <div
      className={cn(variant === "pane" ? "mb-3 space-y-2.5" : "my-2 space-y-2", className)}
      data-ws-technical-tray=""
      data-variant={variant}
    >
      {showChatBuildCard && (
        <LiveWorkspaceBuildCard
          transition={state.modeTransition}
          steps={workspaceSteps}
          commands={workspaceCommands}
          patches={state.patches}
          fileCount={uniqueFiles.size}
          hasPreviewable={hasPreviewable}
          onOpenWorkspace={openWorkspaceFromTray}
          onOpenFile={handleOpenFile}
          onOpenDiff={onOpenDiff}
          onOpenPreview={handleOpenPreview}
          onOpenTerminal={handleOpenTerminal}
        />
      )}

      {showWorkModeBar && state.modeTransition && (
        <HarnessModeTransitionBar
          transition={state.modeTransition}
          fileCount={uniqueFiles.size}
        />
      )}

      {variant === "pane" && paneVisibleSteps.length > 0 && (
        <section
          aria-label="Workspace activity"
          data-ws-pane-activity-log=""
          className="ws-worklog"
        >
          <div className="ws-foldh">
            <span className="font-medium text-foreground">Workspace activity</span>
            <span className="font-mono text-caption tabular-nums text-muted-foreground">
              {paneVisibleSteps.length} {paneVisibleSteps.length === 1 ? "action" : "actions"}
            </span>
            <span className="ws-foldh-rule" aria-hidden />
          </div>
          <WorkspaceStepFeed
            steps={paneVisibleSteps}
            onOpenFile={handleOpenFile}
            onOpenDiff={onOpenDiff}
            onOpenTerminal={handleOpenTerminal}
            compact
          />
        </section>
      )}

      {orbitMissions.map((mission) => (
        <OrbitInlineMissionCard
          key={mission.sessionId}
          sessionId={mission.sessionId}
          title={mission.title}
          status={mission.status}
          where={mission.where}
          orbitUrl={mission.orbitUrl}
          agentName={mission.agentName}
          activeStep={mission.activeStep}
          sandboxPosture={mission.sandboxPosture}
        />
      ))}

      {visiblePlans.map((plan) => (
        <PlanStreamCard
          key={plan.planId}
          plan={plan}
          onApprove={onApprovePlan}
          onDecline={onDeclinePlan}
        />
      ))}

      {standalonePatches.map((patch) => (
        <PatchSummaryCard key={patch.callId} patch={patch} onOpenDiff={onOpenDiff} />
      ))}

      {standaloneVerifications.map((verification) => (
        <TestOutputCard
          key={verification.runId}
          verification={verification}
          onOpenTerminal={handleOpenTerminal}
        />
      ))}
    </div>
  );
}
