/**
 * Real Multi-File Code Project Workspace tools for Alevr's Unified Chat->Code turns.
 *
 * Pure, `server-only`-free core so unit tests can exercise every tool offline
 * with an in-memory `WorkspaceCodeStore`, while production chat turns plug in
 * the owned Postgres/Artifact-backed store (`workspace-code-store.ts`).
 *
 * Security & architectural invariants:
 *   - Strict relative path sanitization via `sanitizeWorkspacePath` (blocks `..`,
 *     leading `/`, Windows drive letters, NUL/control chars).
 *   - Portable tool schemas strictly matching `PORTABLE_SCHEMA_KEYWORDS`.
 *   - Reversible, immutable multi-file `PatchSession` revisions on every write,
 *     edit, or delete.
 *   - Emits additive `patch` SSE activity events with real diffs & file content
 *     so `WorkspaceRightPane` auto-opens live with Files, Diff, Rollback & Preview.
 *   - Zero raw `client.callTool` / `spec.execute` / `tool.execute` sinks.
 */

import type { UnifiedAdditiveActivityEvent } from "@/lib/harness/unified-runtime";
import type { NativeChatTool, PortableSchema } from "@/lib/tools/types";
import { buildMultiFileDiff, sanitizeWorkspacePath } from "@/lib/workspace/patch-apply";
import {
  makeFileSnapshot,
  type PatchFileSnapshot,
  type PatchRevision,
  type PatchSession,
} from "@/lib/workspace/patch-session";

export const WORKSPACE_CODE_TOOL_IDS = [
  "enter_code_workspace",
  "workspace_list_files",
  "workspace_read_file",
  "workspace_write_file",
  "workspace_edit_file",
  "workspace_delete_file",
] as const;

export type WorkspaceCodeToolId = (typeof WORKSPACE_CODE_TOOL_IDS)[number];

/** Plenty of tool rounds to scaffold, read, edit, and verify a real multi-file project. */
export const WORKSPACE_CODE_MAX_TOOL_ROUNDS = 24;

export const WORKSPACE_MAX_FILES = 60;
export const WORKSPACE_MAX_FILE_CHARS = 200_000;
const WORKSPACE_TOOL_TIMEOUT_MS = 30_000;

export interface WorkspaceCodeStore {
  load(): Promise<PatchSession | null>;
  save(input: {
    current: PatchSession | null;
    title: string;
    summary: string;
    files: Record<string, PatchFileSnapshot>;
  }): Promise<PatchSession>;
}

const LANG_BY_EXT: Readonly<Record<string, string>> = {
  html: "html",
  htm: "html",
  css: "css",
  scss: "scss",
  less: "css",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  tsx: "tsx",
  json: "json",
  md: "markdown",
  markdown: "markdown",
  svg: "svg",
  xml: "xml",
  py: "python",
  rs: "rust",
  go: "go",
  sh: "bash",
  bash: "bash",
  sql: "sql",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  prisma: "prisma",
  txt: "text",
};

export function inferLanguageFromPath(filePath: string, explicit?: string | null): string | null {
  if (typeof explicit === "string" && explicit.trim()) {
    return explicit.trim().toLowerCase().slice(0, 32);
  }
  const base = filePath.split("/").pop() ?? "";
  if (base.toLowerCase() === "dockerfile") return "dockerfile";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return null;
  const ext = base.slice(dot + 1).toLowerCase();
  return LANG_BY_EXT[ext] ?? ext;
}

function inferProjectTitle(
  files: Readonly<Record<string, PatchFileSnapshot>>,
  fallback?: string | null,
): string {
  const pkg = files["package.json"];
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg.content) as { name?: unknown };
      if (typeof parsed.name === "string" && parsed.name.trim()) {
        return parsed.name.trim().slice(0, 80);
      }
    } catch {
      /* ignore malformed package.json while scaffolding */
    }
  }
  const html = files["index.html"] ?? files["public/index.html"];
  if (html) {
    const titleMatch = html.content.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
  }
  if (fallback && fallback.trim()) return fallback.trim().slice(0, 80);
  const paths = Object.keys(files).sort();
  if (paths.length === 0) return "Code Project";
  if (paths.length === 1) return paths[0];
  return `Code Project (${paths.length} files)`;
}

