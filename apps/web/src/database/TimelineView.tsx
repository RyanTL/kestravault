import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { ChevronLeft, ChevronRight, FileText, PanelLeftClose, PanelLeftOpen, Plus, Trash2 } from "lucide-react";
import type { DbView, Page, Property, PropertyValue, ViewConfig } from "../api";
import { pageTitle } from "../store";
import { PageIcon } from "../components/PageIcon";
import { Popover, PropertyIcon, formatDateValue, type Anchor } from "./cells";
import type { Row } from "./query";
import type { RowTint } from "./rowTint";
import { shiftsFor, type DatabaseHandle } from "./useDatabase";
import { TIMELINE_ZOOMS, type TimelineZoom } from "../../shared/dbschema.ts";
import { addDays, daysBetween, moveDate, resizeDate, splitDate, ymd } from "../../shared/dbdate.ts";
import { DAY_WIDTH, STEP, ZOOM_LABEL, arrowPath, barGeometry, dayAt, timelineTicks, timelineWindow } from "./timeline";

// ── Timeline ─────────────────────────────────────────────────────────────────
// timeline view: each row a bar on a horizontal time axis, from its
// date's start to its end (a single date is one day). Drag a bar to move it,
// drag either end to change when it starts or ends; a row with no date gets
// one by clicking its lane. The row titles sit in a table on the left that the
// view can hide, and the axis zooms by day, week or month. With dependencies on,
// arrows run from each bar to the ones it blocks: drag the dot after a bar onto
// another to add one, click an arrow to remove it.

const TABLE_WIDTH = 240;
/** Bars narrower than this show their title beside them, not inside. */
const SHORT_BAR = 64;
const ROW_HEIGHT = 36;

/** A bar being dragged: the whole bar or one edge, and how many days it has moved. */
interface Drag {
  rowId: string;
  mode: "move" | "start" | "end";
  x: number;
  days: number;
}

/** An arrow being drawn from a bar, to the pointer or the row under it. */
interface Linking {
  from: string;
  x: number;
  y: number;
  to: string | null;
}

