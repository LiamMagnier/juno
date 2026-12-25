"use client";

/**
 * Every request the web makes about agents, in one file.
 *
 * The same outcome shape everywhere — a value, or the server's own sentence —
 * because every screen that talks to an agent has to put one of the two in
 * front of a person, and a caller that has to know which of three error
 * shapes a route used is a caller that eventually shows `[object Object]`.
 *
 * `confirm` is its own outcome rather than an error: the cost preflight said a
 * person should say yes first, and that is a question for the page to ask, not
 * a failure for it to report.
 */

import type { AgentAvatar } from "@/lib/agents/avatar";
import type {
  AgentGoalCadence,
  AgentGoalSettableStatus,
  AgentNotifyLevel,
  AgentRoutineCadence,
  AgentStatus,
  AgentStyle,
} from "@/lib/agents/domain";
import type {
  ClientAgent,
  ClientAgentActivity,
  ClientAgentComputer,
  ClientAgentDetail,
  ClientAgentGoal,
  ClientAgentIdea,
  ClientAgentNote,
  ClientAgentRoutine,
} from "@/lib/agents/types";
import type { WorkPermissionPolicy } from "@/lib/work/domain";
import type { ClientAgentCredential } from "@/lib/computer/vault-policy";
import { PRODUCT_NAME } from "@/lib/brand/names";
import type { AgentMemoryAccess } from "@/lib/memory-scope";

export type AgentOutcome<T> =
  | { kind: "ok"; value: T }
  | { kind: "confirm"; estimatedCostMicroUsd: number; message: string }
  | { kind: "failed"; status: number; error: string; message: string };

/** Fired after anything that changes an agent, so the sidebar and every open page refresh together. */
export const AGENTS_CHANGED_EVENT = "juno:agents-changed";

export function announceAgentsChanged(): void {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(AGENTS_CHANGED_EVENT));
    window.dispatchEvent(new CustomEvent("juno:agent-updated"));
  }
}

async function json(res: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await res.json();
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function call<T>(
  url: string,
  init: { method?: "GET" | "POST" | "PATCH" | "DELETE"; body?: unknown },
  pick: (data: Record<string, unknown>) => T
): Promise<AgentOutcome<T>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: init.method ?? "GET",
      ...(init.body === undefined
        ? {}
        : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(init.body) }),
    });
  } catch {
    return { kind: "failed", status: 0, error: "offline", message: `${PRODUCT_NAME} could not be reached. Check your connection and try again.` };
  }
  const data = await json(res);
  if (res.ok) return { kind: "ok", value: pick(data) };
  const error = typeof data.error === "string" ? data.error : "failed";
  const message =
    typeof data.message === "string" && data.message.trim()
      ? data.message
      : res.status === 401
        ? "You have been signed out. Sign in again to continue."
        : res.status === 404
          ? "That no longer exists."
          : `Something went wrong on ${PRODUCT_NAME}'s side. Try again in a moment.`;
  if (res.status === 409 && error === "confirm_expensive") {
    const estimate = typeof data.estimatedCostMicroUsd === "number" ? data.estimatedCostMicroUsd : 0;
    return { kind: "confirm", estimatedCostMicroUsd: estimate, message };
  }
  return { kind: "failed", status: res.status, error, message };
}

const base = (id: string) => `/api/agents/${encodeURIComponent(id)}`;

/**
 * The roster read. A body without an `agents` array is a failure, not an empty
 * roster: coercing it to `[]` is how a broken response paints "Hire your first
 * agent" over a person who already has Nova.
 */
export function fetchAgents(): Promise<AgentOutcome<ClientAgent[]>> {
  return call("/api/agents", {}, (d) => d).then((outcome) => {
    if (outcome.kind !== "ok") return outcome;
    const agents = (outcome.value as Record<string, unknown>).agents;
    if (!Array.isArray(agents)) {
      return {
        kind: "failed",
        status: 0,
        error: "malformed",
        message: `${PRODUCT_NAME} could not read your agents. Try again in a moment.`,
      } as const;
    }
    return { kind: "ok", value: agents as ClientAgent[] } as const;
  });
}

export function fetchAgentDetail(id: string): Promise<AgentOutcome<ClientAgentDetail>> {
  return call(base(id), {}, (d) => d as unknown as ClientAgentDetail);
}

