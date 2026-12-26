"use client";

import * as React from "react";
import {
  CheckCircle2,
  ChevronRight,
  Circle,
  CircleDashed,
  FileCode2,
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
import type {
  FoldedStreamTechnicalState,
  HarnessTransitionView,
  PatchStreamView,
  PlanStreamView,
  VerificationStreamView,
} from "@/lib/workspace/stream-events";

function formatDurationCompact(ms: number | undefined): string | null {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return null;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const sec = ms / 1000;
  return sec < 60 ? `${sec.toFixed(sec < 10 ? 1 : 0)}s` : `${Math.floor(sec / 60)}m ${Math.round(sec % 60)}s`;
}

/**
 * Zero-CLS streaming Plan card: locked 40px header, `tabular-nums` step counter,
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
      className={cn("ws-stream-card my-3", className)}
      data-ws-plan-card=""
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="ws-stream-card__header hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-muted-foreground transition-transform duration-fast motion-reduce:transition-none",
            open && "rotate-90"
          )}
          aria-hidden
        />
        <ListChecks className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-ui font-medium text-foreground">
          {plan.title || "Execution plan"}
        </span>
        <span className="shrink-0 font-mono text-label tabular-nums text-muted-foreground">
          {plan.completedCount}/{plan.totalCount}
        </span>
      </button>

      {/* Fixed 2px progress track so width updates never alter vertical height */}
      <div className="h-0.5 w-full bg-border/40" aria-hidden>
        <div
          className="h-full bg-primary transition-[width] duration-base ease-out-soft motion-reduce:transition-none"
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="ws-stream-card__collapse" data-open={open ? "true" : "false"}>
        <div>
          <ol className="space-y-0.5 px-3.5 py-2.5 text-ui">
            {plan.steps.map((step) => (
              <li key={step.id} className="ws-stream-step">
                <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
                  {step.status === "completed" ? (
                    <CheckCircle2 className="size-3.5 text-success" aria-hidden />
                  ) : step.status === "in_progress" ? (
                    <Loader2 className="size-3.5 animate-spin text-primary motion-reduce:animate-none" aria-hidden />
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
                        : "text-foreground"
                  )}
                >
                  <span className="sr-only">{step.status}: </span>
                  {step.text}
                </span>
              </li>
            ))}
          </ol>

          {plan.awaitingApproval && (onApprove || onDecline) && (
            <div className="flex items-center justify-end gap-2 border-t border-border/60 bg-muted/30 px-3.5 py-2">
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
 * Zero-CLS Verification / Test Output card: bounded `max-h-[260px]` monospace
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
      className={cn("ws-stream-card my-2.5", className)}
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
                open && "rotate-90"
              )}
              aria-hidden
            />
          )}
          {verification.status === "passed" ? (
            <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden />
          ) : verification.status === "failed" ? (
            <XCircle className="size-4 shrink-0 text-destructive" aria-hidden />
          ) : verification.status === "running" ? (
            <Loader2 className="size-4 shrink-0 animate-spin text-primary motion-reduce:animate-none" aria-hidden />
          ) : (
            <Terminal className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className="min-w-0 flex-1 truncate font-mono text-caption text-foreground">
            {verification.summary}
          </span>
        </button>

        <div className="flex shrink-0 items-center gap-2 font-mono text-label tabular-nums">
          {verification.passed != null && (
            <span className="text-success">{verification.passed} passed</span>
          )}
          {verification.failed != null && verification.failed > 0 && (
            <span className="text-destructive">{verification.failed} failed</span>
          )}
          {verification.skipped != null && verification.skipped > 0 && (
            <span className="text-muted-foreground">{verification.skipped} skipped</span>
          )}
          {duration && <span className="text-muted-foreground">{duration}</span>}
          <span
            className={cn(
              "rounded-control px-1.5 py-0.5 text-caption font-medium",
              verification.status === "passed"
                ? "bg-success/10 text-success"
                : verification.status === "failed"
                  ? "bg-destructive/10 text-destructive"
                  : "bg-muted text-muted-foreground"
            )}
          >
            {badgeLabel}
          </span>
          {onOpenTerminal && (
            <Button type="button" variant="ghost" size="sm" onClick={onOpenTerminal} className="h-6 px-2 text-caption">
              Logs
            </Button>
          )}
        </div>
      </div>

      {hasOutput && (
        <div className="ws-stream-card__collapse" data-open={open ? "true" : "false"}>
          <div className="border-t border-border/60 bg-muted/40">
            <pre
              role="region"
              aria-label="Verification output"
              tabIndex={0}
              className="ws-log-scroller whitespace-pre-wrap break-words px-3.5 py-2.5 text-foreground"
            >
              {verification.output}
            </pre>
          </div>
        </div>
      )}
    </section>
  );
}

