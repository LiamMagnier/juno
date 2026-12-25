"use client";

import * as React from "react";
import { Table2 } from "@/components/ui/icons";
import type { LiveFormatter, LiveFormat } from "@/lib/live-ui/format";
import { liveRange, type LiveScope, type LiveValue } from "@/lib/live-ui/expr";
import type { LiveComponent } from "@/lib/live-ui/spec";
import { cn } from "@/lib/utils";

type ChartSpec = Extract<LiveComponent, { type: "chart" }>;

const MAX_POINTS = 400;
const PLOT_HEIGHT = 188;

export interface ChartData {
  xs: (number | string)[];
  series: { label: string; ys: (number | null)[] }[];
  numericX: boolean;
  /** The marked x, when the chart has one and it evaluates. */
  mark?: number | null;
  error?: string;
}

/**
 * Compute tight Y domain bounds: bars and areas always anchor at 0 so lengths
 * remain honest; line charts zoom tightly onto `[min, max]` with ~6% breathing
 * room when the data sits well above (or below) zero (e.g. 180–190).
 */
export function computeYDomain(all: readonly number[], kind: "line" | "area" | "bar" | "donut"): [number, number] {
  if (all.length === 0) return [0, 1];
  const minVal = Math.min(...all);
  const maxVal = Math.max(...all);
  if (kind === "bar" || kind === "area") {
    return [Math.min(0, minVal), Math.max(0, maxVal)];
  }
  const span = maxVal - minVal;
  if (span === 0) {
    const pad = Math.abs(minVal) * 0.1 || 1;
    return [minVal - pad, maxVal + pad];
  }
  // If data is within 15% of zero, anchor at 0 for clean baseline; otherwise zoom tightly.
  const pad = span * 0.08;
  const lo = minVal > 0 && minVal - pad <= span * 0.15 ? 0 : minVal - pad;
  const hi = maxVal < 0 && maxVal + pad >= -span * 0.15 ? 0 : maxVal + pad;
  return [lo, hi];
}

/** Evaluate a chart against the scope: x range or rows, then each series. */
export function chartData(chart: ChartSpec, scope: LiveScope): ChartData {
  const series = chart.series.map((s) => ({ label: s.label, ys: [] as (number | null)[] }));
  const num = (src: string) => {
    const v = scope.evaluate(src).value;
    return typeof v === "number" ? v : null;
  };
  if (chart.parts) {
    return {
      xs: chart.parts.map((p) => p.label),
      series: [{ label: chart.series[0]?.label ?? "", ys: chart.parts.map((p) => num(p.value)) }],
      numericX: false,
    };
  }
  if (chart.x) {
    const from = num(chart.x.from);
    const to = num(chart.x.to);
    const step = num(chart.x.step);
    if (from === null || to === null || step === null) return { xs: [], series, numericX: true, error: "The chart's range could not be worked out." };
    let xs: number[] | null;
    try {
      xs = liveRange(from, to, step);
    } catch {
      xs = null;
    }
    if (!xs || xs.length > MAX_POINTS) return { xs: [], series, numericX: true, error: "The chart's range is too long to draw." };
    for (const x of xs) {
      chart.series.forEach((s, i) => {
        const v = scope.evaluate(s.y, { [chart.x!.variable]: x }).value;
        series[i].ys.push(typeof v === "number" ? v : null);
      });
    }
    const mark = chart.mark ? num(chart.mark) : null;
    return { xs, series, numericX: true, mark };
  }
  const rows = scope.evaluate(chart.rows ?? "").value;
  if (!Array.isArray(rows)) return { xs: [], series, numericX: false, error: "The chart has no rows to draw." };
  const xs: (number | string)[] = [];
  rows.slice(0, MAX_POINTS).forEach((row, index) => {
    const locals: Record<string, LiveValue> =
      row !== null && typeof row === "object" && !Array.isArray(row) ? { ...row, row, index } : { value: row, row, index };
    const xv = chart.xKey === "index" ? index + 1 : scope.evaluate(chart.xKey ?? "index", locals).value;
    xs.push(typeof xv === "number" || typeof xv === "string" ? xv : String(index + 1));
    chart.series.forEach((s, i) => {
      const v = scope.evaluate(s.y, locals).value;
      series[i].ys.push(typeof v === "number" ? v : null);
    });
  });
  return { xs, series, numericX: false };
}