export interface HireAgentInput {
  creationKey?: string;
  starterMessage?: string;
  name?: string;
  role?: string;
  avatar?: AgentAvatar;
  style?: AgentStyle;
  instructions?: string;
  approvalMode?: WorkPermissionPolicy;
  notify?: AgentNotifyLevel;
  connectorIds?: string[];
  template?: string | null;
  firstGoal?: string;
}

export function hireAgent(input: HireAgentInput): Promise<AgentOutcome<ClientAgent>> {
  return call("/api/agents", { method: "POST", body: input }, (d) => d.agent).then(outcome => {
    if (outcome.kind !== "ok") return outcome;
    const agent = outcome.value;
    if (!agent || typeof agent !== "object" || !("id" in agent) || typeof agent.id !== "string") {
      return { kind: "failed", status: 0, error: "malformed", message: "Couldn’t read the new agent. Try again to reopen the same request." } as const;
    }
    return { kind: "ok", value: agent as ClientAgent } as const;
  });
}

export interface AgentPatch {
  name?: string;
  role?: string;
  avatar?: AgentAvatar;
  style?: AgentStyle;
  instructions?: string;
  approvalMode?: WorkPermissionPolicy;
  notify?: AgentNotifyLevel;
  pinned?: boolean;
  connectorIds?: string[];
  status?: AgentStatus;
  proactive?: boolean;
  model?: string | null;
  reasoningEffort?: string | null;
  /** Its own weekly cap in micro-USD, or null for none (src/lib/agents/budget.ts). */
  budgetMicroUsd?: number | null;
  /** Where its work runs (src/lib/agents/domain.ts `AGENT_EXECUTION_TARGETS`). */
  executionTarget?: "cloud" | "mac";
  /** Its preferred Mac (WorkHost id), or null for any switched-on Mac. */
  preferredHostId?: string | null;
}

export function updateAgent(id: string, patch: AgentPatch): Promise<AgentOutcome<ClientAgent>> {
  return call(base(id), { method: "PATCH", body: patch }, (d) => d.agent as ClientAgent);
}

/** What the agent may read of the person's memory. Person-only: the agent's own tools cannot reach this route. */
export function setAgentMemoryAccess(id: string, access: AgentMemoryAccess): Promise<AgentOutcome<AgentMemoryAccess>> {
  return call(`${base(id)}/memory-access`, { method: "PATCH", body: { access } }, (d) => d.memoryAccess as AgentMemoryAccess);
}

export function duplicateAgent(id: string): Promise<AgentOutcome<ClientAgent>> {
  return call(`${base(id)}/duplicate`, { method: "POST", body: {} }, (d) => d.agent as ClientAgent);
}

export function undoAgentEvent(id: string, eventId?: string): Promise<AgentOutcome<{ undone: boolean; summary?: string }>> {
  return call(`${base(id)}/undo`, { method: "POST", body: eventId ? { eventId } : {} }, (d) => ({
    undone: Boolean(d.undone ?? d.ok),
    summary: typeof d.summary === "string" ? d.summary : undefined,
  }));
}

export function computerAction(
  id: string,
  action: "enable" | "disable" | "wake" | "sleep" | "reset" | "pause" | "resume" | "destroy"
): Promise<AgentOutcome<ClientAgentComputer | null>> {
  return call(`${base(id)}/computer`, { method: "POST", body: { action } }, (d) => (d.computer ?? null) as ClientAgentComputer | null);
}

export function triggerKillSwitch(
  id: string,
  opts?: { reason?: string; destroyEphemeral?: boolean }
): Promise<AgentOutcome<{ computer: ClientAgentComputer | null; killedAt: string | null }>> {
  return call(
    `${base(id)}/computer`,
    { method: "POST", body: { action: "kill_switch", ...opts } },
    (d) => ({
      computer: (d.computer ?? null) as ClientAgentComputer | null,
      killedAt:
        d.killSwitch && typeof d.killSwitch === "object" && typeof (d.killSwitch as { killedAt?: unknown }).killedAt === "string"
          ? ((d.killSwitch as { killedAt: string }).killedAt)
          : null,
    }),
  );
}

