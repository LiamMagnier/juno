import "server-only";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { fetchSafePublicUrl } from "@/lib/search/fetch-safe";
import {
  COMPUTER_NOT_RESPONDING,
  COMPUTER_PATH_REFUSED,
  ComputerError,
  isSafeAgentPath,
  scrubComputerText,
} from "./errors";
import type {
  ComputerFileEntry,
  ComputerHandle,
  ComputerProvider,
  EndpointPurpose,
  Endpoints,
  ExecOptions,
  ExecResult,
  Shot,
} from "./types";

/** Exit code matching Docker's `agent-exec run` when the agent is frozen during a take over. */
export const AGENT_FROZEN_EXIT = 75;

const DESKTOP_WIDTH = 1280;
const DESKTOP_HEIGHT = 800;
const DEFAULT_MAX_READ_BYTES = 5 * 1024 * 1024;
const MAX_EXEC_OUTPUT_BYTES = 256 * 1024;
const MAX_EXEC_TIMEOUT_SECONDS = 120;
const DEFAULT_EXEC_TIMEOUT_SECONDS = 30;
const MAX_TERMINAL_LINES = 26;
const MAX_URL_BODY_BYTES = 128 * 1024;
const BUILTIN_IMAGE_ID = "builtin:v1";
const BUILTIN_IMAGE_LABEL = "builtin-sandbox-v1";
const BUILTIN_IMAGE_CREATED_AT = new Date().toISOString();

interface TerminalEntry {
  kind: "cmd" | "out" | "err" | "sys";
  text: string;
}

interface PagePreview {
  url: string;
  title: string;
  excerpt: string;
  fetchedAt: string;
}

interface BuiltinSessionState {
  handle: ComputerHandle;
  agentId: string;
  userId: string;
  cdpToken: string;
  state: "running" | "paused" | "exited";
  frozen: boolean;
  cursor: { x: number; y: number };
  lastAction: string;
  typedBuffer: string;
  terminalLines: TerminalEntry[];
  page: PagePreview | null;
  updatedAt: string;
}

export interface BuiltinComputerProviderOptions {
  rootDir?: string;
}

export function safeWorkspaceKey(raw: string): string {
  const cleaned = String(raw ?? "")
    .trim()
    .replace(/[^A-Za-z0-9_-]/g, "_")
    .replace(/^_+/, "")
    .slice(0, 80);
  if (!cleaned) {
    throw new ComputerError(COMPUTER_PATH_REFUSED, "Invalid workspace identifier");
  }
  return cleaned;
}

