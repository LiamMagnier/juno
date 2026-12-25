"use client";

import * as React from "react";
import { createPortal, flushSync } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { toast } from "sonner";
import {
  Crosshair,
  Eraser,
  FileSpreadsheet,
  FileText,
  GitCompare,
  History,
  Loader2,
  Maximize2,
  MessageCircleQuestion,
  Minimize2,
  Monitor,
  Play,
  Presentation,
  Smartphone,
  Tablet,
  Terminal,
  type IconComponent,
} from "@/components/ui/icons";
import { ActionIcons, StatusIcons } from "@/lib/app-icons";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { OFFICE_EXPORT_SAVE_FIRST_NOTE, officeExportOffer } from "@/lib/canvas/office-export-offer";
import { MENU_W } from "@/components/ui/menu-recipe";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Markdown } from "@/components/chat/markdown";
import { ShareDialog } from "@/components/share/share-dialog";
import { SandboxFrame, type SandboxElementSelection, type ConsoleEntry, type RunStatus } from "@/components/canvas/sandbox-frame";
import { CodeSurface, type CodeSelection } from "@/components/canvas/code-surface";
import { useRecordDesignCommit } from "@/components/canvas/use-record-design-commit";
import { useCanvasDraft } from "@/components/canvas/use-canvas-draft";
import { CloseWithDraftDialog, DraftRestoreBar } from "@/components/canvas/canvas-draft-ui";
import { CANVAS_DRAFT_COPY, draftSyncWords } from "@/lib/canvas-draft";
import { formatPhrase } from "@/lib/i18n-phrase";
import { versionOriginLabel } from "@/lib/artifact-version-labels";
import { IconSwap } from "@/components/ui/icon-swap";
import { DesignEditor, type DesignEditorHandle } from "@/components/design/design-editor";
import { SemanticArtifactView, postSemanticOps } from "@/components/semantic/semantic-artifact-view";
import { isSemanticArtifactType, type SemanticArtifactType } from "@/lib/work/deliverables/semantic";
import { SuggestionBar } from "@/components/artifacts/suggestion-bar";
import { timeAgo } from "@/components/roadmap/roadmap-ui";
import { fileNameFromDisposition } from "@/lib/download-name";
import { diffLines, unifiedDiff } from "@/lib/line-diff";
import { clampQuoteText, type ComposerQuote } from "@/lib/quote-context";
import { extensionForLanguage, runtimeFor } from "@/lib/artifact-runtime";
import { staggerDelay, variants } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { reducedMotionAt } from "@/lib/motion-preference";
import { supportsViewTransitions, withViewTransition } from "@/lib/view-transition";
import type { ClientArtifact, ClientArtifactVersion } from "@/types/chat";
import { BuildStage, useBuildWindow } from "@/components/canvas/live-blueprint";
import { useLatest } from "@/lib/use-presence";
import { isBlueprintSource } from "@/lib/live-blueprint";
import type { ArtifactType } from "@/lib/message-content";

/** An artifact's source as the streaming reply has written it so far. */
export interface LiveArtifactSource {
  content: string;
  type: ArtifactType;
  language?: string | null;
}

const EXTENSIONS: Record<string, string> = {
  HTML: "html",
  REACT: "tsx",
  SVG: "svg",
  MARKDOWN: "md",
  MERMAID: "mmd",
  DESIGN: "alevr.design.json",
  CODE: "txt",
};

// Types whose sandbox carries the element inspector (MERMAID renders opaque SVG).
/**
 * The measures a live preview can be pinned to.
 *
 * Two real device widths and the panel's own. 390 is the iPhone 14/15 CSS
 * width and 834 the iPad's — actual numbers a responsive site is written
 * against, not round ones picked to look tidy.
 */
type PreviewWidth = "full" | "tablet" | "phone";
const PREVIEW_WIDTHS = { full: 0, tablet: 834, phone: 390 } as const;

const INSPECTABLE_LANG = new Set(["html", "tsx", "jsx", "svg", "css"]);

type OfficeFormat = "docx" | "xlsx" | "pptx";

// `FileText` stays raw: it is the Word member of a three-mark office-format
// set, and its two peers have no registry entry. `CodeIcons.file` means "this
// thing is a file", which is not what a choice of export format is.
const OFFICE_FORMATS: Record<OfficeFormat, { label: string; icon: IconComponent }> = {
  docx: { label: "Word document (.docx)", icon: FileText },
  xlsx: { label: "Excel workbook (.xlsx)", icon: FileSpreadsheet },
  pptx: { label: "PowerPoint deck (.pptx)", icon: Presentation },
};

function isOfficeFormat(v: unknown): v is OfficeFormat {
  return v === "docx" || v === "xlsx" || v === "pptx";
}

/** How long a copy control shows its check before it turns back. */
const COPY_REVERT_MS = 1500;

/**
 * A flag that holds for `ms` after `flash()` — the copy → check swap's clock.
 *
 * The two copy controls here each used a bare `setTimeout`, so a second press
 * inside the window was cut short by the first press's timer (the check went
 * back to copy early, on a press that had just succeeded), and the timer
 * outlived the panel. One clock per flag, restarted on every press and
 * cleared on unmount.
 */
function useFlash(ms: number): [boolean, () => void] {
  const [on, setOn] = React.useState(false);
  const timer = React.useRef<number | null>(null);
  React.useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    []
  );
  const flash = React.useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    setOn(true);
    timer.current = window.setTimeout(() => {
      timer.current = null;
      setOn(false);
    }, ms);
  }, [ms]);
  return [on, flash];
}

/** "Generated" / "Edited" / "Restored" — how a version came to be. */
function originLabel(origin: ClientArtifactVersion["origin"]): string | null {
  return versionOriginLabel(origin)?.short ?? null;
}

type SelectionBarState = {
  top: number;
  bottom: number;
  left: number;
  width: number;
  text: string;
  source: "preview" | "code";
  /** Exact 1-based lines, present for code-editor selections. */
  lineStart?: number;
  lineEnd?: number;
};

function ConsoleView({ entries, onClear }: { entries: ConsoleEntry[]; onClear: () => void }) {
  const endRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [entries.length]);
  return (
    // The console used to be painted in hardcoded hex (#0b0b0e shell, white/NN
    // chrome, #f87171/#fbbf24/#7dd3fc levels). That ignored the theme entirely:
    // in light mode it was a black box, and once --background went to true black
    // the white-tinted chrome read as a grey slab floating on the canvas. Levels
    // now come off the semantic ramps, which already carry AA text values.
    <div className="flex h-full flex-col bg-muted text-foreground">
      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5">
        <Terminal className="size-3.5 text-muted-foreground" aria-hidden />
        <span className="text-caption font-mono text-muted-foreground">Console</span>
        <span className="ml-auto" />
        <button
          type="button"
          onClick={onClear}
          // `transition-colors` is dropped: it is a utility, so it beat .pressable's
          // own transition shorthand and took `transform` off the property list —
          // the press scale never animated. .pressable already covers colour.
          className="pressable flex items-center gap-1.5 rounded-control px-1.5 py-1 text-caption font-mono text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Eraser className="size-3.5 shrink-0" aria-hidden /> Clear
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-3 font-mono text-caption leading-relaxed">
        {entries.length === 0 ? (
          <p className="text-muted-foreground">No console output yet.</p>
        ) : (
          entries.map((e, i) => (
            <div
              key={i}
              className={cn(
                "whitespace-pre-wrap break-words py-0.5",
                e.level === "error"
                  ? "text-destructive"
                  : e.level === "warn"
                    ? "text-warning-foreground"
                    : e.level === "info"
                      ? "text-source"
                      : "text-foreground"
              )}
            >
              {e.text}
            </div>
          ))
        )}
        <div ref={endRef} />
      </div>
    </div>
  );
}

