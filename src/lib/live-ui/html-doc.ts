/**
 * Builds the zero-network sandboxed HTML document for Alevr's `live-html` /
 * `live-app` escape hatch (complex Canvas 2D / WebGL / Web Audio / physics
 * mini-apps that outgrow declarative MDX primitives).
 *
 * Security invariants (enforced by tests/sandbox-origin.test.ts,
 * tests/sandbox-security.test.ts, and tests/live-ui-redteam.test.ts):
 * - Always rendered inside `SandboxDocumentFrame` -> `/sandbox/v1/[profile]`
 *   (opaque origin, NO `srcDoc`, NO `allow-same-origin`, NO `allow-top-navigation`).
 * - Strict CSP meta placed FIRST in `<head>` with `connect-src 'none'`,
 *   `frame-src 'none'`, `form-action 'none'`, `base-uri 'none'`,
 *   `object-src 'none'`, `default-src 'none'` — ZERO network exfiltration!
 * - Strips `<meta http-equiv="refresh">` and `<base>` tags from author HTML.
 * - Injects Alevr's Phase 1 design tokens (`--surface-0..4`, `--border-hairline`,
 *   `--border-subtle`, typography, `color-scheme`) so the widget looks native.
 */

import type { SandboxProfile } from "@/lib/sandbox-policy";

export const LIVE_HTML_SIZE_MESSAGE = "juno:live-html-size";
export const LIVE_HTML_PROMPT_MESSAGE = "juno:live-html-prompt";
export const LIVE_HTML_COPY_MESSAGE = "juno:live-html-copy";
export const LIVE_HTML_STATE_MESSAGE = "juno:live-html-state";
export const LIVE_HTML_VISIBILITY_MESSAGE = "juno:live-html-visibility";

export const LIVE_HTML_MAX_CHARS = 32_000;

export interface LiveHtmlTheme {
  dark: boolean;
  surface0: string;
  surface1: string;
  surface2: string;
  surface3: string;
  foreground: string;
  mutedForeground: string;
  borderHairline: string;
  borderSubtle: string;
  presence: string;
}

export const DEFAULT_LIVE_HTML_THEME: LiveHtmlTheme = {
  dark: false,
  surface0: "216 14% 95.5%",
  surface1: "240 20% 99%",
  surface2: "0 0% 100%",
  surface3: "218 14% 96.4%",
  foreground: "216 9% 11%",
  mutedForeground: "217.5 3.7% 42.3%",
  borderHairline: "220 9% 11% / 0.065",
  borderSubtle: "220 9% 11% / 0.105",
  presence: "229.2 63.4% 48.2%",
};

/**
 * Strict zero-egress CSP for inline HTML escape-hatch widgets.
 * Inline `<script>` & `<style>` work for local Canvas/WebGL/Audio/DOM inside
 * the opaque origin, while ALL network requests, external scripts, frames,
 * forms, and plugins are blocked.
 */
export function liveHtmlCsp(profile: SandboxProfile): string {
  if (profile === "static") {
    return "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
  }
  return "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
}

