/**
 * Pure code-block extraction, unified diff construction, and selective hunk
 * application/reversion for Phase 2 reversible patch sessions.
 *
 * Pure module (zero DOM, zero Node-only/server-only imports) so it runs
 * identically in browser components, API routes, and unit tests.
 */

import { diffLines, unifiedDiff } from "@/lib/line-diff";
import { parseUnifiedDiff, type DiffFile, type DiffHunk } from "@/lib/code-v2/diff";
import { fenceFilename } from "@/lib/markdown-fence";

export interface ExtractedCodeBlock {
  blockIndex: number;
  language: string;
  filename: string | null;
  inferredPath: string;
  code: string;
  isDiff: boolean;
}

export interface FileSnapshotLike {
  path: string;
  language?: string | null;
  content: string;
}

const EXT_BY_LANG: Record<string, string> = {
  ts: "ts",
  typescript: "ts",
  tsx: "tsx",
  js: "js",
  javascript: "js",
  jsx: "jsx",
  mjs: "mjs",
  cjs: "cjs",
  py: "py",
  python: "py",
  rb: "rb",
  ruby: "rb",
  go: "go",
  rs: "rs",
  rust: "rs",
  swift: "swift",
  kt: "kt",
  kotlin: "kt",
  java: "java",
  c: "c",
  cpp: "cpp",
  "c++": "cpp",
  cs: "cs",
  csharp: "cs",
  php: "php",
  sh: "sh",
  bash: "sh",
  zsh: "sh",
  shell: "sh",
  ps1: "ps1",
  powershell: "ps1",
  json: "json",
  jsonc: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  html: "html",
  xml: "xml",
  svg: "svg",
  css: "css",
  scss: "scss",
  sql: "sql",
  md: "md",
  markdown: "md",
  mermaid: "mmd",
  prisma: "prisma",
  dockerfile: "Dockerfile",
  graphql: "graphql",
  txt: "txt",
  text: "txt",
  plaintext: "txt",
};

/**
 * Validate and normalize a workspace-relative path. Rejects path traversal
 * (`..`), absolute POSIX/UNC paths, Windows drive letters, NUL bytes, and
 * control characters so promoted/patched paths can never escape a workspace.
 */
export function sanitizeWorkspacePath(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/\\/g, "/");
  if (!trimmed || trimmed.length > 512) return null;
  if (/[\x00-\x1f]/.test(trimmed)) return null;
  if (trimmed.startsWith("/") || /^[A-Za-z]:/.test(trimmed)) return null;
  const cleaned = trimmed.replace(/^\.\//, "").replace(/\/{2,}/g, "/").replace(/\/$/, "");
  if (!cleaned) return null;
  const segments = cleaned.split("/");
  if (segments.some((seg) => seg === "" || seg === "." || seg === "..")) return null;
  return cleaned;
}

