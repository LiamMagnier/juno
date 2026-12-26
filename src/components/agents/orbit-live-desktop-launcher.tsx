"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  Check,
  ChevronDown,
  Folder,
  Monitor,
  Plus,
  Terminal,
} from "@/components/ui/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { CreateAgentInput } from "@/lib/agents/domain";
import type { ClientAgent } from "@/lib/agents/types";
import { cn } from "@/lib/utils";
import { AgentFace } from "./agent-face";
import { AgentComputerOverlay } from "./agent-computer";
import {
  announceAgentsChanged,
  computerAction,
  hireAgent,
  pressKey,
} from "./agents-transport";

export type LiveDesktopSurface = "desktop" | "terminal" | "files";

export interface LiveDesktopStatusInfo {
  label: string;
  detail: string;
  tone: "live" | "booting" | "ready" | "empty";
}

/** All roster agents that run on a cloud sandbox rather than a paired Mac. */
export function cloudDesktopAgents(agents: readonly ClientAgent[]): ClientAgent[] {
  return agents.filter((agent) => agent.executionTarget !== "mac");
}

/**
 * Picks the best cloud-computer agent to open immediately:
 *   1. An explicit user selection (`preferredId`), if it is a cloud agent
 *   2. An active cloud agent whose desktop is already awake
 *   3. An active cloud agent currently starting or resting
 *   4. A dedicated "Sandbox Desktop" agent or any active cloud agent with a computer
 *   5. Any remaining cloud agent, or null if none exist yet
 */
export function pickLiveDesktopAgent(
  agents: readonly ClientAgent[],
  preferredId?: string | null,
): ClientAgent | null {
  const cloud = cloudDesktopAgents(agents);
  if (cloud.length === 0) return null;

  if (preferredId) {
    const picked = cloud.find((a) => a.id === preferredId);
    if (picked) return picked;
  }

  const active = cloud.filter((a) => a.status === "active");
  const pool = active.length > 0 ? active : cloud;

  const awake = pool.find((a) => a.computer?.enabled && a.computer.status === "awake");
  if (awake) return awake;

  const warming = pool.find(
    (a) => a.computer?.enabled && (a.computer.status === "starting" || a.computer.status === "resting"),
  );
  if (warming) return warming;

  const personal = pool.find((a) => /^sandbox desktop\b/i.test(a.name.trim()));
  if (personal) return personal;

  const configured = pool.find((a) => a.computer != null);
  if (configured) return configured;

  return pool[0] ?? null;
}

export function liveDesktopStatusInfo(agent: ClientAgent | null): LiveDesktopStatusInfo {
  if (!agent) {
    return {
      label: "No desktop yet",
      detail: "Launch an isolated Linux desktop with browser, terminal, and workspace files.",
      tone: "empty",
    };
  }
  const status = agent.computer?.enabled ? agent.computer.status : "asleep";
  if (status === "awake") {
    return {
      label: "Live",
      detail: `${agent.name} · Interactive Linux desktop running`,
      tone: "live",
    };
  }
  if (status === "starting" || status === "resting") {
    return {
      label: status === "starting" ? "Booting" : "Ready",
      detail: `${agent.name} · ${status === "starting" ? "Starting Linux desktop…" : "Wakes instantly on open"}`,
      tone: status === "starting" ? "booting" : "ready",
    };
  }
  return {
    label: "Ready",
    detail: `${agent.name} · Starts on demand in an isolated sandbox`,
    tone: "ready",
  };
}

/**
 * Builds a schema-valid `POST /api/agents` body for a dedicated personal
 * "Sandbox Desktop" cloud-computer agent.
 */
export function personalSandboxDesktopInput(
  team: readonly ClientAgent[],
  creationKey: string,
): CreateAgentInput & { creationKey: string } {
  const taken = new Set(team.map((a) => a.name.trim().toLowerCase()));
  let name = "Sandbox Desktop";
  if (taken.has(name.toLowerCase())) {
    let idx = 2;
    while (taken.has(`sandbox desktop ${idx}`)) idx += 1;
    name = `Sandbox Desktop ${idx}`;
  }
  return {
    name,
    role: "Personal interactive Linux desktop",
    avatar: { shape: "tile", tone: "juniper", eyes: "soft", mark: "none" },
    style: "direct",
    instructions: [
      "This workspace is the user's personal live Linux sandbox desktop.",
      "Keep workspace files organized under /home/agent/work and only run autonomous actions when explicitly asked.",
    ].join("\n\n"),
    approvalMode: "balanced",
    connectorIds: [],
    proactive: false,
    notify: "needs_you",
    executionTarget: "cloud",
    template: "custom",
    creationKey,
  };
}

export interface LiveDesktopLauncherHandle {
  cloudAgents: ClientAgent[];
  selectedAgent: ClientAgent | null;
  selectAgent: (agentId: string) => void;
  openDesktop: (target?: ClientAgent | null, surface?: LiveDesktopSurface) => Promise<void>;
  createNewDesktop: (surface?: LiveDesktopSurface) => Promise<void>;
  launching: boolean;
  creatingNew: boolean;
  overlayAgent: ClientAgent | null;
  overlayOpen: boolean;
  overlaySurface: LiveDesktopSurface;
  closeOverlay: () => void;
}