/** Strip tags that could navigate or redirect a sandboxed document without JS. */
function neutralizeNavigationMarkup(html: string): string {
  return html
    .replace(/<meta\b[^>]*http-equiv\s*=\s*["']?refresh["']?[^>]*>/gi, "")
    .replace(/<base\b[^>]*>/gi, "");
}

function safeCssToken(val: string, fallback: string): string {
  return /^[0-9.\s%deg/,-]+$/i.test(val.trim()) ? val.trim() : fallback;
}

/**
 * Wrap raw `live-html` markup in a Phase-1-themed, zero-egress sandboxed HTML
 * document with auto-height reporting and the narrow `window.alevrLive` bridge.
 */
export function buildLiveHtmlDoc(
  rawHtml: string,
  theme: LiveHtmlTheme = DEFAULT_LIVE_HTML_THEME,
  profile: SandboxProfile = "private",
): string {
  const trimmed = neutralizeNavigationMarkup(rawHtml.slice(0, LIVE_HTML_MAX_CHARS));
  const csp = liveHtmlCsp(profile);
  const t = {
    surface0: safeCssToken(theme.surface0, DEFAULT_LIVE_HTML_THEME.surface0),
    surface1: safeCssToken(theme.surface1, DEFAULT_LIVE_HTML_THEME.surface1),
    surface2: safeCssToken(theme.surface2, DEFAULT_LIVE_HTML_THEME.surface2),
    surface3: safeCssToken(theme.surface3, DEFAULT_LIVE_HTML_THEME.surface3),
    foreground: safeCssToken(theme.foreground, DEFAULT_LIVE_HTML_THEME.foreground),
    mutedForeground: safeCssToken(theme.mutedForeground, DEFAULT_LIVE_HTML_THEME.mutedForeground),
    borderHairline: safeCssToken(theme.borderHairline, DEFAULT_LIVE_HTML_THEME.borderHairline),
    borderSubtle: safeCssToken(theme.borderSubtle, DEFAULT_LIVE_HTML_THEME.borderSubtle),
    presence: safeCssToken(theme.presence, DEFAULT_LIVE_HTML_THEME.presence),
  };

  const baseStyle = `<style>
:root{
  color-scheme:${theme.dark ? "dark" : "light"};
  --surface-0:${t.surface0};
  --surface-1:${t.surface1};
  --surface-2:${t.surface2};
  --surface-3:${t.surface3};
  --foreground:${t.foreground};
  --muted-foreground:${t.mutedForeground};
  --border-hairline:${t.borderHairline};
  --border-subtle:${t.borderSubtle};
  --presence:${t.presence};
  --font-sans:Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
  --font-serif:Newsreader,Georgia,serif;
  --font-mono:"JetBrains Mono",ui-monospace,SFMono-Regular,Menlo,monospace;
}
*,*::before,*::after{box-sizing:border-box}
html,body{
  margin:0;
  padding:0;
  background:hsl(var(--surface-2));
  color:hsl(var(--foreground));
  font-family:var(--font-sans);
  font-size:14px;
  line-height:1.5;
  -webkit-font-smoothing:antialiased;
  overflow-x:hidden;
}
#alevr-live-root{padding:16px}
button,input,select{font-family:inherit;color:inherit}
</style>`;

  const bridgeScript =
    profile === "static"
      ? ""
      : `<script>
(function(){
  var lastH = -1;
  var visible = true;
  function postSize(){
    var root = document.getElementById("alevr-live-root") || document.body;
    var h = Math.ceil(Math.max(root.scrollHeight, document.body.scrollHeight));
    if (h > 0 && h !== lastH) {
      lastH = h;
      try { parent.postMessage({ type: "${LIVE_HTML_SIZE_MESSAGE}", height: h }, "*"); } catch(e) {}
    }
  }
  window.alevrLive = Object.freeze({
    sendPrompt: function(text){
      if (typeof text === "string" && text.trim()) {
        try { parent.postMessage({ type: "${LIVE_HTML_PROMPT_MESSAGE}", text: text.slice(0, 2000) }, "*"); } catch(e) {}
      }
    },
    copy: function(text){
      if (typeof text === "string") {
        try { parent.postMessage({ type: "${LIVE_HTML_COPY_MESSAGE}", text: text.slice(0, 32000) }, "*"); } catch(e) {}
      }
    },
    saveState: function(state){
      try { parent.postMessage({ type: "${LIVE_HTML_STATE_MESSAGE}", state: state }, "*"); } catch(e) {}
    },
    isVisible: function(){ return visible; }
  });
  window.addEventListener("message", function(ev){
    if (ev.data && ev.data.type === "${LIVE_HTML_VISIBILITY_MESSAGE}") {
      visible = Boolean(ev.data.visible);
      window.dispatchEvent(new CustomEvent("alevr:visibility", { detail: { visible: visible } }));
    }
  });
  window.addEventListener("load", postSize);
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(postSize).observe(document.documentElement);
  }
  setTimeout(postSize, 60);
})();
</${"script"}>`;

  // Extract body if author wrote a full HTML document; otherwise embed directly.
  const isFullDoc = /<!doctype\s+html|<html\b/i.test(trimmed);
  const headAndBody = isFullDoc
    ? trimmed
        .replace(/<!doctype[^>]*>/i, "")
        .replace(/<\/?html[^>]*>/gi, "")
        .replace(/<\/?head[^>]*>/gi, "")
        .replace(/<\/?body[^>]*>/gi, "")
    : trimmed;

  return `<!doctype html><html><head><meta charset="utf-8"/><meta http-equiv="Content-Security-Policy" content="${csp}"/><meta name="viewport" content="width=device-width,initial-scale=1"/>${baseStyle}${bridgeScript}</head><body><div id="alevr-live-root">${headAndBody}</div></body></html>`;
}
