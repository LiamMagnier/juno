"use client";

import * as React from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Info,
  Maximize2,
  MoreHorizontal,
  RotateCcw,
  Save,
  Search,
  Star,
  Target,
  TriangleAlert,
  Undo2,
} from "@/components/ui/icons";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import {
  compileIntelligentUI,
  createAsyncSlotResolver,
  extractMdxSummaryLines,
  type AsyncSlotPatch,
  type CompiledLiveProgram,
} from "@/lib/live-ui/compiler";
import {
  createLiveHostBridge,
  LiveReconciler,
  sandboxValueToDisplay,
  type ReconciledNode,
  type SandboxValue,
} from "@/lib/live-ui/runtime";
import { platformFormatter, type LiveFormat, type LiveFormatter } from "@/lib/live-ui/format";
import {
  fetchRemoteLiveState,
  readLocalLiveState,
  saveRemoteLiveState,
  scopedLiveStorageKey,
  writeLocalLiveState,
} from "@/lib/live-ui/state-store";
import { publishLiveView } from "@/lib/live-ui/view-state";
import { useLiveUIHost } from "@/components/chat/live-ui/host";
import { LiveDirectChart, type ChartData } from "@/components/chat/live-ui/live-ui-chart";
import { formatInputValue } from "@/components/chat/live-ui/live-ui-controls";
import { useTweenedNumber } from "@/components/chat/live-ui/use-tweened-number";
import { cn } from "@/lib/utils";

/**
 * Elevated Phase 1 Intelligent Live UI Renderer (MDX + inline JS `useState` +
 * JSX primitives).
 *
 * Uses `LiveReconciler` so interactive controls mount and remain responsive
 * while later tokens are still streaming — moving a Slider, ticking a Checkbox,
 * or clicking a Button NEVER snaps back on incoming deltas!
 */

function asString(v: SandboxValue | undefined): string | undefined {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return undefined;
}

function asNumber(v: SandboxValue | undefined, fallback: number): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return fallback;
}

function asFormat(v: SandboxValue | undefined): LiveFormat | undefined {
  const s = asString(v);
  if (s === "number" || s === "integer" || s === "currency" || s === "percent" || s === "compact" || s === "date") {
    return s;
  }
  return undefined;
}