/** Deterministic FNV-1a 64-bit-ish hex checksum for snapshot comparison (isomorphic, zero deps). */
export function computeContentChecksum(content: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < content.length; i++) {
    const ch = content.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}`;
}

export function extensionForFenceLang(lang: string | null | undefined): string {
  const key = (lang ?? "").trim().toLowerCase();
  if (!key) return "txt";
  return EXT_BY_LANG[key] ?? (/^[a-z0-9]{1,8}$/.test(key) ? key : "txt");
}

export function inferPathForCodeBlock(
  language: string | null | undefined,
  filename: string | null | undefined,
  index: number,
  usedPaths?: ReadonlySet<string>
): string {
  const safeExplicit = filename ? sanitizeWorkspacePath(filename) : null;
  let candidate = safeExplicit;
  if (!candidate) {
    const ext = extensionForFenceLang(language);
    if (ext === "Dockerfile") {
      candidate = index === 0 ? "Dockerfile" : `Dockerfile.${index + 1}`;
    } else {
      const base = index === 0 ? "snippet" : `snippet-${index + 1}`;
      candidate = `${base}.${ext}`;
    }
  }
  if (!usedPaths || !usedPaths.has(candidate)) return candidate;
  const dot = candidate.lastIndexOf(".");
  const stem = dot > 0 ? candidate.slice(0, dot) : candidate;
  const ext = dot > 0 ? candidate.slice(dot) : "";
  let n = 2;
  while (usedPaths.has(`${stem}-${n}${ext}`)) n++;
  return `${stem}-${n}${ext}`;
}

/**
 * Extract all fenced code blocks from markdown prose in document order.
 * Supports CommonMark backtick/tilde fences, `lang:path/to/file`, and
 * `title="path"` / `file="path"` info strings.
 */
export function extractFencedCodeBlocks(markdown: string): ExtractedCodeBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: ExtractedCodeBlock[] = [];
  const usedPaths = new Set<string>();

  let fence: { char: string; length: number; lang: string; filename: string | null; lines: string[] } | null = null;

  for (const line of lines) {
    if (!fence) {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (!open) continue;
      const marker = open[1];
      const info = open[2].trim();
      if (marker[0] === "`" && info.includes("`")) continue;
      const firstSpace = info.search(/\s/);
      const rawLangToken = firstSpace === -1 ? info : info.slice(0, firstSpace);
      const rawMeta = firstSpace === -1 ? "" : info.slice(firstSpace + 1).trim();

      let lang = rawLangToken;
      let explicitFile = fenceFilename(rawMeta) ?? null;
      if (rawLangToken.includes(":")) {
        const at = rawLangToken.indexOf(":");
        lang = rawLangToken.slice(0, at);
        const colonPath = rawLangToken.slice(at + 1).trim();
        if (colonPath && !explicitFile) explicitFile = colonPath;
      }
      fence = {
        char: marker[0],
        length: marker.length,
        lang: lang.trim(),
        filename: explicitFile ? sanitizeWorkspacePath(explicitFile) : null,
        lines: [],
      };
      continue;
    }

    const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
    if (close && close[1][0] === fence.char && close[1].length >= fence.length) {
      const code = fence.lines.join("\n");
      const lower = fence.lang.toLowerCase();
      const isDiff = lower === "diff" || lower === "patch";
      const inferredPath = inferPathForCodeBlock(fence.lang, fence.filename, blocks.length, usedPaths);
      usedPaths.add(inferredPath);
      blocks.push({
        blockIndex: blocks.length,
        language: fence.lang || "text",
        filename: fence.filename,
        inferredPath,
        code,
        isDiff,
      });
      fence = null;
      continue;
    }

    fence.lines.push(line);
  }

  return blocks;
}

export interface MultiFileDiffResult {
  files: DiffFile[];
  unifiedDiff: string;
  stats: { added: number; removed: number; filesChanged: number };
}

/**
 * Compute structured per-file diffs and a combined unified patch between two
 * file snapshot maps. Unchanged files are omitted.
 */
export function buildMultiFileDiff(
  beforeFiles: Readonly<Record<string, FileSnapshotLike>>,
  afterFiles: Readonly<Record<string, FileSnapshotLike>>
): MultiFileDiffResult {
  const allPaths = [...new Set([...Object.keys(beforeFiles), ...Object.keys(afterFiles)])].sort();
  const parsedFiles: DiffFile[] = [];
  const patches: string[] = [];
  let added = 0;
  let removed = 0;

  for (const path of allPaths) {
    const before = beforeFiles[path];
    const after = afterFiles[path];
    const beforeText = before?.content ?? "";
    const afterText = after?.content ?? "";
    if (before && after && beforeText === afterText) continue;

    const change: DiffFile["change"] = !before ? "add" : !after ? "delete" : "modify";
    const aLabel = change === "add" ? "/dev/null" : `a/${path}`;
    const bLabel = change === "delete" ? "/dev/null" : `b/${path}`;
    const rawDiff = unifiedDiff(beforeText, afterText, aLabel, bLabel);
    const headerLines = [`diff --git a/${path} b/${path}`];
    if (change === "add") headerLines.push("new file mode 100644");
    if (change === "delete") headerLines.push("deleted file mode 100644");
    const fullPatch = `${headerLines.join("\n")}\n${rawDiff}`;
    patches.push(fullPatch);

    const parsed = parseUnifiedDiff(fullPatch, path)[0];
    if (parsed) {
      parsed.change = change;
      parsedFiles.push(parsed);
      added += parsed.additions;
      removed += parsed.deletions;
    } else {
      const lineDiff = diffLines(beforeText, afterText);
      const fileAdded = lineDiff.filter((l) => l.type === "added").length;
      const fileRemoved = lineDiff.filter((l) => l.type === "removed").length;
      parsedFiles.push({
        path,
        change,
        hunks: [],
        additions: fileAdded,
        deletions: fileRemoved,
      });
      added += fileAdded;
      removed += fileRemoved;
    }
  }

  return {
    files: parsedFiles,
    unifiedDiff: patches.join("\n"),
    stats: { added, removed, filesChanged: parsedFiles.length },
  };
}

/**
 * Reconstruct a single file's content from `baseContent` by applying only the
 * non-reverted hunks of `diffFile`. Reverted hunks stay at `baseContent`.
 *
 * Applied in reverse old-line order so earlier line numbers never shift while
 * splicing later hunks.
 */
export function applyHunkDecisionsToFile(
  baseContent: string,
  diffFile: DiffFile,
  decisions: Readonly<Record<string, "kept" | "reverted">>
): string {
  if (diffFile.hunks.length === 0) return baseContent;
  const keptHunks = diffFile.hunks.filter((h) => decisions[h.id] !== "reverted");
  if (keptHunks.length === 0) return baseContent;

  const baseLines = baseContent === "" ? [] : baseContent.replace(/\r\n/g, "\n").split("\n");
  const ordered = [...keptHunks].sort((a, b) => b.oldStart - a.oldStart);

  for (const hunk of ordered) {
    const replacement = hunkReplacementLines(hunk);
    // oldLines === 0 means a pure insertion after line `oldStart` (0 = before line 1).
    const startIdx = hunk.oldLines === 0 ? Math.min(baseLines.length, hunk.oldStart) : Math.max(0, hunk.oldStart - 1);
    const deleteCount = hunk.oldLines;
    baseLines.splice(startIdx, deleteCount, ...replacement);
  }

  return baseLines.join("\n");
}

function hunkReplacementLines(hunk: DiffHunk): string[] {
  const out: string[] = [];
  for (const line of hunk.lines) {
    if (line.kind === "context" || line.kind === "add") {
      out.push(line.text);
    }
  }
  return out;
}

/**
 * Apply (or reverse-apply) a single-file unified diff onto `source`.
 * Verifies every context/deleted anchor line before mutating so stale or
 * mismatched patches fail honestly instead of corrupting the file.
 */
export function applyUnifiedPatchToText(
  source: string,
  patch: string,
  options: { reverse?: boolean } = {}
): { ok: true; content: string } | { ok: false; error: string } {
  const parsed = parseUnifiedDiff(patch, "file")[0];
  if (!parsed || parsed.hunks.length === 0) {
    return { ok: false, error: "Patch contains no valid hunks." };
  }
  const reverse = Boolean(options.reverse);
  const lines = source === "" ? [] : source.replace(/\r\n/g, "\n").split("\n");

  const hunks = [...parsed.hunks].sort((a, b) =>
    reverse ? b.newStart - a.newStart : b.oldStart - a.oldStart
  );

  for (const hunk of hunks) {
    const expected: string[] = [];
    const replacement: string[] = [];
    for (const line of hunk.lines) {
      if (line.kind === "context") {
        expected.push(line.text);
        replacement.push(line.text);
      } else if (line.kind === "del") {
        if (reverse) replacement.push(line.text);
        else expected.push(line.text);
      } else if (line.kind === "add") {
        if (reverse) expected.push(line.text);
        else replacement.push(line.text);
      }
    }

    const startLine = reverse ? hunk.newStart : hunk.oldStart;
    const expectedCount = expected.length;
    const startIdx = expectedCount === 0 ? Math.min(lines.length, startLine) : Math.max(0, startLine - 1);

    for (let i = 0; i < expected.length; i++) {
      if (lines[startIdx + i] !== expected[i]) {
        return {
          ok: false,
          error: `Hunk ${hunk.header} does not match current content at line ${startIdx + i + 1}.`,
        };
      }
    }

    lines.splice(startIdx, expectedCount, ...replacement);
  }

  return { ok: true, content: lines.join("\n") };
}
