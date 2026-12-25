import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { Hash, ChartBar, ChartColumn, ChartLine, ChartPie, FileText, Table } from "lucide-react";
import type { DbView, Property, User, ViewConfig } from "../api";
import { pageTitle } from "../store";
import { PageIcon } from "../components/PageIcon";
import { Popover, anchorOf, type Anchor } from "./cells";
import { formatResult } from "./Calculations";
import { GroupMenu, settingsOf } from "./Grouping";
import type { LinkContext } from "./relation";
import type { Row } from "./query";
import { formatNumber, numberFormatOf } from "../../shared/dbschema.ts";
import { CALCULATION_LABELS, calculationType, isGroupable, type Calculation, type TableGroup } from "../../shared/dbgroup.ts";
import {
  CHART_COLORS,
  CHART_HEIGHTS,
  CHART_KINDS,
  DEFAULT_CHART,
  canAccumulate,
  chartCalculations,
  chartData,
  chartResult,
  chartTicks,
  isAdditive,
  type ChartData,
  type ChartPoint,
  type ChartSettings,
} from "../../shared/dbchart.ts";

// ── Chart ────────────────────────────────────────────────────────────────────
// chart view: the view's groups as bars, a line, a donut or one big
// number (shared/dbchart.ts works out the values). Hovering a group reads it
// out, clicking it lists its rows, and clicking a name in the legend leaves
// that series out for now. Drawn as plain SVG at the width it's given.

const HEIGHTS: Record<ChartSettings["height"], number> = { small: 200, medium: 300, large: 420, extra_large: 560 };
const HEIGHT_LABEL: Record<ChartSettings["height"], string> = { small: "Small", medium: "Medium", large: "Large", extra_large: "Extra large" };
const KIND_LABEL: Record<ChartSettings["kind"], string> = { column: "Vertical bar", bar: "Horizontal bar", line: "Line", donut: "Donut", number: "Number" };
const KIND_ICON = { column: ChartColumn, bar: ChartBar, line: ChartLine, donut: ChartPie, number: Hash };

export const chartOf = (config: ViewConfig): ChartSettings => ({ ...DEFAULT_CHART, ...config.chart });

/** Text as wide as the axis draws it, near enough to lay out by. */
const textWidth = (s: string, size = 12) => s.length * size * 0.56;
const clip = (s: string, width: number, size = 12) => {
  const most = Math.max(1, Math.floor(width / (size * 0.56)));
  return s.length <= most ? s : `${s.slice(0, Math.max(1, most - 1)).trimEnd()}…`;
};

/** A bar with its far end rounded and its base square. */
function barPath(x: number, y: number, w: number, h: number, end: "top" | "bottom" | "left" | "right" | null): string {
  const r = end ? Math.min(4, w / 2, h / 2) : 0;
  const [tl, tr, br, bl] = [end === "top" || end === "left", end === "top" || end === "right", end === "bottom" || end === "right", end === "bottom" || end === "left"].map((on) => (on ? r : 0)) as [number, number, number, number];
  return `M${x + tl},${y}H${x + w - tr}q${tr},0 ${tr},${tr}V${y + h - br}q0,${br} ${-br},${br}H${x + bl}q${-bl},0 ${-bl},${-bl}V${y + tl}q0,${-tl} ${tl},${-tl}Z`;
}

/** A line through points, straight or curved without overshooting them. */
function linePath(pts: [number, number][], smooth: boolean): string {
  const [first, ...rest] = pts;
  if (!first) return "";
  if (!smooth || pts.length < 3) return `M${first.join()}${rest.map((p) => `L${p.join()}`).join("")}`;
  const slope = pts.map((p, i) => {
    const a = pts[i - 1];
    const b = pts[i + 1];
    if (!a || !b) return 0;
    const before = (p[1] - a[1]) / (p[0] - a[0]);
    const after = (b[1] - p[1]) / (b[0] - p[0]);
    return before * after <= 0 ? 0 : (2 * before * after) / (before + after);
  });
  return pts
    .map((p, i) => {
      const a = pts[i - 1];
      if (!a) return `M${p.join()}`;
      const d = (p[0] - a[0]) / 3;
      return `C${a[0] + d},${a[1] + slope[i - 1]! * d} ${p[0] - d},${p[1] - slope[i]! * d} ${p.join()}`;
    })
    .join("");
}

interface Series {
  key: string;
  name: string;
  fill: string;
}