export function CanvasPanel({
  artifact,
  onClose,
  onArtifactUpdated,
  fullscreen,
  onToggleFullscreen,
  onQuote,
  shareable,
  liveSource,
  embedded = false,
}: {
  artifact: ClientArtifact;
  onClose: () => void;
  onArtifactUpdated: (a: ClientArtifact) => void;
  fullscreen: boolean;
  onToggleFullscreen: () => void;
  onQuote?: (quote: ComposerQuote) => void;
  /** Show the Share action — off for incognito artifacts (nothing persisted to share). */
  shareable?: boolean;
  /**
   * The new source of THIS artifact while the current reply is writing it (a
   * regeneration), null otherwise. A page shows its live blueprint over the
   * preview until the new version renders.
   */
  liveSource?: LiveArtifactSource | null;
  /** Hosted inside WorkspaceRightPane: omits duplicate fullscreen/close controls. */
  embedded?: boolean;
}) {
  const rt = React.useMemo(() => runtimeFor(artifact.type, artifact.language), [artifact.type, artifact.language]);
  const isMarkdown = artifact.type === "MARKDOWN";
  // A design document is data the editor owns, not code the sandbox executes:
  // it gets the design surface in place of the preview, and no run controls.
  const isDesign = rt.mode === "design";
  const designRef = React.useRef<DesignEditorHandle | null>(null);
  const recordDesignCommit = useRecordDesignCommit(artifact, onArtifactUpdated);
  // A workbook, document or deck: rendered from its model, edited by operation.
  const isSemantic = rt.mode === "semantic" && isSemanticArtifactType(artifact.type);
  // Incognito artifacts are never persisted, so there is no row for the route to export.
  const canExportOffice = (isMarkdown || isSemantic) && !!shareable;

  const [tab, setTab] = React.useState<"preview" | "console" | "code">("preview");
  // The version on screen: a pinned one, or null to follow the latest. Derived
  // rather than copied into state by an effect, so a new version is on screen
  // in the same render that brings it. The copy lagged by one render, and on
  // every checkpoint the embedded design editor made, that render showed it
  // the previous body, read-only.
  const [pinnedVersion, setPinnedVersion] = React.useState<number | null>(null);
  const selectedVersion = pinnedVersion ?? artifact.currentVersion;
  const [copied, flashCopied] = useFlash(COPY_REVERT_MS);
  // Editing is not a mode: the Code tab is always writable on the latest
  // version. `draft` is null while clean; the first keystroke stamps it (and
  // the base version the edit started from, for the stale-write guard).
  const [draft, setDraft] = React.useState<string | null>(null);
  const [editBaseVersion, setEditBaseVersion] = React.useState<number | null>(null);
  const [staleConflict, setStaleConflict] = React.useState<ClientArtifact | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [historyOpen, setHistoryOpen] = React.useState(false);
  const [compareTarget, setCompareTarget] = React.useState<number | null>(null);
  const [compareBase, setCompareBase] = React.useState<number | null>(null);
  const [diffCopied, flashDiffCopied] = useFlash(COPY_REVERT_MS);
  const [restoring, setRestoring] = React.useState(false);
  // Close pressed with an edit in the editor: Save version / Keep draft / Discard (G12).
  const [closeConfirm, setCloseConfirm] = React.useState(false);
  const [inspecting, setInspecting] = React.useState(false);
  const [selectionBar, setSelectionBar] = React.useState<SelectionBarState | null>(null);
  const [runNonce, setRunNonce] = React.useState(0);
  const [consoleEntries, setConsoleEntries] = React.useState<ConsoleEntry[]>([]);
  const [runStatus, setRunStatus] = React.useState<RunStatus>("idle");
  // The last version whose preview finished booting (done or error).
  const [renderedVersion, setRenderedVersion] = React.useState<number | null>(null);
  const [shareOpen, setShareOpen] = React.useState(false);
  const [officeFormats, setOfficeFormats] = React.useState<OfficeFormat[]>([]);
  const [exportingFormat, setExportingFormat] = React.useState<OfficeFormat | null>(null);
  const previewScrollRef = React.useRef<HTMLDivElement>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  // Docked ⇄ fullscreen through a view transition: the panel's box morphs
  // between the two and the chat beside it crossfades, both ways. It is one
  // node in both modes, so every scroll position inside it stays where it
  // was. Under reduced motion the box does not travel and only the crossfade
  // plays; without the API it toggles plainly, with the fade-in on the root.
  const toggleFullscreen = React.useCallback(() => {
    const el = rootRef.current;
    if (!el || !supportsViewTransitions()) {
      onToggleFullscreen();
      return;
    }
    if (!reducedMotionAt(el)) el.style.viewTransitionName = "canvas-panel";
    // Leaving fullscreen is the close: the base rung on the accelerate
    // (globals.css, `html[data-vt-dir="close"]`), not a replay of the open.
    void withViewTransition("canvas", () => flushSync(onToggleFullscreen), { dir: fullscreen ? "close" : "open" }).finally(() => {
      el.style.viewTransitionName = "";
    });
  }, [onToggleFullscreen, fullscreen]);
  // Viewport breakpoints can't see the panel: a 500px canvas on a desktop
  // screen is still "sm:". Contextual-action labels key off the PANEL width —
  // and so does the preview-width control, which has nothing to show when the
  // panel is already narrower than a phone.
  const [panelWidth, setPanelWidth] = React.useState(9999);
  const panelWide = panelWidth >= 560;
  /*
   * WHAT THE PREVIEW IS BEING SIZED TO.
   *
   * A generated site is responsive, and a canvas docked beside a transcript is
   * ~500px — so every website the product built was being judged on its phone
   * layout, with no way to see the one it was actually designed for. The
   * frame keeps the panel's full width by default and can be pinned to a
   * tablet or a phone measure, centred on a gutter so the edges of the page
   * are visible rather than bleeding into the chrome.
   */
  const [previewWidth, setPreviewWidth] = React.useState<PreviewWidth>("full");
  // Last version whose preview reached "done" — offered when a newer one fails.
  const lastGoodVersionRef = React.useRef<number | null>(null);

  const errorCount = React.useMemo(() => consoleEntries.filter((e) => e.level === "error").length, [consoleEntries]);

  // Full reset only when a DIFFERENT artifact opens. A new version of the same
  // artifact keeps the user's tab and scroll world stable and just advances the
  // selected version (content cross-fades via the version-keyed container).
  React.useEffect(() => {
    setTab("preview");
    // The edit made on the artifact being left is not lost here: the draft
    // hook flushes it (device and server) as its artifact changes, and offers
    // it back when that artifact opens again.
    setDraft(null);
    setEditBaseVersion(null);
    setCloseConfirm(false);
    setStaleConflict(null);
    setHistoryOpen(false);
    setCompareTarget(null);
    setCompareBase(null);
    setInspecting(false);
    setSelectionBar(null);
    setConsoleEntries([]);
    setRunStatus("idle");
    setRunNonce(0);
    setShareOpen(false);
    setPreviewWidth("full");
    lastGoodVersionRef.current = null;
  }, [artifact.id]);

  // A new version, or another artifact, brings the reader back to the latest.
  React.useEffect(() => {
    setPinnedVersion(null);
  }, [artifact.id, artifact.currentVersion]);

  // A version switch swaps the sandbox — the old version's logs and error
  // badge must not bleed into the one now on screen.
  React.useEffect(() => {
    setConsoleEntries([]);
    setRunStatus("idle");
  }, [artifact.id, selectedVersion]);

  // Inspect mode only makes sense on the live preview.
  React.useEffect(() => {
    if (tab !== "preview" || historyOpen) setInspecting(false);
  }, [tab, historyOpen]);

  // A same-identifier regeneration can flip the runtime (HTML → Python keeps
  // the artifact id). If the Console tab vanishes underneath us, fall back to
  // the primary view instead of stranding a blank workspace.
  React.useEffect(() => {
    if (tab === "console" && rt.mode !== "web") setTab("preview");
  }, [tab, rt.mode]);

  React.useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((entries) => {
      setPanelWidth(entries[0]?.contentRect.width ?? 0);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Which Office files this markdown can become is decided server-side: the
  // converters are Node-only, so detection can't run in the browser.
  React.useEffect(() => {
    setOfficeFormats([]);
    if (!canExportOffice) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`/api/artifacts/${artifact.id}/export`);
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data?.formats)) {
          setOfficeFormats(data.formats.filter(isOfficeFormat));
        }
      } catch {
        // Best-effort — no menu is better than a menu that can't deliver.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [artifact.id, artifact.currentVersion, canExportOffice]);

  const versionContent =
    artifact.versions.find((v) => v.version === selectedVersion)?.content ?? artifact.content;
  const isLatest = selectedVersion === artifact.currentVersion;
  const hasHistory = artifact.versions.length > 1;

  // ——— The unsaved edit, kept safe (G12) ———
  // Autosaved to this device and the server as the person types, offered back
  // when the artifact reopens, and dropped on Save version or Discard. Not for
  // a design (its editor keeps its own working copy). An incognito canvas
  // keeps nothing past the page, but holds the edit in memory so opening
  // another artifact and coming back does not lose it.
  const headContent = artifact.versions.find((v) => v.version === artifact.currentVersion)?.content ?? artifact.content;
  const persistDraft = !!shareable && !isDesign;
  const canvasDraft = useCanvasDraft({
    artifactId: artifact.id,
    persist: persistDraft,
    remember: !isDesign,
    headContent,
    currentVersion: artifact.currentVersion,
    dirty: isLatest && draft != null && draft !== versionContent,
  });

  const versionBefore = React.useCallback(
    (version: number) => {
      const idx = artifact.versions.findIndex((v) => v.version === version);
      return idx > 0 ? artifact.versions[idx - 1].version : version;
    },
    [artifact.versions]
  );

  const targetVersion = compareTarget ?? artifact.currentVersion;
  const baseVersion = compareBase ?? versionBefore(targetVersion);
  const targetEntry = artifact.versions.find((v) => v.version === targetVersion);
  const targetContent = targetEntry?.content ?? artifact.content;
  const baseContent = artifact.versions.find((v) => v.version === baseVersion)?.content ?? "";

  const diff = React.useMemo(
    () => (historyOpen ? diffLines(baseContent, targetContent) : []),
    [historyOpen, baseContent, targetContent]
  );
  const addedCount = React.useMemo(() => diff.filter((l) => l.type === "added").length, [diff]);
  const removedCount = React.useMemo(() => diff.filter((l) => l.type === "removed").length, [diff]);
  const hasChanges = addedCount > 0 || removedCount > 0;

  const openHistory = React.useCallback(() => {
    setCompareTarget(artifact.currentVersion);
    setCompareBase(versionBefore(artifact.currentVersion));
    setHistoryOpen(true);
  }, [artifact.currentVersion, versionBefore]);

  const toggleHistory = () => {
    if (historyOpen) setHistoryOpen(false);
    else openHistory();
  };

  const selectTarget = (version: number) => {
    setCompareTarget(version);
    setCompareBase(versionBefore(version));
  };

  const copyDiff = async () => {
    const text = unifiedDiff(baseContent, targetContent, `v${baseVersion}`, `v${targetVersion}`);
    await navigator.clipboard.writeText(text).catch(() => {});
    flashDiffCopied();
    toast.success("Diff copied.");
  };

  /** Append a version through the API, reporting stale conflicts honestly. */
  const appendVersion = React.useCallback(
    async (content: string, origin: "edit" | "restore", baseVersionForWrite: number | null) => {
      const res = await fetch(`/api/artifacts/${artifact.id}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          content,
          origin,
          ...(baseVersionForWrite != null ? { baseVersion: baseVersionForWrite } : {}),
        }),
      });
      if (res.status === 409) {
        const data = await res.json().catch(() => null);
        return { stale: true as const, latest: (data?.artifact ?? null) as ClientArtifact | null };
      }
      if (!res.ok) throw new Error("Save failed");
      const data = await res.json();
      return { stale: false as const, artifact: data.artifact as ClientArtifact };
    },
    [artifact.id]
  );

  const restore = async () => {
    setRestoring(true);
    try {
      const result = await appendVersion(targetContent, "restore", artifact.currentVersion);
      if (result.stale) {
        if (result.latest) onArtifactUpdated(result.latest);
        toast.error("The artifact changed since you opened history. Review the new version first.");
        return;
      }
      onArtifactUpdated(result.artifact);
      setHistoryOpen(false);
      toast.success(`Restored v${targetVersion} as v${result.artifact.currentVersion}.`);
    } catch {
      toast.error("Couldn’t restore this version.");
    } finally {
      setRestoring(false);
    }
  };

  const copy = async () => {
    await navigator.clipboard.writeText(displayedContent).catch(() => {});
    flashCopied();
    toast.success("Source copied.");
  };

  const download = () => {
    const ext = extensionForLanguage(artifact.language) || EXTENSIONS[artifact.type] || "txt";
    const blob = new Blob([displayedContent], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${artifact.identifier}.${ext}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const downloadOffice = async (format: OfficeFormat) => {
    setExportingFormat(format);
    try {
      const res = await fetch(`/api/artifacts/${artifact.id}/export?format=${format}`);
      if (!res.ok) {
        const msg = await res
          .json()
          .then((d) => (typeof d?.error === "string" ? d.error : null))
          .catch(() => null);
        throw new Error(msg ?? "Export failed");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download =
        fileNameFromDisposition(res.headers.get("Content-Disposition")) ??
        `${artifact.identifier}.${format}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn’t build that file.");
    } finally {
      setExportingFormat(null);
    }
  };

  const handleDraftChange = React.useCallback(
    (next: string) => {
      if (selectedVersion !== artifact.currentVersion) return; // read-only view
      // First keystroke of a clean editor stamps the base version the edit
      // started from — the stale-write guard compares against it on save.
      const base = draft == null ? artifact.currentVersion : editBaseVersion ?? artifact.currentVersion;
      if (draft == null) setEditBaseVersion(base);
      setDraft(next);
      // While an edit kept from last time is still on offer, a new one is not
      // written over it: the reader decides first (Restore or Discard on the
      // bar), and until then the new edit reads as not saved and is guarded
      // on Close and on leaving the page.
      if (!canvasDraft.offer) canvasDraft.record(next, base);
    },
    [artifact.currentVersion, selectedVersion, draft, editBaseVersion, canvasDraft]
  );

  const discardDraft = React.useCallback(() => {
    setDraft(null);
    setStaleConflict(null);
    // With a kept edit still on offer, nothing of this one was written, and
    // the kept one is the reader's to decide about on its own bar.
    if (!canvasDraft.offer) canvasDraft.clear();
  }, [canvasDraft]);

  /** Put a kept edit back in the editor, on the version it started from (the save checks that base). */
  const restoreKeptDraft = React.useCallback(() => {
    const offer = canvasDraft.offer;
    if (!offer) return;
    setPinnedVersion(null);
    setHistoryOpen(false);
    setEditBaseVersion(offer.baseVersion);
    setDraft(offer.content);
    setTab("code");
    canvasDraft.acceptOffer();
    canvasDraft.record(offer.content, offer.baseVersion);
    toast.success(formatPhrase(persistDraft ? CANVAS_DRAFT_COPY.restoredToast : CANVAS_DRAFT_COPY.restoredToastIncognito));
  }, [canvasDraft, persistDraft]);

  const discardKeptDraft = React.useCallback(() => {
    canvasDraft.clear();
    // An edit typed while the offer waited is the one to keep now.
    if (draft != null) canvasDraft.record(draft, editBaseVersion ?? artifact.currentVersion);
    toast.success(formatPhrase(CANVAS_DRAFT_COPY.discardedToast));
  }, [artifact.currentVersion, canvasDraft, draft, editBaseVersion]);

  // The draft belongs to the LATEST version only. While an older version is on
  // screen the saved content always wins — a read-only view must never render
  // (or save, or copy) the draft it claims not to show.
  const displayedContent = isLatest && draft != null ? draft : versionContent;
  const dirty = isLatest && draft != null && draft !== versionContent;
  const officeOffer = officeExportOffer({ formats: officeFormats.length, isLatest, dirty });

  /** Save the edit as the next version. True when it landed. */
  const saveEdit = async (force = false): Promise<boolean> => {
    if (draft == null || saving) return false;
    setSaving(true);
    try {
      const result = await appendVersion(draft, "edit", force ? null : editBaseVersion);
      if (result.stale) {
        if (result.latest) setStaleConflict(result.latest);
        else toast.error("Couldn’t save. The artifact may have been deleted.");
        return false;
      }
      onArtifactUpdated(result.artifact);
      setDraft(null);
      setStaleConflict(null);
      // A version now holds the edit: the kept copies have done their job
      // (unless an older kept edit is still on offer, which stays the
      // reader's to restore or discard).
      if (!canvasDraft.offer) canvasDraft.clear();
      toast.success(`Saved as v${result.artifact.currentVersion}.`);
      return true;
    } catch {
      toast.error("Couldn’t save the artifact.");
      return false;
    } finally {
      setSaving(false);
    }
  };

  /** Close, unless an edit is in the editor: then ask what to do with it first. */
  const requestClose = () => {
    if (dirty) setCloseConfirm(true);
    else onClose();
  };

  // Re-run / reload the sandbox (console re-executes; web reloads).
  const rerun = React.useCallback(() => {
    setConsoleEntries([]);
    setRunStatus(rt.mode === "console" ? "running" : "idle");
    setRunNonce((n) => n + 1);
    if (rt.mode === "web" && tab === "console") setTab("preview");
  }, [rt.mode, tab]);

  const onConsole = React.useCallback((entry: ConsoleEntry) => {
    setConsoleEntries((prev) => (prev.length > 500 ? [...prev.slice(-400), entry] : [...prev, entry]));
  }, []);

  const handleRunStatus = React.useCallback(
    (status: RunStatus) => {
      setRunStatus(status);
      if (status === "done") lastGoodVersionRef.current = selectedVersion;
      if (status === "done" || status === "error") setRenderedVersion(selectedVersion);
    },
    [selectedVersion]
  );

  /*
   * THE LIVE BLUEPRINT ON A REGENERATION. While the reply rewrites this page,
   * the preview of the version being replaced steps back under the blueprint
   * of the one being written (live-blueprint.tsx). It holds until a NEWER
   * version than the one the rebuild started from has rendered, then
   * dissolves into it; a rewrite that saved no version (held for review)
   * times out back to the preview it covered.
   */
  const liveBuildable = !!liveSource && rt.mode === "web" && !isMarkdown && isBlueprintSource(liveSource.type, liveSource.language);
  const [buildBase, setBuildBase] = React.useState<number | null>(null);
  if (liveBuildable && buildBase === null) setBuildBase(artifact.currentVersion);
  const rebuiltRendered = buildBase !== null && artifact.currentVersion !== buildBase && renderedVersion === artifact.currentVersion;
  const rebuilding = useBuildWindow(liveBuildable, rebuiltRendered);
  if (!rebuilding && buildBase !== null) setBuildBase(null);
  // The blueprint keeps drawing the finished source while the new version boots.
  const buildSource = useLatest(liveSource);

  // ——— Text selection → floating Modify/Ask bar ———

  const captureSelection = React.useCallback(() => {
    if (!onQuote) return;
    // Selections inside the code editor's textarea are reported by CodeSurface
    // (a textarea selection has no DOM Range) — leave its bar alone. Only OUR
    // editor though: focusing the chat composer (also a textarea) must still
    // clear a stale preview bar.
    const active = document.activeElement;
    if (active instanceof HTMLTextAreaElement && active.dataset.codeSurface != null) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      setSelectionBar(null);
      return;
    }
    const text = sel.toString();
    if (!text.trim()) {
      setSelectionBar(null);
      return;
    }
    const range = sel.getRangeAt(0);
    const anchor = range.commonAncestorContainer;
    const el = anchor.nodeType === Node.ELEMENT_NODE ? (anchor as Element) : anchor.parentElement;
    const source: "preview" | null = previewScrollRef.current?.contains(el) ? "preview" : null;
    if (!source) {
      setSelectionBar(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      setSelectionBar(null);
      return;
    }
    setSelectionBar({ top: rect.top, bottom: rect.bottom, left: rect.left, width: rect.width, text, source });
  }, [onQuote]);

  const handleCodeSelect = React.useCallback(
    (sel: CodeSelection | null) => {
      if (!onQuote) return;
      if (!sel) {
        setSelectionBar((prev) => (prev?.source === "code" ? null : prev));
        return;
      }
      setSelectionBar({
        top: sel.rect.top,
        bottom: sel.rect.bottom,
        left: sel.rect.left,
        width: sel.rect.width,
        text: sel.text,
        source: "code",
        lineStart: sel.lineStart,
        lineEnd: sel.lineEnd,
      });
    },
    [onQuote]
  );

  React.useEffect(() => {
    if (!onQuote) return;
    let timer: number | null = null;
    const onSelectionChange = () => {
      if (timer != null) window.clearTimeout(timer);
      timer = window.setTimeout(captureSelection, 250);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => {
      document.removeEventListener("selectionchange", onSelectionChange);
      if (timer != null) window.clearTimeout(timer);
    };
  }, [captureSelection, onQuote]);

  React.useEffect(() => {
    if (!selectionBar) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        window.getSelection()?.removeAllRanges();
        setSelectionBar(null);
      }
    };
    const onScroll = () => setSelectionBar(null);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  }, [selectionBar]);

  const quoteSelection = React.useCallback(
    (mode: ComposerQuote["mode"]) => {
      if (!selectionBar || !onQuote) return;
      const lineStart = selectionBar.source === "code" ? selectionBar.lineStart : undefined;
      const lineEnd = selectionBar.source === "code" ? selectionBar.lineEnd : undefined;
      onQuote({
        artifactId: artifact.id,
        identifier: artifact.identifier,
        title: artifact.title,
        baseVersion: selectedVersion,
        kind: "text",
        text: clampQuoteText(selectionBar.text),
        lineStart,
        lineEnd,
        mode,
      });
      window.getSelection()?.removeAllRanges();
      setSelectionBar(null);
    },
    [artifact.id, artifact.identifier, artifact.title, onQuote, selectedVersion, selectionBar]
  );

  const barRef = React.useRef<HTMLDivElement>(null);
  const [barSize, setBarSize] = React.useState<{ w: number; h: number } | null>(null);
  React.useLayoutEffect(() => {
    if (!selectionBar) {
      setBarSize(null);
      return;
    }
    const el = barRef.current;
    if (el) setBarSize({ w: el.offsetWidth, h: el.offsetHeight });
  }, [selectionBar]);

  let barStyle: React.CSSProperties | undefined;
  if (selectionBar && typeof window !== "undefined") {
    const margin = 8;
    const w = barSize?.w ?? 172;
    const h = barSize?.h ?? 38;
    const centerX = selectionBar.left + selectionBar.width / 2;
    const left = Math.min(Math.max(centerX - w / 2, margin), Math.max(margin, window.innerWidth - w - margin));
    let top = selectionBar.top - h - margin;
    if (top < margin) top = selectionBar.bottom + margin;
    top = Math.min(top, Math.max(margin, window.innerHeight - h - margin));
    barStyle = { top, left, visibility: barSize ? "visible" : "hidden" };
  }

  // ——— Element inspector (HTML/REACT/SVG/CSS previews) ———

  const canInspect = !!onQuote && rt.mode === "web" && INSPECTABLE_LANG.has(rt.lang) && tab === "preview" && !historyOpen;

  const handleElementSelected = React.useCallback(
    (sel: SandboxElementSelection) => {
      setInspecting(false);
      if (!onQuote || !sel.selector) return;
      onQuote({
        artifactId: artifact.id,
        identifier: artifact.identifier,
        title: artifact.title,
        baseVersion: selectedVersion,
        kind: "element",
        text: clampQuoteText(sel.snippet || sel.text),
        selector: sel.selector,
        mode: "modify",
      });
      toast.success(`Selected <${sel.tag || "element"}>. Describe the change.`);
    },
    [artifact.id, artifact.identifier, artifact.title, onQuote, selectedVersion]
  );

  const exitInspect = React.useCallback(() => setInspecting(false), []);

  React.useEffect(() => {
    if (!inspecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        setInspecting(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [inspecting]);

  // Fullscreen behaves like the app's other overlays: Escape exits — but only
  // when no nearer layer (selection bar, inspect, a Radix menu) claimed it.
  React.useEffect(() => {
    if (!fullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) {
        e.preventDefault();
        toggleFullscreen();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [fullscreen, toggleFullscreen]);

  // One quiet status word in the header — real state only.
  // Plain words, no dot; nothing once it is simply running fine (the green
  // "Live" / "Done" chip is gone, owner directive 2026-09-26). An error keeps
  // its colour, the one state here that asks for the reader.
  // An edit in the editor says where it is kept ("Draft saved", "Saving
  // draft"…), after a save in flight and a broken preview, before a run.
  // An edit recorded nowhere (only while a kept one is still on offer) says so.
  const draftWords = dirty && persistDraft ? draftSyncWords(canvasDraft.sync ?? "unsaved") : null;
  const status: { label: string; tone: string } | null = saving
    ? { label: "Saving", tone: "text-muted-foreground" }
    : runStatus === "error"
      ? { label: "Error", tone: "text-destructive" }
      : draftWords
        ? { label: draftWords.text, tone: draftWords.attention ? "text-destructive" : "text-muted-foreground" }
        : runStatus === "running" || runStatus === "loading"
          ? { label: runStatus === "running" ? "Running" : "Loading", tone: "text-muted-foreground" }
          : null;

  const previewFailed = runStatus === "error" && isLatest && !historyOpen;
  // Prefer the last version we actually saw render; on a fresh open of a broken
  // latest, fall back to the previous version so the reader is never stranded.
  const lastGood = lastGoodVersionRef.current ?? (hasHistory ? versionBefore(selectedVersion) : null);
  const canOfferLastGood = previewFailed && lastGood != null && lastGood !== selectedVersion;

  const contextButton =
    "h-7 gap-1.5 rounded-control px-2 text-caption font-medium text-muted-foreground hover:text-foreground coarse:h-9 coarse:px-2.5";

  /* Only worth offering once the panel is wider than the widest thing it can
     pin to — below that every option renders the same pixels and the control
     is three buttons that do nothing. */
  const canSizePreview =
    tab === "preview" && rt.mode === "web" && !isMarkdown && !isDesign && panelWidth > PREVIEW_WIDTHS.phone;
  const frameWidth = previewWidth === "full" ? null : PREVIEW_WIDTHS[previewWidth];

  return (
    <div
      ref={rootRef}
      role={fullscreen ? "dialog" : undefined}
      aria-modal={fullscreen || undefined}
      aria-label={fullscreen ? artifact.title : undefined}
      className={cn(
        "flex h-full flex-col bg-background",
        fullscreen && "fixed inset-0 z-modal",
        fullscreen && !supportsViewTransitions() && "motion-safe:animate-fade-in",
      )}
    >
      {/* ——— Header: identity + one primary action + overflow + window controls ——— */}
      {/* bg-card, not bg-card/50 + backdrop-blur-md. The panel root below is an
          opaque bg-background, and this header is a flex row that nothing ever
          scrolls under, so the blur had no backdrop to filter and the 50% alpha
          resolved to ~3.2% lightness over the black ground — half a rung, which
          is not a rung. Full --card is the step the ladder actually names. */}
      <header className="flex items-center gap-2 border-b border-border/60 bg-card py-2 pl-4 pr-2">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-ui font-semibold leading-tight">{artifact.title}</h2>
          <div className="flex items-center gap-1.5 font-mono text-caption text-muted-foreground">
            <span className="truncate">{rt.label}</span>
            {hasHistory && (
              <>
                <span aria-hidden>·</span>
                {/* The name carries the version the reader can see ("v3"), so
                    a voice user can say what is on screen (WCAG 2.5.3) — a
                    bare "Version history" label replaced it. The pill stays
                    one caption line tall so the header keeps its height; the
                    ::after reaches 6px up and 8px down (into the header's own
                    padding) for a ~32px target on a fine pointer. Coarse
                    pointers already get a real 36px box, so it stands down. */}
                <button
                  type="button"
                  onClick={toggleHistory}
                  aria-pressed={historyOpen}
                  aria-label={`Version history, v${artifact.currentVersion}`}
                  className={cn(
                    "pressable relative -mx-1 inline-flex items-center gap-1 rounded-xs px-1 py-px after:absolute after:inset-x-0 after:-bottom-2 after:-top-1.5 after:content-[''] coarse:min-h-9 coarse:px-2 coarse:after:content-none",
                    historyOpen ? "text-primary" : "hover:bg-accent hover:text-foreground"
                  )}
                >
                  <History className="size-3" aria-hidden />
                  v{artifact.currentVersion}
                </button>
              </>
            )}
            {status && (
              <>
                <span aria-hidden>·</span>
                <span key={status.label} role="status" className={cn("motion-safe:animate-fade-in", status.tone)}>
                  {status.label}
                </span>
              </>
            )}
          </div>
        </div>

        {shareable && (
          <Button variant="ghost" size="sm" onClick={() => setShareOpen(true)} className="h-8 gap-1.5 px-2.5 text-muted-foreground hover:text-foreground">
            <ActionIcons.share className="size-3.5" aria-hidden />
            Share
          </Button>
        )}

        <DropdownMenu>
          {/* Menu trigger outside the tooltip trigger, so the button's
              `data-state` stays the menu's (the inner Slot's props win). */}
          <Tooltip>
            <DropdownMenuTrigger asChild>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="More actions" className="text-muted-foreground hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground">
                  {/* The overflow mark hands its cell to a spinner while an
                      Office export is being built, and takes it back — a
                      cross-fade in one cell, so the header never reflows. */}
                  <IconSwap
                    swapped={!!exportingFormat}
                    from={<ActionIcons.more className="size-4" />}
                    to={<Loader2 className={cn("size-4", exportingFormat && "motion-safe:animate-spin")} />}
                  />
                </Button>
              </TooltipTrigger>
            </DropdownMenuTrigger>
            <TooltipContent>More actions</TooltipContent>
          </Tooltip>
          <DropdownMenuContent align="end" className={MENU_W}>
            <DropdownMenuItem onSelect={copy}>
              <ActionIcons.copy className="size-4" aria-hidden /> Copy source
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={download}>
              <ActionIcons.download className="size-4" aria-hidden /> Download source
            </DropdownMenuItem>
            {/* Office export always renders the latest SAVED version — don't offer it
                while an older one is on screen, and hold it while an edit is unsaved,
                or the file wouldn't match what you're reading (office-export-offer.ts). */}
            {officeOffer !== "none" && (
              <>
                <DropdownMenuSeparator />
                {officeOffer === "save-first" && <DropdownMenuLabel>{OFFICE_EXPORT_SAVE_FIRST_NOTE}</DropdownMenuLabel>}
                {officeFormats.map((f) => {
                  const { label, icon: FormatIcon } = OFFICE_FORMATS[f];
                  const Icon = exportingFormat === f ? Loader2 : FormatIcon;
                  return (
                    <DropdownMenuItem key={f} disabled={exportingFormat !== null || officeOffer !== "ready"} onSelect={() => downloadOffice(f)}>
                      <Icon className={cn("size-4", exportingFormat === f && "motion-safe:animate-spin")} aria-hidden />
                      {label}
                    </DropdownMenuItem>
                  );
                })}
              </>
            )}
            {hasHistory && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={toggleHistory}>
                  <History className="size-4" aria-hidden /> {historyOpen ? "Close history" : "Version history"}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>

        {!embedded && (
          <>
            <span aria-hidden className="mx-0.5 h-5 w-px shrink-0 bg-border/60" />

            {/* Fullscreen only matters where the canvas shares the row with chat —
                i.e. from the split mount's own step (split-layout.ts), not from a
                window width the sidebar makes meaningless. Code docks this canvas
                four rem later (its 34rem pane plus the transcript's floor), so
                between 50 and 54rem of a Code mount the button offers to cover a
                transcript the canvas already covers; toggling there only swaps
                `flex-1` for `shrink-0` on a full-bleed pane, and one shared step
                is what lets this panel carry one set of classes into both
                surfaces. */}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={toggleFullscreen}
                  aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"}
                  className="hidden text-muted-foreground hover:text-foreground @[50rem]/split:inline-flex"
                >
                  <IconSwap
                    swapped={fullscreen}
                    from={<Maximize2 className="size-4" />}
                    to={<Minimize2 className="size-4" />}
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{fullscreen ? "Exit fullscreen" : "Fullscreen"}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" onClick={requestClose} aria-label="Close canvas" className="text-muted-foreground hover:text-foreground">
                  <ActionIcons.dismiss className="size-4" aria-hidden />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Close canvas</TooltipContent>
            </Tooltip>
          </>
        )}
      </header>

      {/* ——— Juno's suggestion, when one is waiting ———
          At the top of the panel, above history and the workspace alike, so
          it is in view whichever the reader has open: a held re-emit is a
          decision about the artifact, not about the tab on screen. Hidden on
          an incognito canvas (nothing there is persisted, so nothing can be
          held) and on a trashed row, which never opens here anyway. Apply
          lands as a new version through `onArtifactUpdated`, like a restore:
          the preview follows it, and a draft in the Code tab meets the stale-
          write guard exactly as it would after any other save. */}
      {artifact.pendingSuggestion && shareable && !artifact.deletedAt && (
        <SuggestionBar
          key={artifact.pendingSuggestion.id}
          variant="bar"
          artifactId={artifact.id}
          type={artifact.type}
          currentVersion={artifact.currentVersion}
          suggestion={artifact.pendingSuggestion}
          onResolved={onArtifactUpdated}
        />
      )}

      {/* ——— An edit kept from last time (G12) ———
          Above history and the workspace, like the suggestion: whichever tab
          is open, the reader learns their unsaved work is waiting. It stays
          until they choose, even if they start typing (a new edit is not
          written over the kept one until then). */}
      {canvasDraft.offer && (
        <DraftRestoreBar
          key={`${artifact.id}:${canvasDraft.offer.updatedAt}`}
          offer={canvasDraft.offer}
          onRestore={restoreKeptDraft}
          onDiscard={discardKeptDraft}
        />
      )}

      {/* ——— History: version rail + diff ——— */}
      {/* History and the workspace trade places rather than one replacing the
          other in a frame: the view on its way out fades on the exit rung,
          then the one coming in fades in on the base rung (`variants.fade`).
          `wait`, not a cross-fade, because the two are different layouts in
          one box and overlapping them reads as neither. Opacity only, so the
          reduced tier plays it unchanged. Nothing here remounts that did not
          already: the workspace was always rebuilt when history closed, and
          the view that leaves is drawn as it last was. `initial={false}`, so
          opening the panel is the dock's entrance and not this one too. */}
      <AnimatePresence mode="wait" initial={false}>
        {historyOpen ? (
          <motion.div
            key="history"
            variants={variants.fade}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="flex min-h-0 flex-1"
          >
            <div className="flex w-48 shrink-0 flex-col overflow-y-auto border-r border-border/60">
              <p className="px-4 pb-1.5 pt-3 font-mono text-caption text-muted-foreground">
                Versions
              </p>
              <div className="space-y-px px-2 pb-2">
                {[...artifact.versions].reverse().map((v, i) => {
                  const isTarget = v.version === targetVersion;
                  const isBase = v.version === baseVersion;
                  const isCurrent = v.version === artifact.currentVersion;
                  const origin = originLabel(v.origin ?? null);
                  return (
                    <div
                      key={v.version}
                      // Dealt in on the dense-row rung when history opens, newest
                      // first, rather than repainting as one block. Hover is the
                      // shared tonal row fill; the target keeps the accent tint,
                      // because it is state, not a pointer.
                      style={staggerDelay(i, "tight")}
                      className={cn(
                        "group flex items-center rounded-control pr-1.5 transition-colors duration-fast ease-out-soft [animation-fill-mode:backwards] motion-safe:animate-fade-in-up",
                        isTarget ? "bg-primary/10" : "hover:bg-accent"
                      )}
                    >
                      {/* rounded-control, matching the row it sits flush inside —
                          rounded-md is 8px against the row's 9px, so the focus ring
                          traced a shape one pixel tighter than the hover fill. */}
                      <button type="button" onClick={() => selectTarget(v.version)} className="min-w-0 flex-1 rounded-control px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
                        <span className="flex items-baseline gap-1.5">
                          <span className={cn("font-mono text-caption font-medium", isTarget ? "text-primary" : "text-foreground")}>v{v.version}</span>
                          {isCurrent && <span className="font-mono text-caption text-muted-foreground">current</span>}
                        </span>
                        <span className="block pt-px text-caption text-muted-foreground">
                          {origin ? `${origin} · ` : ""}
                          {timeAgo(v.createdAt)}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCompareBase(v.version)}
                        aria-label={`Compare from v${v.version}`}
                        aria-pressed={isBase}
                        className={cn(
                          "pressable shrink-0 rounded-full border px-1.5 py-0.5 font-mono text-caption coarse:min-h-9 coarse:px-2.5",
                          isBase
                            ? "border-primary/40 bg-primary/10 text-primary"
                            : "border-border/60 text-muted-foreground opacity-0 hover:border-border hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 coarse:opacity-100"
                        )}
                      >
                        base
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="flex min-w-0 flex-1 flex-col">
              <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
                <GitCompare className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="font-mono text-caption text-muted-foreground">
                  v{baseVersion} → v{targetVersion}
                </span>
                {hasChanges && (
                  <>
                    <span className="font-mono text-caption tabular-nums text-success">+{addedCount}</span>
                    <span className="font-mono text-caption tabular-nums text-destructive">−{removedCount}</span>
                  </>
                )}
                <div className="flex-1" />
                <Button variant="ghost" size="sm" onClick={copyDiff} className={contextButton}>
                  <IconSwap
                    swapped={diffCopied}
                    from={<ActionIcons.copy className="size-3.5" />}
                    to={<StatusIcons.success className="size-3.5 text-success" />}
                  />
                  Copy diff
                </Button>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button variant="ghost" size="icon-sm" onClick={() => setHistoryOpen(false)} aria-label="Close history" className="text-muted-foreground hover:text-foreground">
                      <ActionIcons.dismiss className="size-4" aria-hidden />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Close history</TooltipContent>
                </Tooltip>
              </div>

              <div
                key={`${baseVersion}-${targetVersion}`}
                tabIndex={0}
                role="region"
                aria-label={`Changes from v${baseVersion} to v${targetVersion}`}
                className="min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-safe:animate-fade-in"
              >
                {hasChanges ? (
                  <div className="min-w-max py-2 font-mono text-caption leading-relaxed">
                    {diff.map((line, idx) => (
                      <div
                        key={idx}
                        className={cn(
                          "flex border-l-2",
                          line.type === "added" ? "border-success bg-success/10" : line.type === "removed" ? "border-destructive/70 bg-destructive/10 opacity-80" : "border-transparent"
                        )}
                      >
                        {/* Full muted ink, the house rule for secondary text. These
                            were /50, which over a black ground composited to ~2.2:1:
                            the a/b line numbers that make a diff readable were the
                            least legible thing in it. tabular-nums stops the columns
                            shifting as the digit count changes. */}
                        <span className="w-9 shrink-0 select-none pr-1 text-right font-mono text-caption leading-relaxed tabular-nums text-muted-foreground">{line.aLine ?? ""}</span>
                        <span className="w-9 shrink-0 select-none pr-2 text-right font-mono text-caption leading-relaxed tabular-nums text-muted-foreground">{line.bLine ?? ""}</span>
                        <span className="whitespace-pre pr-4">{line.text || " "}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  // The house empty state at panel scale: one muted glyph, the
                  // fact, the sentence — the same shape every short state in the
                  // product takes, rather than two lines of bare type.
                  <div className="flex h-full items-center justify-center p-6 text-center">
                    <div className="flex flex-col items-center">
                      <GitCompare className="size-5 text-muted-foreground" aria-hidden />
                      <p className="mt-3 font-sans text-heading">No changes</p>
                      <p className="pt-1 text-body text-muted-foreground">v{baseVersion} and v{targetVersion} are identical.</p>
                    </div>
                  </div>
                )}
              </div>

              {targetVersion !== artifact.currentVersion && (
                <div className="flex items-center justify-between gap-3 border-t border-border/60 px-3 py-2">
                  <span className="text-caption text-muted-foreground">Restoring keeps history: v{targetVersion} becomes a new version.</span>
                  <Button size="sm" onClick={restore} loading={restoring}>
                    <ActionIcons.restore className="size-3.5" aria-hidden />
                    Restore v{targetVersion}
                  </Button>
                </div>
              )}
            </div>
          </motion.div>
        ) : (
          <motion.div
            key="workspace"
            variants={variants.fade}
            initial="hidden"
            animate="visible"
            exit="exit"
            className="flex min-h-0 flex-1 flex-col"
          >
            <Tabs value={tab} onValueChange={(v) => setTab(v as "preview" | "console" | "code")} className="flex min-h-0 flex-1 flex-col">
              {/* Workspace tab row — view switcher left, view-contextual actions right. */}
              <div className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5">
                <TabsList size="sm">
                  <TabsTrigger value="preview" className="gap-1.5">
                    {rt.mode === "console" ? <Terminal className="size-3.5" aria-hidden /> : null}
                    {rt.mode === "console" ? "Output" : isDesign ? "Design" : "Preview"}
                  </TabsTrigger>
                  <TabsTrigger value="code" className="gap-1.5">
                    Code
                  </TabsTrigger>
                  {/* Console appears once it has something to say. */}
                  {rt.mode === "web" && (consoleEntries.length > 0 || tab === "console") && (
                    <TabsTrigger value="console" className="gap-1.5">
                      Console
                      <span
                        className={cn(
                          "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-caption tabular-nums",
                          errorCount ? "bg-destructive/15 text-destructive" : "bg-muted text-muted-foreground"
                        )}
                      >
                        {consoleEntries.length}
                      </span>
                    </TabsTrigger>
                  )}
                </TabsList>

                {!isLatest && (
                  <button
                    type="button"
                    onClick={() => setPinnedVersion(null)}
                    aria-label={`Viewing v${selectedVersion}. Back to latest`}
                    className="pressable inline-flex items-center gap-1 whitespace-nowrap rounded-full border border-warning/40 bg-warning/10 px-2.5 py-1 font-mono text-caption text-warning-foreground hover:bg-warning/20"
                  >
                    v{selectedVersion}
                    {panelWide && <span className="normal-case tracking-normal">· back to latest</span>}
                  </button>
                )}

                <div className="flex-1" />

                {/* Contextual actions for the active view only. Markdown renders
                    natively (no sandbox), so run controls would be decorative. */}
                {canSizePreview && (
                  /* Icon-only, always — the words "Full", "Tablet", "Phone" cost
                     more of this row than the marks do and say nothing the marks
                     do not. The labels ride the accessible name and the title. */
                  <SegmentedControl
                    value={previewWidth}
                    onChange={setPreviewWidth}
                    ariaLabel="Preview width"
                    labelHidden
                    size="sm"
                    className="shrink-0"
                    options={[
                      { value: "full", label: "Fit the panel", icon: <Monitor className="size-3.5" aria-hidden /> },
                      { value: "tablet", label: "Tablet · 834px", icon: <Tablet className="size-3.5" aria-hidden /> },
                      { value: "phone", label: "Phone · 390px", icon: <Smartphone className="size-3.5" aria-hidden /> },
                    ]}
                  />
                )}
                {tab === "preview" && rt.mode !== "none" && !isMarkdown && !isDesign && !isSemantic && (
                  <>
                    {canInspect && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setInspecting((v) => !v)}
                            aria-label={inspecting ? "Exit element selection" : "Select an element"}
                            aria-pressed={inspecting}
                            className={cn(contextButton, inspecting && "bg-primary/10 text-primary hover:text-primary")}
                          >
                            <Crosshair className="size-3.5" aria-hidden />
                            {panelWide && <span>{inspecting ? "Selecting…" : "Select"}</span>}
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent>{inspecting ? "Click an element in the preview · Esc to cancel" : "Pick an element to ask about or modify"}</TooltipContent>
                      </Tooltip>
                    )}
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button variant="ghost" size="sm" onClick={rerun} aria-label={rt.runVerb === "Run" ? "Run again" : "Reload preview"} className={contextButton}>
                          {rt.mode === "console" ? <Play className="size-3.5" aria-hidden /> : <ActionIcons.refresh className="size-3.5" aria-hidden />}
                          {panelWide && <span>{rt.mode === "console" ? "Run" : "Reload"}</span>}
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{rt.mode === "console" ? "Run the program again" : "Reload the preview"}</TooltipContent>
                    </Tooltip>
                  </>
                )}
                {tab === "code" && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button variant="ghost" size="sm" onClick={copy} aria-label="Copy source" className={contextButton}>
                        <IconSwap
                          swapped={copied}
                          from={<ActionIcons.copy className="size-3.5" />}
                          to={<StatusIcons.success className="size-3.5 text-success" />}
                        />
                        {panelWide && <span>Copy</span>}
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Copy source</TooltipContent>
                  </Tooltip>
                )}
              </div>

              <TabsContent value="preview" className="min-h-0 flex-1 overflow-hidden">
                {/* A failed newer version never takes the last working preview with it. */}
                {canOfferLastGood && (
                  <div className="flex items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-1.5 text-caption text-destructive motion-safe:animate-fade-in">
                    <span className="min-w-0 flex-1 truncate">This version failed to render.</span>
                    {rt.mode === "web" && (
                      <Button variant="ghost" size="sm" onClick={() => setTab("console")} className="h-6 px-2 text-caption text-destructive hover:text-destructive">
                        Console
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => setPinnedVersion(lastGood!)} className="h-6 px-2 text-caption text-destructive hover:text-destructive">
                      View v{lastGood}
                    </Button>
                  </div>
                )}
                {isDesign ? (
                  /* Keyed by artifact, not version. Every checkpoint the editor
                     makes is a new version, and a version-keyed mount threw the
                     editor away on its own first save — with its undo stack —
                     and remounted it on whatever body the envelope held. The
                     editor swaps documents in place when a body it did not
                     write arrives (another version, a restore, a regeneration),
                     and `version` is how it tells those from its own. */
                  <div key={artifact.id} className="h-full motion-safe:animate-fade-in">
                    <DesignEditor
                      artifactId={artifact.id}
                      content={versionContent}
                      version={selectedVersion}
                      readOnly={!isLatest}
                      editorRef={designRef}
                      onCommitted={recordDesignCommit}
                    />
                  </div>
                ) : isSemantic ? (
                  <div key={artifact.id} className="h-full motion-safe:animate-fade-in">
                    <SemanticArtifactView
                      type={artifact.type as SemanticArtifactType}
                      content={versionContent}
                      readOnly={!isLatest || !shareable}
                      onApplyOps={async (ops) => {
                        const result = await postSemanticOps<ClientArtifact>(artifact.id, selectedVersion, ops);
                        if (result.ok) {
                          onArtifactUpdated(result.artifact);
                          return { ok: true };
                        }
                        if (result.artifact) onArtifactUpdated(result.artifact);
                        return { ok: false, error: result.error };
                      }}
                    />
                  </div>
                ) : isMarkdown ? (
                  <div
                    key={selectedVersion}
                    ref={previewScrollRef}
                    onMouseUp={captureSelection}
                    onKeyUp={captureSelection}
                    className="h-full overflow-auto px-6 py-8 motion-safe:animate-fade-in"
                  >
                    {/* A DOCUMENT GETS A MEASURE. This was full-bleed, so on a
                        canvas dragged wide a memo set at 900px+ per line — roughly
                        twice what the eye tracks without losing its place, and the
                        one artifact type whose whole job is to be read. `max-w-3xl`
                        is the product's own reading measure (ui/app-page.tsx), so
                        a document reads the same width here as it does on a page. */}
                    <div className="mx-auto w-full max-w-3xl">
                      <Markdown content={versionContent} />
                    </div>
                  </div>
                ) : (
                  /*
                   * Pinned to a device measure, the page gets a GUTTER and an edge:
                   * a 390px column butted against the panel's own background reads
                   * as a narrow preview rather than as a phone, and the one thing
                   * you are checking at that width is where the page ends.
                   */
                  <BuildStage
                    building={rebuilding}
                    content={buildSource?.content ?? ""}
                    type={buildSource?.type ?? artifact.type}
                    language={buildSource?.language ?? artifact.language}
                    streaming={!!liveSource}
                  >
                  <div
                    key={selectedVersion}
                    className={cn(
                      "h-full motion-safe:animate-fade-in",
                      frameWidth && "overflow-auto bg-muted/40 p-4",
                    )}
                  >
                    <div
                      style={frameWidth ? { width: frameWidth, maxWidth: "100%" } : undefined}
                      className={cn(
                        "h-full",
                        frameWidth && "mx-auto overflow-hidden rounded-card border border-border/60 shadow-raised",
                      )}
                    >
                    <SandboxFrame
                      type={artifact.type}
                      content={versionContent}
                      language={artifact.language}
                      runNonce={runNonce}
                      mode={rt.mode}
                      inspectEnabled={canInspect && inspecting}
                      onElementSelected={handleElementSelected}
                      onInspectExit={exitInspect}
                      onConsole={onConsole}
                      onStatus={handleRunStatus}
                      // The app's `window.alevr` (AI and saved data) runs on
                      // the owner's account, against this artifact.
                      runtimeTarget={{ artifactId: artifact.id }}
                    />
                    </div>
                  </div>
                  </BuildStage>
                )}
              </TabsContent>

              {rt.mode === "web" && (
                <TabsContent value="console" className="min-h-0 flex-1 overflow-hidden">
                  <ConsoleView entries={consoleEntries} onClear={() => setConsoleEntries([])} />
                </TabsContent>
              )}

              <TabsContent value="code" className="min-h-0 flex-1 overflow-hidden">
                <div className="flex h-full flex-col">
                  {staleConflict && (
                    <div className="flex flex-wrap items-center gap-2 border-b border-warning/40 bg-warning/10 px-3 py-2 text-caption text-warning-foreground motion-safe:animate-fade-in">
                      <span className="min-w-0 flex-1">
                        Saved elsewhere as v{staleConflict.currentVersion} while you were editing.
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          onArtifactUpdated(staleConflict);
                          discardDraft();
                        }}
                        className="h-6 px-2 text-caption"
                      >
                        Discard my draft
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => saveEdit(true)} disabled={saving} className="h-6 px-2 text-caption">
                        Save anyway
                      </Button>
                    </div>
                  )}
                  {/* Keyed by artifact only: a save bumps the version, and a
                      version-keyed remount would eject focus, caret, and scroll
                      mid-edit. Content swaps in place through the controlled value. */}
                  <div key={artifact.id} className="min-h-0 flex-1">
                    <CodeSurface
                      value={displayedContent}
                      language={isDesign ? "json" : rt.lang || artifact.language}
                      // A design document may only change through validated
                      // operations — a hand-edited body could not be inverted, so
                      // the source view is a reader, not a second write path.
                      readOnly={!isLatest || isDesign}
                      onChange={handleDraftChange}
                      onSave={isLatest && !isDesign ? () => saveEdit() : undefined}
                      onSelect={onQuote && isLatest && !dirty ? handleCodeSelect : undefined}
                      wrap={isMarkdown}
                      ariaLabel={`${artifact.title} source${isLatest ? "" : ` (v${selectedVersion}, read-only)`}`}
                    />
                  </div>
                  {/* Save bar — rises in only once there is something to save. */}
                  {dirty && (
                    <div
                      // Same rung as the header, and for the same reason: /50 over
                      // black is a half-step nobody can see, and the save bar has to
                      // read as chrome sitting on top of the code it belongs to.
                      className="flex items-center gap-2 border-t border-border/60 bg-card px-3 py-2 motion-safe:animate-rise-in"
                    >
                      {/* Where the edit is kept is the header's status word;
                          this line says what Save does. Incognito keeps
                          nothing, so there it still says the edit is unsaved. */}
                      <span className="min-w-0 truncate font-mono text-caption text-muted-foreground">
                        {persistDraft ? (
                          <>Not a version yet · saves as v{artifact.currentVersion + 1}</>
                        ) : (
                          <>Unsaved changes · saves as v{artifact.currentVersion + 1}</>
                        )}
                      </span>
                      <div className="flex-1" />
                      <Button variant="ghost" size="sm" onClick={discardDraft} disabled={saving}>
                        Discard
                      </Button>
                      <Button size="sm" onClick={() => saveEdit()} loading={saving}>
                        Save version
                      </Button>
                    </div>
                  )}
                </div>
              </TabsContent>
            </Tabs>
          </motion.div>
        )}
      </AnimatePresence>

      {shareable && (
        <ShareDialog kind="ARTIFACT" artifactId={artifact.id} open={shareOpen} onOpenChange={setShareOpen} />
      )}

      <CloseWithDraftDialog
        open={closeConfirm}
        onOpenChange={setCloseConfirm}
        persisted={persistDraft}
        // Keep draft is offered only where it is true: the edit is written
        // somewhere, or about to be by the flush that Keep runs.
        kept={canvasDraft.sync !== null && canvasDraft.sync !== "unsaved"}
        saving={saving}
        onSave={async () => {
          if (await saveEdit()) {
            setCloseConfirm(false);
            onClose();
          } else {
            // A refused save (stale, offline) leaves the edit in the editor,
            // on the Code tab where the reason is shown.
            setCloseConfirm(false);
            setTab("code");
          }
        }}
        onKeep={() => {
          canvasDraft.flush();
          setCloseConfirm(false);
          onClose();
        }}
        onDiscard={() => {
          discardDraft();
          setCloseConfirm(false);
          onClose();
        }}
      />

      {/* Floating Modify/Ask bar */}
      {selectionBar &&
        onQuote &&
        createPortal(
          <div
            ref={barRef}
            role="toolbar"
            aria-label="Selection actions"
            style={barStyle}
            onPointerDown={(e) => e.preventDefault()}
            /* z-toolbar, not z-toast: a selection toolbar must clear the popper
               layer but must never cover a toast, which is the top of the product. */
            /* `rounded-card` (12) at p-1 so its 8px keys are concentric (12 − 4);
               the same bar as the document viewer's selection actions. */
            className="surface-float overlay-glass fixed z-toolbar flex items-center gap-0.5 rounded-card p-1 motion-safe:animate-pop-in"
          >
            {/* The glyphs take the row's ink rather than the accent: coral is
                for state and the primary action, and neither verb here is
                either — they are two equal choices on a floating toolbar. */}
            <Button type="button" variant="ghost" size="sm" onClick={() => quoteSelection("ask")} className="h-7 gap-1.5 rounded-control px-2.5 coarse:h-10 coarse:px-3.5">
              <MessageCircleQuestion className="size-3.5" aria-hidden />
              Ask
            </Button>
            <span aria-hidden className="h-4 w-px bg-border/70" />
            <Button type="button" variant="ghost" size="sm" onClick={() => quoteSelection("modify")} className="h-7 gap-1.5 rounded-control px-2.5 coarse:h-10 coarse:px-3.5">
              <ActionIcons.edit className="size-3.5" aria-hidden />
              Modify
            </Button>
          </div>,
          document.body
        )}
    </div>
  );
}