/** Escapes all XML special characters and strips invalid XML 1.0 control bytes. */
export function escapeXml(raw: string): string {
  return String(raw ?? "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** Scrubs secrets/host artifacts from multi-line output without dropping lines past 500 chars. */
function scrubMultiline(text: string): string {
  if (!text) return "";
  return text
    .split("\n")
    .map((line) => (line.length <= 500 ? scrubComputerText(line) : scrubComputerText(line.slice(0, 500))))
    .join("\n");
}

function clampCoord(n: number, max: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(max, Math.round(n)));
}

function truncateLine(text: string, maxChars: number): string {
  const clean = text.replace(/[\r\n\t]+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(0, maxChars - 1))}…`;
}

function wrapTextLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (candidate.length <= maxChars) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = word.length > maxChars ? `${word.slice(0, maxChars - 1)}…` : word;
      if (lines.length >= maxLines) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines.slice(0, maxLines);
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function extractPageSummary(body: string, contentType: string): { title: string; excerpt: string } {
  if (!/html/i.test(contentType)) {
    return {
      title: "Text response",
      excerpt: truncateLine(body, 420),
    };
  }
  const titleMatch = body.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? truncateLine(decodeHtmlEntities(titleMatch[1].replace(/<[^>]+>/g, " ")), 88) : "Untitled page";
  const stripped = body
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ");
  const excerpt = truncateLine(decodeHtmlEntities(stripped), 420);
  return { title: title || "Untitled page", excerpt };
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes >= 10 * 1024 ? 0 : 1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function normalizeVirtualPath(rawPath: string): string {
  const input = String(rawPath ?? "");
  if (!input || /[\0\r\n]/.test(input) || input.includes("//")) {
    throw new ComputerError(COMPUTER_PATH_REFUSED);
  }
  // Reject explicit traversal segments before posix.normalize collapses them away
  if (input.split(/[\\/]+/).some((segment) => segment === "..")) {
    throw new ComputerError(COMPUTER_PATH_REFUSED);
  }
  const base = input.startsWith("/") ? input : path.posix.join("/home/agent/work", input);
  const normalized = path.posix.normalize(base);
  if (!isSafeAgentPath(normalized)) {
    throw new ComputerError(COMPUTER_PATH_REFUSED);
  }
  return normalized;
}

function isInsideDir(candidate: string, root: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  if (resolvedCandidate === resolvedRoot) return true;
  const prefix = resolvedRoot.endsWith(path.sep) ? resolvedRoot : `${resolvedRoot}${path.sep}`;
  return resolvedCandidate.startsWith(prefix);
}

const VIRTUAL_SHELL_ENV: Record<string, string> = {
  PATH: "/usr/local/bin:/usr/bin:/bin",
  HOME: "/home/agent",
  USER: "agent",
  LOGNAME: "agent",
  SHELL: "/bin/sh",
  LANG: "C.UTF-8",
  TERM: "xterm-256color",
  TMPDIR: "/tmp",
};

const SUPPORTED_SHELL_COMMANDS = [
  "cat",
  "cd",
  "clear",
  "cp",
  "date",
  "echo",
  "env",
  "false",
  "find",
  "grep",
  "head",
  "help",
  "hostname",
  "id",
  "ls",
  "mkdir",
  "mv",
  "printf",
  "pwd",
  "rm",
  "stat",
  "tail",
  "touch",
  "true",
  "uname",
  "wc",
  "which",
  "whoami",
] as const;

type ShellConnector = "seq" | "and" | "or";

interface ShellStatement {
  connector: ShellConnector;
  raw: string;
}

interface ParsedRedirect {
  mode: "write" | "append";
  target: string;
}

function splitShellStatements(command: string): ShellStatement[] {
  const statements: ShellStatement[] = [];
  let current = "";
  let connector: ShellConnector = "seq";
  let quote: "'" | '"' | null = null;
  let escaped = false;

  const flush = (nextConnector: ShellConnector) => {
    const trimmed = current.trim();
    if (trimmed) statements.push({ connector, raw: trimmed });
    current = "";
    connector = nextConnector;
  };

  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === ";" || ch === "\n") {
      flush("seq");
      continue;
    }
    if (ch === "&") {
      if (command[i + 1] === "&") {
        i++;
        flush("and");
      } else {
        flush("seq");
      }
      continue;
    }
    if (ch === "|" && command[i + 1] === "|") {
      i++;
      flush("or");
      continue;
    }
    current += ch;
  }
  flush("seq");
  return statements;
}

function splitPipeline(statement: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaped = false;

  for (let i = 0; i < statement.length; i++) {
    const ch = statement[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      current += ch;
      escaped = true;
      continue;
    }
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "|") {
      parts.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

function expandVirtualVars(input: string, envMap: Record<string, string>): string {
  return input.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_m, braced, plain) => {
    const key = braced || plain;
    return Object.prototype.hasOwnProperty.call(envMap, key) ? envMap[key] : "";
  });
}

function tokenizeShell(segment: string, envMap: Record<string, string>): { args: string[]; redirect: ParsedRedirect | null } {
  const rawTokens: Array<{ value: string; op?: boolean }> = [];
  let current = "";
  let hasToken = false;
  let quote: "'" | '"' | null = null;
  let escaped = false;

  const pushCurrent = () => {
    if (hasToken) rawTokens.push({ value: current });
    current = "";
    hasToken = false;
  };

  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (escaped) {
      current += ch;
      hasToken = true;
      escaped = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaped = true;
      hasToken = true;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") quote = null;
      else current += ch;
      hasToken = true;
      continue;
    }
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "$") {
        const rest = segment.slice(i);
        const match = rest.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}|^\$([A-Za-z_][A-Za-z0-9_]*)/);
        if (match) {
          current += expandVirtualVars(match[0], envMap);
          i += match[0].length - 1;
        } else {
          current += ch;
        }
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === ">") {
      pushCurrent();
      if (segment[i + 1] === ">") {
        i++;
        rawTokens.push({ value: ">>", op: true });
      } else {
        rawTokens.push({ value: ">", op: true });
      }
      continue;
    }
    if (/\s/.test(ch)) {
      pushCurrent();
      continue;
    }
    if (ch === "$") {
      const rest = segment.slice(i);
      const match = rest.match(/^\$\{([A-Za-z_][A-Za-z0-9_]*)\}|^\$([A-Za-z_][A-Za-z0-9_]*)/);
      if (match) {
        current += expandVirtualVars(match[0], envMap);
        i += match[0].length - 1;
        hasToken = true;
        continue;
      }
    }
    current += ch;
    hasToken = true;
  }
  pushCurrent();

  const args: string[] = [];
  let redirect: ParsedRedirect | null = null;
  for (let i = 0; i < rawTokens.length; i++) {
    const tok = rawTokens[i];
    if (tok.op && (tok.value === ">" || tok.value === ">>")) {
      const next = rawTokens[i + 1];
      if (!next || next.op) {
        throw new Error("syntax error: missing redirect target");
      }
      redirect = { mode: tok.value === ">>" ? "append" : "write", target: next.value };
      i++;
      continue;
    }
    args.push(tok.value);
  }
  return { args, redirect };
}

function resolveVirtualArg(cwd: string, raw: string): string {
  if (!raw || raw === ".") return cwd;
  if (raw === "~") return "/home/agent";
  if (raw.startsWith("~/")) return `/home/agent/${raw.slice(2)}`;
  if (raw.startsWith("/")) return raw;
  return cwd.endsWith("/") ? `${cwd}${raw}` : `${cwd}/${raw}`;
}

function formatPrintf(fmt: string, args: string[]): string {
  let argIdx = 0;
  return fmt
    .replace(/\\n/g, "\n")
    .replace(/\\t/g, "\t")
    .replace(/\\r/g, "\r")
    .replace(/%%/g, "\u0000PERCENT\u0000")
    .replace(/%([sd])/g, (_m, spec) => {
      const val = args[argIdx++] ?? "";
      return spec === "d" ? String(Number(val) || 0) : val;
    })
    .replace(/\u0000PERCENT\u0000/g, "%");
}

/**
 * Lightweight, isolated built-in `ComputerProvider` designed to run cleanly on
 * memory-constrained hosts (< 30 MB overhead, zero Chromium/Docker required).
 *
 * Each agent gets an isolated workspace directory, strict path-traversal and
 * symlink containment under `/home/agent`, secret-free subprocess execution,
 * SSRF-guarded URL previews, freeze/thaw takeover enforcement, and crisp
 * 1280x800 SVG->JPEG desktop renders via `sharp`.
 */
export class BuiltinComputerProvider implements ComputerProvider {
  readonly name = "builtin" as const;
  private readonly explicitRootDir?: string;
  private readonly sessions = new Map<string, BuiltinSessionState>();

  constructor(opts?: BuiltinComputerProviderOptions) {
    this.explicitRootDir = opts?.rootDir;
  }

  get rootDir(): string {
    return (
      this.explicitRootDir ||
      process.env.AGENT_COMPUTER_SANDBOX_DIR ||
      path.join(os.tmpdir(), "alevr-agent-computers")
    );
  }

  private workspaceRoot(handle: ComputerHandle): string {
    const key = safeWorkspaceKey(handle.volume || handle.name);
    const root = path.resolve(this.rootDir);
    const candidate = path.resolve(root, key);
    if (!isInsideDir(candidate, root) || candidate === root) {
      throw new ComputerError(COMPUTER_PATH_REFUSED);
    }
    return candidate;
  }

  private homeRoot(handle: ComputerHandle): string {
    return path.join(this.workspaceRoot(handle), "home", "agent");
  }

  private async ensureWorkspaceDirs(handle: ComputerHandle): Promise<string> {
    const wsRoot = this.workspaceRoot(handle);
    const home = path.join(wsRoot, "home", "agent");
    await fs.mkdir(path.join(home, "work", "inbox"), { recursive: true });
    await fs.mkdir(path.join(wsRoot, ".tmp"), { recursive: true });
    return wsRoot;
  }

  /**
   * Resolves a virtual `/home/agent/...` path to its real host path, rejecting
   * traversal, invalid control characters, and symlink escapes outside the
   * agent's own home root.
   */
  private async resolveContainedPath(
    handle: ComputerHandle,
    rawAgentPath: string,
    opts?: { mustExist?: boolean }
  ): Promise<{ virtualPath: string; hostPath: string }> {
    const virtualPath = normalizeVirtualPath(rawAgentPath);
    const home = this.homeRoot(handle);
    const rel = path.posix.relative("/home/agent", virtualPath);
    const relParts = rel ? rel.split("/").filter(Boolean) : [];
    const candidate = path.resolve(home, ...relParts);
    if (!isInsideDir(candidate, home)) {
      throw new ComputerError(COMPUTER_PATH_REFUSED);
    }

    // Ensure the workspace root exists before realpath checks.
    const realHome = await fs.realpath(home).catch(() => null);
    if (!realHome) {
      if (opts?.mustExist) {
        throw new ComputerError("That file does not exist.");
      }
      return { virtualPath, hostPath: candidate };
    }

    // Walk up until we find the nearest existing path to check symlink targets.
    let probe = candidate;
    while (!isInsideDir(probe, home)) {
      throw new ComputerError(COMPUTER_PATH_REFUSED);
    }
    while (true) {
      try {
        const realProbe = await fs.realpath(probe);
        if (!isInsideDir(realProbe, realHome)) {
          throw new ComputerError(COMPUTER_PATH_REFUSED);
        }
        break;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          if (err instanceof ComputerError) throw err;
          throw new ComputerError(COMPUTER_PATH_REFUSED);
        }
        if (probe === path.resolve(home)) break;
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
    }

    return { virtualPath, hostPath: candidate };
  }

  private getOrCreateSession(handle: ComputerHandle): BuiltinSessionState {
    const key = safeWorkspaceKey(handle.name);
    let session = this.sessions.get(key);
    if (!session) {
      session = {
        handle: { name: key, volume: safeWorkspaceKey(handle.volume || key) },
        agentId: key.replace(/^juno-agent-/, ""),
        userId: "",
        cdpToken: "",
        state: "exited",
        frozen: false,
        cursor: { x: 640, y: 400 },
        lastAction: "Workspace ready",
        typedBuffer: "",
        terminalLines: [
          { kind: "sys", text: "Built-in sandbox ready — isolated workspace under /home/agent/work" },
        ],
        page: null,
        updatedAt: new Date().toISOString(),
      };
      this.sessions.set(key, session);
    }
    return session;
  }

  private pushTerminal(session: BuiltinSessionState, kind: TerminalEntry["kind"], text: string): void {
    const scrubbed = scrubMultiline(text);
    for (const rawLine of scrubbed.split("\n")) {
      const line = rawLine.replace(/\r/g, "");
      if (!line && kind !== "out") continue;
      session.terminalLines.push({ kind, text: truncateLine(line, 104) });
    }
    if (session.terminalLines.length > MAX_TERMINAL_LINES) {
      session.terminalLines.splice(0, session.terminalLines.length - MAX_TERMINAL_LINES);
    }
    session.updatedAt = new Date().toISOString();
  }

  isFrozen(handle: ComputerHandle): boolean {
    const key = safeWorkspaceKey(handle.name);
    return this.sessions.get(key)?.frozen === true;
  }

  async available(): Promise<{ ok: boolean; reason?: string }> {
    try {
      await fs.mkdir(this.rootDir, { recursive: true });
      return { ok: true };
    } catch {
      return { ok: false, reason: "Built-in sandbox directory is not writable." };
    }
  }

  async preflight(): Promise<{ ok: boolean; reason?: string }> {
    return this.available();
  }

  async create(opts: { agentId: string; userId: string; cdpToken: string }): Promise<ComputerHandle> {
    const safeAgentId = safeWorkspaceKey(opts.agentId);
    const handle: ComputerHandle = {
      name: `juno-agent-${safeAgentId}`,
      volume: `juno-agent-${safeAgentId}`,
    };
    await this.ensureWorkspaceDirs(handle);
    const session = this.getOrCreateSession(handle);
    session.agentId = opts.agentId;
    session.userId = opts.userId;
    session.cdpToken = opts.cdpToken;
    session.state = "exited";
    session.frozen = false;
    session.updatedAt = new Date().toISOString();
    return handle;
  }

  async start(handle: ComputerHandle): Promise<void> {
    await this.ensureWorkspaceDirs(handle);
    const session = this.getOrCreateSession(handle);
    session.state = "running";
    session.lastAction = "Desktop awake";
    session.updatedAt = new Date().toISOString();
  }

  async pause(handle: ComputerHandle): Promise<void> {
    const session = this.getOrCreateSession(handle);
    session.state = "paused";
    session.lastAction = "Desktop paused";
    session.updatedAt = new Date().toISOString();
  }

  async unpause(handle: ComputerHandle): Promise<void> {
    await this.ensureWorkspaceDirs(handle);
    const session = this.getOrCreateSession(handle);
    session.state = "running";
    session.lastAction = "Desktop resumed";
    session.updatedAt = new Date().toISOString();
  }

  async stop(handle: ComputerHandle): Promise<void> {
    const session = this.sessions.get(safeWorkspaceKey(handle.name));
    if (!session) return;
    session.state = "exited";
    session.lastAction = "Desktop asleep";
    session.updatedAt = new Date().toISOString();
  }

  async destroy(handle: ComputerHandle, opts?: { removeVolume?: boolean }): Promise<void> {
    const key = safeWorkspaceKey(handle.name);
    this.sessions.delete(key);
    if (opts?.removeVolume) {
      const wsRoot = this.workspaceRoot(handle);
      if (isInsideDir(wsRoot, this.rootDir) && path.resolve(wsRoot) !== path.resolve(this.rootDir)) {
        await fs.rm(wsRoot, { recursive: true, force: true });
      }
    }
  }

  async state(handle: ComputerHandle): Promise<"running" | "paused" | "exited" | "missing"> {
    const key = safeWorkspaceKey(handle.name);
    const session = this.sessions.get(key);
    if (session) return session.state;
    const wsRoot = this.workspaceRoot(handle);
    const exists = await fs
      .stat(wsRoot)
      .then((s) => s.isDirectory())
      .catch(() => false);
    return exists ? "exited" : "missing";
  }

  async endpoints(_handle: ComputerHandle, _opts?: { purpose?: EndpointPurpose }): Promise<Endpoints> {
    return {
      cdpUrl: "",
      vncHost: "127.0.0.1",
      vncPort: 0,
    };
  }

  async openUrl(handle: ComputerHandle, rawUrl: string): Promise<PagePreview> {
    const session = this.getOrCreateSession(handle);
    let parsed: URL;
    try {
      parsed = new URL(rawUrl.trim());
    } catch {
      throw new ComputerError("Enter a valid http:// or https:// URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new ComputerError("Only http:// and https:// URLs can be opened.");
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    let result: Awaited<ReturnType<typeof fetchSafePublicUrl>>;
    try {
      result = await fetchSafePublicUrl(
        parsed.toString(),
        {
          method: "GET",
          headers: { Accept: "text/html,text/plain;q=0.9,*/*;q=0.1" },
        },
        controller.signal
      );
    } catch {
      throw new ComputerError("Could not reach that URL right now.");
    } finally {
      clearTimeout(timer);
    }

    if (result.kind === "blocked") {
      throw new ComputerError("That address is blocked for security.");
    }
    if (result.kind === "redirect_limit") {
      throw new ComputerError("That URL redirected too many times.");
    }

    const contentType = result.response.headers.get("content-type") ?? "text/plain";
    const reader = result.response.body?.getReader();
    const chunks: Buffer[] = [];
    let total = 0;
    if (reader) {
      while (total < MAX_URL_BODY_BYTES) {
        const { done, value } = await reader.read();
        if (done) break;
        const take = Math.min(value.byteLength, MAX_URL_BODY_BYTES - total);
        chunks.push(Buffer.from(value.buffer, value.byteOffset, take));
        total += take;
      }
      await reader.cancel().catch(() => undefined);
    }
    const body = Buffer.concat(chunks, total).toString("utf8");
    const summary = extractPageSummary(body, contentType);
    const preview: PagePreview = {
      url: result.url,
      title: summary.title,
      excerpt: summary.excerpt,
      fetchedAt: new Date().toISOString(),
    };
    session.page = preview;
    session.lastAction = `Opened ${truncateLine(preview.url, 48)}`;
    this.pushTerminal(session, "sys", `Opened ${preview.url} — ${preview.title}`);
    return preview;
  }

  async click(
    handle: ComputerHandle,
    opts: { x: number; y: number; button?: "left" | "right" | "double" }
  ): Promise<void> {
    const session = this.getOrCreateSession(handle);
    const x = clampCoord(opts.x, DESKTOP_WIDTH);
    const y = clampCoord(opts.y, DESKTOP_HEIGHT);
    session.cursor = { x, y };
    session.lastAction = `Click (${x}, ${y}) ${opts.button ?? "left"}`;
    session.updatedAt = new Date().toISOString();
  }

  async type(handle: ComputerHandle, text: string): Promise<void> {
    const session = this.getOrCreateSession(handle);
    const safe = scrubComputerText(String(text ?? "")).slice(0, 200);
    session.typedBuffer = (session.typedBuffer + safe).slice(-200);
    session.lastAction = `Typed ${safe.length} chars`;
    session.updatedAt = new Date().toISOString();
  }

  async key(handle: ComputerHandle, keys: string): Promise<void> {
    const session = this.getOrCreateSession(handle);
    const safe = scrubComputerText(String(keys ?? "")).slice(0, 64);
    session.lastAction = `Key ${safe}`;
    session.updatedAt = new Date().toISOString();
  }

  async scroll(
    handle: ComputerHandle,
    opts: { x: number; y: number; dx?: number; dy?: number }
  ): Promise<void> {
    const session = this.getOrCreateSession(handle);
    session.cursor = {
      x: clampCoord(opts.x, DESKTOP_WIDTH),
      y: clampCoord(opts.y, DESKTOP_HEIGHT),
    };
    session.lastAction = `Scroll (${Math.round(opts.dx ?? 0)}, ${Math.round(opts.dy ?? 0)})`;
    session.updatedAt = new Date().toISOString();
  }

  async drag(
    handle: ComputerHandle,
    opts: { x1: number; y1: number; x2: number; y2: number }
  ): Promise<void> {
    const session = this.getOrCreateSession(handle);
    session.cursor = {
      x: clampCoord(opts.x2, DESKTOP_WIDTH),
      y: clampCoord(opts.y2, DESKTOP_HEIGHT),
    };
    session.lastAction = `Drag to (${session.cursor.x}, ${session.cursor.y})`;
    session.updatedAt = new Date().toISOString();
  }

  async exec(
    handle: ComputerHandle,
    command: string,
    opts?: ExecOptions
  ): Promise<ExecResult> {
    const session = this.getOrCreateSession(handle);
    if (session.frozen) {
      return {
        stdout: "",
        stderr: "The agent is paused while the person has control.",
        exitCode: AGENT_FROZEN_EXIT,
        timedOut: false,
        durationMs: 0,
      };
    }

    await this.ensureWorkspaceDirs(handle);
    const cwdInput = opts?.cwd ?? "/home/agent/work";
    const initialCwd = await this.resolveContainedPath(handle, cwdInput);
    await fs.mkdir(initialCwd.hostPath, { recursive: true });

    const timeoutSeconds = Math.max(
      1,
      Math.min(MAX_EXEC_TIMEOUT_SECONDS, Math.floor(opts?.timeoutSeconds ?? DEFAULT_EXEC_TIMEOUT_SECONDS))
    );
    const deadline = Date.now() + timeoutSeconds * 1000;
    const startedAt = Date.now();
    this.pushTerminal(session, "cmd", `$ ${command}`);

    let cwd = initialCwd.virtualPath;
    let totalStdoutBytes = 0;
    let totalStderrBytes = 0;
    const stdoutParts: string[] = [];
    const stderrParts: string[] = [];
    let timedOut = false;

    const emit = (stream: "stdout" | "stderr", text: string) => {
      if (!opts?.onOutput || !text) return;
      try {
        opts.onOutput({ stream, text });
      } catch {
        // Watching a command never fails it.
      }
    };

    const appendStdout = (raw: string) => {
      if (!raw || totalStdoutBytes >= MAX_EXEC_OUTPUT_BYTES) return;
      const clean = scrubMultiline(raw);
      const buf = Buffer.from(clean, "utf8").subarray(0, MAX_EXEC_OUTPUT_BYTES - totalStdoutBytes);
      const slice = buf.toString("utf8");
      stdoutParts.push(slice);
      totalStdoutBytes += buf.byteLength;
      emit("stdout", slice);
    };

    const appendStderr = (raw: string) => {
      if (!raw || totalStderrBytes >= MAX_EXEC_OUTPUT_BYTES) return;
      const clean = scrubMultiline(raw);
      const buf = Buffer.from(clean, "utf8").subarray(0, MAX_EXEC_OUTPUT_BYTES - totalStderrBytes);
      const slice = buf.toString("utf8");
      stderrParts.push(slice);
      totalStderrBytes += buf.byteLength;
      emit("stderr", slice);
    };

    const checkTimeout = () => {
      if (Date.now() > deadline) {
        timedOut = true;
        throw new Error("Command timed out.");
      }
    };

    const runBuiltinStage = async (
      args: string[],
      stdinText: string
    ): Promise<{ stdout: string; stderr: string; exitCode: number }> => {
      checkTimeout();
      if (args.length === 0) return { stdout: "", stderr: "", exitCode: 0 };
      const [cmd, ...rest] = args;

      const resolveArg = (raw: string) => this.resolveContainedPath(handle, resolveVirtualArg(cwd, raw));

      switch (cmd) {
        case "true":
          return { stdout: "", stderr: "", exitCode: 0 };
        case "false":
          return { stdout: "", stderr: "", exitCode: 1 };
        case "pwd":
          return { stdout: `${cwd}\n`, stderr: "", exitCode: 0 };
        case "whoami":
          return { stdout: "agent\n", stderr: "", exitCode: 0 };
        case "hostname":
          return { stdout: "alevr-sandbox\n", stderr: "", exitCode: 0 };
        case "id":
          return { stdout: "uid=1000(agent) gid=1000(agent) groups=1000(agent)\n", stderr: "", exitCode: 0 };
        case "uname":
          return {
            stdout: rest.includes("-a")
              ? "AlevrSandbox alevr-sandbox 1.0.0 virtual-fs isolated\n"
              : "AlevrSandbox\n",
            stderr: "",
            exitCode: 0,
          };
        case "date":
          return { stdout: `${new Date().toISOString()}\n`, stderr: "", exitCode: 0 };
        case "clear":
          session.terminalLines = [];
          return { stdout: "", stderr: "", exitCode: 0 };
        case "env": {
          const envMap = { ...VIRTUAL_SHELL_ENV, PWD: cwd };
          return {
            stdout: `${Object.entries(envMap)
              .map(([k, v]) => `${k}=${v}`)
              .join("\n")}\n`,
            stderr: "",
            exitCode: 0,
          };
        }
        case "help":
          return {
            stdout: `Built-in isolated sandbox commands:\n${SUPPORTED_SHELL_COMMANDS.join("  ")}\n`,
            stderr: "",
            exitCode: 0,
          };
        case "which": {
          const target = rest[0];
          if (!target) return { stdout: "", stderr: "which: missing operand\n", exitCode: 1 };
          if ((SUPPORTED_SHELL_COMMANDS as readonly string[]).includes(target)) {
            return { stdout: `/bin/${target}\n`, stderr: "", exitCode: 0 };
          }
          return { stdout: "", stderr: `which: no ${target} in sandbox\n`, exitCode: 1 };
        }
        case "echo": {
          const noNewline = rest[0] === "-n";
          const values = noNewline ? rest.slice(1) : rest;
          return { stdout: `${values.join(" ")}${noNewline ? "" : "\n"}`, stderr: "", exitCode: 0 };
        }
        case "printf": {
          if (rest.length === 0) return { stdout: "", stderr: "", exitCode: 0 };
          return { stdout: formatPrintf(rest[0], rest.slice(1)), stderr: "", exitCode: 0 };
        }
        case "cd": {
          const target = rest[0] ?? "/home/agent";
          const resolved = await resolveArg(target);
          const stat = await fs.stat(resolved.hostPath).catch(() => null);
          if (!stat || !stat.isDirectory()) {
            return { stdout: "", stderr: `cd: ${target}: No such directory\n`, exitCode: 1 };
          }
          cwd = resolved.virtualPath;
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        case "ls": {
          const flags = new Set<string>();
          const targets: string[] = [];
          for (const item of rest) {
            if (item.startsWith("-") && item.length > 1) {
              for (const f of item.slice(1)) flags.add(f);
            } else {
              targets.push(item);
            }
          }
          const showAll = flags.has("a");
          const longFmt = flags.has("l");
          const dirTarget = targets[0] ?? cwd;
          const resolved = await resolveArg(dirTarget);
          const stat = await fs.lstat(resolved.hostPath).catch(() => null);
          if (!stat) return { stdout: "", stderr: `ls: ${dirTarget}: No such file or directory\n`, exitCode: 1 };
          if (stat.isFile()) {
            const name = path.posix.basename(resolved.virtualPath);
            return { stdout: `${longFmt ? `-rw-r--r-- ${stat.size} ${name}` : name}\n`, stderr: "", exitCode: 0 };
          }
          const entries = await this.listFiles(handle, resolved.virtualPath);
          const visible = showAll ? entries : entries.filter((e) => !e.name.startsWith("."));
          const lines = visible.map((e) =>
            longFmt
              ? `${e.type === "dir" ? "d" : "-"}rwxr-xr-x ${String(e.size).padStart(8, " ")} ${(e.modifiedAt ?? "").slice(0, 19)} ${e.name}`
              : e.name
          );
          return { stdout: lines.length ? `${lines.join("\n")}\n` : "", stderr: "", exitCode: 0 };
        }
        case "mkdir": {
          const dirs = rest.filter((a) => !a.startsWith("-"));
          if (dirs.length === 0) return { stdout: "", stderr: "mkdir: missing operand\n", exitCode: 1 };
          for (const dir of dirs) {
            const resolved = await resolveArg(dir);
            await fs.mkdir(resolved.hostPath, { recursive: rest.includes("-p") || rest.includes("-pv") });
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        case "touch": {
          const files = rest.filter((a) => !a.startsWith("-"));
          if (files.length === 0) return { stdout: "", stderr: "touch: missing file operand\n", exitCode: 1 };
          for (const file of files) {
            const resolved = await resolveArg(file);
            await fs.mkdir(path.dirname(resolved.hostPath), { recursive: true });
            const existing = await fs.lstat(resolved.hostPath).catch(() => null);
            if (!existing) await fs.writeFile(resolved.hostPath, Buffer.alloc(0));
            else {
              const now = new Date();
              await fs.utimes(resolved.hostPath, now, now).catch(() => undefined);
            }
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        case "cat": {
          if (rest.length === 0) return { stdout: stdinText, stderr: "", exitCode: 0 };
          const chunks: string[] = [];
          for (const target of rest) {
            const resolved = await resolveArg(target);
            const buf = await this.readFile(handle, resolved.virtualPath, { maxBytes: MAX_EXEC_OUTPUT_BYTES });
            chunks.push(buf.toString("utf8"));
          }
          return { stdout: chunks.join(""), stderr: "", exitCode: 0 };
        }
        case "head":
        case "tail": {
          let linesCount = 10;
          const files: string[] = [];
          for (let i = 0; i < rest.length; i++) {
            if (rest[i] === "-n" && rest[i + 1]) {
              const parsedN = Number(rest[++i]);
              if (Number.isInteger(parsedN) && parsedN >= 0) linesCount = Math.min(parsedN, 2000);
            } else if (/^-n\d+$/.test(rest[i])) {
              linesCount = Math.min(Number(rest[i].slice(2)), 2000);
            } else if (!rest[i].startsWith("-")) {
              files.push(rest[i]);
            }
          }
          const content = files.length
            ? (await this.readFile(handle, (await resolveArg(files[0])).virtualPath, { maxBytes: MAX_EXEC_OUTPUT_BYTES })).toString("utf8")
            : stdinText;
          const lines = content.split("\n");
          const hadTrailing = content.endsWith("\n");
          if (hadTrailing) lines.pop();
          const slice = cmd === "head" ? lines.slice(0, linesCount) : lines.slice(Math.max(0, lines.length - linesCount));
          return { stdout: slice.length ? `${slice.join("\n")}\n` : "", stderr: "", exitCode: 0 };
        }
        case "wc": {
          const flags = rest.filter((a) => a.startsWith("-"));
          const files = rest.filter((a) => !a.startsWith("-"));
          const content = files.length
            ? (await this.readFile(handle, (await resolveArg(files[0])).virtualPath, { maxBytes: MAX_EXEC_OUTPUT_BYTES })).toString("utf8")
            : stdinText;
          const lineCount = (content.match(/\n/g) ?? []).length;
          const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0;
          const byteCount = Buffer.byteLength(content, "utf8");
          if (flags.includes("-l")) return { stdout: `${lineCount}\n`, stderr: "", exitCode: 0 };
          if (flags.includes("-w")) return { stdout: `${wordCount}\n`, stderr: "", exitCode: 0 };
          if (flags.includes("-c")) return { stdout: `${byteCount}\n`, stderr: "", exitCode: 0 };
          return { stdout: `${lineCount} ${wordCount} ${byteCount}\n`, stderr: "", exitCode: 0 };
        }
        case "grep": {
          let ignoreCase = false;
          const positional: string[] = [];
          for (const item of rest) {
            if (item === "-i") ignoreCase = true;
            else if (!item.startsWith("-")) positional.push(item);
          }
          const pattern = positional[0];
          if (!pattern) return { stdout: "", stderr: "grep: missing pattern\n", exitCode: 2 };
          const files = positional.slice(1);
          const content = files.length
            ? (await this.readFile(handle, (await resolveArg(files[0])).virtualPath, { maxBytes: MAX_EXEC_OUTPUT_BYTES })).toString("utf8")
            : stdinText;
          const needle = ignoreCase ? pattern.toLowerCase() : pattern;
          const matched = content
            .split("\n")
            .filter((line) => (ignoreCase ? line.toLowerCase() : line).includes(needle));
          return {
            stdout: matched.length ? `${matched.join("\n")}\n` : "",
            stderr: "",
            exitCode: matched.length > 0 ? 0 : 1,
          };
        }
        case "stat": {
          const target = rest[0];
          if (!target) return { stdout: "", stderr: "stat: missing operand\n", exitCode: 1 };
          const resolved = await resolveArg(target);
          const info = await this.fileInfo(handle, resolved.virtualPath);
          if (!info) return { stdout: "", stderr: `stat: ${target}: No such file or directory\n`, exitCode: 1 };
          return {
            stdout: `File: ${info.path}\nType: ${info.type}\nSize: ${info.size}\n`,
            stderr: "",
            exitCode: 0,
          };
        }
        case "find": {
          const rootArg = rest[0] && !rest[0].startsWith("-") ? rest[0] : cwd;
          const resolved = await resolveArg(rootArg);
          const results: string[] = [];
          const walk = async (vDir: string, hDir: string, depth: number) => {
            checkTimeout();
            if (depth > 8 || results.length >= 200) return;
            results.push(vDir);
            const items = await fs.readdir(hDir, { withFileTypes: true }).catch(() => []);
            for (const item of items) {
              if (results.length >= 200) break;
              const childH = path.join(hDir, item.name);
              const lstat = await fs.lstat(childH).catch(() => null);
              if (!lstat || lstat.isSymbolicLink()) continue;
              const childV = vDir.endsWith("/") ? `${vDir}${item.name}` : `${vDir}/${item.name}`;
              if (!isSafeAgentPath(childV)) continue;
              if (lstat.isDirectory()) await walk(childV, childH, depth + 1);
              else results.push(childV);
            }
          };
          await walk(resolved.virtualPath, resolved.hostPath, 0);
          return { stdout: results.length ? `${results.join("\n")}\n` : "", stderr: "", exitCode: 0 };
        }
        case "rm": {
          const recursive = rest.some((a) => a.startsWith("-") && a.includes("r"));
          const force = rest.some((a) => a.startsWith("-") && a.includes("f"));
          const targets = rest.filter((a) => !a.startsWith("-"));
          if (targets.length === 0) return { stdout: "", stderr: "rm: missing operand\n", exitCode: 1 };
          const homeResolved = path.resolve(this.homeRoot(handle));
          for (const target of targets) {
            const resolved = await resolveArg(target);
            if (path.resolve(resolved.hostPath) === homeResolved) {
              throw new ComputerError(COMPUTER_PATH_REFUSED);
            }
            const stat = await fs.lstat(resolved.hostPath).catch(() => null);
            if (!stat) {
              if (force) continue;
              return { stdout: "", stderr: `rm: ${target}: No such file or directory\n`, exitCode: 1 };
            }
            await fs.rm(resolved.hostPath, { recursive, force });
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        case "mv":
        case "cp": {
          const recursive = rest.some((a) => a.startsWith("-") && a.includes("r"));
          const positional = rest.filter((a) => !a.startsWith("-"));
          if (positional.length < 2) {
            return { stdout: "", stderr: `${cmd}: missing file operand\n`, exitCode: 1 };
          }
          const src = await resolveArg(positional[0]);
          const dst = await resolveArg(positional[1]);
          await fs.mkdir(path.dirname(dst.hostPath), { recursive: true });
          if (cmd === "mv") {
            await fs.rename(src.hostPath, dst.hostPath);
          } else {
            await fs.cp(src.hostPath, dst.hostPath, { recursive, dereference: false });
          }
          return { stdout: "", stderr: "", exitCode: 0 };
        }
        default:
          return {
            stdout: "",
            stderr: `${cmd}: command not available in the built-in sandbox. Run "help" to list supported commands.\n`,
            exitCode: 127,
          };
      }
    };

    let lastExitCode = 0;
    const statements = splitShellStatements(command);
    for (const stmt of statements) {
      if (stmt.connector === "and" && lastExitCode !== 0) continue;
      if (stmt.connector === "or" && lastExitCode === 0) continue;

      try {
        checkTimeout();
        const stages = splitPipeline(stmt.raw);
        let pipeData = "";
        let stageExit = 0;
        let finalRedirect: ParsedRedirect | null = null;
        for (let i = 0; i < stages.length; i++) {
          const envMap = { ...VIRTUAL_SHELL_ENV, PWD: cwd };
          const { args, redirect } = tokenizeShell(stages[i], envMap);
          const stageRes = await runBuiltinStage(args, pipeData);
          if (stageRes.stderr) appendStderr(stageRes.stderr);
          stageExit = stageRes.exitCode;
          if (i === stages.length - 1) {
            finalRedirect = redirect;
            pipeData = stageRes.stdout;
          } else {
            pipeData = stageRes.stdout;
          }
        }
        if (finalRedirect) {
          const dest = await this.resolveContainedPath(handle, resolveVirtualArg(cwd, finalRedirect.target));
          await fs.mkdir(path.dirname(dest.hostPath), { recursive: true });
          await this.resolveContainedPath(handle, resolveVirtualArg(cwd, finalRedirect.target));
          if (finalRedirect.mode === "append") {
            await fs.appendFile(dest.hostPath, pipeData, "utf8");
          } else {
            await fs.writeFile(dest.hostPath, pipeData, "utf8");
          }
        } else if (pipeData) {
          appendStdout(pipeData);
        }
        lastExitCode = stageExit;
      } catch (err) {
        if (timedOut) {
          lastExitCode = 124;
          break;
        }
        const msg = err instanceof ComputerError ? err.message : scrubComputerText(err instanceof Error ? err.message : "Command failed.");
        appendStderr(`${msg}\n`);
        lastExitCode = 1;
      }
    }

    const stdout = stdoutParts.join("");
    const stderr = stderrParts.join("");
    if (stdout) this.pushTerminal(session, "out", stdout);
    if (stderr) this.pushTerminal(session, "err", stderr);
    if (timedOut) this.pushTerminal(session, "sys", `Timed out after ${timeoutSeconds}s`);
    session.lastAction = `Ran command (exit ${lastExitCode})`;
    session.updatedAt = new Date().toISOString();

    return {
      stdout,
      stderr,
      exitCode: lastExitCode,
      timedOut,
      durationMs: Date.now() - startedAt,
    };
  }

  async listFiles(handle: ComputerHandle, dir = "/home/agent/work"): Promise<ComputerFileEntry[]> {
    const resolved = await this.resolveContainedPath(handle, dir);
    const items = await fs.readdir(resolved.hostPath, { withFileTypes: true }).catch(() => null);
    if (!items) return [];

    const prefix = resolved.virtualPath.endsWith("/") ? resolved.virtualPath : `${resolved.virtualPath}/`;
    const entries: ComputerFileEntry[] = [];
    for (const item of items) {
      if (!item.name || item.name.includes("/") || item.name === "." || item.name === "..") continue;
      const entryHostPath = path.join(resolved.hostPath, item.name);
      const entryVirtualPath = `${prefix}${item.name}`;
      if (!isSafeAgentPath(entryVirtualPath)) continue;
      const stat = await fs.lstat(entryHostPath).catch(() => null);
      if (!stat) continue;
      // Do not follow symlinks that leave the workspace.
      if (stat.isSymbolicLink()) continue;
      entries.push({
        name: item.name,
        path: entryVirtualPath,
        type: stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other",
        size: stat.isFile() ? stat.size : 0,
        modifiedAt: stat.mtime.toISOString(),
      });
    }
    return entries.sort((a, b) => a.name.localeCompare(b.name));
  }

  async readFile(
    handle: ComputerHandle,
    filePath: string,
    opts?: { maxBytes?: number }
  ): Promise<Buffer> {
    const resolved = await this.resolveContainedPath(handle, filePath, { mustExist: true });
    const lstat = await fs.lstat(resolved.hostPath).catch(() => null);
    if (!lstat) {
      throw new ComputerError("That file does not exist.");
    }
    if (lstat.isSymbolicLink()) {
      await this.resolveContainedPath(handle, filePath, { mustExist: true });
    }
    const stat = await fs.stat(resolved.hostPath).catch(() => null);
    if (!stat || !stat.isFile()) {
      throw new ComputerError("Only regular files can be read.");
    }
    const maxBytes = opts?.maxBytes ?? DEFAULT_MAX_READ_BYTES;
    const fh = await fs.open(resolved.hostPath, "r");
    try {
      const length = Math.min(stat.size, maxBytes);
      const buffer = Buffer.alloc(length);
      if (length > 0) {
        await fh.read(buffer, 0, length, 0);
      }
      return buffer;
    } finally {
      await fh.close();
    }
  }

  async writeFile(
    handle: ComputerHandle,
    filePath: string,
    content: Buffer | string,
    opts?: { by?: "agent" | "person" }
  ): Promise<void> {
    const by = opts?.by ?? "agent";
    const session = this.getOrCreateSession(handle);
    if (by === "agent" && session.frozen) {
      throw new ComputerError(COMPUTER_NOT_RESPONDING, "builtin: write refused while frozen");
    }
    await this.ensureWorkspaceDirs(handle);
    const resolved = await this.resolveContainedPath(handle, filePath);
    const parent = path.dirname(resolved.hostPath);
    await fs.mkdir(parent, { recursive: true });
    // Re-check containment after creating parent directories.
    await this.resolveContainedPath(handle, filePath);
    const buf = typeof content === "string" ? Buffer.from(content, "utf8") : Buffer.from(content);
    await fs.writeFile(resolved.hostPath, buf);
    session.lastAction = `${by === "person" ? "Uploaded" : "Saved"} ${path.posix.basename(resolved.virtualPath)}`;
    session.updatedAt = new Date().toISOString();
  }

  async fileInfo(
    handle: ComputerHandle,
    rawPath: string
  ): Promise<{ type: "file" | "dir" | "other"; size: number; path: string } | null> {
    const resolved = await this.resolveContainedPath(handle, rawPath);
    const stat = await fs.lstat(resolved.hostPath).catch(() => null);
    if (!stat) return null;
    if (stat.isSymbolicLink()) {
      // Only expose symlinks whose target remains inside `/home/agent`.
      const target = await fs.realpath(resolved.hostPath).catch(() => null);
      const realHome = await fs.realpath(this.homeRoot(handle)).catch(() => null);
      if (!target || !realHome || !isInsideDir(target, realHome)) {
        throw new ComputerError(COMPUTER_PATH_REFUSED);
      }
      const targetStat = await fs.stat(target).catch(() => null);
      if (!targetStat) return null;
      return {
        type: targetStat.isDirectory() ? "dir" : targetStat.isFile() ? "file" : "other",
        size: targetStat.isFile() ? targetStat.size : 0,
        path: resolved.virtualPath,
      };
    }
    return {
      type: stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other",
      size: stat.isFile() ? stat.size : 0,
      path: resolved.virtualPath,
    };
  }

  async diskUsageMb(handle: ComputerHandle): Promise<number> {
    const wsRoot = this.workspaceRoot(handle);
    const totalBytes = await this.sumDirBytes(wsRoot);
    return Number((totalBytes / (1024 * 1024)).toFixed(2));
  }

  private async sumDirBytes(dir: string): Promise<number> {
    const items = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
    if (!items) return 0;
    let total = 0;
    for (const item of items) {
      const full = path.join(dir, item.name);
      const stat = await fs.lstat(full).catch(() => null);
      if (!stat || stat.isSymbolicLink()) continue;
      if (stat.isFile()) total += stat.size;
      else if (stat.isDirectory()) total += await this.sumDirBytes(full);
    }
    return total;
  }

  async screenshot(handle: ComputerHandle): Promise<Shot> {
    const session = this.getOrCreateSession(handle);
    const files = await this.listFiles(handle, "/home/agent/work").catch(() => []);
    const nowLabel = new Date().toISOString().slice(11, 19) + " UTC";
    const statusText = session.frozen
      ? "PAUSED FOR TAKEOVER"
      : session.state === "running"
        ? "LIVE SANDBOX"
        : session.state.toUpperCase();
    const statusColor = session.frozen ? "#f59e0b" : session.state === "running" ? "#34d399" : "#94a3b8";

    const termLines = session.terminalLines.slice(-MAX_TERMINAL_LINES);
    const termSvg = termLines
      .map((entry, idx) => {
        const y = 132 + idx * 23;
        const fill =
          entry.kind === "cmd"
            ? "#e2e8f0"
            : entry.kind === "err"
              ? "#fca5a5"
              : entry.kind === "sys"
                ? "#93c5fd"
                : "#cbd5e1";
        return `<text x="48" y="${y}" font-family="ui-monospace, SFMono-Regular, Menlo, Consolas, monospace" font-size="13" fill="${fill}">${escapeXml(entry.text)}</text>`;
      })
      .join("\n");

    const fileRows = files.slice(0, 9);
    const filesSvg =
      fileRows.length === 0
        ? `<text x="852" y="160" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="13" fill="#64748b">No files in /home/agent/work yet</text>`
        : fileRows
            .map((entry, idx) => {
              const y = 156 + idx * 28;
              const prefix = entry.type === "dir" ? "DIR" : "FILE";
              const sizeText = entry.type === "dir" ? "" : formatByteSize(entry.size);
              return [
                `<rect x="844" y="${y - 16}" width="38" height="19" rx="4" fill="#1e293b"/>`,
                `<text x="863" y="${y - 2}" text-anchor="middle" font-family="ui-monospace, Menlo, monospace" font-size="10" fill="#94a3b8">${prefix}</text>`,
                `<text x="892" y="${y - 2}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" fill="#e2e8f0">${escapeXml(truncateLine(entry.name, 26))}</text>`,
                `<text x="1224" y="${y - 2}" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="11" fill="#64748b">${escapeXml(sizeText)}</text>`,
              ].join("");
            })
            .join("\n");

    const page = session.page;
    const pageExcerptLines = page ? wrapTextLines(page.excerpt || "", 46, 5) : [];
    const pageSvg = page
      ? [
          `<text x="852" y="492" font-family="ui-sans-serif, system-ui, sans-serif" font-size="15" font-weight="600" fill="#f8fafc">${escapeXml(truncateLine(page.title, 38))}</text>`,
          `<text x="852" y="514" font-family="ui-monospace, Menlo, monospace" font-size="11" fill="#38bdf8">${escapeXml(truncateLine(page.url, 48))}</text>`,
          ...pageExcerptLines.map(
            (line, i) =>
              `<text x="852" y="${544 + i * 21}" font-family="ui-sans-serif, system-ui, sans-serif" font-size="13" fill="#cbd5e1">${escapeXml(line)}</text>`
          ),
          `<text x="852" y="688" font-family="ui-monospace, Menlo, monospace" font-size="11" fill="#64748b">Fetched ${escapeXml(page.fetchedAt.slice(11, 19))} UTC</text>`,
        ].join("\n")
      : [
          `<text x="852" y="510" font-family="ui-sans-serif, system-ui, sans-serif" font-size="14" fill="#94a3b8">No page open</text>`,
          `<text x="852" y="534" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" fill="#64748b">Enter a URL below to fetch a safe preview.</text>`,
          `<text x="852" y="556" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" fill="#64748b">Last action: ${escapeXml(truncateLine(session.lastAction, 34))}</text>`,
        ].join("\n");

    const cx = clampCoord(session.cursor.x, DESKTOP_WIDTH - 12);
    const cy = clampCoord(session.cursor.y, DESKTOP_HEIGHT - 12);
    const frozenBanner = session.frozen
      ? [
          `<rect x="0" y="44" width="1280" height="30" fill="#78350f"/>`,
          `<text x="640" y="64" text-anchor="middle" font-family="ui-sans-serif, system-ui, sans-serif" font-size="12" font-weight="600" fill="#fef3c7">Agent paused — person holds control</text>`,
        ].join("\n")
      : "";

    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${DESKTOP_WIDTH}" height="${DESKTOP_HEIGHT}" viewBox="0 0 ${DESKTOP_WIDTH} ${DESKTOP_HEIGHT}">
  <rect width="${DESKTOP_WIDTH}" height="${DESKTOP_HEIGHT}" fill="#0b0f14"/>
  <rect x="0" y="0" width="${DESKTOP_WIDTH}" height="44" fill="#111827"/>
  <line x1="0" y1="44" x2="${DESKTOP_WIDTH}" y2="44" stroke="#1f2937" stroke-width="1"/>
  <circle cx="26" cy="22" r="5" fill="${statusColor}"/>
  <text x="42" y="27" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif" font-size="13" font-weight="600" fill="#f1f5f9">Alevr Orbit Sandbox</text>
  <text x="200" y="27" font-family="ui-monospace, Menlo, monospace" font-size="11" fill="${statusColor}">${escapeXml(statusText)}</text>
  <text x="1248" y="27" text-anchor="end" font-family="ui-monospace, Menlo, monospace" font-size="12" fill="#94a3b8">${escapeXml(nowLabel)}</text>
  ${frozenBanner}
  <rect x="28" y="76" width="772" height="692" rx="12" fill="#0f172a" stroke="#1e293b" stroke-width="1"/>
  <rect x="28" y="76" width="772" height="36" rx="12" fill="#151f30"/>
  <rect x="28" y="98" width="772" height="14" fill="#151f30"/>
  <line x1="28" y1="112" x2="800" y2="112" stroke="#1e293b" stroke-width="1"/>
  <text x="48" y="99" font-family="ui-monospace, Menlo, monospace" font-size="12" font-weight="600" fill="#cbd5e1">Terminal · /home/agent/work</text>
  ${termSvg}
  <rect x="824" y="76" width="428" height="340" rx="12" fill="#0f172a" stroke="#1e293b" stroke-width="1"/>
  <rect x="824" y="76" width="428" height="36" rx="12" fill="#151f30"/>
  <rect x="824" y="98" width="428" height="14" fill="#151f30"/>
  <line x1="824" y1="112" x2="1252" y2="112" stroke="#1e293b" stroke-width="1"/>
  <text x="844" y="99" font-family="ui-monospace, Menlo, monospace" font-size="12" font-weight="600" fill="#cbd5e1">Workspace Files (${files.length})</text>
  ${filesSvg}
  <rect x="824" y="436" width="428" height="332" rx="12" fill="#0f172a" stroke="#1e293b" stroke-width="1"/>
  <rect x="824" y="436" width="428" height="36" rx="12" fill="#151f30"/>
  <rect x="824" y="458" width="428" height="14" fill="#151f30"/>
  <line x1="824" y1="472" x2="1252" y2="472" stroke="#1e293b" stroke-width="1"/>
  <text x="844" y="459" font-family="ui-monospace, Menlo, monospace" font-size="12" font-weight="600" fill="#cbd5e1">Web Preview</text>
  ${pageSvg}
  <g transform="translate(${cx},${cy})">
    <polygon points="0,0 0,18 5,13 10,20 13,18 8,11 14,11" fill="#f8fafc" stroke="#0f172a" stroke-width="1.5"/>
  </g>
