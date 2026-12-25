/**
 * Narrow, Strongly-Typed Host Bridge for Intelligent Live UI.
 *
 * All interactions between a sandboxed Live UI widget (MDX runtime or
 * `live-html` iframe) and the host Alevr application pass through this single
 * chokepoint:
 *
 * - `sendPrompt`: requires an explicit user gesture; bounded <= 2,000 chars;
 *   strips ASCII control characters so widgets cannot forge protocol lines.
 * - `copy`: bounded <= 32,000 chars.
 * - `saveArtifact` / `promoteToWorkspace`: promotes to a real owned Artifact
 *   via `POST /api/artifacts/promote` (validating title/type/content size).
 * - `serverAction`: strictly allowlisted action names ONLY (`save_state`,
 *   `load_state`, `resolve_media`). Arbitrary endpoints, methods, or URLs are
 *   unconditionally refused and logged to `blockedAttempts`.
 */

export const HOST_BRIDGE_LIMITS = {
  maxPromptChars: 2_000,
  maxCopyChars: 32_000,
  maxArtifactChars: 64_000,
  maxTitleChars: 160,
} as const;

export const ALLOWED_SERVER_ACTIONS = ["save_state", "load_state", "resolve_media"] as const;
export type AllowedServerAction = (typeof ALLOWED_SERVER_ACTIONS)[number];

const ALLOWED_ACTION_SET: ReadonlySet<string> = new Set(ALLOWED_SERVER_ACTIONS);
const UNSAFE_URL_RE = /^(?:javascript|vbscript|file|blob|data):/i;

export interface HostBridgeBlockedEvent {
  action: string;
  reason: string;
  at: number;
}

export interface SaveArtifactPayload {
  title: string;
  content: string;
  artifactType: "MARKDOWN" | "HTML" | "CODE";
  language?: string;
  messageId?: string;
  conversationId?: string;
}

export interface LiveHostBridgeDeps {
  onPrompt?: (text: string) => void;
  onCopy?: (text: string) => Promise<boolean> | boolean;
  onSaveArtifact?: (payload: SaveArtifactPayload) => Promise<{ ok: boolean; artifactId?: string; error?: string }>;
  onPromoteToWorkspace?: (payload: SaveArtifactPayload) => void;
  onServerAction?: (action: AllowedServerAction, params: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown; error?: string }>;
  onBlocked?: (event: HostBridgeBlockedEvent) => void;
}

export interface LiveHostBridge {
  sendPrompt(text: string, opts: { userGesture: boolean }): { ok: boolean; error?: string };
  copy(text: string): Promise<{ ok: boolean; error?: string }>;
  saveArtifact(payload: SaveArtifactPayload, opts: { userGesture: boolean }): Promise<{ ok: boolean; artifactId?: string; error?: string }>;
  promoteToWorkspace(payload: SaveArtifactPayload, opts: { userGesture: boolean }): { ok: boolean; error?: string };
  serverAction(
    action: string,
    params: Record<string, unknown>,
    opts: { userGesture: boolean },
  ): Promise<{ ok: boolean; data?: unknown; error?: string }>;
  sanitizeHref(raw: string): string | null;
  getBlockedAttempts(): readonly HostBridgeBlockedEvent[];
}

function stripControlChars(s: string): string {
  return s.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "");
}

function sanitizeTitle(title: string): string {
  return stripControlChars(title).replace(/[\\/]+/g, "-").trim().slice(0, HOST_BRIDGE_LIMITS.maxTitleChars) || "Interactive view";
}