/** Neutralize spreadsheet formula injection when exporting CSV cells. */
export function csvEscapeCell(text: string): string {
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  if (/[",\r\n]/.test(safe)) return `"${safe.replace(/"/g, '""')}"`;
  return safe;
}

function downloadBlob(filename: string, content: string, mime: string) {
  if (typeof document === "undefined" || typeof URL === "undefined") return;
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Inline `**bold**`, `*italic*`, and `` `code` `` for MDX prose nodes. */
function InlineMdxText({ text, className }: { text: string; className?: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/g);
  return (
    <span className={className}>
      {parts.map((p, i) =>
        p.startsWith("**") && p.endsWith("**") && p.length > 4 ? (
          <strong key={i} className="font-semibold text-foreground">{p.slice(2, -2)}</strong>
        ) : p.startsWith("*") && p.endsWith("*") && p.length > 2 ? (
          <em key={i}>{p.slice(1, -1)}</em>
        ) : p.startsWith("`") && p.endsWith("`") && p.length > 2 ? (
          <code key={i} className="rounded-sm bg-surface-3 px-1 py-0.5 font-mono text-[0.875em]">{p.slice(1, -1)}</code>
        ) : (
          <React.Fragment key={i}>{p}</React.Fragment>
        ),
      )}
    </span>
  );
}

function DebouncedMetric({
  label,
  value,
  format,
  unit,
  hint,
  emphasis,
  formatter,
  currency,
}: {
  label?: string;
  value: SandboxValue;
  format?: LiveFormat;
  unit?: string;
  hint?: string;
  emphasis?: boolean;
  formatter: LiveFormatter;
  currency: string;
}) {
  const isNum = typeof value === "number" && Number.isFinite(value);
  const tweened = useTweenedNumber(isNum ? value : 0);
  const glide = isNum && Number.isInteger(value) ? Math.round(tweened) : tweened;
  const formatted = isNum
    ? formatInputValue(glide, format, unit, formatter, currency, "metric", value)
    : sandboxValueToDisplay(value) || "–";

  const [announced, setAnnounced] = React.useState(formatted);
  React.useEffect(() => {
    const t = window.setTimeout(() => setAnnounced(formatted), 500);
    return () => window.clearTimeout(t);
  }, [formatted]);

  return (
    <div className={cn("live-metric flex min-w-0 flex-col gap-1", emphasis && "live-metric-hero")}>
      {label ? <span className="live-kicker">{label}</span> : null}
      <span
        className={cn(
          "min-w-0 break-words font-semibold tabular-nums leading-[1.1] tracking-[-0.025em] text-foreground",
          emphasis ? "text-[2rem] @[28rem]:text-[2.25rem]" : "text-[1.375rem]",
        )}
      >
        {formatted}
      </span>
      {hint ? <span className="text-caption text-muted-foreground">{hint}</span> : null}
      {emphasis ? (
        <span className="sr-only" aria-live="polite">
          {label ? `${label}: ${announced}` : announced}
        </span>
      ) : null}
    </div>
  );
}

function MdxSortableTable({
  rows,
  columns,
  title,
  formatter,
  currency,
}: {
  rows: SandboxValue[];
  columns: Array<{ key: string; label: string; format?: LiveFormat }>;
  title?: string;
  formatter: LiveFormatter;
  currency: string;
}) {
  const [sortCol, setSortCol] = React.useState<number | null>(null);
  const [sortDir, setSortDir] = React.useState<"asc" | "desc">("asc");
  const [query, setQuery] = React.useState("");

  const cellVal = (row: SandboxValue, key: string): SandboxValue => {
    if (row && typeof row === "object" && !Array.isArray(row)) {
      return (row as Record<string, SandboxValue>)[key];
    }
    return row;
  };

  const formatCell = React.useCallback(
    (v: SandboxValue, fmt?: LiveFormat) => {
      if (typeof v === "number" && Number.isFinite(v)) return formatInputValue(v, fmt, undefined, formatter, currency);
      return sandboxValueToDisplay(v) || "–";
    },
    [formatter, currency],
  );

  const processed = React.useMemo(() => {
    let list = rows.slice(0, 200);
    const q = query.trim().toLowerCase();
    if (q) {
      list = list.filter((row) =>
        columns.some((col) => formatCell(cellVal(row, col.key), col.format).toLowerCase().includes(q)),
      );
    }
    if (sortCol !== null && columns[sortCol]) {
      const key = columns[sortCol].key;
      list = [...list].sort((a, b) => {
        const va = cellVal(a, key);
        const vb = cellVal(b, key);
        let cmp = 0;
        if (typeof va === "number" && typeof vb === "number") cmp = va - vb;
        else cmp = sandboxValueToDisplay(va).localeCompare(sandboxValueToDisplay(vb));
        return sortDir === "asc" ? cmp : -cmp;
      });
    }
    return list;
  }, [rows, query, sortCol, sortDir, columns, formatCell]);

  const exportCsv = () => {
    const head = columns.map((c) => csvEscapeCell(c.label)).join(",");
    const body = processed.map((row) =>
      columns.map((c) => csvEscapeCell(formatCell(cellVal(row, c.key), c.format))).join(","),
    );
    downloadBlob(`${(title || "table").toLowerCase().replace(/[^a-z0-9]+/g, "-")}.csv`, [head, ...body].join("\n"), "text/csv;charset=utf-8");
  };

  const showFilter = rows.length > 6;

  return (
    <div className="live-table overflow-hidden">
      {(showFilter || title) ? (
        <div className="live-table-controls">
          {showFilter ? (
            <div className="relative min-w-[10rem] flex-1 max-w-xs">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Filter rows…"
                aria-label="Filter table rows"
                className="h-7 pl-8 text-caption"
              />
            </div>
          ) : (
            <span className="live-kicker">{title}</span>
          )}
          <button type="button" onClick={exportCsv} className="live-chip h-7 px-2.5 text-caption">
            <Download className="size-3" aria-hidden />
            CSV
          </button>
        </div>
      ) : null}
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={title ?? columns.map((c) => c.label).join(", ")}>
        <table className="w-full min-w-0 border-collapse text-ui">
          <thead>
            <tr>
              {columns.map((col, ci) => {
                const active = sortCol === ci;
                return (
                  <th
                    key={col.key}
                    scope="col"
                    aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
                    className="border-b border-hairline px-3.5 py-2 text-left text-caption font-medium text-muted-foreground"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        if (sortCol === ci) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
                        else {
                          setSortCol(ci);
                          setSortDir("asc");
                        }
                      }}
                      className="inline-flex items-center gap-1 hover:text-foreground"
                    >
                      <span>{col.label}</span>
                      {active ? (
                        sortDir === "asc" ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />
                      ) : null}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {processed.map((row, ri) => (
              <tr key={ri} className="border-b border-hairline transition-colors duration-fast last:border-b-0 hover:bg-surface-3/60">
                {columns.map((col) => {
                  const v = cellVal(row, col.key);
                  const numeric = typeof v === "number";
                  return (
                    <td key={col.key} className={cn("px-3.5 py-2.5 align-baseline", numeric && "font-mono text-caption tabular-nums")}>
                      {formatCell(v, col.format)}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function MdxTabs({
  node,
  renderChildren,
}: {
  node: Extract<ReconciledNode, { kind: "element" }>;
  renderChildren: (list: readonly ReconciledNode[]) => React.ReactNode;
}) {
  const tabElements = node.children.filter(
    (c): c is Extract<ReconciledNode, { kind: "element" }> => c.kind === "element" && c.tag === "Tab",
  );
  const [active, setActive] = React.useState(0);
  const id = React.useId();
  if (tabElements.length === 0) return <>{renderChildren(node.children)}</>;
  const current = Math.min(active, tabElements.length - 1);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div role="tablist" className="live-tabs">
        {tabElements.map((t, i) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            id={`${id}-t${i}`}
            aria-selected={i === current}
            aria-controls={`${id}-p${i}`}
            onClick={() => setActive(i)}
            className={cn("live-tab", i === current && "bg-surface-2 text-foreground shadow-elev-1")}
          >
            {asString(t.props.label) ?? asString(t.props.title) ?? `Tab ${i + 1}`}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`${id}-p${current}`} aria-labelledby={`${id}-t${current}`} className="flex min-w-0 flex-col gap-4">
        {renderChildren(tabElements[current].children)}
      </div>
    </div>
  );
}

interface NodeRenderCtx {
  formatter: LiveFormatter;
  currency: string;
  asyncPatches: Record<string, AsyncSlotPatch>;
  onDispatch: (handlerId: string, arg?: SandboxValue) => void;
  onPrompt: (text: string) => void;
  onCopy: (text: string) => void;
}

function renderMdxNodes(nodes: readonly ReconciledNode[], ctx: NodeRenderCtx): React.ReactNode {
  return nodes.map((node) => (
    <div key={node.key} className="live-node">
      <MdxNodeView node={node} ctx={ctx} />
    </div>
  ));
}

function MdxNodeView({ node, ctx }: { node: ReconciledNode; ctx: NodeRenderCtx }) {
  const id = React.useId();
  if (node.kind === "pending") {
    return <Skeleton className="h-9 w-full" aria-hidden />;
  }
  if (node.kind === "markdown") {
    const trimmed = node.text.trim();
    if (!trimmed) return null;
    const hMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed);
    if (hMatch) {
      return <h4 className="live-display-title">{hMatch[2]}</h4>;
    }
    return (
      <p className="min-w-0 whitespace-pre-line text-ui leading-relaxed text-foreground">
        <InlineMdxText text={trimmed} />
      </p>
    );
  }

  const p = node.props;
  const h = node.handlers;
  const renderKids = (kids: readonly ReconciledNode[] = node.children) => renderMdxNodes(kids, ctx);

  switch (node.tag) {
    case "Box":
      return (
        <div className={cn("flex min-w-0 flex-col gap-3", p.padded && "rounded-field border border-hairline bg-surface-3/50 p-4")}>
          {renderKids()}
        </div>
      );
    case "Stack": {
      const isRow = asString(p.direction) === "row" || asString(p.direction) === "horizontal";
      return (
        <div
          className={cn(
            "min-w-0",
            isRow
              ? "flex flex-wrap items-center gap-3 @[28rem]:flex-nowrap"
              : "flex flex-col gap-4",
          )}
        >
          {renderKids()}
        </div>
      );
    }
    case "Grid": {
      const cols = Math.max(2, Math.min(4, Math.trunc(asNumber(p.columns ?? p.cols, 2))));
      const colCls =
        cols === 4
          ? "@[28rem]:grid-cols-2 @[44rem]:grid-cols-4"
          : cols === 3
            ? "@[28rem]:grid-cols-2 @[40rem]:grid-cols-3"
            : "@[28rem]:grid-cols-2";
      return <div className={cn("grid min-w-0 grid-cols-1 gap-4", colCls)}>{renderKids()}</div>;
    }
    case "Card":
      return (
        <div className="flex min-w-0 flex-col gap-3 rounded-field border border-hairline bg-surface-2 p-4 shadow-elev-1">
          {asString(p.title) ? <h5 className="live-display-title">{asString(p.title)}</h5> : null}
          {asString(p.subtitle) ? <p className="text-caption text-muted-foreground">{asString(p.subtitle)}</p> : null}
          {renderKids()}
        </div>
      );
    case "Heading":
      return (
        <h4 className="live-display-title">
          {asString(p.title) ?? asString(p.text) ?? renderKids()}
        </h4>
      );
    case "Text": {
      const tone = asString(p.tone);
      return (
        <p className={cn("min-w-0 text-ui leading-relaxed", tone === "muted" ? "text-muted-foreground" : "text-foreground")}>
          {asString(p.text) ? <InlineMdxText text={asString(p.text)!} /> : renderKids()}
        </p>
      );
    }
    case "Badge":
      return (
        <span className="live-badge-pill" data-tone={asString(p.tone) ?? asString(p.variant)}>
          {asString(p.label) ?? asString(p.text) ?? renderKids()}
        </span>
      );
    case "Divider":
      return <hr className="my-1 border-0 border-t border-hairline" />;
    case "Callout": {
      const tone = asString(p.tone) ?? "insight";
      const Icon = tone === "warning" ? TriangleAlert : tone === "tip" ? Star : tone === "note" ? Info : Target;
      const rule =
        tone === "warning"
          ? "border-warning/70"
          : tone === "tip"
            ? "border-success/60"
            : tone === "note"
              ? "border-foreground/25"
              : "border-foreground/60";
      return (
        <aside className={cn("flex min-w-0 flex-col gap-1.5 border-l-2 py-0.5 pl-4", rule)}>
          <p className="flex items-center gap-1.5 font-mono text-caption text-muted-foreground">
            <Icon className="size-3.5" aria-hidden />
            {asString(p.title) ?? (tone === "warning" ? "Watch out" : tone === "tip" ? "Tip" : "Key idea")}
          </p>
          <div className="live-callout-body">
            {asString(p.text) ? <InlineMdxText text={asString(p.text)!} /> : renderKids()}
          </div>
        </aside>
      );
    }
    case "Metric":
      return (
        <DebouncedMetric
          label={asString(p.label)}
          value={p.value ?? null}
          format={asFormat(p.format)}
          unit={asString(p.unit)}
          hint={asString(p.hint)}
          emphasis={Boolean(p.emphasis || p.primary)}
          formatter={ctx.formatter}
          currency={ctx.currency}
        />
      );
    case "Progress": {
      const val = asNumber(p.value, 0);
      const max = Math.max(0.0001, asNumber(p.max, 100));
      const ratio = Math.min(1, Math.max(0, val / max));
      const label = asString(p.label) ?? "Progress";
      return (
        <div className="flex min-w-0 flex-col gap-2">
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-ui text-muted-foreground">{label}</span>
            <span className="live-value">{Math.round(ratio * 100)}%</span>
          </div>
          <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(ratio * 100)} className="h-2 overflow-hidden rounded-full bg-surface-3">
            <div className="live-fill h-full origin-left rounded-full transition-transform duration-slow ease-out-soft motion-reduce:transition-none" style={{ transform: `scaleX(${ratio})` }} />
          </div>
        </div>
      );
    }
    case "Slider": {
      const min = asNumber(p.min, 0);
      const max = asNumber(p.max, 100);
      const step = Math.max(0.0001, asNumber(p.step, (max - min) / 100 || 1));
      const val = asNumber(p.value, min);
      const fmt = asFormat(p.format);
      const unit = asString(p.unit);
      const label = asString(p.label) ?? "Value";
      return (
        <div className="flex min-w-0 flex-col gap-2.5">
          <div className="flex h-5 min-w-0 items-center justify-between gap-3">
            <label htmlFor={id} id={`${id}-lbl`} className="min-w-0 truncate text-ui text-muted-foreground">
              {label}
            </label>
            <output htmlFor={id} className="live-value shrink-0">
              {formatInputValue(val, fmt, unit, ctx.formatter, ctx.currency, "input")}
            </output>
          </div>
          <Slider
            id={id}
            aria-labelledby={`${id}-lbl`}
            min={min}
            max={max}
            step={step}
            value={[val]}
            onValueChange={([next]) => {
              if (h.onChange) ctx.onDispatch(h.onChange, next);
            }}
            className="live-slider py-1"
          />
        </div>
      );
    }
    case "Checkbox": {
      const checked = Boolean(p.checked ?? p.value);
      const label = asString(p.label) ?? "";
      return (
        <button
          type="button"
          role="checkbox"
          aria-checked={checked}
          onClick={() => {
            if (h.onChange) ctx.onDispatch(h.onChange, !checked);
            else if (h.onClick) ctx.onDispatch(h.onClick, !checked);
          }}
          className="live-row"
        >
          <span aria-hidden className="live-check" data-on={checked ? "" : undefined}>
            {checked ? <Check className="size-3 motion-safe:animate-pop-in" /> : null}
          </span>
          <span className={cn("min-w-0 text-ui", checked && "text-muted-foreground line-through decoration-foreground/30")}>
            {label || renderKids()}
          </span>
        </button>
      );
    }
    case "Toggle": {
      const checked = Boolean(p.checked ?? p.value);
      const label = asString(p.label) ?? "Toggle";
      return (
        <div className="flex min-h-9 min-w-0 items-center justify-between gap-3">
          <label htmlFor={id} className="min-w-0 text-ui text-foreground">{label}</label>
          <Switch
            id={id}
            checked={checked}
            onCheckedChange={(next) => {
              if (h.onChange) ctx.onDispatch(h.onChange, next);
            }}
          />
        </div>
      );
    }
    case "Input": {
      const val = asString(p.value) ?? "";
      const label = asString(p.label);
      return (
        <div className="flex min-w-0 flex-col gap-2">
          {label ? <label htmlFor={id} className="text-ui text-muted-foreground">{label}</label> : null}
          <Input
            id={id}
            value={val}
            placeholder={asString(p.placeholder)}
            maxLength={300}
            onChange={(e) => {
              if (h.onChange) ctx.onDispatch(h.onChange, e.target.value);
            }}
          />
        </div>
      );
    }
    case "Select": {
      const rawOpts = Array.isArray(p.options) ? p.options : [];
      const options: Array<{ label: string; value: SandboxValue }> = [];
      for (const o of rawOpts) {
        if (typeof o === "string" || typeof o === "number") {
          options.push({ label: String(o), value: o });
        } else if (o && typeof o === "object" && !Array.isArray(o)) {
          const rec = o as Record<string, SandboxValue>;
          const label = asString(rec.label) ?? asString(rec.value);
          const value = rec.value ?? label;
          if (label !== undefined && value !== undefined) options.push({ label, value });
        }
      }
      if (options.length === 0) return null;
      const idx = Math.max(0, options.findIndex((o) => o.value === p.value || String(o.value) === String(p.value)));
      const label = asString(p.label) ?? "Select";
      const segmented = asString(p.style) === "segmented" || (options.length <= 4 && options.every((o) => o.label.length <= 14));
      return (
        <div className="flex min-w-0 flex-col gap-2">
          <span className="text-ui text-muted-foreground">{label}</span>
          {segmented ? (
            <SegmentedControl
              size="sm"
              ariaLabel={label}
              value={String(idx)}
              onChange={(next) => {
                const picked = options[Number(next)]?.value;
                if (h.onChange) ctx.onDispatch(h.onChange, picked);
              }}
              options={options.map((o, i) => ({ value: String(i), label: o.label }))}
              className="w-fit max-w-full"
            />
          ) : (
            <Select
              value={String(idx)}
              onValueChange={(next) => {
                const picked = options[Number(next)]?.value;
                if (h.onChange) ctx.onDispatch(h.onChange, picked);
              }}
            >
              <SelectTrigger id={id} className="max-w-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((o, i) => (
                  <SelectItem key={i} value={String(i)}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      );
    }
    case "Button": {
      const variant = asString(p.variant);
      const prompt = asString(p.prompt);
      const copyVal = asString(p.copy);
      const label = asString(p.label);
      return (
        <button
          type="button"
          disabled={Boolean(p.disabled)}
          onClick={() => {
            if (h.onClick) ctx.onDispatch(h.onClick, true);
            if (prompt) ctx.onPrompt(prompt);
            else if (copyVal) ctx.onCopy(copyVal);
          }}
          className={cn(variant === "primary" ? "live-primary" : "live-chip live-chip-lg", "w-fit max-w-full")}
        >
          <span className="truncate">{label ?? renderKids()}</span>
          {prompt ? <ArrowUpRight className="live-chip-arrow size-3.5 shrink-0" aria-hidden /> : null}
          {!prompt && copyVal ? <Copy className="size-3.5 shrink-0" aria-hidden /> : null}
        </button>
      );
    }
    case "Tabs":
      return <MdxTabs node={node} renderChildren={renderKids} />;
    case "Tab":
      return <div className="flex min-w-0 flex-col gap-3">{renderKids()}</div>;
    case "Chart": {
      const kindRaw = asString(p.kind ?? p.type) ?? "line";
      const kind: "line" | "area" | "bar" | "donut" =
        kindRaw === "bar" || kindRaw === "column"
          ? "bar"
          : kindRaw === "area"
            ? "area"
            : kindRaw === "donut" || kindRaw === "pie"
              ? "donut"
              : "line";
      const rawData = Array.isArray(p.data) ? p.data : Array.isArray(p.rows) ? p.rows : [];
      const xKey = asString(p.xKey) ?? "x";
      const yKey = asString(p.yKey) ?? "y";
      const xs: (number | string)[] = [];
      const ys: (number | null)[] = [];
      for (let i = 0; i < rawData.length; i++) {
        const item = rawData[i];
        if (item && typeof item === "object" && !Array.isArray(item)) {
          const rec = item as Record<string, SandboxValue>;
          const xv = rec[xKey] ?? rec.label ?? rec.name ?? i + 1;
          const yv = rec[yKey] ?? rec.value ?? null;
          xs.push(typeof xv === "number" || typeof xv === "string" ? xv : String(i + 1));
          ys.push(typeof yv === "number" && Number.isFinite(yv) ? yv : null);
        }
      }
      const chartD: ChartData = {
        xs,
        series: [{ label: asString(p.seriesLabel) ?? yKey, ys }],
        numericX: xs.length > 0 && xs.every((x) => typeof x === "number"),
      };
      return (
        <LiveDirectChart
          kind={kind}
          title={asString(p.title)}
          data={chartD}
          format={asFormat(p.format)}
          xFormat={asFormat(p.xFormat)}
          xLabel={asString(p.xLabel)}
          formatter={ctx.formatter}
          currency={ctx.currency}
        />
      );
    }
    case "Table": {
      const rows = Array.isArray(p.rows) ? p.rows : Array.isArray(p.data) ? p.data : [];
      const rawCols = Array.isArray(p.columns) ? p.columns : [];
      let columns: Array<{ key: string; label: string; format?: LiveFormat }> = rawCols
        .map((c) => {
          if (typeof c === "string") return { key: c, label: c };
          if (c && typeof c === "object" && !Array.isArray(c)) {
            const rec = c as Record<string, SandboxValue>;
            const key = asString(rec.key) ?? asString(rec.value);
            if (key) return { key, label: asString(rec.label) ?? key, format: asFormat(rec.format) };
          }
          return null;
        })
        .filter((x): x is { key: string; label: string; format?: LiveFormat } => x !== null);
      if (columns.length === 0 && rows[0] && typeof rows[0] === "object" && !Array.isArray(rows[0])) {
        columns = Object.keys(rows[0] as Record<string, unknown>)
          .slice(0, 8)
          .map((k) => ({ key: k, label: k }));
      }
      if (columns.length === 0) return null;
      return <MdxSortableTable rows={rows} columns={columns} title={asString(p.title)} formatter={ctx.formatter} currency={ctx.currency} />;
    }
    case "Image": {
      const query = asString(p.query) ?? asString(p.alt) ?? "";
      const slotId = `image:${query.toLowerCase().trim() || node.nodeId}`;
      const patch = ctx.asyncPatches[slotId];
      if (!patch || patch.status === "pending") {
        return <Skeleton className="aspect-[16/9] w-full rounded-field" aria-label={`Loading visual: ${query}`} />;
      }
      return (
        <figure className="live-img-plate flex flex-col">
          {patch.svgMarkup ? (
            // Safe deterministic SVG data URI rendered inside <img> (zero script execution)
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(patch.svgMarkup)}`}
              alt={patch.title ?? query}
              className="aspect-[16/9] w-full object-cover"
            />
          ) : null}
          <figcaption className="flex items-center justify-between gap-2 border-t border-hairline bg-surface-2 px-3.5 py-2 text-caption text-muted-foreground">
            <span className="truncate font-medium text-foreground">{patch.title ?? query}</span>
            {patch.attribution ? <span className="live-mono-meta shrink-0">{patch.attribution}</span> : null}
          </figcaption>
        </figure>
      );
    }
    case "Map": {
      const query = asString(p.query) ?? asString(p.location) ?? asString(p.title) ?? "Location";
      const slotId = `map:${query.toLowerCase().trim() || node.nodeId}`;
      const patch = ctx.asyncPatches[slotId];
      if (!patch || patch.status === "pending" || !patch.mapLinks) {
        return <Skeleton className="h-24 w-full rounded-field" aria-label={`Loading map for ${query}`} />;
      }
      return (
        <div className="flex flex-col gap-2.5 rounded-field border border-hairline bg-surface-3/45 p-3.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui font-medium text-foreground">{patch.title}</span>
            <a
              href={patch.mapLinks.appleUrl}
              target="_blank"
              rel="noopener noreferrer nofollow"
              referrerPolicy="no-referrer"
              className="inline-flex items-center gap-1 text-caption text-muted-foreground hover:text-foreground hover:underline"
            >
              Open in Maps
              <ExternalLink className="size-3" aria-hidden />
            </a>
          </div>
          {patch.mapLinks.stops.length > 1 ? (
            <ol className="flex flex-col gap-1.5 text-caption text-muted-foreground">
              {patch.mapLinks.stops.map((s, i) => (
                <li key={i} className="flex items-baseline justify-between gap-2">
                  <span>{i + 1}. {s.name}</span>
                  {s.time ? <span className="font-mono tabular-nums">{s.time}</span> : null}
                </li>
              ))}
            </ol>
          ) : null}
        </div>
      );
    }
    default:
      return null;
  }
}