</svg>`;

    const jpeg = await sharp(Buffer.from(svg, "utf8"))
      .jpeg({ quality: 84 })
      .toBuffer();
    const sha256 = createHash("sha256").update(jpeg).digest("hex");
    return {
      jpeg,
      width: DESKTOP_WIDTH,
      height: DESKTOP_HEIGHT,
      sha256,
    };
  }

  async provisionCdpToken(handle: ComputerHandle, token: string): Promise<void> {
    const session = this.getOrCreateSession(handle);
    session.cdpToken = token;
  }

  async isVncRunning(_handle: ComputerHandle): Promise<boolean> {
    return false;
  }

  async startVnc(_handle: ComputerHandle, _opts: { controlPassword: string; viewPassword: string }): Promise<void> {
    // Built-in sandbox renders live JPEG frames directly without x11vnc.
  }

  async stopVnc(_handle: ComputerHandle): Promise<void> {
    // No-op for built-in provider.
  }

  async listOwned(): Promise<{
    containers: Array<{ name: string; agentId: string | null; userId: string | null; state: "running" | "paused" | "exited" }>;
    volumes: string[];
  }> {
    const containers = Array.from(this.sessions.values()).map((s) => ({
      name: s.handle.name,
      agentId: s.agentId || null,
      userId: s.userId || null,
      state: s.state,
    }));
    const volumes = new Set<string>(Array.from(this.sessions.values()).map((s) => s.handle.volume));
    const entries = await fs.readdir(this.rootDir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (entry.isDirectory()) volumes.add(entry.name);
    }
    return { containers, volumes: Array.from(volumes) };
  }

  async freezeAgent(handle: ComputerHandle): Promise<void> {
    const session = this.getOrCreateSession(handle);
    session.frozen = true;
    session.lastAction = "Paused for takeover";
    session.updatedAt = new Date().toISOString();
  }

  async thawAgent(handle: ComputerHandle): Promise<void> {
    const session = this.getOrCreateSession(handle);
    session.frozen = false;
    session.lastAction = "Control returned";
    session.updatedAt = new Date().toISOString();
  }

  async browserSandbox(_handle: ComputerHandle): Promise<"on" | "off" | "unknown"> {
    return "unknown";
  }

  async isOutdated(_handle: ComputerHandle): Promise<boolean> {
    return false;
  }

  async imageInfo(): Promise<{ id: string; label: string; createdAt: string }> {
    return {
      id: BUILTIN_IMAGE_ID,
      label: BUILTIN_IMAGE_LABEL,
      createdAt: BUILTIN_IMAGE_CREATED_AT,
    };
  }
}

export const builtinComputerProvider = new BuiltinComputerProvider();