/**
 * Shared one-click Live Sandbox Desktop launcher state for Orbit Home.
 *
 * - Clicking "Open desktop" on an existing cloud agent immediately opens its
 *   live interactive `AgentComputerOverlay` in `control` mode and wakes the
 *   container if it is asleep or disabled.
 * - If the user has no cloud-computer agent yet (or clicks "New sandbox"),
 *   provisions a dedicated personal "Sandbox Desktop" agent, refreshes the
 *   roster, wakes the container, and opens the interactive desktop directly.
 */
export function useLiveDesktopLauncher({
  agents,
  canHire,
  onChanged,
}: {
  agents: readonly ClientAgent[];
  canHire: boolean;
  onChanged: () => void;
}): LiveDesktopLauncherHandle {
  const cloudAgents = React.useMemo(() => cloudDesktopAgents(agents), [agents]);
  const [preferredId, setPreferredId] = React.useState<string | null>(null);
  const [overlayAgent, setOverlayAgent] = React.useState<ClientAgent | null>(null);
  const [overlayOpen, setOverlayOpen] = React.useState(false);
  const [overlaySurface, setOverlaySurface] = React.useState<LiveDesktopSurface>("desktop");
  const [launching, setLaunching] = React.useState(false);
  const [creatingNew, setCreatingNew] = React.useState(false);

  const selectedAgent = React.useMemo(
    () => pickLiveDesktopAgent(agents, preferredId),
    [agents, preferredId],
  );

  // Keep the open overlay's agent metadata fresh as roster refreshes arrive.
  React.useEffect(() => {
    if (!overlayAgent) return;
    const latest = agents.find((a) => a.id === overlayAgent.id);
    if (latest && latest !== overlayAgent) setOverlayAgent(latest);
  }, [agents, overlayAgent]);

  const openAgentOverlay = React.useCallback(
    async (agent: ClientAgent, surface: LiveDesktopSurface = "desktop") => {
      setPreferredId(agent.id);
      setOverlayAgent(agent);
      setOverlaySurface(surface);
      setOverlayOpen(true);

      const status = agent.computer?.enabled ? agent.computer.status : "disabled";
      if (status !== "awake" && status !== "starting") {
        setLaunching(true);
        const res = await computerAction(agent.id, "wake");
        setLaunching(false);
        if (res.kind === "ok") {
          announceAgentsChanged();
          onChanged();
        }
        // Any refusal (e.g. server off or plan cap) is rendered cleanly inside the overlay.
      }
    },
    [onChanged],
  );

  const createNewDesktop = React.useCallback(
    async (surface: LiveDesktopSurface = "desktop") => {
      if (creatingNew) return;
      if (!canHire) {
        toast.error("Creating a new sandbox desktop requires Pro or higher.");
        return;
      }
      setCreatingNew(true);
      const input = personalSandboxDesktopInput(agents, pressKey());
      const outcome = await hireAgent(input);
      if (outcome.kind !== "ok") {
        setCreatingNew(false);
        toast.error(outcome.message);
        return;
      }
      const created = outcome.value;
      setPreferredId(created.id);
      setOverlayAgent(created);
      setOverlaySurface(surface);
      setOverlayOpen(true);

      void computerAction(created.id, "wake").finally(() => {
        setCreatingNew(false);
        announceAgentsChanged();
        onChanged();
      });
    },
    [agents, canHire, creatingNew, onChanged],
  );

  const openDesktop = React.useCallback(
    async (target?: ClientAgent | null, surface: LiveDesktopSurface = "desktop") => {
      const candidate = target ?? selectedAgent;
      if (candidate) {
        await openAgentOverlay(candidate, surface);
        return;
      }
      await createNewDesktop(surface);
    },
    [selectedAgent, openAgentOverlay, createNewDesktop],
  );

  const closeOverlay = React.useCallback(() => {
    setOverlayOpen(false);
  }, []);

  return {
    cloudAgents,
    selectedAgent,
    selectAgent: setPreferredId,
    openDesktop,
    createNewDesktop,
    launching,
    creatingNew,
    overlayAgent,
    overlayOpen,
    overlaySurface,
    closeOverlay,
  };
}

/**
 * Compact single-row Live Sandbox Desktop bar for Orbit Home.
 *
 * One refined `bg-surface-1 border border-hairline rounded-2xl` strip showing
 * live cloud desktop state, an optional quick switcher when multiple agents
 * have sandboxes, and direct one-click actions (`Open desktop`, `Terminal`,
 * `Files`, `New sandbox`).
 */
