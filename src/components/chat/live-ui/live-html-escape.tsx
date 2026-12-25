"use client";

import * as React from "react";
import { Code2, Check, Copy, Maximize2, Save } from "@/components/ui/icons";
import { Dialog, DialogCloseButton, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { SandboxDocumentFrame, useSandboxProfile } from "@/components/canvas/sandbox-document-frame";
import {
  buildLiveHtmlDoc,
  DEFAULT_LIVE_HTML_THEME,
  LIVE_HTML_COPY_MESSAGE,
  LIVE_HTML_PROMPT_MESSAGE,
  LIVE_HTML_SIZE_MESSAGE,
  LIVE_HTML_STATE_MESSAGE,
  LIVE_HTML_VISIBILITY_MESSAGE,
  type LiveHtmlTheme,
} from "@/lib/live-ui/html-doc";
import { createLiveHostBridge } from "@/lib/live-ui/runtime/host-bridge";
import { useLiveUIHost } from "@/components/chat/live-ui/host";
import { cn } from "@/lib/utils";

/**
 * Sandboxed HTML Escape Hatch (` ```live-html ` / ` ```live-app `).
 *
 * Strictly renders through Alevr's `SandboxDocumentFrame` -> `/sandbox/v1/[profile]`
 * (opaque origin, ZERO `srcDoc`, ZERO `allow-same-origin`, ZERO `allow-top-navigation`,
 * and `connect-src 'none'` zero-egress CSP) while injecting Alevr's Phase 1
 * design tokens so custom Canvas/WebGL/Web Audio/physics visuals blend natively.
 */

const INLINE_MIN_HEIGHT = 140;
const INLINE_MAX_HEIGHT = 640;

function readPhase1Theme(): LiveHtmlTheme {
  if (typeof document === "undefined") return DEFAULT_LIVE_HTML_THEME;
  const root = document.documentElement;
  const dark = root.classList.contains("dark");
  const css = getComputedStyle(root);
  const tok = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback;
  return {
    dark,
    surface0: tok("--surface-0", dark ? "222 7% 7.2%" : DEFAULT_LIVE_HTML_THEME.surface0),
    surface1: tok("--surface-1", dark ? "222 8% 10%" : DEFAULT_LIVE_HTML_THEME.surface1),
    surface2: tok("--surface-2", dark ? "224 6% 13.5%" : DEFAULT_LIVE_HTML_THEME.surface2),
    surface3: tok("--surface-3", dark ? "224 5.5% 16.5%" : DEFAULT_LIVE_HTML_THEME.surface3),
    foreground: tok("--foreground", dark ? "220 12% 94%" : DEFAULT_LIVE_HTML_THEME.foreground),
    mutedForeground: tok("--muted-foreground", dark ? "220 8% 64%" : DEFAULT_LIVE_HTML_THEME.mutedForeground),
    borderHairline: tok("--border-hairline", dark ? "220 12% 94% / 0.075" : DEFAULT_LIVE_HTML_THEME.borderHairline),
    borderSubtle: tok("--border-subtle", dark ? "220 12% 94% / 0.12" : DEFAULT_LIVE_HTML_THEME.borderSubtle),
    presence: tok("--presence", DEFAULT_LIVE_HTML_THEME.presence),
  };
}

function usePhase1HtmlTheme(): LiveHtmlTheme {
  const [theme, setTheme] = React.useState<LiveHtmlTheme>(DEFAULT_LIVE_HTML_THEME);
  React.useEffect(() => {
    const update = () => {
      const next = readPhase1Theme();
      setTheme((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
    };
    update();
    const obs = new MutationObserver(update);
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-accent"] });
    return () => obs.disconnect();
  }, []);
  return theme;
}

function inferHtmlTitle(source: string): string {
  const titleMatch = /<title[^>]*>([^<]{1,80})<\/title>/i.exec(source);
  if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
  const hMatch = /<h[1-3][^>]*>([^<]{1,80})<\/h[1-3]>/i.exec(source);
  if (hMatch?.[1]?.trim()) return hMatch[1].trim();
  return "Interactive visual";
}

function SandboxedHtmlViewport({
  doc,
  maxHeight,
  onPrompt,
  onCopy,
}: {
  doc: string;
  maxHeight: number;
  onPrompt?: (text: string) => void;
  onCopy?: (text: string) => void;
}) {
  const frameRef = React.useRef<HTMLIFrameElement | null>(null);
  const boxRef = React.useRef<HTMLDivElement | null>(null);
  const [height, setHeight] = React.useState<number>(260);
  const [loaded, setLoaded] = React.useState(false);

  const bridge = React.useMemo(
    () =>
      createLiveHostBridge({
        onPrompt,
        onCopy: onCopy
          ? (text) => {
              onCopy(text);
              return true;
            }
          : undefined,
      }),
    [onPrompt, onCopy],
  );

  React.useEffect(() => {
    setLoaded(false);
  }, [doc]);

  React.useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!frameRef.current || event.source !== frameRef.current.contentWindow) return;
      const data = event.data as Record<string, unknown> | null;
      if (!data || typeof data !== "object") return;
      if (data.type === LIVE_HTML_SIZE_MESSAGE && typeof data.height === "number" && Number.isFinite(data.height)) {
        setHeight(Math.max(INLINE_MIN_HEIGHT, Math.min(maxHeight, Math.round(data.height))));
      } else if (data.type === LIVE_HTML_PROMPT_MESSAGE && typeof data.text === "string") {
        // Explicit click inside the user-operated frame triggers the bridge
        bridge.sendPrompt(data.text, { userGesture: true });
      } else if (data.type === LIVE_HTML_COPY_MESSAGE && typeof data.text === "string") {
        void bridge.copy(data.text);
      } else if (data.type === LIVE_HTML_STATE_MESSAGE) {
        // State messages are intentionally bounded & isolated; no arbitrary host writes.
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [bridge, maxHeight]);

  // Pause off-screen canvas/WebGL loops cleanly to save battery & CPU.
  React.useEffect(() => {
    const el = boxRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(
      ([entry]) => {
        frameRef.current?.contentWindow?.postMessage(
          { type: LIVE_HTML_VISIBILITY_MESSAGE, visible: Boolean(entry?.isIntersecting) },
          "*",
        );
      },
      { threshold: 0.05 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <div ref={boxRef} className="live-html-frame relative overflow-hidden" style={{ height }}>
      <SandboxDocumentFrame
        ref={frameRef}
        title="Sandboxed interactive visual"
        html={doc}
        sandbox="allow-scripts allow-forms allow-pointer-lock"
        onDocumentLoad={() => setLoaded(true)}
        className="block h-full w-full border-0 bg-transparent"
      />
      {!loaded ? <div aria-hidden="true" className="skeleton absolute inset-3 rounded-field" /> : null}
    </div>
  );
}

export function LiveHtmlEscape({ source, streaming = false }: { source: string; streaming?: boolean }) {
  const host = useLiveUIHost();
  const profile = useSandboxProfile();
  const theme = usePhase1HtmlTheme();
  const [expanded, setExpanded] = React.useState(false);
  const [showSource, setShowSource] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const title = React.useMemo(() => inferHtmlTitle(source), [source]);

  const bridge = React.useMemo(
    () =>
      createLiveHostBridge({
        onPrompt: host.onPrompt,
      }),
    [host.onPrompt],
  );

  const doc = React.useMemo(
    () => (!streaming && profile !== "static" ? buildLiveHtmlDoc(source, theme, profile) : null),
    [source, theme, profile, streaming],
  );

  React.useEffect(() => {
    if (!copied) return;
    const t = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(t);
  }, [copied]);

  React.useEffect(() => {
    if (!saved) return;
    const t = window.setTimeout(() => setSaved(false), 2400);
    return () => window.clearTimeout(t);
  }, [saved]);

  const handleSaveArtifact = async () => {
    const res = await bridge.saveArtifact(
      {
        title,
        content: source,
        artifactType: "HTML",
        language: "html",
        messageId: host.messageId,
      },
      { userGesture: true },
    );
    if (res.ok) setSaved(true);
  };

  return (
    <section
      className={cn("juno-visual live-card @container relative my-6 overflow-hidden p-5 text-foreground", "motion-safe:animate-rise-in")}
      aria-label={title}
      aria-busy={streaming || undefined}
      data-live-ui=""
      data-live-html=""
      data-live-building={streaming ? "" : undefined}
    >
      <header className="mb-3.5 flex min-h-7 items-center justify-between gap-3">
        <div className="flex min-w-0 items-baseline gap-2.5">
          <h4 className="live-display-title min-w-0 truncate">{title}</h4>
          <span className="live-mono-meta shrink-0">Sandboxed</span>
        </div>
        <div className="-my-1 -mr-1.5 flex shrink-0 items-center gap-0.5">
          {!streaming ? (
            <>
              <button
                type="button"
                className="live-icon-btn"
                onClick={() => setShowSource((v) => !v)}
                aria-label={showSource ? "Show preview" : "Show source"}
                title={showSource ? "Show preview" : "Source"}
              >
                <Code2 className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                className="live-icon-btn"
                onClick={() => {
                  void bridge.copy(source).then((r) => {
                    if (r.ok) setCopied(true);
                  });
                }}
                aria-label={copied ? "Copied source" : "Copy HTML source"}
                title={copied ? "Copied" : "Copy source"}
              >
                {copied ? <Check className="size-3.5" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
              </button>
              <button
                type="button"
                className="live-icon-btn"
                onClick={() => void handleSaveArtifact()}
                aria-label={saved ? "Saved as HTML artifact" : "Save as HTML artifact"}
                title={saved ? "Saved to artifacts" : "Save as artifact"}
              >
                {saved ? <Check className="size-3.5 text-success-ink" aria-hidden /> : <Save className="size-3.5" aria-hidden />}
              </button>
              {profile !== "static" ? (
                <button
                  type="button"
                  className="live-icon-btn"
                  onClick={() => setExpanded(true)}
                  aria-label="Expand visual"
                  title="Expand"
                >
                  <Maximize2 className="size-3.5" aria-hidden />
                </button>
              ) : null}
            </>
          ) : null}
        </div>
      </header>

      {streaming ? (
        <div className="flex flex-col gap-3 py-4" aria-hidden>
          <div className="skeleton h-4 w-40 rounded-control" />
          <div className="skeleton h-44 w-full rounded-field" />
        </div>
      ) : profile === "static" || showSource ? (
        <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-field border border-hairline bg-surface-3 p-3.5 font-mono text-caption text-foreground">
          {source}
        </pre>
      ) : expanded ? (
        <p className="py-4 text-ui text-muted-foreground">Open in the expanded view.</p>
      ) : doc ? (
        <SandboxedHtmlViewport doc={doc} maxHeight={INLINE_MAX_HEIGHT} onPrompt={host.onPrompt} />
      ) : null}

      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent bare hideClose className="w-[min(70rem,calc(100vw-2rem))] max-w-none overflow-hidden p-0">
          <div className="flex items-center justify-between gap-2 border-b border-hairline bg-surface-2 py-2.5 pl-5 pr-2.5">
            <DialogTitle className="live-display-title min-w-0 flex-1 truncate">{title}</DialogTitle>
            <DialogCloseButton className="static" />
          </div>
          <div className="max-h-[82dvh] overflow-y-auto bg-surface-2 p-4">
            {doc ? <SandboxedHtmlViewport doc={doc} maxHeight={960} onPrompt={host.onPrompt} /> : null}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
