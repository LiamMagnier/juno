/**
 * Cross-phase stream & UI integration contracts for Orbit Sandbox:
 * - `SandboxPaneStreamEvent`, `OrbitPaneAdapter`, and `toWorkspaceOrbitPaneAdapter`:
 *   bridges Orbit's live terminal, file diffs, telemetry, and controls directly onto
 *   Phase 2 (`workspace-lead`)'s `OrbitPaneAdapter` in `@/lib/workspace/stream-events`.
 * - `toOrbitSandboxBadgeState`: maps live telemetry to Phase 1 (`design-lead`)
 *   `AgentStatusBadge` Orbit states.
 * - Focus/Canvas window event helpers (`juno:enter-focus`, `juno:exit-focus`, `juno:canvas-glow`).
 */

import type {
  OrbitFileChangeEvent as WorkspaceOrbitFileChangeEvent,
  OrbitLogChunk as WorkspaceOrbitLogChunk,
  OrbitPaneAdapter as WorkspaceOrbitPaneAdapter,
  OrbitSandboxStatus as WorkspaceOrbitSandboxStatus,
} from "@/lib/workspace/stream-events";
import type {
  OrbitSandboxBadgeState,
  SandboxFileDelta,
  SandboxStatus,
  SandboxTelemetry,
} from "./types";

export type { WorkspaceOrbitPaneAdapter, WorkspaceOrbitSandboxStatus };

export type SandboxPaneStreamEvent =
  | {
      type: "telemetry";
      seq: number;
      ts: string;
      telemetry: SandboxTelemetry;
    }
  | {
      type: "step";
      seq: number;
      ts: string;
      runId: string;
      stepId: string;
      kind: string;
      summary: string;
      status: "running" | "succeeded" | "failed" | "waiting_approval";
    }
  | {
      type: "shell_chunk";
      seq: number;
      ts: string;
      runId: string;
      callId: string;
      stream: "command" | "stdout" | "stderr" | "exit";
      text: string;
    }
  | {
      type: "file_delta";
      seq: number;
      ts: string;
      delta: SandboxFileDelta;
    }
  | {
      type: "artifact_ready";
      seq: number;
      ts: string;
      artifactId: string;
      title: string;
      path: string;
      mimeType: string;
      sizeBytes: number;
    }
  | {
      type: "egress_event";
      seq: number;
      ts: string;
      host: string;
      port: number;
      allowed: boolean;
      reason: string;
    }
  | {
      type: "kill_switch";
      seq: number;
      ts: string;
      reason: string;
      actor: string;
    }
  | {
      type: "state_change";
      seq: number;
      ts: string;
      status: SandboxStatus;
      badgeState: OrbitSandboxBadgeState;
    };

export interface OrbitPaneLogEntry {
  seq: number;
  ts: string;
  stream: "command" | "stdout" | "stderr" | "exit" | "system";
  text: string;
  callId?: string;
}

export interface OrbitPaneFileEvent {
  seq: number;
  ts: string;
  path: string;
  change: "created" | "modified" | "deleted";
  sizeBytes: number;
  patch?: string;
}

/**
 * Rich Orbit-native adapter shape; use `toWorkspaceOrbitPaneAdapter()` to project
 * directly into Phase 2's `OrbitPaneAdapter` (`@/lib/workspace/stream-events`).
 */
export interface OrbitPaneAdapter {
  sandboxId: string;
  agentId: string;
  label?: string;
  status: SandboxStatus;
  telemetry?: {
    cpuPct?: number;
    memoryMb?: number;
    memoryLimitMb?: number;
    pids?: number;
    pidsLimit?: number;
    diskMb?: number;
    diskQuotaMb?: number;
    ttlRemainingSec?: number | null;
    egressCutOff?: boolean;
  };
  subscribeLogs(cb: (entry: OrbitPaneLogEntry) => void): () => void;
  subscribeFileEvents(cb: (event: OrbitPaneFileEvent) => void): () => void;
  controls: {
    pause(): Promise<void>;
    resume(): Promise<void>;
    snapshot(label?: string): Promise<string | void>;
    destroy(): Promise<void>;
    killSwitch?(reason?: string): Promise<void>;
    sendTerminalInput?(input: string): Promise<void> | void;
    resizeTerminal?(cols: number, rows: number): Promise<void> | void;
  };
  previewUrl?: string | null;
}

export function mapSandboxStatusToWorkspace(status: SandboxStatus): WorkspaceOrbitSandboxStatus {
  switch (status) {
    case "starting":
      return "provisioning";
    case "awake":
      return "running";
    case "paused":
    case "resting":
      return "paused";
    case "killed":
    case "destroyed":
      return "killed";
    case "error":
      return "error";
    case "asleep":
    case "stopping":
    default:
      return "stopped";
  }
}

/**
 * Exact adapter projecting an Orbit sandbox handle into Phase 2 (`workspace-lead`)'s
 * `OrbitPaneAdapter` contract (`@/lib/workspace/stream-events`).
 */