export function createLiveHostBridge(deps: LiveHostBridgeDeps = {}): LiveHostBridge {
  const blocked: HostBridgeBlockedEvent[] = [];

  const reject = (action: string, reason: string) => {
    const ev: HostBridgeBlockedEvent = { action, reason, at: Date.now() };
    blocked.push(ev);
    if (blocked.length > 100) blocked.shift();
    deps.onBlocked?.(ev);
    return { ok: false as const, error: reason };
  };

  return {
    sendPrompt(rawText, opts) {
      if (!opts.userGesture) return reject("sendPrompt", "Prompt send requires an explicit user gesture.");
      if (typeof rawText !== "string") return reject("sendPrompt", "Prompt must be text.");
      const text = stripControlChars(rawText).trim();
      if (!text) return reject("sendPrompt", "Prompt is empty.");
      if (text.length > HOST_BRIDGE_LIMITS.maxPromptChars) {
        return reject("sendPrompt", `Prompt exceeds ${HOST_BRIDGE_LIMITS.maxPromptChars} characters.`);
      }
      if (!deps.onPrompt) return reject("sendPrompt", "Prompt sending is unavailable on this surface.");
      deps.onPrompt(text);
      return { ok: true };
    },

    async copy(rawText) {
      if (typeof rawText !== "string") return reject("copy", "Copy payload must be text.");
      const text = rawText.slice(0, HOST_BRIDGE_LIMITS.maxCopyChars);
      if (deps.onCopy) {
        const ok = await deps.onCopy(text);
        return ok ? { ok: true } : { ok: false, error: "Clipboard write refused." };
      }
      if (typeof navigator !== "undefined" && navigator.clipboard) {
        try {
          await navigator.clipboard.writeText(text);
          return { ok: true };
        } catch {
          return { ok: false, error: "Clipboard unavailable." };
        }
      }
      return { ok: false, error: "Clipboard unavailable." };
    },

    async saveArtifact(payload, opts) {
      if (!opts.userGesture) return reject("saveArtifact", "Saving an artifact requires a user gesture.");
      if (!payload || typeof payload.content !== "string") return reject("saveArtifact", "Invalid artifact content.");
      if (payload.content.length > HOST_BRIDGE_LIMITS.maxArtifactChars) {
        return reject("saveArtifact", "Artifact content exceeds limit.");
      }
      if (!["MARKDOWN", "HTML", "CODE"].includes(payload.artifactType)) {
        return reject("saveArtifact", "Unsupported artifact type.");
      }
      const clean: SaveArtifactPayload = {
        ...payload,
        title: sanitizeTitle(payload.title),
      };
      if (deps.onSaveArtifact) {
        return deps.onSaveArtifact(clean);
      }
      if (typeof fetch !== "undefined") {
        try {
          const res = await fetch("/api/artifacts/promote", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: clean.title,
              content: clean.content,
              artifactType: clean.artifactType,
              language: clean.language ?? (clean.artifactType === "HTML" ? "html" : "markdown"),
              messageId: clean.messageId,
              conversationId: clean.conversationId,
            }),
          });
          if (!res.ok) return { ok: false, error: `Save failed (${res.status}).` };
          const data = (await res.json().catch(() => null)) as { artifact?: { id?: string } } | null;
          return { ok: true, artifactId: data?.artifact?.id };
        } catch {
          return { ok: false, error: "Could not reach server to save artifact." };
        }
      }
      return { ok: false, error: "Save unavailable." };
    },

    promoteToWorkspace(payload, opts) {
      if (!opts.userGesture) return reject("promoteToWorkspace", "Promoting requires a user gesture.");
      if (!payload || typeof payload.content !== "string" || payload.content.length > HOST_BRIDGE_LIMITS.maxArtifactChars) {
        return reject("promoteToWorkspace", "Invalid workspace promotion payload.");
      }
      if (!deps.onPromoteToWorkspace) return reject("promoteToWorkspace", "Workspace promotion unavailable.");
      deps.onPromoteToWorkspace({ ...payload, title: sanitizeTitle(payload.title) });
      return { ok: true };
    },

    async serverAction(action, params, opts) {
      if (!opts.userGesture && action !== "load_state") {
        return reject("serverAction", `Server action "${action}" requires a user gesture.`);
      }
      if (typeof action !== "string" || !ALLOWED_ACTION_SET.has(action)) {
        return reject("serverAction", `Blocked non-allowlisted server action "${String(action)}".`);
      }
      if (!params || typeof params !== "object" || Array.isArray(params)) {
        return reject("serverAction", "Server action parameters must be a plain object.");
      }
      if (!deps.onServerAction) return { ok: false, error: "Server action handler not configured." };
      return deps.onServerAction(action as AllowedServerAction, params);
    },

    sanitizeHref(raw) {
      if (typeof raw !== "string") return null;
      const trimmed = raw.trim();
      const normalized = trimmed.replace(/[\u0000-\u001f\u007f\s]+/g, "");
      if (!trimmed || UNSAFE_URL_RE.test(normalized)) {
        reject("sanitizeHref", `Blocked unsafe URL "${trimmed.slice(0, 60)}"`);
        return null;
      }
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
      } catch {
        // reject invalid URLs
      }
      reject("sanitizeHref", "URL must use http(s).");
      return null;
    },

    getBlockedAttempts() {
      return [...blocked];
    },
  };
}