export function updateSandboxEgressPolicy(
  id: string,
  policy: Partial<import("@/lib/sandbox/runtime/types").SandboxEgressPolicy>
): Promise<AgentOutcome<import("@/lib/sandbox/runtime/types").SandboxEgressPolicy>> {
  return call(
    `${base(id)}/computer`,
    { method: "POST", body: { action: "egress_policy", ...policy } },
    (d) => d.egressPolicy as import("@/lib/sandbox/runtime/types").SandboxEgressPolicy,
  );
}

export interface ClientSandboxTelemetryPayload {
  telemetry: import("@/lib/sandbox/runtime/types").SandboxTelemetry;
  egressPolicy: import("@/lib/sandbox/runtime/types").SandboxEgressPolicy;
  quotas: import("@/lib/sandbox/runtime/types").SandboxQuotas;
}

export function fetchSandboxTelemetry(id: string): Promise<AgentOutcome<ClientSandboxTelemetryPayload>> {
  return call(`${base(id)}/computer/telemetry`, {}, (d) => d as unknown as ClientSandboxTelemetryPayload);
}

export interface ClientSandboxStreamPage {
  runId: string | null;
  runStatus: string | null;
  nextSeq: number;
  events: import("@/lib/sandbox/runtime/stream-types").SandboxPaneStreamEvent[];
  modifiedFiles: import("@/lib/sandbox/runtime/types").SandboxFileDelta[];
}

export function fetchSandboxStream(
  id: string,
  opts?: { runId?: string | null; afterSeq?: number }
): Promise<AgentOutcome<ClientSandboxStreamPage>> {
  const qs = new URLSearchParams();
  if (opts?.runId) qs.set("runId", opts.runId);
  if (opts?.afterSeq) qs.set("afterSeq", String(Math.max(0, Math.floor(opts.afterSeq))));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return call(`${base(id)}/computer/stream${suffix}`, {}, (d) => ({
    runId: typeof d.runId === "string" ? d.runId : null,
    runStatus: typeof d.runStatus === "string" ? d.runStatus : null,
    nextSeq: typeof d.nextSeq === "number" ? d.nextSeq : 0,
    events: Array.isArray(d.events) ? (d.events as ClientSandboxStreamPage["events"]) : [],
    modifiedFiles: Array.isArray(d.modifiedFiles) ? (d.modifiedFiles as ClientSandboxStreamPage["modifiedFiles"]) : [],
  }));
}

export function fetchSandboxSnapshots(
  id: string
): Promise<AgentOutcome<import("@/lib/sandbox/runtime/types").SandboxSnapshotRecord[]>> {
  return call(`${base(id)}/computer/snapshots`, {}, (d) =>
    Array.isArray(d.snapshots) ? (d.snapshots as import("@/lib/sandbox/runtime/types").SandboxSnapshotRecord[]) : [],
  );
}

export function createSandboxSnapshot(
  id: string,
  label?: string
): Promise<AgentOutcome<import("@/lib/sandbox/runtime/types").SandboxSnapshotRecord>> {
  return call(
    `${base(id)}/computer/snapshots`,
    { method: "POST", body: label ? { label } : {} },
    (d) => d.snapshot as import("@/lib/sandbox/runtime/types").SandboxSnapshotRecord,
  );
}

export function restoreSandboxSnapshot(id: string, snapshotId: string): Promise<AgentOutcome<{ restored: boolean }>> {
  return call(`${base(id)}/computer/snapshots/${encodeURIComponent(snapshotId)}`, { method: "POST", body: {} }, () => ({
    restored: true,
  }));
}

export function deleteSandboxSnapshot(id: string, snapshotId: string): Promise<AgentOutcome<{ deleted: boolean }>> {
  return call(`${base(id)}/computer/snapshots/${encodeURIComponent(snapshotId)}`, { method: "DELETE" }, () => ({
    deleted: true,
  }));
}

export interface ClientPromoteFileResult {
  promoted: boolean;
  artifactId: string | null;
  identifier: string;
  title: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  dlpRedactions: number;
  downloadUrl: string;
}

export function promoteComputerFile(
  id: string,
  filePath: string,
  title?: string
): Promise<AgentOutcome<ClientPromoteFileResult>> {
  return call(
    `${base(id)}/computer/files/promote`,
    { method: "POST", body: { path: filePath, ...(title ? { title } : {}) } },
    (d) => d as unknown as ClientPromoteFileResult,
  );
}

