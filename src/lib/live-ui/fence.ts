/**
 * The fence names that open a Live UI view or sandboxed HTML escape hatch.
 * Its own tiny module so the chat's markdown renderer can recognise fences
 * without importing the parser or compiler, which load lazily with the view.
 */
export const LIVE_UI_FENCES = ["live-ui", "intelligent-ui", "live", "juno-live"] as const;
export const LIVE_HTML_FENCES = ["live-html", "live-app"] as const;

export function isLiveUIFence(lang: string | null | undefined): boolean {
  return !!lang && (LIVE_UI_FENCES as readonly string[]).includes(lang.trim().toLowerCase());
}

export function isLiveHtmlFence(lang: string | null | undefined): boolean {
  return !!lang && (LIVE_HTML_FENCES as readonly string[]).includes(lang.trim().toLowerCase());
}

export type LiveFormatKind = "json" | "mdx";

/**
 * Auto-detect whether a `live-ui` / `intelligent-ui` block carries the classic
 * declarative JSON spec or the MDX+JSX+JS inference format.
 *
 * Existing JSON specs always begin with `{` (after optional whitespace). Any
 * block starting with `---js`, `const `, Markdown headings/prose, or a JSX tag
 * `<Stack>` / `<Card>` compiles via the MDX streaming compiler.
 */
export function detectLiveFormat(source: string): LiveFormatKind {
  const trimmed = source.trimStart();
  if (!trimmed) return "json";
  if (trimmed.startsWith("{")) return "json";
  return "mdx";
}