function cloneSnapshots(
  files: Readonly<Record<string, PatchFileSnapshot>>,
): Record<string, PatchFileSnapshot> {
  const out: Record<string, PatchFileSnapshot> = {};
  for (const [k, v] of Object.entries(files)) {
    out[k] = { ...v };
  }
  return out;
}

/**
 * Pure in-memory `WorkspaceCodeStore` for deterministic unit tests and private
 * fallback sessions.
 */
export function createMemoryWorkspaceCodeStore(initial: PatchSession | null = null): WorkspaceCodeStore {
  let state: PatchSession | null = initial;
  return {
    async load() {
      return state;
    },
    async save({ current, title, summary, files }) {
      const now = new Date().toISOString();
      const base = current ?? state;
      const prevFiles = base ? base.workingFiles : {};
      const nextFiles = cloneSnapshots(files);
      const diff = buildMultiFileDiff(prevFiles, nextFiles);
      if (!base) {
        const id = `ps_mem_${Date.now().toString(36)}`;
        const v1: PatchRevision = {
          id: `${id}:v1`,
          version: 1,
          parentVersion: null,
          origin: "ai_patch",
          summary,
          files: cloneSnapshots(nextFiles),
          unifiedDiff: diff.unifiedDiff,
          stats: diff.stats,
          createdAt: now,
        };
        state = {
          id,
          conversationId: null,
          title,
          targetKind: "virtual_workspace",
          baseVersion: 1,
          currentVersion: 1,
          revisions: [v1],
          workingFiles: cloneSnapshots(nextFiles),
          hunkDecisions: {},
          dirty: false,
          status: "idle",
          conflictVersion: null,
          createdAt: now,
          updatedAt: now,
        };
        return state;
      }
      const nextVersion = base.currentVersion + 1;
      const rev: PatchRevision = {
        id: `${base.id}:v${nextVersion}`,
        version: nextVersion,
        parentVersion: base.currentVersion,
        origin: "ai_patch",
        summary,
        files: cloneSnapshots(nextFiles),
        unifiedDiff: diff.unifiedDiff,
        stats: diff.stats,
        createdAt: now,
      };
      state = {
        ...base,
        title,
        currentVersion: nextVersion,
        revisions: [...base.revisions, rev],
        workingFiles: cloneSnapshots(nextFiles),
        hunkDecisions: {},
        dirty: false,
        status: "idle",
        conflictVersion: null,
        updatedAt: now,
      };
      return state;
    },
  };
}

export const WORKSPACE_CODE_TOOL_SCHEMAS: Readonly<Record<WorkspaceCodeToolId, PortableSchema>> = {
  enter_code_workspace: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "Short project name (e.g. 'Portfolio Website', 'SaaS Dashboard', 'Express REST API').",
      },
      stack: {
        type: "string",
        description: "Optional tech stack summary (e.g. 'HTML/CSS/JS', 'React + TypeScript', 'Node.js').",
      },
      summary: {
        type: "string",
        description: "Optional concise description of the multi-file project you are about to build or edit.",
      },
    },
    required: ["title"],
  },
  workspace_list_files: {
    type: "object",
    properties: {},
  },
  workspace_read_file: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Workspace-relative file path to read (e.g. 'index.html' or 'src/App.tsx').",
      },
      start_line: {
        type: "integer",
        description: "Optional 1-indexed starting line number.",
      },
      end_line: {
        type: "integer",
        description: "Optional 1-indexed inclusive ending line number.",
      },
    },
    required: ["path"],
  },
  workspace_write_file: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Workspace-relative file path to create or overwrite (e.g. 'index.html', 'styles/main.css', 'src/App.tsx').",
      },
      content: {
        type: "string",
        description: "Complete text content of the file.",
      },
      language: {
        type: "string",
        description: "Optional language hint (e.g. 'html', 'css', 'tsx', 'typescript', 'javascript', 'json').",
      },
      summary: {
        type: "string",
        description: "Optional concise description of this file change for revision history.",
      },
    },
    required: ["path", "content"],
  },
  workspace_edit_file: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Workspace-relative path of the existing file to edit.",
      },
      old_string: {
        type: "string",
        description: "Exact existing substring to replace.",
      },
      new_string: {
        type: "string",
        description: "Replacement substring.",
      },
      replace_all: {
        type: "boolean",
        description: "Replace all occurrences instead of requiring a single unique match.",
      },
      summary: {
        type: "string",
        description: "Optional concise description of this edit for revision history.",
      },
    },
    required: ["path", "old_string", "new_string"],
  },
  workspace_delete_file: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Workspace-relative path of the file to delete.",
      },
      summary: {
        type: "string",
        description: "Optional concise reason for deleting the file.",
      },
    },
    required: ["path"],
  },
};