/** Compact patch summary pill rendered inline when harness emits file diffs. */
export function PatchSummaryCard({
  patch,
  onOpenDiff,
}: {
  patch: PatchStreamView;
  onOpenDiff?: (path?: string) => void;
}) {
  return (
    <div className="ws-stream-card my-2.5" data-ws-patch-summary="">
      <div className="ws-stream-card__header">
        <GitCompare className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate text-ui font-medium text-foreground">
          {patch.files.length} {patch.files.length === 1 ? "file changed" : "files changed"}
        </span>
        <span className="shrink-0 font-mono text-caption tabular-nums">
          <span className="text-success">+{patch.totalAdditions}</span>{" "}
          <span className="text-destructive">−{patch.totalDeletions}</span>
        </span>
        {onOpenDiff && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => onOpenDiff(patch.files[0]?.path)}
            className="h-7 px-2.5 text-caption"
          >
            Inspect diff
          </Button>
        )}
      </div>
      {patch.files.length > 0 && (
        <div className="border-t border-border/50 px-3 py-1.5">
          <ul className="space-y-0.5">
            {patch.files.slice(0, 8).map((file) => (
              <li key={file.path} className="flex items-center gap-2 text-caption">
                <FileCode2 className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <button
                  type="button"
                  onClick={() => onOpenDiff?.(file.path)}
                  className="min-w-0 flex-1 truncate text-left font-mono text-foreground hover:underline"
                >
                  {file.path}
                </button>
                <span className="shrink-0 font-mono text-label tabular-nums">
                  <span className="text-success">+{file.additions}</span>{" "}
                  <span className="text-destructive">−{file.deletions}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/** Calm, minimalist 1-line mode transition bar when the harness escalates into Code or Orbit. */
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
      className="flex min-h-9 items-center gap-2.5 rounded-panel border border-hairline bg-surface-2 px-3 py-1.5 shadow-elev-1"
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-2 shrink-0 rounded-full",
          isCode ? "bg-primary" : "bg-success",
        )}
      />
      <span className="shrink-0 text-label font-medium text-foreground">{transition.label}</span>
      <span aria-hidden="true" className="text-ink-tertiary">·</span>
      <span className="min-w-0 flex-1 truncate text-caption text-muted-foreground">
        {fileCount && fileCount > 0 && isCode
          ? `${fileCount} ${fileCount === 1 ? "file" : "files"} in workspace`
          : transition.detail}
      </span>
      {isCode && onOpenWorkspace && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onOpenWorkspace}
          className="h-7 shrink-0 gap-1.5 px-2 text-caption text-muted-foreground hover:text-foreground"
        >
          <PanelRightOpen className="size-3.5" aria-hidden />
          <span>Open workspace</span>
        </Button>
      )}
    </div>
  );
}

/** Combined inline container for folded Mode / Orbit Mission / Plan / Test / Patch stream cards. */
export function StreamingTechnicalTray({
  state,
  onApprovePlan,
  onDeclinePlan,
  onOpenDiff,
  onOpenTerminal,
  className,
}: {
  state: FoldedStreamTechnicalState;
  onApprovePlan?: (planId: string) => void;
  onDeclinePlan?: (planId: string) => void;
  onOpenDiff?: (path?: string) => void;
  onOpenTerminal?: () => void;
  className?: string;
}) {
  if (!state.hasTechnicalContent) return null;
  const orbitMissions = state.orbitMissions ?? [];
  const uniqueFiles = new Set<string>();
  for (const patch of state.patches) {
    for (const f of patch.files) uniqueFiles.add(f.path);
  }
  const openWorkspaceFromTray = () => {
    const firstPath = state.patches[state.patches.length - 1]?.files[0]?.path;
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent("juno:open-workspace-pane", {
          detail: { tab: state.modeTransition?.suggestedPaneTab ?? "files", path: firstPath },
        }),
      );
    } else {
      onOpenDiff?.(firstPath);
    }
  };
  return (
    <div className={cn("my-2 space-y-2", className)} data-ws-technical-tray="">
      {state.modeTransition && (state.modeTransition.mode === "code" || orbitMissions.length === 0) && (
        <HarnessModeTransitionBar
          transition={state.modeTransition}
          fileCount={uniqueFiles.size}
          onOpenWorkspace={state.modeTransition.mode === "code" ? openWorkspaceFromTray : undefined}
        />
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
      {state.plans.map((plan) => (
        <PlanStreamCard
          key={plan.planId}
          plan={plan}
          onApprove={onApprovePlan}
          onDecline={onDeclinePlan}
        />
      ))}
      {state.patches.map((patch) => (
        <PatchSummaryCard key={patch.callId} patch={patch} onOpenDiff={onOpenDiff} />
      ))}
      {state.verifications.map((verification) => (
        <TestOutputCard
          key={verification.runId}
          verification={verification}
          onOpenTerminal={onOpenTerminal}
        />
      ))}
    </div>
  );
}