/** Round tick steps (1, 2, 2.5, 5 × 10^n) — four or five gridlines. */
function niceTicks(min: number, max: number, count = 4): number[] {
  if (min === max) {
    const pad = Math.abs(min) || 1;
    min -= pad;
    max += pad;
  }
  const raw = (max - min) / count;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const start = Math.floor(min / step) * step;
  const ticks: number[] = [];
  for (let v = start; v <= max + step * 0.5 && ticks.length < 8; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

const SERIES_STROKE = [
  "hsl(var(--live, var(--primary)))",
  "hsl(var(--foreground) / 0.62)",
  "hsl(var(--foreground) / 0.42)",
  "hsl(var(--foreground) / 0.3)",
];
const SERIES_DASH = [undefined, undefined, "4 3", "1.5 3"];

interface ChartProps {
  chart: ChartSpec;
  scope: LiveScope;
  formatter: LiveFormatter;
  currency: string;
}

export function LiveChart(props: ChartProps) {
  return props.chart.kind === "donut" ? <LiveDonut {...props} /> : <LiveCartesianChart {...props} />;
}

/**
 * Direct-data chart surface shared by MDX `<Chart>` and classic JSON `LiveChart`:
 * tight non-zero Y-axis on lines, interactive legend toggle, keyboard/hover
 * crosshair readout, and a "View as table" accessibility toggle.
 */
export function LiveDirectChart({
  kind,
  title,
  data,
  format,
  xFormat,
  xLabel,
  formatter,
  currency,
}: {
  kind: "line" | "area" | "bar" | "donut";
  title?: string;
  data: ChartData;
  format?: LiveFormat;
  xFormat?: LiveFormat;
  xLabel?: string;
  formatter: LiveFormatter;
  currency: string;
}) {
  if (kind === "donut") {
    return (
      <LiveDirectDonut
        title={title}
        data={data}
        format={format}
        xFormat={xFormat}
        formatter={formatter}
        currency={currency}
      />
    );
  }
  return (
    <LiveDirectCartesian
      kind={kind}
      title={title}
      data={data}
      format={format}
      xFormat={xFormat}
      xLabel={xLabel}
      formatter={formatter}
      currency={currency}
    />
  );
}

function LiveCartesianChart({ chart, scope, formatter, currency }: ChartProps) {
  const data = React.useMemo(() => chartData(chart, scope), [chart, scope]);
  return (
    <LiveDirectCartesian
      kind={chart.kind}
      title={chart.title}
      data={data}
      format={chart.format}
      xFormat={chart.xFormat}
      xLabel={chart.x?.label}
      formatter={formatter}
      currency={currency}
    />
  );
}

function LiveDirectCartesian({
  kind,
  title,
  data,
  format,
  xFormat,
  xLabel,
  formatter,
  currency,
}: {
  kind: "line" | "area" | "bar" | "donut";
  title?: string;
  data: ChartData;
  format?: LiveFormat;
  xFormat?: LiveFormat;
  xLabel?: string;
  formatter: LiveFormatter;
  currency: string;
}) {
  const ref = React.useRef<HTMLDivElement>(null);
  const [width, setWidth] = React.useState(560);
  const [active, setActive] = React.useState<number | null>(null);
  const [hiddenSeries, setHiddenSeries] = React.useState<ReadonlySet<number>>(() => new Set());
  const [asTable, setAsTable] = React.useState(false);
  const clipId = `live-clip-${React.useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;

  React.useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(240, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fmtY = (v: number, axis = false) => {
    const fmtKind = format ?? "number";
    if (!axis) {
      const small = fmtKind === "number" && v !== 0 && Math.abs(v) < 1;
      const whole = fmtKind === "currency" && Math.abs(v) >= 1000;
      return formatter.number(v, fmtKind, {
        currency,
        digits: small ? Math.min(6, 2 - Math.floor(Math.log10(Math.abs(v)))) : whole ? 0 : undefined,
      });
    }
    if (fmtKind === "percent") return formatter.number(v, "percent", { digits: 0 });
    if (fmtKind === "currency" && Math.abs(v) < 10_000) return formatter.number(v, "currency", { currency, digits: 0 });
    return formatter.number(v, Math.abs(v) >= 10_000 ? "compact" : "number", { currency });
  };
  const fmtX = (x: number | string) => (typeof x === "number" ? formatter.number(x, xFormat ?? "number", { currency }) : x);

  if (data.error || data.xs.length === 0) {
    return (
      <figure className="flex flex-col gap-2">
        {title ? <figcaption className="text-ui font-medium">{title}</figcaption> : null}
        <p className="text-ui text-muted-foreground">{data.error ?? "Nothing to draw yet."}</p>
      </figure>
    );
  }

  const toggleSeries = (idx: number) => {
    setHiddenSeries((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else if (next.size < data.series.length - 1) next.add(idx);
      return next;
    });
  };

  const visibleSeries = data.series.map((s, i) => ({ s, i })).filter(({ i }) => !hiddenSeries.has(i));
  const all = visibleSeries.flatMap(({ s }) => s.ys.filter((v): v is number => v !== null));
  const [yMin, yMax] = computeYDomain(all, kind);
  const ticks = niceTicks(yMin, yMax);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const labelW = Math.max(28, Math.max(...ticks.map((t) => fmtY(t, true).length)) * 7.6 + 12);
  const padL = labelW;
  const padR = 8;
  const padT = 8;
  const padB = 22;
  const plotW = width - padL - padR;
  const n = data.xs.length;
  const band = kind === "bar" || !data.numericX;
  const x0 = data.numericX ? (data.xs[0] as number) : 0;
  const x1 = data.numericX ? (data.xs[n - 1] as number) : 0;
  const xPos = (x: number) => padL + (x1 === x0 ? plotW / 2 : (plotW * (x - x0)) / (x1 - x0));
  const xAt = (i: number) =>
    band ? padL + (plotW * (i + 0.5)) / n : data.numericX ? xPos(data.xs[i] as number) : padL + (n === 1 ? plotW / 2 : (plotW * i) / (n - 1));
  const markX =
    !band && data.numericX && typeof data.mark === "number" && data.mark >= Math.min(x0, x1) && data.mark <= Math.max(x0, x1)
      ? data.mark
      : null;
  const yAt = (v: number) => padT + PLOT_HEIGHT * (1 - (v - lo) / (hi - lo || 1));
  const baselineY = yAt(Math.max(lo, Math.min(hi, 0)));
  const restIndex =
    markX !== null
      ? data.xs.reduce<number>(
          (best, x, i) => (Math.abs((x as number) - markX) < Math.abs((data.xs[best] as number) - markX) ? i : best),
          0,
        )
      : n - 1;
  const shown = active ?? restIndex;
  const xTicks =
    !band && data.numericX
      ? niceTicks(Math.min(x0, x1), Math.max(x0, x1), Math.max(3, Math.floor(plotW / 70))).filter(
          (t) => t >= Math.min(x0, x1) - 1e-9 && t <= Math.max(x0, x1) + 1e-9,
        )
      : null;

  const pathFor = (ys: (number | null)[]) => {
    let d = "";
    let pen = false;
    ys.forEach((v, i) => {
      if (v === null) {
        pen = false;
        return;
      }
      d += `${pen ? "L" : "M"}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const areaFor = (ys: (number | null)[]) =>
    `${pathFor(ys)}L${xAt(lastIndex(ys)).toFixed(1)},${baselineY.toFixed(1)}L${xAt(firstIndex(ys)).toFixed(1)},${baselineY.toFixed(1)}Z`;

  const xTickEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(plotW / 72))));
  const maxLabelChars = Math.max(14, Math.min(24, Math.floor((plotW / Math.max(1, Math.ceil(n / xTickEvery))) / 6.5)));
  const onPointer = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left - padL;
    const i = band ? Math.floor((x / plotW) * n) : Math.round((x / plotW) * (n - 1));
    setActive(Math.max(0, Math.min(n - 1, i)));
  };

  const activeCount = Math.max(1, visibleSeries.length);
  const barW = Math.max(2, Math.min(36, ((plotW / n) * 0.62) / activeCount));

  return (
    <figure className="flex min-w-0 flex-col gap-2.5" ref={ref}>
      <figcaption className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <div className="flex min-w-0 items-center gap-2">
          {title ? <span className="text-ui font-medium text-foreground">{title}</span> : null}
          <button
            type="button"
            onClick={() => setAsTable((v) => !v)}
            aria-pressed={asTable}
            className="live-icon-btn"
            aria-label={asTable ? "View as chart" : "View as table"}
            title={asTable ? "View as chart" : "View as table"}
          >
            <Table2 className="size-3.5" aria-hidden />
          </button>
        </div>
        <span className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-ui tabular-nums" aria-live="polite">
          <span className="font-mono text-caption text-muted-foreground">
            {xLabel ? `${xLabel} ` : ""}
            {fmtX(data.xs[shown])}
          </span>
          {data.series.map((s, i) => {
            const hidden = hiddenSeries.has(i);
            const interactive = data.series.length > 1;
            const inner = (
              <>
                {interactive ? (
                  <svg width="14" height="6" aria-hidden className="self-center">
                    <line
                      x1="0"
                      y1="3"
                      x2="14"
                      y2="3"
                      stroke={SERIES_STROKE[i % SERIES_STROKE.length]}
                      strokeWidth="2"
                      strokeDasharray={SERIES_DASH[i % SERIES_DASH.length]}
                    />
                  </svg>
                ) : null}
                {s.label ? <span className="text-muted-foreground">{s.label}</span> : null}
                <span className="font-mono text-caption font-semibold text-foreground">
                  {s.ys[shown] === null ? "–" : fmtY(s.ys[shown]!)}
                </span>
              </>
            );
            return interactive ? (
              <button
                key={i}
                type="button"
                aria-pressed={!hidden}
                onClick={() => toggleSeries(i)}
                className={cn("inline-flex items-baseline gap-1.5 rounded-control px-1 transition-opacity hover:bg-surface-3", hidden && "opacity-35 line-through")}
              >
                {inner}
              </button>
            ) : (
              <span key={i} className="inline-flex items-baseline gap-1.5">
                {inner}
              </span>
            );
          })}
        </span>
      </figcaption>

      {asTable ? (
        <div className="live-table overflow-x-auto" tabIndex={0} role="region" aria-label={`${title ?? "Chart"} data table`}>
          <table className="w-full min-w-0 border-collapse text-ui">
            <thead>
              <tr>
                <th scope="col" className="border-b border-hairline px-3.5 py-2 text-left font-mono text-caption font-medium text-muted-foreground">
                  {xLabel || "Point"}
                </th>
                {data.series.map((s, i) => (
                  <th key={i} scope="col" className="border-b border-hairline px-3.5 py-2 text-right font-mono text-caption font-medium text-muted-foreground">
                    {s.label || `Series ${i + 1}`}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.xs.slice(0, 100).map((x, ri) => (
                <tr key={ri} className="border-b border-hairline last:border-b-0">
                  <td className="px-3.5 py-2 font-mono text-caption">{fmtX(x)}</td>
                  {data.series.map((s, ci) => (
                    <td key={ci} className="px-3.5 py-2 text-right font-mono text-caption tabular-nums">
                      {s.ys[ri] === null ? "–" : fmtY(s.ys[ri]!)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <svg
          width={width}
          height={PLOT_HEIGHT + padT + padB}
          className="max-w-full touch-pan-y select-none overflow-visible outline-none"
          role="img"
          tabIndex={0}
          aria-label={`${title ?? "Chart"}: ${data.series.map((s) => s.label || "value").join(", ")} across ${n} points. Use the arrow keys to read values.`}
          onPointerMove={onPointer}
          onPointerDown={onPointer}
          onPointerLeave={() => setActive(null)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
              e.preventDefault();
              setActive((a) => Math.max(0, Math.min(n - 1, (a ?? n - 1) + (e.key === "ArrowRight" ? 1 : -1))));
            } else if (e.key === "Home") setActive(0);
            else if (e.key === "End") setActive(n - 1);
          }}
          onBlur={() => setActive(null)}
        >
          <defs>
            <linearGradient id={`${clipId}-bar`} x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="hsl(var(--live, var(--primary)))" stopOpacity={1} />
              <stop offset="100%" stopColor="hsl(var(--live, var(--primary)))" stopOpacity={0.62} />
            </linearGradient>
          </defs>
          {ticks.map((t) => (
            <g key={t}>
              <line
                x1={padL}
                x2={width - padR}
                y1={yAt(t)}
                y2={yAt(t)}
                stroke="hsl(var(--border-subtle))"
                strokeOpacity={t === 0 ? 1 : 0.7}
                strokeWidth={1}
                strokeDasharray={t === 0 ? undefined : "2 4"}
              />
              <text x={padL - 8} y={yAt(t)} dy="0.32em" textAnchor="end" className="fill-muted-foreground font-mono text-caption tabular-nums">
                {fmtY(t, true)}
              </text>
            </g>
          ))}
          {xTicks
            ? xTicks.map((t) => (
                <text key={`t${t}`} x={xPos(t)} y={PLOT_HEIGHT + padT + 16} textAnchor="middle" className="fill-muted-foreground font-mono text-caption tabular-nums">
                  {fmtX(t)}
                </text>
              ))
            : data.xs.map((x, i) =>
                i % xTickEvery === 0 || (i === n - 1 && !band && (n - 1) % xTickEvery > xTickEvery / 2) ? (
                  <text key={i} x={xAt(i)} y={PLOT_HEIGHT + padT + 16} textAnchor="middle" className="fill-muted-foreground font-mono text-caption tabular-nums">
                    {String(fmtX(x)).slice(0, maxLabelChars)}
                  </text>
                ) : null,
              )}
          {band
            ? visibleSeries.map(({ s, i: si }, vi) =>
                s.ys.map((v, i) =>
                  v === null ? null : (
                    <rect
                      key={`${si}-${i}`}
                      x={xAt(i) - (barW * activeCount) / 2 + vi * barW}
                      y={Math.min(yAt(v), baselineY)}
                      width={Math.max(1, barW - 1)}
                      height={Math.max(1, Math.abs(baselineY - yAt(v)))}
                      rx={Math.min(3, barW / 3)}
                      fill={si === 0 ? `url(#${clipId}-bar)` : SERIES_STROKE[si % SERIES_STROKE.length]}
                      fillOpacity={active === null || active === i ? (si === 0 ? 0.85 : 1) : 0.4}
                      className="transition-[fill-opacity] duration-fast motion-reduce:transition-none"
                    />
                  ),
                ),
              )
            : visibleSeries.map(({ s, i: si }) => (
                <g key={si}>
                  {kind === "area" && si === 0 ? (
                    <>
                      <defs>
                        <linearGradient id={`${clipId}-area`} x1="0" x2="0" y1="0" y2="1">
                          <stop offset="0%" stopColor="hsl(var(--live, var(--primary)))" stopOpacity={0.22} />
                          <stop offset="100%" stopColor="hsl(var(--live, var(--primary)))" stopOpacity={0.01} />
                        </linearGradient>
                      </defs>
                      <path d={areaFor(s.ys)} fill={`url(#${clipId}-area)`} />
                      {markX !== null ? (
                        <>
                          <clipPath id={clipId}>
                            <rect x={padL} y={padT} width={Math.max(0, xPos(markX) - padL)} height={PLOT_HEIGHT} />
                          </clipPath>
                          <path d={areaFor(s.ys)} fill="hsl(var(--live, var(--primary)) / 0.16)" clipPath={`url(#${clipId})`} />
                        </>
                      ) : null}
                    </>
                  ) : null}
                  <path
                    d={pathFor(s.ys)}
                    fill="none"
                    stroke={SERIES_STROKE[si % SERIES_STROKE.length]}
                    strokeWidth={si === 0 ? 2.25 : 1.5}
                    className={si === 0 ? "live-line" : undefined}
                    pathLength={si === 0 ? 1 : undefined}
                    strokeDasharray={SERIES_DASH[si % SERIES_DASH.length]}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </g>
              ))}
          {markX !== null ? (
            <line
              x1={xPos(markX)}
              x2={xPos(markX)}
              y1={padT}
              y2={padT + PLOT_HEIGHT}
              stroke="hsl(var(--foreground) / 0.55)"
              strokeWidth={1}
              strokeDasharray="3 3"
              aria-hidden
            />
          ) : null}
          {!band ? (
            <g className={cn(active === null && "opacity-0")} aria-hidden>
              <line x1={xAt(shown)} x2={xAt(shown)} y1={padT} y2={padT + PLOT_HEIGHT} stroke="hsl(var(--foreground) / 0.25)" strokeWidth={1} />
              {visibleSeries.map(({ s, i: si }) =>
                s.ys[shown] === null ? null : (
                  <circle
                    key={si}
                    cx={xAt(shown)}
                    cy={yAt(s.ys[shown]!)}
                    r={4.5}
                    fill="hsl(var(--surface-2))"
                    stroke={SERIES_STROKE[si % SERIES_STROKE.length]}
                    strokeWidth={2.25}
                    className="live-dot"
                  />
                ),
              )}
            </g>
          ) : null}
        </svg>
      )}
    </figure>
  );
}

const DONUT_ALPHA = [1, 0.74, 0.54, 0.38, 0.26, 0.18];
const DONUT_MAX = 8;

function LiveDonut({ chart, scope, formatter, currency }: ChartProps) {
  const data = React.useMemo(() => chartData(chart, scope), [chart, scope]);
  return (
    <LiveDirectDonut
      title={chart.title}
      data={data}
      format={chart.format}
      xFormat={chart.xFormat}
      formatter={formatter}
      currency={currency}
    />
  );
}

function LiveDirectDonut({
  title,
  data,
  format,
  xFormat,
  formatter,
  currency,
}: {
  title?: string;
  data: ChartData;
  format?: LiveFormat;
  xFormat?: LiveFormat;
  formatter: LiveFormatter;
  currency: string;
}) {
  const [active, setActive] = React.useState<number | null>(null);
  const [asTable, setAsTable] = React.useState(false);
  const [drawn, setDrawn] = React.useState(false);
  React.useEffect(() => {
    const id = window.requestAnimationFrame(() => setDrawn(true));
    return () => window.cancelAnimationFrame(id);
  }, []);
  const fmtKind = format ?? "number";
  const fmt = (v: number) => formatter.number(v, fmtKind, { currency, digits: fmtKind === "currency" && Number.isInteger(v) ? 0 : undefined });

  const raw = data.xs.map((x, i) => ({
    label: typeof x === "number" ? formatter.number(x, xFormat ?? "number", { currency }) : x,
    value: data.series[0]?.ys[i] ?? null,
  }));
  const positive = raw
    .map((r, tone) => ({ ...r, tone }))
    .filter((r): r is { label: string; value: number; tone: number } => typeof r.value === "number" && r.value > 0);
  const slices =
    positive.length > DONUT_MAX
      ? [...positive.slice(0, DONUT_MAX - 1), { label: "Other", value: positive.slice(DONUT_MAX - 1).reduce((a, b) => a + b.value, 0), tone: DONUT_MAX - 1 }]
      : positive;
  const total = slices.reduce((a, b) => a + b.value, 0);

  if (data.error || slices.length === 0 || total <= 0) {
    return (
      <figure className="flex flex-col gap-2">
        {title ? <figcaption className="text-ui font-medium">{title}</figcaption> : null}
        <p className="text-ui text-muted-foreground">{data.error ?? "Nothing to draw yet."}</p>
      </figure>
    );
  }

  const size = 168;
  const stroke = 22;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const gap = slices.length > 1 ? 2.5 : 0;
  let start = 0;
  const arcs = slices.map((sl, i) => {
    const len = (sl.value / total) * c;
    const arc = { ...sl, i, len: Math.max(0.001, len - gap), offset: -start, share: sl.value / total };
    start += len;
    return arc;
  });
  const focus = active !== null ? arcs[active] : null;
  const color = (i: number) =>
    i < DONUT_ALPHA.length
      ? `hsl(var(--live, var(--primary)) / ${DONUT_ALPHA[i]})`
      : `hsl(var(--foreground) / ${Math.max(0.1, 0.3 - (i - DONUT_ALPHA.length) * 0.06)})`;
  const pct = (v: number) => formatter.number(v, "percent", { digits: v < 0.1 ? 1 : 0 });

  return (
    <figure className="flex min-w-0 flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        {title ? <figcaption className="text-ui font-medium text-foreground">{title}</figcaption> : <span />}
        <button
          type="button"
          onClick={() => setAsTable((v) => !v)}
          aria-pressed={asTable}
          className="live-icon-btn"
          aria-label={asTable ? "View as chart" : "View as table"}
          title={asTable ? "View as chart" : "View as table"}
        >
          <Table2 className="size-3.5" aria-hidden />
        </button>
      </div>
      {asTable ? (
        <div className="live-table overflow-x-auto" tabIndex={0} role="region" aria-label={`${title ?? "Share"} data table`}>
          <table className="w-full min-w-0 border-collapse text-ui">
            <thead>
              <tr>
                <th scope="col" className="border-b border-hairline px-3.5 py-2 text-left font-mono text-caption text-muted-foreground">Part</th>
                <th scope="col" className="border-b border-hairline px-3.5 py-2 text-right font-mono text-caption text-muted-foreground">Share</th>
                <th scope="col" className="border-b border-hairline px-3.5 py-2 text-right font-mono text-caption text-muted-foreground">Amount</th>
              </tr>
            </thead>
            <tbody>
              {arcs.map((a) => (
                <tr key={a.label} className="border-b border-hairline last:border-b-0">
                  <td className="px-3.5 py-2">{a.label}</td>
                  <td className="px-3.5 py-2 text-right font-mono text-caption tabular-nums">{pct(a.share)}</td>
                  <td className="px-3.5 py-2 text-right font-mono text-caption tabular-nums">{fmt(a.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="flex min-w-0 flex-col items-center gap-5 @[28rem]:flex-row @[28rem]:items-center @[28rem]:gap-7">
          <div className="relative shrink-0" style={{ width: size, height: size }}>
            <svg
              width={size}
              height={size}
              viewBox={`0 0 ${size} ${size}`}
              role="img"
              tabIndex={0}
              className="-rotate-90 outline-none"
              aria-label={`${title ?? "Share"}: ${arcs.map((a) => `${a.label} ${pct(a.share)}`).join(", ")}. Use the arrow keys to read each part.`}
              onKeyDown={(e) => {
                if (e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === "ArrowLeft" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const d = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1;
                  setActive((a) => (a === null ? (d > 0 ? 0 : arcs.length - 1) : (a + d + arcs.length) % arcs.length));
                }
              }}
              onBlur={() => setActive(null)}
              onPointerLeave={() => setActive(null)}
            >
              <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="hsl(var(--foreground) / 0.05)" strokeWidth={stroke} />
              {arcs.map((a) => (
                <circle
                  key={a.label}
                  cx={size / 2}
                  cy={size / 2}
                  r={r}
                  fill="none"
                  stroke={color(a.tone)}
                  strokeWidth={active === a.i ? stroke + 6 : stroke}
                  strokeDasharray={`${drawn ? a.len : 0} ${c}`}
                  strokeDashoffset={a.offset}
                  onPointerEnter={() => setActive(a.i)}
                  className="live-donut-slice"
                  style={{ opacity: active === null || active === a.i ? 1 : 0.45 }}
                />
              ))}
            </svg>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-6 text-center" aria-live="polite">
              <span className="max-w-full truncate text-caption text-muted-foreground">{focus ? focus.label : "Total"}</span>
              <span key={focus ? focus.i : "total"} className="live-donut-figure max-w-full truncate text-[1.25rem] font-semibold tabular-nums tracking-[-0.02em] text-foreground">
                {fmt(focus ? focus.value : total)}
              </span>
              {focus ? <span className="font-mono text-caption tabular-nums text-muted-foreground">{pct(focus.share)}</span> : null}
            </div>
          </div>
          <ul className="flex w-full min-w-0 flex-col gap-0.5">
            {arcs.map((a) => (
              <li
                key={a.label}
                onPointerEnter={() => setActive(a.i)}
                onPointerLeave={() => setActive(null)}
                className={cn(
                  "flex min-w-0 items-center gap-2.5 rounded-field px-2.5 py-1.5 text-ui transition-colors duration-fast",
                  active === a.i && "bg-surface-3",
                )}
              >
                <span className="size-2.5 shrink-0 rounded-full" style={{ background: color(a.tone) }} aria-hidden />
                <span className="min-w-0 flex-1 truncate text-foreground">{a.label}</span>
                <span className="shrink-0 font-mono text-caption tabular-nums text-muted-foreground">{pct(a.share)}</span>
                <span className="w-[6.5rem] shrink-0 text-right font-mono text-caption font-medium tabular-nums text-foreground">{fmt(a.value)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </figure>
  );
}

function firstIndex(ys: (number | null)[]): number {
  const i = ys.findIndex((v) => v !== null);
  return i < 0 ? 0 : i;
}

function lastIndex(ys: (number | null)[]): number {
  for (let i = ys.length - 1; i >= 0; i--) if (ys[i] !== null) return i;
  return 0;
}

export type { LiveFormat };