export function OrbitLiveDesktopBar({
  launcher,
  canHire,
  className,
}: {
  launcher: LiveDesktopLauncherHandle;
  canHire: boolean;
  className?: string;
}) {
  const { cloudAgents, selectedAgent, selectAgent, openDesktop, createNewDesktop, launching, creatingNew } = launcher;
  const info = liveDesktopStatusInfo(selectedAgent);
  const awakeCount = cloudAgents.filter((a) => a.computer?.enabled && a.computer.status === "awake").length;
  const busy = launching || creatingNew;

  return (
    <section
      aria-label="Live sandbox desktop"
      data-orbit-live-desktop-bar=""
      className={cn(
        "flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-hairline bg-surface-1 px-4 py-3 shadow-elev-1",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <span
          aria-hidden="true"
          className="relative grid size-8 shrink-0 place-items-center rounded-control border border-hairline bg-background text-foreground"
        >
          <Monitor className="size-4" />
          {info.tone === "live" ? (
            <span className="absolute -bottom-0.5 -right-0.5 size-2 rounded-full bg-success ring-2 ring-background" />
          ) : null}
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="text-ui font-medium text-foreground">Live sandbox desktop</span>
            <span
              className={cn(
                "font-mono text-micro tabular-nums",
                info.tone === "live" ? "text-success-ink" : "text-muted-foreground",
              )}
            >
              {awakeCount > 1 ? `${awakeCount} live` : info.label}
            </span>
          </div>
          <p className="truncate text-caption text-muted-foreground">{info.detail}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {cloudAgents.length > 1 && selectedAgent ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              aria-label={`Switch sandbox desktop: ${selectedAgent.name}`}
              className="inline-flex h-8 max-w-[11rem] items-center gap-1.5 rounded-full border border-hairline bg-background px-2.5 text-caption text-foreground transition-colors duration-fast hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring coarse:h-10"
            >
              <AgentFace
                avatar={selectedAgent.avatar}
                state={selectedAgent.status === "paused" ? "sleeping" : selectedAgent.state}
                size={16}
                still
              />
              <span className="truncate">{selectedAgent.name}</span>
              <ChevronDown className="size-3 shrink-0 text-muted-foreground" aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <DropdownMenuLabel>Sandbox desktops</DropdownMenuLabel>
              {cloudAgents.map((agent) => {
                const isAwake = agent.computer?.enabled && agent.computer.status === "awake";
                return (
                  <DropdownMenuItem key={agent.id} onSelect={() => selectAgent(agent.id)}>
                    <AgentFace
                      avatar={agent.avatar}
                      state={agent.status === "paused" ? "sleeping" : agent.state}
                      size={18}
                      still
                    />
                    <span className="min-w-0 flex-1 truncate">{agent.name}</span>
                    {isAwake ? (
                      <span className="font-mono text-micro text-success-ink">Live</span>
                    ) : null}
                    <Check
                      className={cn("size-3.5 shrink-0", agent.id === selectedAgent.id ? "opacity-100" : "opacity-0")}
                      aria-hidden="true"
                    />
                  </DropdownMenuItem>
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        {selectedAgent ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void openDesktop(selectedAgent, "terminal")}
              className="h-8 gap-1.5 rounded-full px-2.5 text-caption text-muted-foreground hover:text-foreground"
            >
              <Terminal className="size-3.5" aria-hidden="true" />
              <span className="hidden @[36rem]/orbit:inline">Terminal</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void openDesktop(selectedAgent, "files")}
              className="h-8 gap-1.5 rounded-full px-2.5 text-caption text-muted-foreground hover:text-foreground"
            >
              <Folder className="size-3.5" aria-hidden="true" />
              <span className="hidden @[36rem]/orbit:inline">Files</span>
            </Button>
          </>
        ) : null}

        {canHire && selectedAgent ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            loading={creatingNew}
            disabled={busy}
            onClick={() => void createNewDesktop("desktop")}
            className="h-8 gap-1 rounded-full px-2.5 text-caption text-muted-foreground hover:text-foreground"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            <span>New sandbox</span>
          </Button>
        ) : null}

        <Button
          type="button"
          size="sm"
          variant="outline"
          loading={launching || (!selectedAgent && creatingNew)}
          disabled={busy}
          data-icon-host=""
          onClick={() => void openDesktop(selectedAgent, "desktop")}
          className="h-8 gap-1.5 rounded-full border-hairline bg-background px-3.5 text-caption font-medium text-foreground hover:bg-accent"
        >
          <Monitor className="size-3.5" aria-hidden="true" />
          <span>{selectedAgent ? "Open desktop" : "Launch my sandbox desktop"}</span>
        </Button>
      </div>
    </section>
  );
}

/**
 * Mounts the full-screen interactive `AgentComputerOverlay` for whichever
 * sandbox desktop the launcher opened. Keeps the last opened agent mounted
 * through close so Radix's exit fade plays cleanly.
 */
export function OrbitLiveDesktopOverlayHost({
  launcher,
}: {
  launcher: LiveDesktopLauncherHandle;
}) {
  if (!launcher.overlayAgent) return null;
  return (
    <AgentComputerOverlay
      agent={launcher.overlayAgent}
      open={launcher.overlayOpen}
      initialMode="control"
      initialSurface={launcher.overlaySurface}
      autoStart
      onClose={launcher.closeOverlay}
    />
  );
}