export interface ClientSandboxAuditPayload {
  agentId: string;
  chainVerification: import("@/lib/sandbox/runtime/audit-chain").AuditChainVerification;
  count: number;
  entries: import("@/lib/sandbox/runtime/audit-chain").ChainedAuditEntry[];
}

export function fetchSandboxAudit(
  id: string,
  opts?: { kind?: string; limit?: number }
): Promise<AgentOutcome<ClientSandboxAuditPayload>> {
  const qs = new URLSearchParams();
  if (opts?.kind) qs.set("kind", opts.kind);
  if (opts?.limit) qs.set("limit", String(opts.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  return call(`${base(id)}/computer/audit${suffix}`, {}, (d) => d as unknown as ClientSandboxAuditPayload);
}

export function sandboxAuditExportUrl(id: string, format: "json" | "csv"): string {
  return `${base(id)}/computer/audit?format=${format}&download=1`;
}

export interface ClientComputerStatus {
  computer: ClientAgentComputerLive | null;
  access: import("@/lib/computer/access").PublicComputerAccess | null;
}

/** A lightweight status read, without fetching goals, notes, routines, or task history. */
export function fetchComputerStatus(id: string): Promise<AgentOutcome<ClientComputerStatus>> {
  return call(`${base(id)}/computer`, {}, (data) => ({
    computer: (data.computer ?? null) as ClientAgentComputerLive | null,
    access: (data.access ?? null) as ClientComputerStatus["access"],
  }));
}

/** Whether an agent's tasks may use its computer: off, ask first, or on its own. The person's setting only. */
export type ComputerPolicySetting = "off" | "ask" | "allowed";

export function setComputerPolicy(
  id: string,
  policy: ComputerPolicySetting
): Promise<AgentOutcome<ComputerPolicySetting>> {
  return call(`${base(id)}/computer`, { method: "POST", body: { action: "policy", policy } }, (d) =>
    d.policy === "off" || d.policy === "ask" || d.policy === "allowed" ? d.policy : policy
  );
}

/** Who holds an agent's computer right now (`takeover` on the computer payload). */
export interface ClientComputerTakeover {
  active: boolean;
  holderKind: "web" | "app" | null;
  until: string | null;
}

/** The computer payload with the parts the takeover screens read. */
export type ClientAgentComputerLive = ClientAgentComputer & {
  takeover?: ClientComputerTakeover | null;
  /** Idle minutes before it rests, as the server is configured. */
  restMinutes?: number;
};

/** The takeover on a payload, or null when it is missing or malformed (an older server). */
export function readComputerTakeover(computer: unknown): ClientComputerTakeover | null {
  if (!computer || typeof computer !== "object") return null;
  const raw = (computer as Record<string, unknown>).takeover;
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  return {
    active: t.active === true,
    holderKind: t.holderKind === "app" ? "app" : t.holderKind === "web" ? "web" : null,
    until: typeof t.until === "string" ? t.until : null,
  };
}

/** One entry in a folder on the agent's computer, as `GET /computer/files` lists it. */
export interface ClientAgentComputerFile {
  name: string;
  /** The absolute path on the computer; what a download or a drill-in sends back. */
  path: string;
  type: "file" | "directory";
  sizeBytes: number;
  modifiedAt: string;
}

export interface ClientAgentComputerFolder {
  path: string;
  entries: ClientAgentComputerFile[];
}

/** The work folder, which the files route lists when no path is given. */
export const COMPUTER_WORK_FOLDER = "/home/agent/work";

/**
 * A folder on the agent's computer. The route answers `{ path, entries }`; a
 * 409 (asleep) or a 400 (a refused path) is the route's own sentence, never an
 * empty folder.
 */
export function fetchComputerFiles(id: string, path?: string): Promise<AgentOutcome<ClientAgentComputerFolder>> {
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  return call(`${base(id)}/computer/files${query}`, {}, (d) => ({
    path: typeof d.path === "string" && d.path ? d.path : path ?? COMPUTER_WORK_FOLDER,
    entries: Array.isArray(d.entries) ? d.entries.flatMap(readComputerFile) : [],
  }));
}

function readComputerFile(raw: unknown): ClientAgentComputerFile[] {
  if (!raw || typeof raw !== "object") return [];
  const e = raw as Record<string, unknown>;
  if (typeof e.name !== "string" || typeof e.path !== "string") return [];
  return [
    {
      name: e.name,
      path: e.path,
      type: e.type === "directory" ? "directory" : "file",
      sizeBytes: typeof e.sizeBytes === "number" && Number.isFinite(e.sizeBytes) ? e.sizeBytes : 0,
      modifiedAt: typeof e.modifiedAt === "string" ? e.modifiedAt : "",
    },
  ];
}

/** Where a file on the agent's computer downloads from: the files route itself, in download mode. */
export function computerFileDownloadUrl(id: string, path: string): string {
  return `${base(id)}/computer/files?path=${encodeURIComponent(path)}&download=1`;
}

/** Where the person's uploads land on the computer. */
export const COMPUTER_INBOX_FOLDER = "/home/agent/work/inbox";

/** The most the page sends at all; the server's own cap (AGENT_COMPUTER_UPLOAD_MAX_MB) may be lower. */
export const COMPUTER_UPLOAD_CEILING_BYTES = 25 * 1024 * 1024;

/**
 * Puts one file into the computer's ~/work/inbox (`POST /computer/files`,
 * the raw bytes, the name percent-encoded in `X-File-Name`). The route's
 * sentence on any refusal: too large, a name it can't use, asleep, the
 * storage full, or the plan.
 */
export async function uploadComputerFile(
  id: string,
  file: Blob & { name: string }
): Promise<AgentOutcome<{ name: string; path: string; sizeBytes: number }>> {
  if (file.size > COMPUTER_UPLOAD_CEILING_BYTES) {
    return {
      kind: "failed",
      status: 413,
      error: "too_large",
      message: "That file is larger than the 25 MB limit for adding files to the computer.",
    };
  }
  let res: Response;
  try {
    res = await fetch(`${base(id)}/computer/files`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(file.name) },
      body: file,
    });
  } catch {
    return { kind: "failed", status: 0, error: "offline", message: `${PRODUCT_NAME} could not be reached. Check your connection and try again.` };
  }
  const data = await json(res);
  if (res.ok && typeof data.name === "string" && typeof data.path === "string") {
    return {
      kind: "ok",
      value: { name: data.name, path: data.path, sizeBytes: typeof data.sizeBytes === "number" ? data.sizeBytes : file.size },
    };
  }
  return {
    kind: "failed",
    status: res.status,
    error: typeof data.error === "string" ? data.error : "failed",
    message:
      typeof data.message === "string" && data.message.trim()
        ? data.message
        : `Something went wrong on ${PRODUCT_NAME}'s side. Try again in a moment.`,
  };
}

