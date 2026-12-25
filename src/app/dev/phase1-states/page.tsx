import { notFound } from "next/navigation";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  Maximize2,
  Mic,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Terminal,
} from "@/components/ui/icons";
import { AppIcons } from "@/lib/app-icons";
import { ContinuumMark } from "@/components/brand/continuum-mark";
import { Badge, CAPABILITY_BADGE_VARIANT } from "@/components/ui/badge";
import { AgentStatusBadge } from "@/components/ui/agent-status-badge";
import { Button } from "@/components/ui/button";
import {
  ComposerPrimaryAction,
  ComposerShell,
  composerFieldClass,
  composerIconButtonClass,
} from "@/components/ui/composer-shell";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import "@/components/chat/composer.css";

type StateKey = "empty" | "streaming" | "error" | "active-sandbox";
type SidebarModeKey = "normal" | "compact" | "focus";

const STATES: readonly StateKey[] = ["empty", "streaming", "error", "active-sandbox"];
const MODES: readonly SidebarModeKey[] = ["normal", "compact", "focus"];

function asState(raw: string | string[] | undefined): StateKey {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return STATES.includes(v as StateKey) ? (v as StateKey) : "empty";
}

function asMode(raw: string | string[] | undefined, fallback: SidebarModeKey): SidebarModeKey {
  const v = Array.isArray(raw) ? raw[0] : raw;
  return MODES.includes(v as SidebarModeKey) ? (v as SidebarModeKey) : fallback;
}

/**
 * Deterministic Phase 1 visual non-regression fixture.
 *
 * Renders the 4 required design states (`empty`, `streaming`, `error`,
 * `active-sandbox`) across the 3 adaptive sidebar modes (`normal`, `compact`,
 * `focus`), the unified home composer action bar, the 5-rung surface scale,
 * directional ambient glow, tactile micro-noise, model compatibility badges,
 * and Orbit sandbox status badges without requiring external API keys or DB.
 */