function formatLineDelta(addedLines: number, removedLines: number): string {
  if (addedLines > 0 && removedLines > 0) return `+${addedLines} / -${removedLines}`;
  if (addedLines > 0) return `+${addedLines}`;
  if (removedLines > 0) return `-${removedLines}`;
  return "+0";
}

function sanitizePresentPath(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 180);
}

export interface CreateWorkspaceCodeToolsInput {
  conversationId: string;
  title?: string | null;
  store: WorkspaceCodeStore;
  onPatchActivity?: (event: UnifiedAdditiveActivityEvent) => void;
  onWorkspaceEntered?: (info: {
    title: string;
    stack: string | null;
    summary: string | null;
    fileCount: number;
  }) => void;
  newCallId?: () => string;
}

/**
 * Builds the real multi-file Code Workspace tools (`enter_code_workspace` +
 * `workspace_*`) for a unified turn.
 * All mutations serialize through a turn-local queue and persist immutable
 * `PatchSession` revisions while streaming structured `patch` activity events.
 */
export function createWorkspaceCodeTools(input: CreateWorkspaceCodeToolsInput): NativeChatTool[] {
  let callCounter = 0;
  const issueCallId = input.newCallId ?? (() => `wsc_${Date.now().toString(36)}_${++callCounter}`);
  let cachedSession: PatchSession | null | undefined = undefined;
  let preferredTitle: string | null = input.title ?? null;
  let queue: Promise<void> = Promise.resolve();

  const runSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn, fn);
    queue = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const ensureLoaded = async (): Promise<PatchSession | null> => {
    if (cachedSession !== undefined) return cachedSession;
    cachedSession = await input.store.load();
    return cachedSession;
  };

  const emitPatch = (params: {
    callId: string;
    toolName: "workspace_write_file" | "workspace_edit_file" | "workspace_delete_file";
    session: PatchSession;
    path: string;
    change: "add" | "modify" | "delete";
    diff: string;
    additions: number;
    deletions: number;
    content?: string;
    language?: string | null;
  }) => {
    const operation: "create" | "modify" | "delete" =
      params.change === "add" ? "create" : params.change === "delete" ? "delete" : "modify";
    const verb = operation === "create" ? "Created" : operation === "delete" ? "Deleted" : "Modified";
    const deltaText = formatLineDelta(params.additions, params.deletions);
    const title = `${verb} ${params.path} (${deltaText})`;
    const status = operation === "create" ? "created" : operation === "delete" ? "deleted" : "modified";
    input.onPatchActivity?.({
      kind: "tool",
      title,
      detail: `${deltaText} · v${params.session.currentVersion}`,
      patch: {
        callId: params.callId,
        sessionId: params.session.artifactId ?? params.session.id,
        title: params.session.title,
        version: params.session.currentVersion,
        files: [
          {
            path: params.path,
            change: params.change,
            operation,
            diff: params.diff.slice(0, 12_000),
            additions: params.additions,
            deletions: params.deletions,
            addedLines: params.additions,
            removedLines: params.deletions,
            ...(params.content !== undefined ? { content: params.content } : {}),
            ...(params.language !== undefined ? { language: params.language } : {}),
          },
        ],
      },
      workspaceStep: {
        id: params.callId,
        callId: params.callId,
        toolName: params.toolName,
        operation,
        status,
        label: title,
        path: params.path,
        addedLines: params.additions,
        removedLines: params.deletions,
        detail: `v${params.session.currentVersion}`,
      },
    });
  };

  const enterTool: NativeChatTool = {
    tool: {
      type: "function",
      function: {
        name: "enter_code_workspace",
        description:
          "Switch this conversation into multi-file Code Workspace mode (Files, Diff, 1-click Rollback, and Live Preview) before creating or editing a real multi-file website, web app, dashboard, or codebase. Follow immediately with workspace_write_file / workspace_edit_file calls.",
        parameters: WORKSPACE_CODE_TOOL_SCHEMAS.enter_code_workspace as unknown as Record<string, unknown>,
      },
    },
    label: "Open Code Workspace",
    access: "write",
    canonical: "run_code",
    timeoutMs: WORKSPACE_TOOL_TIMEOUT_MS,
    dedupe: false,
    present: (args) => ({ action: "open", title: sanitizePresentPath(args.title) }),
    async execute(args, _signal, opts) {
      opts?.onAuthorized?.();
      return runSerialized(async () => {
        const rawTitle = typeof args.title === "string" ? args.title.replace(/[\r\n\u0000-\u001f\u007f]+/g, " ").trim() : "";
        if (!rawTitle) {
          const err = "Missing required string parameter 'title'.";
          return { ok: false, text: err, body: err, status: "failed", error: { code: "invalid_args" } };
        }
        const title = rawTitle.slice(0, 80);
        const stack =
          typeof args.stack === "string" && args.stack.trim() ? args.stack.trim().slice(0, 80) : null;
        const summary =
          typeof args.summary === "string" && args.summary.trim() ? args.summary.trim().slice(0, 220) : null;
        preferredTitle = title;

        const session = await ensureLoaded();
        const existingPaths = Object.keys(session?.workingFiles ?? {}).sort();
        input.onWorkspaceEntered?.({
          title,
          stack,
          summary,
          fileCount: existingPaths.length,
        });

        const text =
          existingPaths.length > 0
            ? `Code Workspace "${title}" is active (${existingPaths.length} existing ${existingPaths.length === 1 ? "file" : "files"}: ${existingPaths.slice(0, 12).join(", ")}). Use workspace_read_file, workspace_write_file, or workspace_edit_file to build and modify the project.`
            : `Code Workspace "${title}" is ready${stack ? ` (${stack})` : ""}. Now create the project files with workspace_write_file (e.g. index.html, styles/main.css, src/app.js or src/App.tsx).`;
        return { ok: true, text, body: text };
      });
    },
  };

  const listTool: NativeChatTool = {
    tool: {
      type: "function",
      function: {
        name: "workspace_list_files",
        description:
          "List all files currently in this conversation's multi-file Code project workspace, including line counts, byte sizes, and current revision version.",
        parameters: WORKSPACE_CODE_TOOL_SCHEMAS.workspace_list_files as unknown as Record<string, unknown>,
      },
    },
    label: "List workspace files",
    access: "read",
    canonical: "run_code",
    timeoutMs: WORKSPACE_TOOL_TIMEOUT_MS,
    dedupe: false,
    present: () => ({ action: "list" }),
    async execute(_args, _signal, opts) {
      opts?.onAuthorized?.();
      return runSerialized(async () => {
        const session = await ensureLoaded();
        const files = session?.workingFiles ?? {};
        const paths = Object.keys(files).sort();
        if (paths.length === 0) {
          const msg = "Workspace is currently empty (0 files). Use workspace_write_file to create project files.";
          return { ok: true, text: msg, body: msg };
        }
        const rows = paths.map((p) => {
          const f = files[p];
          const lines = f.content === "" ? 0 : f.content.split("\n").length;
          return `- ${p} (${lines} lines, ${f.content.length} chars${f.language ? `, ${f.language}` : ""})`;
        });
        const header = `Workspace "${session!.title}" (v${session!.currentVersion}, ${paths.length} ${paths.length === 1 ? "file" : "files"}):`;
        const text = `${header}\n${rows.join("\n")}`;
        return { ok: true, text, body: text };
      });
    },
  };

  const readTool: NativeChatTool = {
    tool: {
      type: "function",
      function: {
        name: "workspace_read_file",
        description:
          "Read the contents of a file from this conversation's multi-file Code project workspace by relative path.",
        parameters: WORKSPACE_CODE_TOOL_SCHEMAS.workspace_read_file as unknown as Record<string, unknown>,
      },
    },
    label: "Read workspace file",
    access: "read",
    canonical: "run_code",
    timeoutMs: WORKSPACE_TOOL_TIMEOUT_MS,
    dedupe: false,
    present: (args) => ({ action: "read", path: sanitizePresentPath(args.path) }),
    async execute(args, _signal, opts) {
      opts?.onAuthorized?.();
      return runSerialized(async () => {
        const safePath = sanitizeWorkspacePath(typeof args.path === "string" ? args.path : "");
        if (!safePath) {
          const err = "Invalid path. Provide a clean relative path without '..', leading '/', or drive letters.";
          return { ok: false, text: err, body: err, status: "failed", error: { code: "invalid_args" } };
        }
        const session = await ensureLoaded();
        const file = session?.workingFiles[safePath];
        if (!file) {
          const available = Object.keys(session?.workingFiles ?? {}).sort();
          const hint = available.length > 0 ? ` Available files: ${available.join(", ")}` : " Workspace is empty.";
          const err = `File not found: ${safePath}.${hint}`;
          return { ok: false, text: err, body: err, status: "failed", error: { code: "tool_error" } };
        }
        const lines = file.content.split("\n");
        const rawStart = typeof args.start_line === "number" && Number.isFinite(args.start_line) ? Math.floor(args.start_line) : 1;
        const rawEnd = typeof args.end_line === "number" && Number.isFinite(args.end_line) ? Math.floor(args.end_line) : lines.length;
        const start = Math.max(1, Math.min(lines.length, rawStart));
        const end = Math.max(start, Math.min(lines.length, rawEnd));
        const numbered = lines
          .slice(start - 1, end)
          .map((line, i) => `${start + i} | ${line}`)
          .join("\n");
        const text = `File: ${safePath} (lines ${start}-${end} of ${lines.length})\n${numbered}`;
        input.onPatchActivity?.({
          kind: "tool",
          title: `Read ${safePath}`,
          detail: `lines ${start}-${end} of ${lines.length}`,
          workspaceStep: {
            id: issueCallId(),
            toolName: "workspace_read_file",
            operation: "read",
            status: "read",
            label: `Read ${safePath}`,
            path: safePath,
            detail: `lines ${start}-${end} of ${lines.length}`,
          },
        });
        return { ok: true, text, body: text };
      });
    },
  };

  const writeTool: NativeChatTool = {
    tool: {
      type: "function",
      function: {
        name: "workspace_write_file",
        description:
          "Create or overwrite a file in this conversation's multi-file Code project workspace. Persists a reversible PatchSession revision and opens the live Code Workspace pane (Files, Diff, Rollback, Live Preview).",
        parameters: WORKSPACE_CODE_TOOL_SCHEMAS.workspace_write_file as unknown as Record<string, unknown>,
      },
    },
    label: "Write workspace file",
    access: "write",
    canonical: "run_code",
    timeoutMs: WORKSPACE_TOOL_TIMEOUT_MS,
    dedupe: false,
    present: (args) => ({ action: "write", path: sanitizePresentPath(args.path) }),
    async execute(args, _signal, opts) {
      opts?.onAuthorized?.();
      return runSerialized(async () => {
        const safePath = sanitizeWorkspacePath(typeof args.path === "string" ? args.path : "");
        if (!safePath) {
          const err = "Invalid path. Provide a clean relative path without '..', leading '/', or drive letters.";
          return { ok: false, text: err, body: err, status: "failed", error: { code: "invalid_args" } };
        }
        if (typeof args.content !== "string") {
          const err = "Missing required string parameter 'content'.";
          return { ok: false, text: err, body: err, status: "failed", error: { code: "invalid_args" } };
        }
        if (args.content.length > WORKSPACE_MAX_FILE_CHARS) {
          const err = `File content exceeds maximum size of ${WORKSPACE_MAX_FILE_CHARS} characters.`;
          return { ok: false, text: err, body: err, status: "failed", error: { code: "too_large" } };
        }

        const current = await ensureLoaded();
        const prevFiles = current ? cloneSnapshots(current.workingFiles) : {};
        const existed = Boolean(prevFiles[safePath]);
        if (!existed && Object.keys(prevFiles).length >= WORKSPACE_MAX_FILES) {
          const err = `Workspace file limit reached (${WORKSPACE_MAX_FILES} files). Delete or consolidate files first.`;
          return { ok: false, text: err, body: err, status: "failed", error: { code: "budget" } };
        }

        const language = inferLanguageFromPath(
          safePath,
          typeof args.language === "string" ? args.language : prevFiles[safePath]?.language ?? null,
        );
        const nextFiles = {
          ...prevFiles,
          [safePath]: makeFileSnapshot(safePath, args.content, language),
        };
        const diff = buildMultiFileDiff(prevFiles, nextFiles);
        const change: "add" | "modify" = existed ? "modify" : "add";
        const summary =
          typeof args.summary === "string" && args.summary.trim()
            ? args.summary.trim().slice(0, 220)
            : `${existed ? "Updated" : "Created"} ${safePath}`;
        const title = inferProjectTitle(nextFiles, current?.title ?? preferredTitle);

        let persisted: PatchSession;
        try {
          persisted = await input.store.save({ current, title, summary, files: nextFiles });
        } catch (error) {
          const msg = error instanceof Error ? error.message : "Could not save workspace file.";
          return { ok: false, text: msg, body: msg, status: "failed", error: { code: "tool_error" } };
        }
        cachedSession = persisted;

        const callId = issueCallId();
        emitPatch({
          callId,
          toolName: "workspace_write_file",
          session: persisted,
          path: safePath,
          change,
          diff: diff.unifiedDiff,
          additions: diff.stats.added,
          deletions: diff.stats.removed,
          content: args.content,
          language,
        });

        const lineCount = args.content === "" ? 0 : args.content.split("\n").length;
        const text = `${existed ? "Updated" : "Created"} ${safePath} (${lineCount} lines, +${diff.stats.added} −${diff.stats.removed}) · workspace v${persisted.currentVersion} (${Object.keys(persisted.workingFiles).length} total files).`;
        return { ok: true, text, body: text };
      });
    },
  };

  const editTool: NativeChatTool = {
    tool: {
      type: "function",
      function: {
        name: "workspace_edit_file",
        description:
          "Make a targeted search-and-replace edit in an existing file of this conversation's Code project workspace. Persists a new reversible PatchSession revision with unified diff.",
        parameters: WORKSPACE_CODE_TOOL_SCHEMAS.workspace_edit_file as unknown as Record<string, unknown>,
      },
    },
    label: "Edit workspace file",
    access: "write",
    canonical: "run_code",
    timeoutMs: WORKSPACE_TOOL_TIMEOUT_MS,
    dedupe: false,
    present: (args) => ({ action: "edit", path: sanitizePresentPath(args.path) }),
    async execute(args, _signal, opts) {
      opts?.onAuthorized?.();
      return runSerialized(async () => {
        const safePath = sanitizeWorkspacePath(typeof args.path === "string" ? args.path : "");
        if (!safePath) {
          const err = "Invalid path. Provide a clean relative path without '..', leading '/', or drive letters.";
          return { ok: false, text: err, body: err, status: "failed", error: { code: "invalid_args" } };
        }
        const oldStr = typeof args.old_string === "string" ? args.old_string : "";
        const newStr = typeof args.new_string === "string" ? args.new_string : null;
        if (!oldStr || newStr === null) {
          const err = "Both non-empty 'old_string' and string 'new_string' are required.";
          return { ok: false, text: err, body: err, status: "failed", error: { code: "invalid_args" } };
        }

        const current = await ensureLoaded();
        const existing = current?.workingFiles[safePath];
        if (!current || !existing) {
          const err = `Cannot edit '${safePath}': file does not exist. Use workspace_list_files or workspace_write_file first.`;
          return { ok: false, text: err, body: err, status: "failed", error: { code: "tool_error" } };
        }

        const replaceAll = args.replace_all === true;
        const firstIdx = existing.content.indexOf(oldStr);
        if (firstIdx === -1) {
          const err = `old_string was not found in ${safePath}. Read the file first with workspace_read_file to verify exact text.`;
          return { ok: false, text: err, body: err, status: "failed", error: { code: "tool_error" } };
        }
        if (!replaceAll && existing.content.indexOf(oldStr, firstIdx + oldStr.length) !== -1) {
          const err = `old_string matches multiple places in ${safePath}. Provide more surrounding context or pass replace_all: true.`;
          return { ok: false, text: err, body: err, status: "failed", error: { code: "invalid_args" } };
        }

        const updatedContent = replaceAll
          ? existing.content.split(oldStr).join(newStr)
          : `${existing.content.slice(0, firstIdx)}${newStr}${existing.content.slice(firstIdx + oldStr.length)}`;
        if (updatedContent.length > WORKSPACE_MAX_FILE_CHARS) {
          const err = `Edited file exceeds maximum size of ${WORKSPACE_MAX_FILE_CHARS} characters.`;
          return { ok: false, text: err, body: err, status: "failed", error: { code: "too_large" } };
        }

        const prevFiles = cloneSnapshots(current.workingFiles);
        const language = existing.language ?? inferLanguageFromPath(safePath);
        const nextFiles = {
          ...prevFiles,
          [safePath]: makeFileSnapshot(safePath, updatedContent, language),
        };
        const diff = buildMultiFileDiff(prevFiles, nextFiles);
        const summary =
          typeof args.summary === "string" && args.summary.trim()
            ? args.summary.trim().slice(0, 220)
            : `Edited ${safePath}`;
        const title = inferProjectTitle(nextFiles, current.title);

        let persisted: PatchSession;
        try {
          persisted = await input.store.save({ current, title, summary, files: nextFiles });
        } catch (error) {
          const msg = error instanceof Error ? error.message : "Could not save workspace edit.";
          return { ok: false, text: msg, body: msg, status: "failed", error: { code: "tool_error" } };
        }
        cachedSession = persisted;

        const callId = issueCallId();
        emitPatch({
          callId,
          toolName: "workspace_edit_file",
          session: persisted,
          path: safePath,
          change: "modify",
          diff: diff.unifiedDiff,
          additions: diff.stats.added,
          deletions: diff.stats.removed,
          content: updatedContent,
          language,
        });

        const text = `Edited ${safePath} (+${diff.stats.added} −${diff.stats.removed}) · workspace v${persisted.currentVersion}.`;
        return { ok: true, text, body: text };
      });
    },
  };

  const deleteTool: NativeChatTool = {
    tool: {
      type: "function",
      function: {
        name: "workspace_delete_file",
        description:
          "Delete a file from this conversation's Code project workspace. Persists a reversible PatchSession revision so the deletion can be rolled back in one click.",
        parameters: WORKSPACE_CODE_TOOL_SCHEMAS.workspace_delete_file as unknown as Record<string, unknown>,
      },
    },
    label: "Delete workspace file",
    access: "write",
    canonical: "run_code",
    timeoutMs: WORKSPACE_TOOL_TIMEOUT_MS,
    dedupe: false,
    present: (args) => ({ action: "delete", path: sanitizePresentPath(args.path) }),
    async execute(args, _signal, opts) {
      opts?.onAuthorized?.();
      return runSerialized(async () => {
        const safePath = sanitizeWorkspacePath(typeof args.path === "string" ? args.path : "");
        if (!safePath) {
          const err = "Invalid path. Provide a clean relative path without '..', leading '/', or drive letters.";
          return { ok: false, text: err, body: err, status: "failed", error: { code: "invalid_args" } };
        }
        const current = await ensureLoaded();
        if (!current || !current.workingFiles[safePath]) {
          const err = `File not found in workspace: ${safePath}.`;
          return { ok: false, text: err, body: err, status: "failed", error: { code: "tool_error" } };
        }
        const prevFiles = cloneSnapshots(current.workingFiles);
        const nextFiles = cloneSnapshots(current.workingFiles);
        delete nextFiles[safePath];
        const diff = buildMultiFileDiff(prevFiles, nextFiles);
        const summary =
          typeof args.summary === "string" && args.summary.trim()
            ? args.summary.trim().slice(0, 220)
            : `Deleted ${safePath}`;
        const title = inferProjectTitle(nextFiles, current.title);

        let persisted: PatchSession;
        try {
          persisted = await input.store.save({ current, title, summary, files: nextFiles });
        } catch (error) {
          const msg = error instanceof Error ? error.message : "Could not save workspace deletion.";
          return { ok: false, text: msg, body: msg, status: "failed", error: { code: "tool_error" } };
        }
        cachedSession = persisted;

        const callId = issueCallId();
        emitPatch({
          callId,
          toolName: "workspace_delete_file",
          session: persisted,
          path: safePath,
          change: "delete",
          diff: diff.unifiedDiff,
          additions: diff.stats.added,
          deletions: diff.stats.removed,
        });

        const text = `Deleted ${safePath} (−${diff.stats.removed}) · workspace v${persisted.currentVersion} (${Object.keys(persisted.workingFiles).length} remaining files).`;
        return { ok: true, text, body: text };
      });
    },
  };

  return [enterTool, listTool, readTool, writeTool, editTool, deleteTool];
}