/** One row of the agent's streamed shell output (`GET /computer/shell`). */
export interface ClientShellOutputRow {
  seq: number;
  callId: string;
  stream: "command" | "stdout" | "stderr" | "exit";
  text: string;
  createdAt: string;
}

export interface ClientShellOutputPage {
  rows: ClientShellOutputRow[];
  /** The cursor to ask from next. */
  next: number;
  /** More rows were waiting than one page holds. */
  more: boolean;
  /** Whether the run is still going (the pane stops polling once it is not). */
  runLive: boolean;
}

function readShellRow(raw: unknown): ClientShellOutputRow[] {
  if (!raw || typeof raw !== "object") return [];
  const r = raw as Record<string, unknown>;
  const stream = r.stream;
  if (
    typeof r.seq !== "number" ||
    typeof r.callId !== "string" ||
    typeof r.text !== "string" ||
    (stream !== "command" && stream !== "stdout" && stream !== "stderr" && stream !== "exit")
  ) {
    return [];
  }
  return [{ seq: r.seq, callId: r.callId, stream, text: r.text, createdAt: typeof r.createdAt === "string" ? r.createdAt : "" }];
}

/** The agent's shell output in one run after `after` (read-only; nothing here reaches the computer). */
export function fetchShellOutput(id: string, runId: string, after: number): Promise<AgentOutcome<ClientShellOutputPage>> {
  return call(
    `${base(id)}/computer/shell?runId=${encodeURIComponent(runId)}&after=${Math.max(0, Math.floor(after))}`,
    {},
    (d) => ({
      rows: Array.isArray(d.rows) ? d.rows.flatMap(readShellRow) : [],
      next: typeof d.next === "number" ? d.next : after,
      more: d.more === true,
      runLive: d.runLive !== false,
    })
  );
}