export function ChartView(props: {
  view: DbView;
  /** In place of the chart's own height setting. */
  height?: number;
  rows: Row[];
  /** The title column first. */
  all: Property[];
  members: User[];
  links: LinkContext;
  onOpen: (id: string) => void;
  onSetup: (anchor: Anchor) => void;
}) {
  const { view, rows, all, members, links } = props;
  const chart = chartOf(view.config);
  const x = all.find((p) => p.id === view.config.groupBy && isGroupable(p.type));
  const split = all.find((p) => p.id === chart.splitBy && isGroupable(p.type));
  const data = useMemo(() => {
    const names = (id: string) => members.find((m) => m.id === id)?.name ?? links.row(id)?.title ?? "";
    return chartData(rows, chartOf(view.config), x, split, settingsOf(view.config), { names });
  }, [rows, view.config, x, split, members, links]);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const [left, setOff] = useState<string[]>([]);
  const [drill, setDrill] = useState<{ name: string; rows: Row[]; anchor: Anchor } | null>(null);

  const measured = chart.y ? all.find((p) => p.id === chart.y!.propertyId) : undefined;
  const format = (v: number | null) => formatResult(chartResult(chart.y, v), chart.y?.fn ?? "count", measured?.id === "title" ? null : (measured ?? null));
  const measureName = chart.y && measured ? `${CALCULATION_LABELS[chart.y.fn]} · ${measured.name}` : "Count";
  const open = (name: string, list: Row[], el: Element) => list.length && setDrill({ name: name, rows: list, anchor: anchorOf(el) });

  // A series since gone (another split) no longer counts as left out.
  const off = left.filter((k) => (chart.kind === "donut" ? data?.points : data?.series)?.some((s) => s.key === k));

  let body: ReactNode = null;
  const height = props.height ?? HEIGHTS[chart.height];
  if (!data)
    body = (
      <div className="db-chart-empty">
        <span>Choose a property for the {chart.kind === "donut" ? "slices" : "X axis"} to draw this chart.</span>
        <button className="btn" onClick={(e) => props.onSetup(anchorOf(e.currentTarget))}>
          Set up chart
        </button>
      </div>
    );
  else if (chart.kind === "number")
    body = (
      <button className="db-chart-number" onClick={(e) => open(measureName, rows, e.currentTarget)}>
        <span className="db-chart-number-value">{format(data.total)}</span>
        <span className="db-chart-number-label">{measureName}</span>
      </button>
    );
  else if (!data.points.length || (!rows.length && data.points.every((p) => !p.value))) body = <div className="db-chart-empty">Nothing to chart yet: no rows with a value here.</div>;
  else if (width) {
    const draw = { data, chart, width, height, format, measureName, xName: x?.name ?? "", off, onOpen: open };
    const series = seriesOf(data, chart);
    body = (
      <>
        {chart.kind === "donut" ? <Donut {...draw} series={series} onToggle={(k) => setOff(toggle(off, k, series.length))} /> : <Plot {...draw} series={series} />}
        {chart.kind !== "donut" && chart.legend && data.series.length > 0 && (
          <div className="db-chart-legend">
            {series.map((s) => (
              <LegendItem key={s.key} series={s} line={chart.kind === "line"} off={off.includes(s.key)} onToggle={() => setOff(toggle(off, s.key, series.length))} />
            ))}
          </div>
        )}
        {data.left > 0 && <div className="db-chart-note">{data.left} more groups aren't drawn. Filter the view, or group more widely, to see them.</div>}
      </>
    );
  }

  return (
    <div className="db-chart" ref={box}>
      {body}
      {drill && (
        <Popover anchor={drill.anchor} onClose={() => setDrill(null)} width={320} sheet>
          <div className="menu-label">
            {drill.name} · {drill.rows.length} {drill.rows.length === 1 ? "row" : "rows"}
          </div>
          {drill.rows.slice(0, 200).map((r) => (
            <button
              key={r.id}
              className="menu-item"
              onClick={() => {
                setDrill(null);
                props.onOpen(r.id);
              }}
            >
              {r.icon ? <PageIcon icon={r.icon} size={15} /> : <FileText size={15} />}
              <span className={`db-props-name${r.title ? "" : " db-untitled"}`}>{pageTitle(r)}</span>
              {measured && measured.id !== "title" && typeof r.values[measured.id] === "number" && (
                <span className="db-chart-row-value">{formatNumber(Number(r.values[measured.id]), numberFormatOf(measured))}</span>
              )}
            </button>
          ))}
        </Popover>
      )}
    </div>
  );
}

/** Leave a series out, or bring it back; never the last one showing. */
const toggle = (off: string[], key: string, count: number) => (off.includes(key) ? off.filter((k) => k !== key) : off.length < count - 1 ? [...off, key] : off);

/** Each series (a donut's slices, a split's groups) with its color; one series when nothing splits the bars. */
function seriesOf(data: ChartData<Row>, chart: ChartSettings): Series[] {
  const list = chart.kind === "donut" ? data.points : data.series;
  if (!list.length) return [{ key: "", name: "", fill: colorOf(chart.color === "auto" ? "blue" : chart.color) }];
  return list.map((s, i) => ({
    key: s.key,
    name: s.name,
    // One chosen color for several series: steps of it, from full to faint.
    fill: chart.color === "auto" ? colorOf(s.color) : `color-mix(in oklab, ${colorOf(chart.color)} ${Math.round(100 - (i * 72) / Math.max(1, list.length - 1))}%, var(--bg))`,
  }));
}
const colorOf = (c: string | undefined) => `var(--chart-${!c || c === "default" ? "gray" : c})`;

function LegendItem(props: { series: Series; line?: boolean; off: boolean; onToggle: () => void; children?: ReactNode }) {
  return (
    <button className={`db-chart-key${props.off ? " is-off" : ""}`} aria-pressed={!props.off} title={props.off ? "Show" : "Leave out"} onClick={props.onToggle}>
      <span className={`db-chart-swatch${props.line ? " is-line" : ""}`} style={{ background: props.series.fill }} />
      <span className="db-chart-key-name">{props.series.name}</span>
      {props.children}
    </button>
  );
}

interface DrawProps {
  data: ChartData<Row>;
  chart: ChartSettings;
  width: number;
  height: number;
  series: Series[];
  off: string[];
  format: (v: number | null) => string;
  measureName: string;
  xName: string;
  onOpen: (name: string, rows: Row[], el: Element) => void;
}

/** Enter or Space on a focused mark does what a click does. */
const onEnter = (act: (el: Element) => void) => (e: KeyboardEvent) => {
  if (e.key !== "Enter" && e.key !== " ") return;
  e.preventDefault();
  act(e.currentTarget as Element);
};

/** What the pointer or focus is on, read out beside it. */
function Tip(props: { at: { x: number; y: number }; width: number; title: string; rows: { key: string; fill?: string; name: string; value: string }[] }) {
  const right = props.at.x > props.width / 2;
  const style: CSSProperties = { top: Math.max(0, props.at.y), ...(right ? { right: props.width - props.at.x + 12 } : { left: props.at.x + 12 }) };
  return (
    <div className="db-chart-tip" style={style} role="status">
      <div className="db-chart-tip-title">{props.title}</div>
      {props.rows.map((r) => (
        <div key={r.key} className="db-chart-tip-row">
          {r.fill && <span className="db-chart-swatch is-line" style={{ background: r.fill }} />}
          <strong>{r.value}</strong>
          <span>{r.name}</span>
        </div>
      ))}
    </div>
  );
}

/** Bars (either way up) and lines, on one value axis. */
function Plot(props: DrawProps) {
  const { data, chart, series, off, format } = props;
  const [hover, setHover] = useState<{ i: number; x: number; y: number } | null>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const split = data.series.length > 0;
  const { points } = data;
  const flat = chart.kind === "bar";
  const line = chart.kind === "line";
  const on = series.map((s, i) => ({ ...s, i })).filter((s) => !off.includes(s.key));
  /** What a point draws for each series showing. */
  const partsOf = (p: ChartPoint<Row>) => (split ? on.map((s) => ({ ...s, value: p.parts[s.i]!.value, rows: p.parts[s.i]!.rows })) : [{ ...on[0]!, value: p.value, rows: p.rows, fill: fillOf(p) }]);
  const anyOwn = !line && !split && chart.color === "auto" && points.some((p) => p.color);
  function fillOf(p: ChartPoint<Row>) {
    return anyOwn ? colorOf(p.color) : series[0]!.fill;
  }
  const stacked = split && data.stacked && !line;

  // The range every bar, stack or line fits in, from zero.
  const reach = points.flatMap((p) => {
    const vs = partsOf(p).map((q) => q.value ?? 0);
    if (!stacked) return vs;
    return [vs.filter((v) => v > 0).reduce((a, b) => a + b, 0), vs.filter((v) => v < 0).reduce((a, b) => a + b, 0)];
  });
  const lo = Math.min(0, ...reach);
  const hi = Math.max(0, ...reach);
  const counts = !chart.y || (isAdditive(chart.y) && chart.y.fn !== "sum");
  const ticks = chartTicks(lo, hi, flat ? Math.max(2, Math.min(5, Math.floor(props.width / 110))) : chart.height === "small" ? 3 : 4, counts);
  const [min, max] = [ticks[0]!, ticks.at(-1)!];
  const tick = (v: number) => shortValue(v, max, min, format);

  const names = points.map((p) => p.name || "Untitled");
  const axisGap = chart.axisNames ? 20 : 0;
  const tickW = Math.max(...ticks.map((t) => textWidth(tick(t)))) + 10;
  const nameW = Math.min(Math.max(...names.map((n) => textWidth(n))) + 12, Math.max(70, props.width * 0.34), 200);
  const left = (flat ? nameW : tickW) + axisGap;
  const right = flat && chart.dataLabels ? 52 : 12;
  const top = chart.dataLabels && !flat ? 20 : 8;
  const bottom = 24 + axisGap;
  // Bars never get too thin to hit: a long chart grows, and scrolls inside itself.
  const lanes = split && !stacked && !line ? Math.max(1, on.length) : 1;
  const least = Math.max(line ? 6 : 14, lanes * 8);
  const width = flat ? props.width : Math.max(props.width, left + right + points.length * least);
  const height = flat ? Math.max(props.height, top + bottom + points.length * Math.max(26, lanes * 12 + 8)) : props.height;
  const plotW = width - left - right;
  const plotH = height - top - bottom;
  const band = (flat ? plotH : plotW) / points.length;
  /** A value's place along the value axis. */
  const at = (v: number) => (flat ? left + ((v - min) / (max - min)) * plotW : top + plotH - ((v - min) / (max - min)) * plotH);
  const middle = (i: number) => (flat ? top : left) + band * (i + 0.5);
  const thick = Math.min(24, (band * 0.72) / lanes);

  const labelW = Math.min(Math.max(...names.map((n) => textWidth(n))), 90) + 10;
  const every = Math.max(1, Math.ceil(labelW / band / (names.every((n) => /\d{4}$/.test(n)) ? 1 : 1.8)));

  const bars = (p: ChartPoint<Row>, i: number) => {
    let up = 0;
    let down = 0;
    const parts = partsOf(p);
    const lastUp = parts.findLast((q) => (q.value ?? 0) > 0)?.key;
    const lastDown = parts.findLast((q) => (q.value ?? 0) < 0)?.key;
    return parts.map((q, lane) => {
      if (!q.value) return null;
      const from = stacked ? (q.value > 0 ? up : down) : 0;
      const to = from + q.value;
      if (stacked && q.value > 0) up = to;
      if (stacked && q.value < 0) down = to;
      const far = !stacked || q.key === (q.value > 0 ? lastUp : lastDown);
      // Two pixels of air between the parts of a stack.
      const gap = stacked && from !== 0 ? 2 : 0;
      const [a, b] = [at(from), at(to)];
      const long = Math.max(1, Math.abs(b - a) - gap);
      const across = middle(i) - (thick * lanes + 2 * (lanes - 1)) / 2 + (stacked ? 0 : lane) * (thick + 2);
      const start = flat ? (q.value > 0 ? a + gap : b) : q.value > 0 ? b : a + gap;
      const d = flat
        ? barPath(start, across, long, thick, far ? (q.value > 0 ? "right" : "left") : null)
        : barPath(across, start, thick, long, far ? (q.value > 0 ? "top" : "bottom") : null);
      return (
        <path
          key={q.key}
          d={d}
          fill={q.fill}
          className="db-chart-mark"
          onClick={(e) => {
            if (!split) return;
            e.stopPropagation();
            setHover(null);
            props.onOpen(`${names[i]} · ${q.name}`, q.rows, e.currentTarget);
          }}
        />
      );
    });
  };

  /** The value written at the end of a bar or over a point: one per group, and only where it fits. */
  const label = (p: ChartPoint<Row>, i: number) => {
    if (!chart.dataLabels || (split && !stacked)) return null;
    const parts = partsOf(p);
    const value = split ? (parts.length === series.length ? p.value : parts.reduce((s, q) => s + (q.value ?? 0), 0)) : p.value;
    if (value === null || (split && !value)) return null;
    const text = textWidth(format(value), 11) <= (flat ? 48 : band - 2) ? format(value) : tick(value);
    if (!flat && textWidth(text, 11) > band * (line ? 1.6 : 1) + 2) return null;
    const tip = split ? parts.reduce((s, q) => s + Math.max(0, q.value ?? 0), 0) || value : value;
    return flat ? (
      <text key={p.key} x={at(tip) + (tip < 0 ? -6 : 6)} y={middle(i)} dy="0.35em" textAnchor={tip < 0 ? "end" : "start"} className="db-chart-value">
        {text}
      </text>
    ) : (
      <text key={p.key} x={middle(i)} y={at(tip) + (tip < 0 ? 14 : line ? -9 : -6)} textAnchor="middle" className="db-chart-value">
        {text}
      </text>
    );
  };

  const point = (i: number, e?: ReactPointerEvent) => {
    const r = wrap.current!.getBoundingClientRect();
    if (e) return setHover({ i, x: e.clientX - r.left, y: e.clientY - r.top - 20 });
    const scrolled = wrap.current!.firstElementChild?.scrollLeft ?? 0;
    setHover({ i, x: flat ? left + 20 : middle(i) - scrolled, y: flat ? middle(i) : top });
  };
  const hovered = hover && points[hover.i];

  return (
    <div className="db-chart-plot" ref={wrap} onPointerLeave={() => setHover(null)}>
      <div className="db-chart-scroll">
        <svg width={width} height={height} role="group" aria-label={`${props.measureName} by ${props.xName}`}>
          {ticks.map((t) =>
            flat ? (
              <g key={t}>
                {(chart.gridLines || t === 0) && <line x1={at(t)} x2={at(t)} y1={top} y2={top + plotH} className={t === 0 ? "db-chart-base" : "db-chart-grid"} />}
                <text x={at(t)} y={top + plotH + 16} textAnchor="middle" className="db-chart-tick">
                  {tick(t)}
                </text>
              </g>
            ) : (
              <g key={t}>
                {(chart.gridLines || t === 0) && <line x1={left} x2={left + plotW} y1={at(t)} y2={at(t)} className={t === 0 ? "db-chart-base" : "db-chart-grid"} />}
                <text x={left - 8} y={at(t)} dy="0.35em" textAnchor="end" className="db-chart-tick">
                  {tick(t)}
                </text>
              </g>
            ),
          )}
          {names.map((n, i) =>
            flat ? (
              <text key={points[i]!.key} x={left - 8} y={middle(i)} dy="0.35em" textAnchor="end" className="db-chart-tick">
                {clip(n, nameW - 12)}
              </text>
            ) : i % every ? null : (
              <text key={points[i]!.key} x={middle(i)} y={top + plotH + 16} textAnchor="middle" className="db-chart-tick">
                {clip(n, band * every - 6)}
              </text>
            ),
          )}
          {chart.axisNames && (
            <>
              <text x={left + plotW / 2} y={height - 4} textAnchor="middle" className="db-chart-axis">
                {flat ? props.measureName : props.xName}
              </text>
              <text transform={`translate(12 ${top + plotH / 2}) rotate(-90)`} textAnchor="middle" className="db-chart-axis">
                {flat ? props.xName : props.measureName}
              </text>
            </>
          )}
          {line && hover && <line x1={middle(hover.i)} x2={middle(hover.i)} y1={top} y2={top + plotH} className="db-chart-cross" />}
          {line &&
            on.map((s) => {
              // A group with nothing to measure breaks the line.
              const runs: [number, number][][] = [[]];
              points.forEach((p, i) => {
                const v = split ? p.parts[s.i]!.value : p.value;
                if (v === null) runs.push([]);
                else runs.at(-1)!.push([middle(i), at(v)]);
              });
              const drawn = runs.filter((r) => r.length);
              return (
                <g key={s.key}>
                  {chart.area && drawn.map((r, i) => <path key={i} d={`${linePath(r, chart.smooth)}L${r.at(-1)![0]},${at(0)}L${r[0]![0]},${at(0)}Z`} fill={s.fill} opacity={0.12} />)}
                  {drawn.map((r, i) => (
                    <path key={i} d={linePath(r, chart.smooth)} className="db-chart-line" stroke={s.fill} />
                  ))}
                </g>
              );
            })}
          {points.map((p, i) => (
            <g
              key={p.key}
              className={`db-chart-group${hover && hover.i !== i && !line ? " is-dimmed" : ""}`}
              tabIndex={0}
              role="button"
              aria-label={`${names[i]}: ${split ? partsOf(p).map((q) => `${q.name} ${format(q.value)}`).join(", ") : format(p.value)}`}
              onPointerMove={(e) => point(i, e)}
              onFocus={(e) => e.currentTarget.matches(":focus-visible") && point(i)}
              onBlur={() => setHover(null)}
              onClick={(e) => {
                setHover(null);
                props.onOpen(names[i]!, p.rows, e.currentTarget);
              }}
              onKeyDown={onEnter((el) => props.onOpen(names[i]!, p.rows, el))}
            >
              <rect x={flat ? 0 : left + band * i} y={flat ? top + band * i : top} width={flat ? width : band} height={flat ? band : plotH + 24} fill="transparent" />
              {line
                ? partsOf(p).map((q) => (q.value === null || (points.length > 30 && hover?.i !== i) ? null : <circle key={q.key} cx={middle(i)} cy={at(q.value)} r={4} fill={q.fill} className="db-chart-dot" />))
                : bars(p, i)}
            </g>
          ))}
          <g className="db-chart-values">{points.map(label)}</g>
        </svg>
      </div>
      {hover && hovered && (
        <Tip
          at={hover}
          width={props.width}
          title={names[hover.i]!}
          rows={[
            ...partsOf(hovered)
              .filter((q) => !split || q.rows.length || q.value)
              .map((q) => ({ key: q.key, fill: split ? q.fill : undefined, name: split ? q.name : props.measureName, value: format(q.value) })),
            ...(split ? [{ key: "all", name: "All together", value: format(hovered.value) }] : []),
          ]}
        />
      )}
    </div>
  );
}

/** An axis value, short once the axis reaches ten thousand: "$20K". Percents and day counts stay whole. */
function shortValue(v: number, max: number, min: number, format: (v: number | null) => string): string {
  const most = Math.max(Math.abs(max), Math.abs(min));
  const unit = most >= 1e9 ? [1e9, "B"] : most >= 1e6 ? [1e6, "M"] : most >= 1e4 ? [1e3, "K"] : null;
  const full = format(v);
  if (!unit || !v || /[%a-z]$/i.test(full)) return full;
  const n = Number((v / Number(unit[0])).toFixed(1));
  // The number swapped inside its own format, so a currency keeps its sign and side.
  return full.replace(/[\d.,]+/, `${n}${unit[1]}`).replace(/^--/, "-").replace(/^-(\D*)-/, "-$1");
}

/** A ring of slices, its legend beside it carrying each value and share. */
function Donut(props: DrawProps & { onToggle: (key: string) => void }) {
  const { data, chart, series, off, format } = props;
  const [hover, setHover] = useState<number | null>(null);
  const size = Math.min(props.height, props.width);
  const r = size / 2 - 4;
  const inner = r * 0.64;
  const shown = data.points.map((p, i) => ({ p, i, fill: series[i]!.fill })).filter((s) => !off.includes(s.p.key));
  const sum = shown.reduce((s, x) => s + (x.p.value ?? 0), 0);
  const share = (v: number | null) => `${(((v ?? 0) / (sum || 1)) * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
  let turn = -Math.PI / 2;
  const arcs = shown.map((s) => {
    const from = turn;
    // A whole ring is two halves short of closing: SVG can't draw an arc back to its start, and the points are rounded.
    const sweep = Math.min(((s.p.value ?? 0) / (sum || 1)) * Math.PI * 2, Math.PI * 2 - 0.001);
    turn += sweep;
    const p = (a: number, rad: number) => `${(size / 2 + Math.cos(a) * rad).toFixed(2)},${(size / 2 + Math.sin(a) * rad).toFixed(2)}`;
    const big = sweep > Math.PI ? 1 : 0;
    return { ...s, d: `M${p(from, r)}A${r},${r} 0 ${big} 1 ${p(from + sweep, r)}L${p(from + sweep, inner)}A${inner},${inner} 0 ${big} 0 ${p(from, inner)}Z` };
  });
  const focus = hover === null ? undefined : arcs.find((a) => a.i === hover);
  // With slices left out the middle adds up what's left; averages and the like don't add up, so it keeps the whole.
  const total = off.length && isAdditive(chart.y) ? sum : data.total;
  return (
    <div className="db-chart-donut">
      <svg width={size} height={size} role="group" aria-label={`${props.measureName} by ${props.xName}`} onPointerLeave={() => setHover(null)}>
        {arcs.map((a) => (
          <path
            key={a.p.key}
            d={a.d}
            fill={a.fill}
            className={`db-chart-slice${hover !== null && hover !== a.i ? " is-dimmed" : ""}`}
            tabIndex={0}
            role="button"
            aria-label={`${a.p.name}: ${format(a.p.value)}, ${share(a.p.value)}`}
            onPointerEnter={() => setHover(a.i)}
            onFocus={(e) => e.currentTarget.matches(":focus-visible") && setHover(a.i)}
            onBlur={() => setHover(null)}
            onClick={(e) => props.onOpen(a.p.name, a.p.rows, e.currentTarget)}
            onKeyDown={onEnter((el) => props.onOpen(a.p.name, a.p.rows, el))}
          />
        ))}
        {(chart.center || focus) && (
          <g className="db-chart-center" pointerEvents="none">
            <text x={size / 2} y={size / 2} textAnchor="middle" className="db-chart-center-value" style={{ fontSize: Math.min(30, (inner * 1.7) / Math.max(3, format(focus ? focus.p.value : total).length * 0.56)) }}>
              {format(focus ? focus.p.value : total)}
            </text>
            <text x={size / 2} y={size / 2 + 20} textAnchor="middle" className="db-chart-tick">
              {clip(focus ? `${focus.p.name} · ${share(focus.p.value)}` : props.measureName, inner * 1.7)}
            </text>
          </g>
        )}
      </svg>
      {chart.legend && (
        <div className="db-chart-legend is-list">
          {data.points.map((p, i) => (
            <LegendItem key={p.key} series={series[i]!} off={off.includes(p.key)} onToggle={() => props.onToggle(p.key)}>
              {chart.dataLabels && !off.includes(p.key) && (
                <span className="db-chart-key-value">
                  {format(p.value)} <span className="dim">{share(p.value)}</span>
                </span>
              )}
            </LegendItem>
          ))}
        </div>
      )}
    </div>
  );
}

// ── Settings ─────────────────────────────────────────────────────────────────

const Check = (props: { label: string; on: boolean; onChange: (on: boolean) => void }) => (
  <label className="db-config-check">
    <input type="checkbox" checked={props.on} onChange={(e) => props.onChange(e.target.checked)} />
    {props.label}
  </label>
);

/** The chart's settings: its kind, what each axis shows, and its style. */
export function ChartMenu(props: {
  view: DbView;
  rows: Row[];
  all: Property[];
  groups: TableGroup<unknown>[] | null;
  members: User[];
  links: LinkContext;
  onChange: (patch: Partial<ViewConfig>) => void;
}) {
  const { view, all } = props;
  const chart = chartOf(view.config);
  const set = (patch: Partial<ChartSettings>) => props.onChange({ chart: { ...chart, ...patch } });
  const [table, setTable] = useState<Anchor | null>(null);
  const number = chart.kind === "number";
  const donut = chart.kind === "donut";
  const typeOf = (p: Property) => (p.id === "title" ? "title" : calculationType(p));
  const measured = chart.y ? all.find((p) => p.id === chart.y!.propertyId) : undefined;
  const measure = (id: string) => {
    const p = all.find((q) => q.id === id);
    if (!p) return set({ y: null });
    const fns = chartCalculations(typeOf(p));
    const fn = (["sum", "checked", "count_values"] as const).find((f) => fns.includes(f)) ?? fns[0]!;
    set({ y: { propertyId: id, fn } });
  };
  return (
    <div className="db-chart-menu">
      <div className="db-chart-kinds" role="radiogroup" aria-label="Chart type">
        {CHART_KINDS.map((k) => {
          const Icon = KIND_ICON[k];
          return (
            <button key={k} role="radio" aria-checked={chart.kind === k} aria-label={KIND_LABEL[k]} title={KIND_LABEL[k]} className={chart.kind === k ? "is-on" : ""} onClick={() => set({ kind: k })}>
              <Icon size={18} />
            </button>
          );
        })}
      </div>
      {!number && (
        <>
          <div className="db-picker-hint">{donut ? "Slices" : chart.kind === "bar" ? "Bars" : "X axis"}</div>
          <GroupMenu
            properties={all.filter((p) => p.id !== "title")}
            config={view.config}
            groups={props.groups}
            required
            chart={{ valueSort: chart.valueSort, onValueSort: (valueSort, sort) => props.onChange({ chart: { ...chart, valueSort }, ...(sort ? { groupSettings: { ...settingsOf(view.config), sort } } : {}) }) }}
            members={props.members}
            links={props.links}
            onChange={props.onChange}
          />
        </>
      )}
      <div className="db-picker-hint">{number || donut ? "Value" : chart.kind === "bar" ? "Bar length" : "Y axis"}</div>
      <div className="db-config">
        <label className="db-config-field">
          <span>What to show</span>
          <select className="db-select" value={measured?.id ?? ""} onChange={(e) => measure(e.target.value)}>
            <option value="">Count of rows</option>
            {all.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        {chart.y && measured && (
          <label className="db-config-field">
            <span>Calculate</span>
            <select className="db-select" value={chart.y.fn} onChange={(e) => set({ y: { propertyId: measured.id, fn: e.target.value as Calculation } })}>
              {chartCalculations(typeOf(measured)).map((fn) => (
                <option key={fn} value={fn}>
                  {CALCULATION_LABELS[fn]}
                </option>
              ))}
            </select>
          </label>
        )}
        {!number && !donut && (
          <>
            <label className="db-config-field">
              <span>Split by</span>
              <select className="db-select" value={chart.splitBy ?? ""} onChange={(e) => set({ splitBy: e.target.value || null })}>
                <option value="">None</option>
                {all
                  .filter((p) => p.id !== "title" && p.id !== view.config.groupBy && isGroupable(p.type))
                  .map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
              </select>
            </label>
            {canAccumulate(chart, settingsOf(view.config)) && <Check label="Cumulative" on={chart.cumulative} onChange={(cumulative) => set({ cumulative })} />}
          </>
        )}
      </div>
      {!number && (
        <>
          <div className="db-picker-hint">Style</div>
          <div className="db-config">
            <div className="db-chart-pair">
              <label className="db-config-field">
                <span>Color</span>
                <select className="db-select" value={chart.color} onChange={(e) => set({ color: e.target.value as ChartSettings["color"] })}>
                  {CHART_COLORS.map((c) => (
                    <option key={c} value={c}>
                      {c[0]!.toUpperCase() + c.slice(1)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="db-config-field">
                <span>Height</span>
                <select className="db-select" value={chart.height} onChange={(e) => set({ height: e.target.value as ChartSettings["height"] })}>
                  {CHART_HEIGHTS.map((h) => (
                    <option key={h} value={h}>
                      {HEIGHT_LABEL[h]}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {!donut && <Check label="Grid lines" on={chart.gridLines} onChange={(gridLines) => set({ gridLines })} />}
            {!donut && <Check label="Axis names" on={chart.axisNames} onChange={(axisNames) => set({ axisNames })} />}
            <Check label="Data labels" on={chart.dataLabels} onChange={(dataLabels) => set({ dataLabels })} />
            {(donut || chart.splitBy) && <Check label="Legend" on={chart.legend} onChange={(legend) => set({ legend })} />}
            {donut && <Check label="Value in center" on={chart.center} onChange={(center) => set({ center })} />}
            {chart.kind === "line" && <Check label="Smooth line" on={chart.smooth} onChange={(smooth) => set({ smooth })} />}
            {chart.kind === "line" && <Check label="Shaded area" on={chart.area} onChange={(area) => set({ area })} />}
          </div>
          <div className="menu-sep" />
          <button className="menu-item" onClick={(e) => setTable(anchorOf(e.currentTarget))}>
            <Table size={15} /> View chart data
          </button>
        </>
      )}
      {table && (
        <Popover anchor={table} onClose={() => setTable(null)} width={420} sheet>
          <ChartTable {...props} />
        </Popover>
      )}
    </div>
  );
}

/** The chart as numbers in a table. */
function ChartTable(props: { view: DbView; rows: Row[]; all: Property[]; members: User[]; links: LinkContext }) {
  const { view, all } = props;
  const chart = chartOf(view.config);
  const find = (id: string | null) => all.find((p) => p.id === id && isGroupable(p.type));
  const x = find(view.config.groupBy);
  const names = (id: string) => props.members.find((m) => m.id === id)?.name ?? props.links.row(id)?.title ?? "";
  const data = chartData(props.rows, chart, x, find(chart.splitBy), settingsOf(view.config), { names });
  const measured = chart.y && chart.y.propertyId !== "title" ? (all.find((p) => p.id === chart.y!.propertyId) ?? null) : null;
  const cell = (v: number | null) => formatResult(chartResult(chart.y, v), chart.y?.fn ?? "count", measured);
  if (!data) return <div className="db-config-note">No groups yet.</div>;
  return (
    <table className="db-chart-table">
      <thead>
        <tr>
          <th>{x?.name}</th>
          {data.series.map((s) => (
            <th key={s.key}>{s.name}</th>
          ))}
          <th>{chart.y ? CALCULATION_LABELS[chart.y.fn] : "Count"}</th>
        </tr>
      </thead>
      <tbody>
        {data.points.map((p) => (
          <tr key={p.key}>
            <td>{p.name}</td>
            {p.parts.map((q, i) => (
              <td key={i}>{cell(q.value)}</td>
            ))}
            <td>{cell(p.value)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
