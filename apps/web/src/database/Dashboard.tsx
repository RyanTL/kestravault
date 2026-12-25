import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, Copy, GripVertical, MoreHorizontal, Plus, Trash2 } from "lucide-react";
import { api, uuid, type Database, type DbView } from "../api";
import { pageTitle, type Workspace } from "../store";
import { Popover, anchorOf, type Anchor } from "./cells";
import { useRowDrag, type DropSpot } from "./useRowDrag";
import type { ViewType } from "../../shared/dbschema.ts";
import {
  MAX_ROW_WIDGETS,
  MAX_WIDGETS,
  canPlace,
  dashboardWidgets,
  placeWidget,
  removeWidget,
  resizeRow,
  resizeWidget,
  swapWidget,
  type DashboardLayout,
  type DashboardWidget,
  type WidgetSpot,
} from "../../shared/dbdashboard.ts";

// ── Dashboard ────────────────────────────────────────────────────────────────
// dashboard view: widgets in rows, each a view of this database or
// another (shared/dbdashboard.ts). Editing it, a widget is dragged by its grip
// beside another or between rows, the gap between two widgets sets their
// widths and a row's lower edge its height. On a phone the widgets stack.

const NARROW = "(max-width: 700px)";
const NEW_ROW = "new:";
const ADD_WIDTH = 280;