/**
 * One viewer heartbeat. A control beat holds the takeover; `ended` is Hand
 * back. The outcome carries the computer payload, so a viewer can tell when
 * control was taken back elsewhere, and a 409 is the server saying another
 * client holds control.
 */
export function computerHeartbeat(
  id: string,
  mode: "watch" | "control",
  ended = false
): Promise<AgentOutcome<ClientAgentComputerLive | null>> {
  return call(
    `${base(id)}/computer/heartbeat`,
    { method: "POST", body: ended ? { mode, ended: true } : { mode } },
    (d) => (d.computer ?? null) as ClientAgentComputerLive | null
  );
}

/**
 * Hand back as the page goes away (a closed tab, a navigation): a beacon
 * outlives the page where a fetch may not. Returns whether it was queued.
 */
export function sendHandBackBeacon(id: string): boolean {
  if (typeof navigator === "undefined" || typeof navigator.sendBeacon !== "function") return false;
  // text/plain, not application/json: Chrome refuses a beacon whose Blob type
  // is not CORS-safelisted (it throws, and nothing is sent). The route reads
  // the body as JSON whatever its type.
  const body = new Blob([JSON.stringify({ mode: "control", ended: true })], { type: "text/plain;charset=UTF-8" });
  try {
    return navigator.sendBeacon(`${base(id)}/computer/heartbeat`, body);
  } catch {
    return false;
  }
}

export function updateRoutine(scheduleId: string, enabled: boolean): Promise<AgentOutcome<true>> {
  return call(`/api/work/schedules/${encodeURIComponent(scheduleId)}`, { method: "PATCH", body: { enabled } }, () => true as const);
}

export function deleteRoutine(scheduleId: string): Promise<AgentOutcome<true>> {
  return call(`/api/work/schedules/${encodeURIComponent(scheduleId)}`, { method: "DELETE" }, () => true as const);
}

export function retireAgent(id: string): Promise<AgentOutcome<true>> {
  return call(base(id), { method: "DELETE" }, () => true as const);
}

export function openAgentThread(id: string): Promise<AgentOutcome<string>> {
  return call(`${base(id)}/thread`, { method: "POST", body: {} }, (d) => String(d.conversationId ?? ""));
}

export function createGoal(
  id: string,
  input: { title: string; detail?: string; cadence?: AgentGoalCadence }
): Promise<AgentOutcome<ClientAgentGoal>> {
  return call(`${base(id)}/goals`, { method: "POST", body: input }, (d) => d.goal as ClientAgentGoal);
}

export function updateGoal(
  id: string,
  goalId: string,
  patch: { title?: string; detail?: string; cadence?: AgentGoalCadence; status?: AgentGoalSettableStatus }
): Promise<AgentOutcome<ClientAgentGoal>> {
  return call(`${base(id)}/goals/${encodeURIComponent(goalId)}`, { method: "PATCH", body: patch }, (d) => d.goal as ClientAgentGoal);
}

/** "Keep working on it" / "Continue": the agent drives this goal one bounded step now. */
export function advanceGoal(id: string, goalId: string): Promise<AgentOutcome<{ goal: ClientAgentGoal | null; busy: boolean }>> {
  return call(
    `${base(id)}/goals/${encodeURIComponent(goalId)}/advance`,
    { method: "POST" },
    (d) => ({ goal: (d.goal as ClientAgentGoal | null) ?? null, busy: d.busy === true })
  );
}

export function deleteGoal(id: string, goalId: string): Promise<AgentOutcome<true>> {
  return call(`${base(id)}/goals/${encodeURIComponent(goalId)}`, { method: "DELETE" }, () => true as const);
}

export function createNote(id: string, content: string): Promise<AgentOutcome<ClientAgentNote>> {
  return call(`${base(id)}/notes`, { method: "POST", body: { content } }, (d) => d.note as ClientAgentNote);
}

export function updateNote(id: string, noteId: string, content: string): Promise<AgentOutcome<ClientAgentNote>> {
  return call(`${base(id)}/notes/${encodeURIComponent(noteId)}`, { method: "PATCH", body: { content } }, (d) => d.note as ClientAgentNote);
}