export function TimelineView(props: {
  tint: RowTint;
  view: DbView;
  handle: DatabaseHandle;
  rows: Row[];
  properties: Property[];
  onOpen: (id: string) => void;
  onNew: (values?: Record<string, PropertyValue>) => Promise<Page | undefined>;
  onConfig: (patch: Partial<ViewConfig>) => void;
}) {
  const { rows, properties, view, handle } = props;
  const zoom: TimelineZoom = view.config.timelineZoom ?? "week";
  const showTable = view.config.timelineTable !== false;
  const today = ymd(new Date());
  const [anchor, setAnchor] = useState(today);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [linking, setLinking] = useState<Linking | null>(null);
  const [arrowMenu, setArrowMenu] = useState<{ from: string; to: string; anchor: Anchor } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const dateProp = properties.find((p) => p.id === view.config.dateProperty && p.type === "date");

  const { start, days } = timelineWindow(anchor, zoom);
  const w = DAY_WIDTH[zoom];
  const width = days * w;
  const ticks = useMemo(() => timelineTicks(start, days, zoom), [start, days, zoom]);
  const tableWidth = showTable ? TABLE_WIDTH : 0;

  // Bring the anchor day into view, a little in from the left, whenever it or the zoom changes.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollLeft = Math.max(0, daysBetween(start, anchor) * w - (el.clientWidth - tableWidth) / 4);
  }, [anchor, zoom, start, w, tableWidth]);

  if (!dateProp) {
    const dates = properties.filter((p) => p.type === "date");
    return (
      <div className="db-board-empty">
        <p className="dim">Show this timeline's rows by a date property.</p>
        {dates.map((p) => (
          <button key={p.id} className="ghost-btn" onClick={() => props.onConfig({ dateProperty: p.id })}>
            <PropertyIcon type="date" /> {p.name}
          </button>
        ))}
        {!dates.length && (
          <button
            className="ghost-btn"
            onClick={async () => {
              const p = await handle.addProperty("date", "Date");
              if (p) props.onConfig({ dateProperty: p.id });
            }}
          >
            <Plus size={14} /> Add a Date property
          </button>
        )}
      </div>
    );
  }

  /** The dragged row's date as it would be now. */
  const dragged = (row: Row): string | null => {
    const v = row.values[dateProp.id];
    if (typeof v !== "string") return null;
    if (!drag?.days) return v;
    const { start: from, end } = splitDate(v);
    if (drag.mode === "move") return moveDate(v, addDays(from, drag.days));
    return resizeDate(v, drag.mode, addDays(drag.mode === "start" ? from : (end ?? from), drag.days));
  };

  const dragRow = drag?.days ? rows.find((r) => r.id === drag.rowId) : undefined;
  const dragTo = dragRow && dragged(dragRow);
  // The rows it blocks move along while it's still being dragged.
  const shifted = dragRow && dragTo && handle.data ? shiftsFor(handle.data, dragRow.id, dateProp.id, dragTo) : null;
  /** A row's date as the bar shows it: moved or resized while it, or a row it waits for, is being dragged. */
  const shownValue = (row: Row): string | null => {
    if (row.id === dragRow?.id) return dragTo ?? null;
    const v = shifted?.get(row.id) ?? row.values[dateProp.id];
    return typeof v === "string" ? v : null;
  };

  const deps = handle.data?.dependencies ?? null;
  const linksOf = (row: Row | undefined, prop: string): string[] => {
    const v = row?.values[prop];
    return Array.isArray(v) ? v : [];
  };
  const bars = new Map(
    rows.flatMap((row, i) => {
      const value = shownValue(row);
      return value ? [[row.id, { ...barGeometry(value, start, zoom), y: (i + 0.5) * ROW_HEIGHT }] as const] : [];
    }),
  );
  const arrows = deps
    ? rows.flatMap((row) =>
        linksOf(row, deps.blockedBy).flatMap((from) => {
          const [a, b] = [bars.get(from), bars.get(row.id)];
          return a && b ? [{ from, to: row.id, path: arrowPath(a.left + a.width, a.y, b.left, b.y, ROW_HEIGHT) }] : [];
        }),
      )
    : [];
  /** Whether a row can wait for `from`: not already, and not something `from` itself waits for. */
  const canWait = (id: string, from: string): boolean => {
    if (!deps || !bars.has(id)) return false;
    const seen = new Set([from]);
    for (const up of seen) for (const next of linksOf(handle.rows.find((r) => r.id === up), deps.blockedBy)) seen.add(next);
    return !seen.has(id) && !linksOf(rows.find((r) => r.id === id), deps.blockedBy).includes(from);
  };
  const startLink = (e: ReactPointerEvent, row: Row) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const bar = bars.get(row.id)!;
    setLinking({ from: row.id, x: bar.left + bar.width, y: bar.y, to: null });
  };
  const slideLink = (e: ReactPointerEvent) => {
    if (!linking || !body.current) return;
    e.stopPropagation();
    const box = body.current.getBoundingClientRect();
    const y = e.clientY - box.top;
    const over = rows[Math.floor(y / ROW_HEIGHT)]?.id;
    setLinking({ ...linking, x: e.clientX - box.left - tableWidth, y, to: over && canWait(over, linking.from) ? over : null });
  };
  const dropLink = (e: ReactPointerEvent) => {
    e.stopPropagation();
    if (deps && linking?.to) handle.setValue(linking.to, deps.blockedBy, [...linksOf(rows.find((r) => r.id === linking.to), deps.blockedBy), linking.from]);
    setLinking(null);
  };

  const grab = (e: ReactPointerEvent, row: Row, mode: Drag["mode"]) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    setDrag({ rowId: row.id, mode, x: e.clientX, days: 0 });
  };
  const slide = (e: ReactPointerEvent) => {
    if (!drag) return;
    const n = Math.round((e.clientX - drag.x) / w);
    if (n !== drag.days) setDrag({ ...drag, days: n });
  };
  const drop = (row: Row) => {
    if (!drag) return;
    const next = dragged(row);
    const moved = drag.days !== 0;
    setDrag(null);
    if (!moved) {
      if (drag.mode === "move") props.onOpen(row.id);
      return;
    }
    if (next && next !== row.values[dateProp.id]) handle.setValue(row.id, dateProp.id, next);
  };

  const label = new Date(`${anchor}T00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const todayLeft = daysBetween(start, today) * w;

  return (
    <div className={`db-tl is-${zoom}`}>
      <div className="db-tl-head">
        <span className="db-tl-title">{label}</span>
        <button
          className={`ghost-btn${showTable ? "" : " is-on"}`}
          title={showTable ? "Hide the table" : "Show the table"}
          onClick={() => props.onConfig({ timelineTable: !showTable })}
        >
          {showTable ? <PanelLeftClose size={14} /> : <PanelLeftOpen size={14} />}
          <span className="db-tool-label">Table</span>
        </button>
        <select
          className="db-select db-tl-zoom"
          aria-label="Zoom"
          value={zoom}
          onChange={(e) => props.onConfig({ timelineZoom: e.target.value as TimelineZoom })}
        >
          {TIMELINE_ZOOMS.map((z) => (
            <option key={z} value={z}>
              {ZOOM_LABEL[z]}
            </option>
          ))}
        </select>
        <button className="icon-btn" title="Earlier" onClick={() => setAnchor((a) => addDays(a, -STEP[zoom]))}>
          <ChevronLeft size={16} />
        </button>
        <button className="ghost-btn" onClick={() => setAnchor(today)}>
          Today
        </button>
        <button className="icon-btn" title="Later" onClick={() => setAnchor((a) => addDays(a, STEP[zoom]))}>
          <ChevronRight size={16} />
        </button>
      </div>
      <div className="db-tl-scroll" ref={scroller}>
        <div className="db-tl-inner" style={{ width: tableWidth + width, ["--tl-table" as string]: `${tableWidth}px` }}>
          <div className="db-tl-axis">
            {showTable && (
              <div className="db-tl-cell db-tl-th" style={{ width: TABLE_WIDTH }}>
                {/* The two label rows' height, so the first row lines up. */}
              </div>
            )}
            <div className="db-tl-scale" style={{ width }}>
              <div className="db-tl-ticks">
                {ticks.top.map((t) => (
                  <span key={t.left} className="db-tl-tick is-top" style={{ left: t.left, width: t.width }}>
                    <span>{t.label}</span>
                  </span>
                ))}
              </div>
              <div className="db-tl-ticks">
                {ticks.bottom.map((t) => (
                  <span key={t.left} className={`db-tl-tick${t.weekend ? " is-weekend" : ""}`} style={{ left: t.left, width: t.width }}>
                    {t.label}
                  </span>
                ))}
              </div>
            </div>
          </div>
          <div className="db-tl-body" ref={body}>
            {/* Grid lines, weekend shading and the today line behind the bars. */}
            <div className="db-tl-grid" style={{ left: tableWidth, width }} aria-hidden>
              {ticks.bottom.map((t) => (
                <span key={t.left} className={`db-tl-col${t.weekend ? " is-weekend" : ""}`} style={{ left: t.left, width: t.width }} />
              ))}
              {todayLeft >= 0 && todayLeft < width && <span className="db-tl-today" style={{ left: todayLeft + w / 2 }} />}
            </div>
            {deps && (
              <svg className="db-tl-arrows" style={{ left: tableWidth }} width={width} height={rows.length * ROW_HEIGHT}>
                <defs>
                  <marker id={`${view.id}-tip`} viewBox="0 0 6 8" refX="5.5" refY="4" markerWidth="6" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto">
                    <path d="M0 0 L6 4 L0 8 Z" />
                  </marker>
                </defs>
                {arrows.map((a) => (
                  <g
                    key={`${a.from} ${a.to}`}
                    className={`db-tl-arrow${arrowMenu?.from === a.from && arrowMenu.to === a.to ? " is-on" : ""}`}
                    onClick={(e) => setArrowMenu({ from: a.from, to: a.to, anchor: { left: e.clientX, top: e.clientY - 6, bottom: e.clientY + 6 } })}
                  >
                    <path className="db-tl-arrow-hit" d={a.path} />
                    <path d={a.path} markerEnd={`url(#${view.id}-tip)`} />
                  </g>
                ))}
                {linking &&
                  (() => {
                    const from = bars.get(linking.from);
                    const to = linking.to ? bars.get(linking.to) : null;
                    if (!from) return null;
                    const [x, y] = to ? [to.left, to.y] : [linking.x, linking.y];
                    const end = from.left + from.width;
                    return <path className="db-tl-arrow is-new" d={to ? arrowPath(end, from.y, x, y, ROW_HEIGHT) : `M${end} ${from.y} L${x} ${y}`} markerEnd={`url(#${view.id}-tip)`} />;
                  })()}
              </svg>
            )}
            {rows.map((row) => {
              const value = shownValue(row);
              const bar = value ? barGeometry(value, start, zoom) : null;
              return (
                <div key={row.id} className="db-tl-row">
                  {showTable && (
                    <div
                      className="db-tl-cell db-tl-name"
                      style={{ width: TABLE_WIDTH }}
                      role="link"
                      tabIndex={0}
                      onClick={() => props.onOpen(row.id)}
                      onKeyDown={(e) => e.key === "Enter" && props.onOpen(row.id)}
                    >
                      <span className="db-row-icon">{row.icon ? <PageIcon icon={row.icon} size={14} /> : <FileText size={14} />}</span>
                      <span className={row.title ? "db-tl-name-text" : "db-tl-name-text db-untitled"}>{pageTitle(row)}</span>
                    </div>
                  )}
                  <div
                    className={`db-tl-lane${bar ? "" : " is-empty"}`}
                    style={{ width }}
                    title={bar ? undefined : `Click to set ${dateProp.name}`}
                    onClick={(e) => {
                      // A row without a date lands on the day clicked.
                      if (bar) return;
                      handle.setValue(row.id, dateProp.id, dayAt(e.clientX - e.currentTarget.getBoundingClientRect().left, start, zoom));
                    }}
                  >
                    {bar && value && (
                      <div
                        className={`db-tl-bar${props.tint(row)}${drag?.rowId === row.id ? " is-dragging" : ""}${bar.width < SHORT_BAR ? " is-short" : ""}${deps ? " has-dot" : ""}${linking?.to === row.id ? " is-target" : ""}${linking?.from === row.id ? " is-linking" : ""}`}
                        style={{ left: bar.left, width: bar.width }}
                        title={`${pageTitle(row)} · ${formatDateValue(value)}`}
                        onPointerDown={(e) => grab(e, row, "move")}
                        onPointerMove={slide}
                        onPointerUp={() => drop(row)}
                        onPointerCancel={() => setDrag(null)}
                      >
                        {/* An edge's pointer moves and release bubble up to the bar's handlers. */}
                        <span
                          className="db-tl-handle is-start"
                          aria-label="Change the start"
                          onPointerDown={(e) => grab(e, row, "start")}
                        />
                        {row.icon && <PageIcon icon={row.icon} size={12} />}
                        <span className="db-tl-bar-title">{pageTitle(row)}</span>
                        <span
                          className="db-tl-handle is-end"
                          aria-label="Change the end"
                          onPointerDown={(e) => grab(e, row, "end")}
                        />
                        {deps && (
                          <span
                            className="db-tl-link"
                            title="Drag onto a row that waits for this one"
                            onPointerDown={(e) => startLink(e, row)}
                            onPointerMove={slideLink}
                            onPointerUp={dropLink}
                            onPointerCancel={() => setLinking(null)}
                          />
                        )}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            <div className="db-tl-row">
              <button
                className="db-new-row db-tl-new"
                style={{ width: showTable ? TABLE_WIDTH : undefined }}
                onClick={() => void props.onNew({ [dateProp.id]: today })}
              >
                <Plus size={14} /> New
              </button>
            </div>
          </div>
        </div>
      </div>
      {arrowMenu && deps && (
        <Popover anchor={arrowMenu.anchor} onClose={() => setArrowMenu(null)} width={200}>
          <button
            className="menu-item danger"
            onClick={() => {
              const row = rows.find((r) => r.id === arrowMenu.to);
              handle.setValue(arrowMenu.to, deps.blockedBy, linksOf(row, deps.blockedBy).filter((id) => id !== arrowMenu.from));
              setArrowMenu(null);
            }}
          >
            <Trash2 size={15} /> Remove dependency
          </button>
        </Popover>
      )}
    </div>
  );
}