export function Dashboard(props: {
  viewId: string;
  databaseId: string;
  ws: Workspace;
  dashboard: DashboardLayout;
  editing: boolean;
  onChange: (next: DashboardLayout) => void;
  types: { type: ViewType; label: string; icon: ReactNode }[];
  /** `height`: what its row gives it, in pixels. */
  renderWidget: (w: DashboardWidget, height: number) => ReactNode;
}) {
  const { editing, databaseId, ws } = props;
  // While something is being resized, the sizes as they'd be.
  const [draft, setDraft] = useState<DashboardLayout | null>(null);
  const layout = draft ?? props.dashboard;
  const [adding, setAdding] = useState<{ spot: WidgetSpot; anchor: Anchor } | null>(null);
  const [menu, setMenu] = useState<{ widget: DashboardWidget; anchor: Anchor } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(() => matchMedia(NARROW).matches);
  useEffect(() => {
    const q = matchMedia(NARROW);
    const on = () => setNarrow(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);

  const all = dashboardWidgets(layout);
  const spotOf = (s: DropSpot): WidgetSpot | null =>
    s.rowId ? { beside: s.rowId, where: s.where } : s.group?.startsWith(NEW_ROW) ? { newRow: Number(s.group.slice(NEW_ROW.length)) } : null;
  const drag = useRowDrag({
    scope: `dashboard:${props.viewId}`,
    canDrop: (item, s) => {
      const spot = spotOf(s);
      return !!spot && canPlace(props.dashboard, item.rowId, spot);
    },
    onDrop: (item, s) => {
      const spot = spotOf(s);
      const widget = all.find((w) => w.id === item.rowId);
      if (spot && widget) props.onChange(placeWidget(props.dashboard, widget, spot));
    },
  });

  const add = async (source: string, view: { type: ViewType; name?: string; config?: DbView["config"] } | { copyOf: string }, spot: WidgetSpot) => {
    try {
      const { linkId } = await api.post<{ linkId: string }>(`/api/databases/${source}/links`, view);
      setError(null);
      props.onChange(placeWidget(props.dashboard, { id: uuid(), databaseId: source, linkId }, spot));
    } catch (err) {
      setError((err as Error).message);
    }
  };
  /** Beside this widget, or under it when its row is full. */
  const nextTo = (w: DashboardWidget): WidgetSpot => {
    const row = props.dashboard.rows.findIndex((r) => r.widgets.some((x) => x.id === w.id));
    return props.dashboard.rows[row]!.widgets.length < MAX_ROW_WIDGETS ? { beside: w.id, where: "after" } : { newRow: row + 1 };
  };

  /** Follow the pointer from here, showing the sizes `at` gives for how far it went, and keep them on release. */
  const resize = (e: ReactPointerEvent<HTMLElement>, at: (dx: number, dy: number) => DashboardLayout) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const [x, y] = [e.clientX, e.clientY];
    let next: DashboardLayout | null = null;
    const move = (ev: PointerEvent) => setDraft((next = at(ev.clientX - x, ev.clientY - y)));
    const end = (ev: PointerEvent) => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
      setDraft(null);
      if (next && ev.type === "pointerup") props.onChange(next);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  const gap = (i: number) =>
    editing && <div className={`db-dash-gap${drag.isGroupTarget(`${NEW_ROW}${i}`) ? " is-target" : ""}`} {...drag.groupAttrs(`${NEW_ROW}${i}`)} />;

  return (
    <div className={`db-dash${editing ? " is-editing" : ""}${drag.dragging ? " is-moving" : ""}${draft ? " is-resizing" : ""}`}>
      {layout.rows.map((row, i) => (
        <div key={row.widgets[0]!.id}>
          {gap(i)}
          <div className="db-dash-row">
            {row.widgets.map((w, at) => {
              const item = { rowId: w.id, group: String(i) };
              const last = at === row.widgets.length - 1;
              return (
                <section
                  key={w.id}
                  className={`db-dash-widget ${drag.dropClass(w.id, item.group)}`}
                  style={narrow ? { height: row.height } : { height: row.height, flexGrow: w.width * 100 }}
                  {...drag.rowAttrs(item, narrow ? "y" : "x")}
                >
                  <div className="db-dash-scroll">{props.renderWidget(w, row.height)}</div>
                  {editing && (
                    <div className="db-dash-tools">
                      <button className="icon-btn" title="Widget options" onClick={(e) => setMenu({ widget: w, anchor: anchorOf(e.currentTarget) })}>
                        <MoreHorizontal size={14} />
                      </button>
                      {!narrow && (
                        <span className="db-grip" title="Drag to move" {...drag.gripProps(item)}>
                          <GripVertical size={14} />
                        </span>
                      )}
                    </div>
                  )}
                  {editing && !narrow && !last && (
                    <div
                      className="db-dash-split"
                      role="separator"
                      aria-label="Change the widths"
                      tabIndex={0}
                      onPointerDown={(e) => {
                        const width = e.currentTarget.closest(".db-dash-row")!.clientWidth;
                        resize(e, (dx) => resizeWidget(props.dashboard, w.id, dx / width));
                      }}
                      onKeyDown={(e) => {
                        const by = e.key === "ArrowLeft" ? -0.05 : e.key === "ArrowRight" ? 0.05 : 0;
                        if (by) props.onChange(resizeWidget(props.dashboard, w.id, by));
                      }}
                    />
                  )}
                </section>
              );
            })}
            {editing && !narrow && row.widgets.length < MAX_ROW_WIDGETS && all.length < MAX_WIDGETS && (
              <button
                className="db-dash-add is-side"
                title="Add a widget to this row"
                onClick={(e) => setAdding({ spot: { beside: row.widgets.at(-1)!.id, where: "after" }, anchor: anchorOf(e.currentTarget) })}
              >
                <Plus size={14} />
              </button>
            )}
          </div>
          {editing && (
            <div
              className="db-dash-height"
              role="separator"
              aria-label="Change the row's height"
              aria-orientation="horizontal"
              tabIndex={0}
              onPointerDown={(e) => resize(e, (_, dy) => resizeRow(props.dashboard, i, row.height + dy))}
              onKeyDown={(e) => {
                const by = e.key === "ArrowUp" ? -20 : e.key === "ArrowDown" ? 20 : 0;
                if (!by) return;
                e.preventDefault();
                props.onChange(resizeRow(props.dashboard, i, row.height + by));
              }}
            />
          )}
        </div>
      ))}
      {gap(layout.rows.length)}
      {error && <p className="db-dash-error">Couldn't add the widget: {error}</p>}
      {editing &&
        (all.length < MAX_WIDGETS ? (
          <button className="db-dash-add" onClick={(e) => {
            // Under the middle of the button, which is as wide as the page.
            const at = anchorOf(e.currentTarget);
            setAdding({ spot: { newRow: layout.rows.length }, anchor: { ...at, left: at.left + (at.width ?? 0) / 2 - ADD_WIDTH / 2, width: undefined } });
          }}>
            <Plus size={14} /> Add a widget
          </button>
        ) : (
          <p className="db-dash-note">A dashboard holds up to {MAX_WIDGETS} widgets.</p>
        ))}

      {adding && (
        <Popover anchor={adding.anchor} onClose={() => setAdding(null)} width={ADD_WIDTH} sheet>
          <AddWidget
            ws={ws}
            databaseId={databaseId}
            types={props.types}
            onPick={(source, view) => {
              setAdding(null);
              void add(source, view, adding.spot);
            }}
          />
        </Popover>
      )}
      {menu && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={200} sheet>
          {narrow &&
            ([-1, 1] as const).map((by) => (
              <button
                key={by}
                className="menu-item"
                disabled={!all[all.findIndex((w) => w.id === menu.widget.id) + by]}
                onClick={() => {
                  props.onChange(swapWidget(props.dashboard, menu.widget.id, by));
                  setMenu(null);
                }}
              >
                {by < 0 ? <ArrowUp size={15} /> : <ArrowDown size={15} />} {by < 0 ? "Move up" : "Move down"}
              </button>
            ))}
          {all.length < MAX_WIDGETS && (
            <button
              className="menu-item"
              onClick={() => {
                setMenu(null);
                void add(menu.widget.databaseId, { copyOf: menu.widget.linkId }, nextTo(menu.widget));
              }}
            >
              <Copy size={15} /> Duplicate
            </button>
          )}
          <button
            className="menu-item danger"
            onClick={() => {
              props.onChange(removeWidget(props.dashboard, menu.widget.id));
              setMenu(null);
            }}
          >
            <Trash2 size={15} /> Delete widget
          </button>
        </Popover>
      )}
    </div>
  );
}

/** Pick what a new widget shows: a database, then one of its views (copied) or a new one. */
function AddWidget(props: {
  ws: Workspace;
  databaseId: string;
  types: { type: ViewType; label: string; icon: ReactNode }[];
  onPick: (source: string, view: { type: ViewType; name?: string; config?: DbView["config"] }) => void;
}) {
  const [source, setSource] = useState(props.databaseId);
  const [views, setViews] = useState<DbView[]>([]);
  const wanted = useRef(source);
  useEffect(() => {
    wanted.current = source;
    setViews([]);
    api
      .get<{ database: Database }>(`/api/databases/${source}`)
      .then((r) => wanted.current === source && setViews(r.database.views.filter((v) => v.type !== "dashboard")))
      .catch(() => {}); // its views stay out of the list; a new one can still be made
  }, [source]);
  const databases = props.ws.pages
    .filter((p) => p.isDatabase && (!p.archivedAt || p.id === props.databaseId))
    .sort((a, b) => pageTitle(a).localeCompare(pageTitle(b)));
  const iconOf = (type: ViewType) => props.types.find((t) => t.type === type)?.icon;
  return (
    <div>
      <label className="db-config-field db-dash-source">
        <span>Database</span>
        <select className="db-select" value={source} onChange={(e) => setSource(e.target.value)}>
          {databases.map((p) => (
            <option key={p.id} value={p.id}>
              {pageTitle(p)}
              {p.id === props.databaseId ? " (this one)" : ""}
            </option>
          ))}
        </select>
      </label>
      {views.length > 0 && <div className="menu-label">Copy a view</div>}
      {views.map((v) => (
        <button key={v.id} className="menu-item" onClick={() => props.onPick(source, { type: v.type, name: v.name, config: v.config })}>
          {iconOf(v.type)} {v.name}
        </button>
      ))}
      <div className="menu-label">New view</div>
      {props.types.map((t) => (
        <button key={t.type} className="menu-item" onClick={() => props.onPick(source, { type: t.type })}>
          {t.icon} {t.label}
        </button>
      ))}
    </div>
  );
}