export function deleteNote(id: string, noteId: string): Promise<AgentOutcome<true>> {
  return call(`${base(id)}/notes/${encodeURIComponent(noteId)}`, { method: "DELETE" }, () => true as const);
}

/**
 * Its saved logins (docs/design/agents-v2/VAULT.md), by label and site; null
 * when saved logins are off on this server. Never a value, in either direction
 * after saving.
 */
export function fetchAgentCredentials(id: string): Promise<AgentOutcome<ClientAgentCredential[] | null>> {
  return call(`${base(id)}/credentials`, {}, (d) => (Array.isArray(d.credentials) ? (d.credentials as ClientAgentCredential[]) : null));
}

export interface SaveAgentCredentialInput {
  label: string;
  origin: string;
  username: string;
  password: string;
  totpSecret?: string;
}

export function saveAgentCredential(id: string, input: SaveAgentCredentialInput): Promise<AgentOutcome<ClientAgentCredential>> {
  return call(`${base(id)}/credentials`, { method: "POST", body: input }, (d) => d.credential as ClientAgentCredential);
}

export function deleteAgentCredential(id: string, credentialId: string): Promise<AgentOutcome<true>> {
  return call(`${base(id)}/credentials/${encodeURIComponent(credentialId)}`, { method: "DELETE" }, () => true as const);
}

/** Keeps a note the agent saved in a task and that waited for review. Forgetting it is `deleteNote`. */
export function keepNote(id: string, noteId: string): Promise<AgentOutcome<ClientAgentNote>> {
  return call(`${base(id)}/notes/${encodeURIComponent(noteId)}`, { method: "PATCH", body: { action: "keep" } }, (d) => d.note as ClientAgentNote);
}

export function decideIdea(
  id: string,
  ideaId: string,
  action: "start" | "dismiss",
  confirmExpensive = false
): Promise<AgentOutcome<{ idea: ClientAgentIdea; conversationId: string | null }>> {
  return call(
    `${base(id)}/ideas/${encodeURIComponent(ideaId)}`,
    { method: "PATCH", body: { action, ...(confirmExpensive ? { confirmExpensive: true } : {}) } },
    (d) => ({
      idea: d.idea as ClientAgentIdea,
      conversationId: typeof d.conversationId === "string" ? d.conversationId : null,
    })
  );
}

export interface RoutineInput {
  name: string;
  instructions: string;
  cadence: AgentRoutineCadence;
  hour: number;
  minute: number;
  weekday?: number;
  monthday?: number;
  timezone: string;
}

export function createRoutine(id: string, input: RoutineInput): Promise<AgentOutcome<ClientAgentRoutine>> {
  return call(`${base(id)}/routines`, { method: "POST", body: input }, (d) => d.routine as ClientAgentRoutine);
}

export function fetchActivity(id: string, limit = 80): Promise<AgentOutcome<ClientAgentActivity[]>> {
  return call(`${base(id)}/activity?limit=${limit}`, {}, (d) => (Array.isArray(d.activity) ? (d.activity as ClientAgentActivity[]) : []));
}

export function reflect(id: string, force = false): Promise<AgentOutcome<{ kind: string; reason?: string; ideas?: number }>> {
  return call(`${base(id)}/reflect`, { method: "POST", body: { force } }, (d) =>
    d.outcome && typeof d.outcome === "object" ? (d.outcome as { kind: string; reason?: string; ideas?: number }) : { kind: "skipped" }
  );
}

export function startAgentTask(
  id: string,
  input: { title: string; goal: string; idempotencyKey: string; confirmExpensive?: boolean }
): Promise<AgentOutcome<{ sessionId: string; conversationId: string }>> {
  return call(`${base(id)}/tasks`, { method: "POST", body: input }, (d) => ({
    sessionId: String(d.sessionId ?? ""),
    conversationId: String(d.conversationId ?? ""),
  }));
}

/** A key for one press, so a retried request lands on the task the first one made. */
export function pressKey(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** "$0.62", never "$0.6" — the way the task card already says it. */
export function formatEstimate(microUsd: number): string {
  return `$${(Math.max(0, microUsd) / 1_000_000).toFixed(2)}`;
}