export default async function Phase1StatesDevPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (process.env.NODE_ENV === "production" && process.env.ALEVR_QA_RUNNER !== "1") {
    notFound();
  }
  const params = await searchParams;
  const state = asState(params.state);
  const defaultMode: SidebarModeKey = state === "active-sandbox" ? "focus" : "normal";
  const mode = asMode(params.mode, defaultMode);
  const disabled = params.disabled === "1";

  const glowState =
    state === "streaming"
      ? "streaming"
      : state === "error"
        ? "error"
        : state === "active-sandbox"
          ? "agent"
          : "idle";

  const inFocus = mode === "focus";
  const isCompact = mode === "compact";
  const sidebarWidth = inFocus ? 0 : isCompact ? 52 : 272;

  return (
    <div
      className="juno-frame relative flex h-dvh overflow-hidden bg-surface-0 text-foreground"
      data-phase1-state={state}
      data-sidebar-mode={mode}
    >
      {/* Adaptive desktop sidebar */}
      <aside
        data-mode={mode}
        data-phase1-sidebar=""
        data-sidebar-live=""
        aria-label="Workspace navigation"
        aria-hidden={inFocus || undefined}
        className={cn(
          "app-sidebar-frame surface-textured hidden shrink-0 overflow-hidden bg-surface-0 transition-[width,opacity] duration-base ease-in-out motion-reduce:transition-none md:block",
          inFocus ? "pointer-events-none opacity-0" : "opacity-100"
        )}
        style={{ width: sidebarWidth }}
      >
        <div className="relative z-[1] flex h-full flex-col px-2 py-3">
          <div className={cn("flex items-center", isCompact ? "justify-center" : "gap-2 px-1")}>
            <span className="grid size-8 shrink-0 place-items-center rounded-control text-foreground">
              <ContinuumMark size={isCompact ? 14 : 16} tight tone="current" />
            </span>
            {!isCompact && (
              <>
                <div className="product-switch-track flex items-center gap-0.5 rounded-full p-0.5">
                  <span className="product-switch-thumb inline-flex h-7 items-center rounded-full px-3 text-nav font-medium text-foreground">
                    Chat
                  </span>
                  <span className="inline-flex h-7 items-center rounded-full px-3 text-nav text-muted-on-fill">
                    Code
                  </span>
                </div>
                <div className="ml-auto flex items-center gap-0.5">
                  <Link
                    href={`/dev/phase1-states?state=${state}&mode=focus`}
                    aria-label="Focus mode"
                    data-focus-trigger=""
                    className="grid size-8 place-items-center rounded-control text-muted-foreground hover:bg-sidebar-hover hover:text-foreground"
                  >
                    <Maximize2 className="size-4" aria-hidden="true" />
                  </Link>
                  <Link
                    href={`/dev/phase1-states?state=${state}&mode=compact`}
                    aria-label="Compact sidebar"
                    className="grid size-8 place-items-center rounded-control text-muted-foreground hover:bg-sidebar-hover hover:text-foreground"
                  >
                    <PanelLeftClose className="size-4" aria-hidden="true" />
                  </Link>
                </div>
              </>
            )}
          </div>

          <nav aria-label="Primary places" className="mt-3 flex flex-col gap-0.5">
            {[
              { label: "New chat", Icon: AppIcons.home, active: state === "empty" },
              { label: "Search", Icon: AppIcons.search, active: false },
              { label: "Activity", Icon: AppIcons.activity, active: false },
              { label: "Projects", Icon: AppIcons.projects, active: false },
              { label: "Library", Icon: AppIcons.library, active: false },
              { label: "Customize", Icon: SlidersHorizontal, active: false },
            ].map(({ label, Icon, active }) => (
              <div
                key={label}
                className={cn(
                  "sidebar-nav-row flex items-center px-2 text-nav",
                  isCompact ? "justify-center" : "gap-3",
                  active ? "sidebar-row-selected font-medium text-foreground" : "text-sidebar-foreground"
                )}
              >
                <Icon className="sidebar-nav-glyph size-[18px] shrink-0" aria-hidden="true" />
                {!isCompact && <span className="truncate">{label}</span>}
              </div>
            ))}
          </nav>

          {!isCompact && (
            <div className="mt-4 flex flex-col gap-1 px-2">
              <span className="shell-annot text-muted-foreground">Recent</span>
              <div className="sidebar-list-row flex items-center rounded-control px-2 text-nav">
                Design system overhaul
              </div>
              <div className="sidebar-list-row flex items-center rounded-control px-2 text-nav">
                Orbit sandbox isolation
              </div>
            </div>
          )}

          {isCompact && (
            <div className="mt-auto flex justify-center">
              <Link
                href={`/dev/phase1-states?state=${state}&mode=normal`}
                aria-label="Expand sidebar"
                className="grid size-9 place-items-center rounded-control text-foreground hover:bg-sidebar-hover"
              >
                <PanelLeftOpen className="size-4" aria-hidden="true" />
              </Link>
            </div>
          )}
        </div>
      </aside>

      {/* Main canvas */}
      <main
        id="juno-main"
        data-focus-mode={inFocus ? "" : undefined}
        className="app-main-canvas juno-content-panel surface-textured relative flex min-w-0 flex-1 flex-col"
      >
        <div aria-hidden="true" className="canvas-ambient-glow" data-glow-state={glowState} />

        {state === "streaming" && (
          <div aria-hidden="true" className="stream-progress pointer-events-none absolute inset-x-0 top-0 z-30 h-0.5" />
        )}

        {inFocus && (
          <div className="pointer-events-none fixed left-3 top-3 z-toolbar hidden md:block">
            <Link
              href={`/dev/phase1-states?state=${state}&mode=normal`}
              aria-label="Exit focus mode"
              data-focus-exit=""
              className="focus-mode-reveal pointer-events-auto inline-flex h-8 items-center gap-1.5 rounded-full px-2.5 text-ui font-medium"
            >
              <PanelLeftOpen className="size-4" aria-hidden="true" />
              <span>Exit focus</span>
              <Kbd>⌘⇧F</Kbd>
            </Link>
          </div>
        )}

        <div className="relative z-[1] flex min-h-0 flex-1 flex-col">
          {state === "empty" && (
            <div className="chat-home page-gutter relative isolate">
              <div className="chat-home__greet grid w-full grid-cols-1 grid-rows-1 justify-items-center">
                <div className="flex w-full max-w-2xl flex-col items-center">
                  <h1 className="chat-home__title text-balance text-center font-serif font-normal text-foreground">
                    What’s next, <span>Liam</span>?
                  </h1>
                </div>
              </div>

              <div className="chat-home__composer relative isolate w-full">
                <div className="isolate mx-auto max-w-[calc(48rem-2*var(--page-gutter,0px))]">
                  <ComposerShell
                    frame="home"
                    className="chat-composer"
                    field={
                      <textarea
                        readOnly
                        rows={1}
                        aria-label="Ask Alevr"
                        placeholder="Ask anything"
                        className={composerFieldClass}
                      />
                    }
                    leading={
                      <>
                        <Button type="button" variant="ghost" size="icon-sm" aria-label="Add" className={composerIconButtonClass}>
                          <Plus className="size-4" />
                        </Button>
                        <button type="button" className="composer-model-chip inline-flex items-center">
                          <span>Claude 4.6 Sonnet</span>
                          <ChevronDown className="size-3.5" aria-hidden="true" />
                        </button>
                      </>
                    }
                    trailing={
                      <Button type="button" variant="ghost" size="icon-sm" aria-label="Dictate" className={composerIconButtonClass}>
                        <Mic className="size-4" />
                      </Button>
                    }
                    action={<ComposerPrimaryAction face="voice" aria-label="Voice" />}
                  />

                  {/* Unified action bar under composer */}
                  <div
                    className="composer-tray composer-tray--dock"
                    data-disabled={disabled ? "" : undefined}
                    data-action-bar="composer-tray"
                    aria-disabled={disabled || undefined}
                  >
                    <div className="composer-tray__row">
                      <div className="composer-tray__capsule">
                        <button type="button" disabled={disabled} className="composer-tray__item composer-tray__item--project-row">
                          <AppIcons.projects aria-hidden="true" className="size-4" />
                          <span className="composer-tray__project-word truncate">Project</span>
                          <ChevronDown aria-hidden="true" className="composer-tray__chevron size-3.5" />
                        </button>
                        <button type="button" disabled={disabled} className="composer-tray__item">
                          <AppIcons.connections aria-hidden="true" className="size-4" />
                          <span>Apps</span>
                          <ChevronDown aria-hidden="true" className="composer-tray__chevron size-3.5" />
                        </button>
                        <button type="button" disabled={disabled} className="composer-tray__item">
                          <AppIcons.skills aria-hidden="true" className="size-4" />
                          <span>Skills</span>
                          <ChevronDown aria-hidden="true" className="composer-tray__chevron size-3.5" />
                        </button>
                      </div>
                      <Link
                        href="/download"
                        aria-disabled={disabled || undefined}
                        tabIndex={disabled ? -1 : undefined}
                        className="composer-tray__item composer-tray__item--end"
                      >
                        <Monitor aria-hidden="true" className="size-4" />
                        <span>Mac app</span>
                        <ArrowUpRight aria-hidden="true" className="composer-tray__out size-3.5" />
                      </Link>
                    </div>
                  </div>
                </div>
              </div>
              <div className="chat-home__suggest" />
            </div>
          )}

          {state === "streaming" && (
            <div className="page-gutter mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 py-8">
              <div className="flex items-center justify-between gap-3">
                <h1 className="app-page-title text-page-title">Design system overhaul</h1>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={CAPABILITY_BADGE_VARIANT.reasoning}>Reasoning</Badge>
                  <Badge variant={CAPABILITY_BADGE_VARIANT.vision}>Vision</Badge>
                  <Badge variant={CAPABILITY_BADGE_VARIANT.tools}>Tools</Badge>
                  <Badge variant={CAPABILITY_BADGE_VARIANT.newly_synced}>Synced</Badge>
                </div>
              </div>
              <div className="flex justify-end">
                <div className="conversation-user-bubble max-w-lg px-4 py-2.5 text-reading text-foreground">
                  Unify the surface elevation ladder and add Focus Mode without causing layout shift.
                </div>
              </div>
              <div className="prose-juno space-y-3" data-streaming="">
                <AgentStatusBadge status="streaming" subtext="1.8s" />
                <h3>Surface Elevation &amp; Micro-Noise</h3>
                <p>
                  Five graphite surface rungs separate recessed chrome from elevated panes with low-opacity hairlines
                  and a specular top sheen, avoiding heavy shadows or <code>backdrop-filter</code> blur.
                </p>
                <pre className="workspace-code-surface rounded-card border border-hairline p-4">
                  <code>{`export const SIDEBAR_MODES = ["normal", "compact", "focus"] as const;\nexport const CLS_TARGET = 0.0;`}</code>
                </pre>
              </div>
              <div className="mt-auto">
                <ComposerShell
                  frame="dock"
                  dimmed
                  field={
                    <textarea
                      readOnly
                      rows={1}
                      aria-label="Ask a follow-up"
                      placeholder="Ask a follow-up"
                      className={composerFieldClass}
                    />
                  }
                  leading={
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="Add" className={composerIconButtonClass}>
                      <Plus className="size-4" />
                    </Button>
                  }
                  action={<ComposerPrimaryAction face="stop" aria-label="Stop" />}
                />
              </div>
            </div>
          )}

          {state === "error" && (
            <div className="page-gutter mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-5 py-10">
              <div className="surface-raised rounded-card p-6">
                <div className="flex items-start gap-3">
                  <AlertTriangle className="mt-0.5 size-5 shrink-0 text-destructive-ink" aria-hidden="true" />
                  <div className="min-w-0 flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h1 className="text-heading text-foreground">Provider temporarily unreachable</h1>
                      <Badge variant={CAPABILITY_BADGE_VARIANT.fallback}>Fallback active</Badge>
                      <Badge variant={CAPABILITY_BADGE_VARIANT.deprecated}>Deprecated</Badge>
                    </div>
                    <p className="text-body text-muted-foreground">
                      The upstream model stream disconnected mid-turn. Your partial response and draft are preserved.
                    </p>
                    <div className="flex flex-wrap items-center gap-2 pt-2">
                      <Button type="button" size="sm">
                        <RotateCcw className="size-4" aria-hidden="true" />
                        Retry turn
                      </Button>
                      <Button type="button" variant="destructive-outline" size="sm">
                        <ShieldAlert className="size-4" aria-hidden="true" />
                        Cancel run
                      </Button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {state === "active-sandbox" && (
            <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(24rem,44%)]">
              <section className="page-gutter flex min-h-0 flex-col gap-4 py-14 md:py-12">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h1 className="app-page-title text-page-title">Orbit sandbox session</h1>
                  <AgentStatusBadge status="isolated_awake" subtext="ephemeral microVM" />
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="sandbox-telemetry-pill">CPU 18%</span>
                  <span className="sandbox-telemetry-pill">RAM 412 / 2048 MB</span>
                  <span className="sandbox-telemetry-pill">PIDs 14 / 128</span>
                  <span className="sandbox-telemetry-pill">TTL 24m</span>
                </div>
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  <AgentStatusBadge status="egress_locked" />
                  <AgentStatusBadge status="quota_warning" subtext="disk 82%" />
                  <AgentStatusBadge status="paused" />
                  <AgentStatusBadge status="killed" />
                </div>
                <div className="prose-juno mt-2">
                  <p>
                    Focus Mode smoothly collapses the sidebar during live sandbox execution so the transcript and
                    isolated machine telemetry share maximum horizontal clarity.
                  </p>
                </div>
              </section>

              <aside className="workspace-pane flex min-h-0 flex-col border-t md:border-s md:border-t-0">
                <div className="workspace-pane-header flex items-center justify-between px-4">
                  <div className="flex items-center gap-2 text-ui font-medium text-foreground">
                    <Terminal className="size-4 text-muted-foreground" aria-hidden="true" />
                    <span>Isolated Machine · Logs</span>
                  </div>
                  <Button type="button" variant="destructive-outline" size="xs">
                    Kill switch
                  </Button>
                </div>
                <div className="workspace-code-surface min-h-0 flex-1 overflow-auto p-4 text-label text-foreground">
                  <p>$ vitest run tests/sidebar-mode.test.ts</p>
                  <p className="text-success-ink">PASS  7 tests passed (0.42s)</p>
                  <p className="text-muted-foreground">[egress] allowlist enforced · 0 blocked requests</p>
                </div>
              </aside>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