export function IntelligentUIRenderer({
  source,
  streaming = false,
  storageScope,
}: {
  source: string;
  streaming?: boolean;
  storageScope?: string;
}) {
  const host = useLiveUIHost();
  const locale = React.useMemo(() => {
    if (typeof document === "undefined") return undefined;
    return document.documentElement.lang || (typeof navigator !== "undefined" ? navigator.language : undefined);
  }, []);
  const formatter = React.useMemo(() => platformFormatter(locale), [locale]);

  const compiled = React.useMemo(() => compileIntelligentUI(source, { streaming }), [source, streaming]);
  const lastGood = React.useRef<CompiledLiveProgram | null>(null);
  if (compiled.program) lastGood.current = compiled.program;
  const program = compiled.program ?? (streaming ? lastGood.current : null);

  const reconcilerRef = React.useRef<LiveReconciler | null>(null);
  if (!reconcilerRef.current) {
    reconcilerRef.current = new LiveReconciler({ formatter });
  }
  reconcilerRef.current.setFormatContext(formatter);

  const [rev, setRev] = React.useState(0);
  const [expanded, setExpanded] = React.useState(false);
  const [keepPrivate, setKeepPrivate] = React.useState(false);
  const [asyncPatches, setAsyncPatches] = React.useState<Record<string, AsyncSlotPatch>>({});
  const [savedToast, setSavedToast] = React.useState(false);

  const resolverRef = React.useRef<ReturnType<typeof createAsyncSlotResolver> | null>(null);
  if (!resolverRef.current) resolverRef.current = createAsyncSlotResolver();
  React.useEffect(() => () => resolverRef.current?.dispose(), []);

  // Kick off parallel async slot resolution the moment any <Image> or <Map> tag closes during streaming!
  React.useEffect(() => {
    if (!program || program.asyncSlots.length === 0) return;
    void resolverRef.current?.ensureSlots(program.asyncSlots, (patch) => {
      setAsyncPatches((prev) => (prev[patch.slotId]?.status === patch.status ? prev : { ...prev, [patch.slotId]: patch }));
    });
  }, [program]);

  // Hydrate persisted `useState` hooks once streaming finishes
  const complete = !!program && !streaming && !program.streaming;
  const scoped = React.useMemo(
    () => (complete ? scopedLiveStorageKey(storageScope ?? host.messageId, source) : null),
    [complete, storageScope, host.messageId, source],
  );
  const hydratedKey = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (!scoped || hydratedKey.current === scoped.key) return;
    hydratedKey.current = scoped.key;
    const local = readLocalLiveState(scoped.key);
    if (local?.h) {
      reconcilerRef.current?.hydrate(local.h);
      setRev((r) => r + 1);
    }
    const ctrl = new AbortController();
    void fetchRemoteLiveState(scoped.scope, scoped.hash, host.messageId, ctrl.signal).then((remote) => {
      if (remote?.h && !ctrl.signal.aborted) {
        reconcilerRef.current?.hydrate(remote.h);
        setRev((r) => r + 1);
      }
    });
    return () => ctrl.abort();
  }, [scoped, host.messageId]);

  const snapshot = React.useMemo(
    () => (program ? reconcilerRef.current!.reconcile(program) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `rev` triggers reconciliation after user actions
    [program, rev, formatter],
  );

  // Persist touched MDX `useState` slots to LRU localStorage + authenticated server API
  React.useEffect(() => {
    if (!scoped || hydratedKey.current !== scoped.key || !snapshot) return;
    const touched = reconcilerRef.current?.exportTouchedState() ?? {};
    const hasState = Object.keys(touched).length > 0;
    const payload = hasState ? { h: touched } : null;
    const localTimer = window.setTimeout(() => writeLocalLiveState(scoped.key, payload), 300);
    const remoteTimer = window.setTimeout(() => void saveRemoteLiveState(scoped.scope, scoped.hash, payload, host.messageId), 900);
    return () => {
      window.clearTimeout(localTimer);
      window.clearTimeout(remoteTimer);
    };
  }, [scoped, host.messageId, snapshot]);

  const bridge = React.useMemo(
    () =>
      createLiveHostBridge({
        onPrompt: host.onPrompt,
      }),
    [host.onPrompt],
  );

  // Publish live state back to model (`liveViews` tail)
  const viewId = React.useId();
  const stateLines = React.useMemo(
    () => (!streaming && snapshot?.dirty ? reconcilerRef.current?.describeState() ?? [] : []),
    [streaming, snapshot],
  );
  const linesKey = stateLines.join("\n");
  React.useEffect(() => {
    if (!host.messageId) return;
    publishLiveView(
      `${host.messageId}:${viewId}`,
      linesKey && !keepPrivate ? { messageId: host.messageId, title: program?.title, lines: linesKey.split("\n") } : null,
    );
  }, [host.messageId, viewId, program?.title, linesKey, keepPrivate]);
  React.useEffect(() => () => publishLiveView(`${host.messageId}:${viewId}`, null), [host.messageId, viewId]);

  React.useEffect(() => {
    if (!savedToast) return;
    const t = window.setTimeout(() => setSavedToast(false), 2400);
    return () => window.clearTimeout(t);
  }, [savedToast]);

  if (!program || !snapshot) {
    return (
      <div className="live-card my-6 flex flex-col gap-2 p-5">
        <p className="text-ui text-foreground">
          This interactive view couldn&apos;t be shown{compiled.error ? <span className="text-muted-foreground"> ({compiled.error})</span> : null}.
        </p>
        <details className="text-ui text-muted-foreground">
          <summary className="w-fit cursor-pointer select-none hover:text-foreground">Show its source</summary>
          <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-control bg-surface-3 p-3 font-mono text-caption">{source}</pre>
        </details>
      </div>
    );
  }

  const live = streaming || program.streaming;
  const ctx: NodeRenderCtx = {
    formatter,
    currency: "USD",
    asyncPatches,
    onDispatch: (handlerId, arg) => {
      reconcilerRef.current?.dispatch(handlerId, arg, {
        sendPrompt: (txt) => void bridge.sendPrompt(txt, { userGesture: true }),
        copyText: (txt) => void bridge.copy(txt),
        formatter,
      });
      setRev((r) => r + 1);
    },
    onPrompt: (txt) => void bridge.sendPrompt(txt, { userGesture: true }),
    onCopy: (txt) => void bridge.copy(txt),
  };

  const shared = !!host.messageId && !!host.onPrompt && stateLines.length > 0;
  const title = program.title ?? "Interactive view";

  const handleSaveArtifact = async () => {
    const md = `${program.title ? `# ${program.title}\n\n` : ""}\`\`\`live-ui\n${source}\n\`\`\`\n`;
    const res = await bridge.saveArtifact(
      { title, content: md, artifactType: "MARKDOWN", language: "markdown", messageId: host.messageId },
      { userGesture: true },
    );
    if (res.ok) setSavedToast(true);
  };

  const body = <div className="flex min-w-0 flex-col gap-5">{renderMdxNodes(snapshot.tree, ctx)}</div>;

  return (
    <section
      className={cn("juno-visual live-card @container relative my-6 p-5 text-foreground", "motion-safe:animate-rise-in")}
      aria-label={title}
      aria-busy={live || undefined}
      data-live-ui=""
      data-live-mdx=""
      data-live-building={live ? "" : undefined}
    >
      <header className="mb-4 flex min-h-7 items-center justify-between gap-3">
        {program.title ? (
          <h4 className="live-display-title min-w-0">{program.title}</h4>
        ) : live ? (
          <Skeleton className="h-4 w-44" />
        ) : (
          <span />
        )}
        <div className="-my-1 -mr-1.5 flex shrink-0 items-center gap-0.5">
          {snapshot.dirty ? (
            <button
              type="button"
              onClick={() => {
                reconcilerRef.current?.reset();
                setRev((r) => r + 1);
              }}
              className="live-icon-btn motion-safe:animate-fade-in"
              aria-label="Reset to defaults"
              title="Reset"
            >
              <RotateCcw className="size-3.5" aria-hidden />
            </button>
          ) : snapshot.canUndo ? (
            <button
              type="button"
              onClick={() => {
                reconcilerRef.current?.undoReset();
                setRev((r) => r + 1);
              }}
              className="live-undo motion-safe:animate-fade-in"
            >
              <Undo2 className="size-3.5" aria-hidden />
              Undo
            </button>
          ) : null}
          {!live ? (
            <>
              <button
                type="button"
                className="live-icon-btn"
                onClick={() => setExpanded(true)}
                aria-label="Expand view"
                title="Expand"
              >
                <Maximize2 className="size-3.5" aria-hidden />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="live-icon-btn" aria-label="View options" title="More actions">
                    <MoreHorizontal className="size-3.5" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem
                    onClick={() => {
                      const summary = [program.title ? `**${program.title}**` : "", ...extractMdxSummaryLines(program), ...stateLines].filter(Boolean).join("\n");
                      void bridge.copy(summary);
                    }}
                  >
                    <Copy className="mr-2 size-3.5" aria-hidden />
                    Copy summary
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => downloadBlob(`${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.mdx`, source, "text/plain;charset=utf-8")}
                  >
                    <Download className="mr-2 size-3.5" aria-hidden />
                    Download MDX source
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => void handleSaveArtifact()}>
                    {savedToast ? <Check className="mr-2 size-3.5 text-success-ink" aria-hidden /> : <Save className="mr-2 size-3.5" aria-hidden />}
                    {savedToast ? "Saved to artifacts" : "Save as artifact"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          ) : null}
        </div>
      </header>

      {expanded ? <p className="py-4 text-ui text-muted-foreground">Open in the expanded view.</p> : body}

      {shared ? (
        <div className="live-shared" role="status">
          {keepPrivate ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
          <span className="min-w-0 flex-1">{keepPrivate ? "Kept to this view" : "Shared with your next message"}</span>
          <button type="button" className="shrink-0 underline-offset-4 hover:text-foreground hover:underline" onClick={() => setKeepPrivate((v) => !v)}>
            {keepPrivate ? "Share them" : "Don't share"}
          </button>
          {keepPrivate ? null : (
            <button
              type="button"
              className="shrink-0 font-medium text-foreground underline-offset-4 hover:underline"
              onClick={() => window.dispatchEvent(new CustomEvent("juno:composer-focus"))}
            >
              Ask about it
            </button>
          )}
        </div>
      ) : null}

      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent bare className="w-[min(64rem,calc(100vw-2rem))] max-w-none max-h-[calc(100dvh-2rem)] overflow-y-auto bg-surface-2 p-0">
          <div data-live-ui="" className="@container flex min-w-0 flex-col gap-5 p-6 sm:p-8">
            <div className="flex min-w-0 flex-col pr-10">
              <DialogTitle className="live-display-title text-[1.25rem]">{title}</DialogTitle>
            </div>
            {body}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