export function toWorkspaceOrbitPaneAdapter(adapter: OrbitPaneAdapter): WorkspaceOrbitPaneAdapter {
  return {
    sandboxId: adapter.sandboxId,
    ...(adapter.label ? { label: adapter.label } : {}),
    status: mapSandboxStatusToWorkspace(adapter.status),
    ...(adapter.telemetry
      ? {
          telemetry: {
            ...(adapter.telemetry.cpuPct !== undefined ? { cpuPct: adapter.telemetry.cpuPct } : {}),
            ...(adapter.telemetry.memoryMb !== undefined ? { memoryMb: adapter.telemetry.memoryMb } : {}),
            ...(adapter.telemetry.memoryLimitMb !== undefined ? { memoryLimitMb: adapter.telemetry.memoryLimitMb } : {}),
            ...(adapter.telemetry.pids !== undefined ? { pids: adapter.telemetry.pids } : {}),
            ...(adapter.telemetry.diskMb !== undefined ? { diskMb: adapter.telemetry.diskMb } : {}),
            ...(adapter.telemetry.ttlRemainingSec !== null && adapter.telemetry.ttlRemainingSec !== undefined
              ? { ttlRemainingSec: adapter.telemetry.ttlRemainingSec }
              : {}),
            ...(adapter.telemetry.egressCutOff !== undefined ? { egressCutOff: adapter.telemetry.egressCutOff } : {}),
          },
        }
      : {}),
    subscribeLogs(cb: (chunk: WorkspaceOrbitLogChunk) => void): () => void {
      return adapter.subscribeLogs((entry) => {
        const stream: WorkspaceOrbitLogChunk["stream"] =
          entry.stream === "stdout" || entry.stream === "stderr" ? entry.stream : "system";
        const text =
          entry.stream === "command"
            ? `$ ${entry.text}`
            : entry.stream === "exit"
              ? `[exit] ${entry.text}`
              : entry.text;
        cb({
          id: entry.callId ? `${entry.callId}:${entry.seq}` : String(entry.seq),
          stream,
          text,
          ts: entry.ts,
        });
      });
    },
    subscribeFileEvents(cb: (evt: WorkspaceOrbitFileChangeEvent) => void): () => void {
      return adapter.subscribeFileEvents((event) => {
        const change: WorkspaceOrbitFileChangeEvent["change"] =
          event.change === "created" ? "add" : event.change === "deleted" ? "delete" : "modify";
        cb({
          path: event.path,
          change,
          ...(event.patch !== undefined ? { diff: event.patch } : {}),
          ts: event.ts,
        });
      });
    },
    controls: {
      pause: () => adapter.controls.pause(),
      resume: () => adapter.controls.resume(),
      snapshot: async () => {
        const res = await adapter.controls.snapshot();
        return typeof res === "string" ? res : "";
      },
      destroy: () => adapter.controls.destroy(),
      ...(adapter.controls.sendTerminalInput
        ? {
            sendTerminalInput: (data: string) => {
              void adapter.controls.sendTerminalInput?.(data);
            },
          }
        : {}),
      ...(adapter.controls.resizeTerminal
        ? {
            resizeTerminal: (cols: number, rows: number) => {
              void adapter.controls.resizeTerminal?.(cols, rows);
            },
          }
        : {}),
    },
    ...(adapter.previewUrl !== undefined ? { previewUrl: adapter.previewUrl } : {}),
  };
}

/**
 * Projects live sandbox telemetry into the 8 canonical Phase 1 `AgentStatusBadge` states.
 */
export function toOrbitSandboxBadgeState(input: {
  status: SandboxStatus;
  egressCutOff?: boolean;
  cpuPct?: number;
  memoryMb?: number;
  memoryLimitMb?: number;
  diskMb?: number;
  diskQuotaMb?: number;
  pids?: number;
  pidsLimit?: number;
}): OrbitSandboxBadgeState {
  if (input.status === "killed" || input.status === "destroyed") return "killed";
  if (input.status === "asleep" || input.status === "error") return "offline";
  if (input.status === "starting" || input.status === "stopping") return "starting";
  if (input.status === "paused") return "paused";
  if (input.status === "resting") return "resting";
  if (input.egressCutOff) return "egress_locked";

  const memRatio = input.memoryLimitMb && input.memoryLimitMb > 0 ? (input.memoryMb ?? 0) / input.memoryLimitMb : 0;
  const diskRatio = input.diskQuotaMb && input.diskQuotaMb > 0 ? (input.diskMb ?? 0) / input.diskQuotaMb : 0;
  const pidsRatio = input.pidsLimit && input.pidsLimit > 0 ? (input.pids ?? 0) / input.pidsLimit : 0;
  const cpuHigh = (input.cpuPct ?? 0) >= 85;

  if (memRatio >= 0.85 || diskRatio >= 0.85 || pidsRatio >= 0.85 || cpuHigh) {
    return "quota_warning";
  }

  return "isolated_awake";
}

/**
 * Safely triggers Phase 1 Focus/Canvas sidebar collapse and ambient glow via window CustomEvents.
 * Zero direct import coupling with `sidebar-mode-context.tsx`.
 */
export function dispatchOrbitFocusMode(active: boolean): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent(active ? "juno:enter-focus" : "juno:exit-focus", {
      detail: { reason: "agent" },
    }),
  );
  window.dispatchEvent(
    new CustomEvent("juno:canvas-glow", {
      detail: { state: active ? "agent" : "idle" },
    }),
  );
}
