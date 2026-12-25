import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, GripVertical, MoreHorizontal, Plus, Search } from "lucide-react";
import type { DbView } from "../api";
import { useLocalPref } from "../store";
import { fitTabs } from "./bulk";
import { Popover, anchorOf, type Anchor } from "./cells";
import type { DropWhere } from "./reorder";
import { ViewIcon } from "./ViewIcon";
import { useRowDrag } from "./useRowDrag";

/** How a view's tab reads on this device ("Display as"). */
export type TabDisplay = "both" | "text" | "icon";
export const TAB_DISPLAY: Record<TabDisplay, string> = { both: "Text and icon", text: "Text only", icon: "Icon only" };
export const useTabDisplay = (viewId: string) => useLocalPref<TabDisplay>(`kv-dbtab-${viewId}`, "both");

function TabFace({ view }: { view: DbView }) {
  const [as] = useTabDisplay(view.id);
  return (
    <>
      {as !== "text" && <ViewIcon type={view.type} size={14} />}
      {as !== "icon" && view.name}
    </>
  );
}

/**
 * A database's views as tabs. The ones that don't fit wait in "N more…", which
 * lists them all, to search, open, put in another order or add to.
 */
export function ViewTabs(props: {
  views: DbView[];
  active: string;
  hidden?: boolean;
  onPick: (id: string) => void;
  onMenu: (id: string, anchor: Anchor) => void;
  onAdd: (anchor: Anchor) => void;
  onMove: (id: string, beside: string | null, where: DropWhere) => void;
}) {
  const { views, active, onMenu } = props;
  const bar = useRef<HTMLDivElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const [shown, setShown] = useState<string[] | null>(null);
  const [list, setList] = useState<Anchor | null>(null);
  const drag = useRowDrag({
    scope: `tabs:${views[0]?.id ?? ""}`,
    onDrop: (item, spot) => props.onMove(item.rowId, spot.rowId, spot.where),
    onHold: (item, source) => onMenu(item.rowId, anchorOf(source)),
  });

  const fit = useCallback(() => {
    const el = bar.current;
    if (!el?.clientWidth) return;
    const tabs = [...el.querySelectorAll<HTMLElement>("[role=tab]")];
    const add = el.querySelector<HTMLElement>(".db-add-view")?.offsetWidth ?? 0;
    const at = fitTabs(tabs.map((t) => t.offsetWidth), Math.max(0, views.findIndex((v) => v.id === active)), el.clientWidth - add - 2, more.current?.offsetWidth ?? 72);
    const next = at.map((i) => views[i]!.id);
    setShown((was) => (was && was.join() === next.join() ? was : next));
  }, [views, active]);
  useLayoutEffect(fit);
  useEffect(() => {
    const seen = new ResizeObserver(fit);
    if (bar.current) seen.observe(bar.current);
    return () => seen.disconnect();
  }, [fit]);

  const rest = shown ? views.length - shown.length : 0;
  return (
    <div className="db-tabs" role="tablist" hidden={props.hidden} ref={bar}>
      {views.map((v) => {
        const item = { rowId: v.id, group: null };
        const off = !!shown && !shown.includes(v.id);
        return (
          <button
            key={v.id}
            role="tab"
            aria-selected={v.id === active}
            aria-hidden={off || undefined}
            tabIndex={off ? -1 : undefined}
            title={v.name}
            className={`db-tab${v.id === active ? " is-active" : ""}${off ? " is-off" : ""} ${drag.dropClass(v.id)}`}
            {...drag.rowAttrs(item, "x")}
            {...drag.gripProps(item)}
            {...drag.touchProps(item)}
            onClick={(e) => (v.id === active ? onMenu(v.id, anchorOf(e.currentTarget)) : props.onPick(v.id))}
            onContextMenu={(e) => {
              e.preventDefault();
              onMenu(v.id, anchorOf(e.currentTarget));
            }}
          >
            <TabFace view={v} />
          </button>
        );
      })}
      {/* Always there, so its width is known before it's needed. */}
      <button className={`db-tab db-tabs-more${rest ? "" : " is-off"}`} aria-haspopup="menu" aria-hidden={!rest || undefined} tabIndex={rest ? undefined : -1} ref={more} onClick={(e) => setList(anchorOf(e.currentTarget))}>
        <span className="db-tabs-more-text">{rest || 1} more…</span>
        <ChevronDown size={14} className="db-tabs-more-icon" />
      </button>
      <button className="icon-btn db-add-view" title="Add a view" onClick={(e) => props.onAdd(anchorOf(e.currentTarget))}>
        <Plus size={14} />
      </button>
      {list && (
        <Popover anchor={list} onClose={() => setList(null)} width={260} sheet>
          <ViewList {...props} onClose={() => setList(null)} />
        </Popover>
      )}
    </div>
  );
}

function ViewList(props: Parameters<typeof ViewTabs>[0] & { onClose: () => void }) {
  const [q, setQ] = useState("");
  const at = useRef<HTMLDivElement>(null);
  const drag = useRowDrag({ scope: `views:${props.views[0]?.id ?? ""}`, onDrop: (item, spot) => props.onMove(item.rowId, spot.rowId, spot.where) });
  const hits = props.views.filter((v) => v.name.toLowerCase().includes(q.trim().toLowerCase()));
  const pick = (id: string) => {
    props.onClose();
    props.onPick(id);
  };
  return (
    <div ref={at}>
      <label className="db-picker-search">
        <Search size={14} />
        <input autoFocus={!matchMedia("(hover: none)").matches} placeholder="Search for a view…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && hits[0] && pick(hits[0].id)} />
      </label>
      {hits.map((v) => {
        const item = { rowId: v.id, group: null };
        return (
          <div key={v.id} className={`db-view-item ${drag.dropClass(v.id)}`} {...drag.rowAttrs(item)}>
            {!q && (
              <button className="db-grip" title="Drag to move" aria-label={`Move ${v.name}`} {...drag.gripProps(item)}>
                <GripVertical size={14} />
              </button>
            )}
            <button className="menu-item" aria-current={v.id === props.active || undefined} onClick={() => pick(v.id)}>
              <ViewIcon type={v.type} size={15} />
              <span className="db-props-name">{v.name}</span>
              {v.id === props.active && <Check size={14} className="menu-check" />}
            </button>
            <button
              className="icon-btn"
              title="View options"
              aria-label={`Options of ${v.name}`}
              onClick={(e) => {
                const anchor = anchorOf(e.currentTarget);
                props.onClose();
                props.onMenu(v.id, anchor);
              }}
            >
              <MoreHorizontal size={14} />
            </button>
          </div>
        );
      })}
      {!hits.length && <div className="db-picker-hint">No views match.</div>}
      <div className="menu-sep" />
      <button
        className="menu-item"
        onClick={(e) => {
          const anchor = anchorOf(e.currentTarget);
          props.onClose();
          props.onAdd(anchor);
        }}
      >
        <Plus size={15} /> New view
      </button>
    </div>
  );
}
