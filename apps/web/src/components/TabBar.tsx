import { useEffect, useState } from "react";
import {
  CalendarClock,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  Columns2,
  FileText,
  PanelLeft,
  Plus,
  ScrollText,
  SquareCheckBig,
  Table,
  X,
} from "lucide-react";
import { TASKS_TAB } from "./MyTasks";
import { SKILLS_TAB } from "../skills";
import { ROUTINES_TAB } from "../routines";
import { NEW_TAB } from "./NewTab";
import { pageTitle, type Workspace } from "../store";
import { PageIcon } from "./PageIcon";

// ── workspace tab strip ───────────────────────────────────────────────────
// Back / forward, one tab per open page, and "+" for a blank new tab (a launcher).
// Opening a page from the sidebar replaces the focused page.
//
// Split view works like Chrome's and Edge's: two pages side by side are one
// tab, drawn as a joined pair. Make one by dragging a tab or sidebar page onto
// the left/right half of the content, onto another tab, or from a menu
// ("Open in split view"). New pages open in their own tab, so the pair stays
// grouped and one click brings it back.

/** dataTransfer type carrying a page id (or My Tasks) being dragged. */
export const PAGE_DRAG = "application/x-kv-page";

/** A tab: one page id, or a split view's [left, right]. */
export type TabItem = string | [string, string];
export const tabIds = (t: TabItem): string[] => (typeof t === "string" ? [t] : t);

export function TabBar(props: {
  ws: Workspace;
  items: TabItem[];
  activeIndex: number;
  /** The focused page (the URL's); in a split, one of its two sides. */
  focusId?: string;
  sidebarOpen: boolean;
  onOpenSidebar: () => void;
  onSelect: (id: string) => void;
  /** Activate a whole tab (a split returns to the side you were last on). */
  onActivate: (index: number) => void;
  onClose: (index: number) => void;
  onSplit: (id: string) => void;
  onDropOnTab: (index: number, id: string) => void;
  onSwap: (index: number) => void;
  onSeparate: (index: number) => void;
  onNew: () => void;
}) {
  const { ws } = props;
  const [menu, setMenu] = useState<{ index: number; id: string; x: number; y: number } | null>(null);
  const [dropOn, setDropOn] = useState<number | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    addEventListener("mousedown", close);
    addEventListener("keydown", onKey);
    return () => {
      removeEventListener("mousedown", close);
      removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const info = (id: string) =>
    id === TASKS_TAB
      ? { title: "My Tasks", icon: null, isDatabase: false }
      : id === SKILLS_TAB
        ? { title: "Skills", icon: null, isDatabase: false }
        : id === ROUTINES_TAB
          ? { title: "Routines", icon: null, isDatabase: false }
          : id === NEW_TAB
            ? { title: "New tab", icon: null, isDatabase: false }
            : ws.tree.byId.get(id);

  /** One page inside a tab: icon + title; draggable on its own. */
  const half = (id: string, index: number, inPair: boolean) => {
    const page = info(id);
    if (!page) return null;
    return (
      <div
        key={id}
        className={`tab-half${inPair && id === props.focusId ? " is-focused" : ""}`}
        title={pageTitle(page)}
        draggable
        onDragStart={(e) => {
          e.stopPropagation();
          e.dataTransfer.setData(PAGE_DRAG, id);
          e.dataTransfer.effectAllowed = "move";
        }}
        onClick={(e) => {
          e.stopPropagation();
          // In a background split, a click restores the whole split as it was.
          if (inPair && index !== props.activeIndex) props.onActivate(index);
          else props.onSelect(id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setMenu({ index, id, x: e.clientX, y: e.clientY });
        }}
      >
        <span className="tab-icon">
          <PageIcon
            icon={page.icon}
            size={14}
            fallback={
              id === TASKS_TAB ? (
                <SquareCheckBig size={14} strokeWidth={1.7} />
              ) : id === SKILLS_TAB ? (
                <ScrollText size={14} strokeWidth={1.7} />
              ) : id === ROUTINES_TAB ? (
                <CalendarClock size={14} strokeWidth={1.7} />
              ) : id === NEW_TAB ? (
                <Plus size={14} strokeWidth={1.7} />
              ) : page.isDatabase ? (
                <Table size={14} strokeWidth={1.7} />
              ) : (
                <FileText size={14} strokeWidth={1.7} />
              )
            }
          />
        </span>
        <span className="tab-title">{pageTitle(page)}</span>
      </div>
    );
  };

  const menuItem = menu ? props.items[menu.index] : undefined;
  const menuIsPair = Array.isArray(menuItem);

  return (
    <div className="tabbar">
      {!props.sidebarOpen && (
        <button className="icon-btn" title="Open sidebar (⌘\)" onClick={props.onOpenSidebar}>
          <PanelLeft size={17} strokeWidth={1.7} />
        </button>
      )}
      <button className="icon-btn tab-nav" title="Back" onClick={() => history.back()}>
        <ChevronLeft size={17} strokeWidth={1.7} />
      </button>
      <button className="icon-btn tab-nav" title="Forward" onClick={() => history.forward()}>
        <ChevronRight size={17} strokeWidth={1.7} />
      </button>
      <div className="tabs" role="tablist">
        {props.items.map((item, index) => {
          const ids = tabIds(item);
          if (!ids.some((id) => info(id))) return null;
          const active = index === props.activeIndex;
          const pair = ids.length === 2;
          return (
            <div
              key={ids.join("|")}
              role="tab"
              aria-selected={active}
              className={`tab${active ? " is-active" : ""}${pair ? " is-pair" : ""}${dropOn === index ? " is-drop" : ""}`}
              onClick={() => props.onActivate(index)}
              onAuxClick={(e) => e.button === 1 && props.onClose(index)}
              onDragOver={(e) => {
                // Drop a page on a single tab to pair them in a split.
                if (pair || !e.dataTransfer.types.includes(PAGE_DRAG)) return;
                e.preventDefault();
                setDropOn(index);
              }}
              onDragLeave={() => setDropOn((d) => (d === index ? null : d))}
              onDrop={(e) => {
                setDropOn(null);
                const id = e.dataTransfer.getData(PAGE_DRAG);
                if (!id || pair) return;
                e.preventDefault();
                props.onDropOnTab(index, id);
              }}
            >
              {pair ? (
                <>
                  <span className="tab-pair-icon" title="Split view">
                    <Columns2 size={13} />
                  </span>
                  {half(ids[0]!, index, true)}
                  <span className="tab-pair-sep" />
                  {half(ids[1]!, index, true)}
                </>
              ) : (
                half(ids[0]!, index, false)
              )}
              {props.items.length > 1 && (
                <button
                  className="tab-close"
                  title={pair ? "Close split view" : "Close tab"}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onClose(index);
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          );
        })}
        <button className="icon-btn tab-new" title="New tab" onClick={props.onNew}>
          <Plus size={17} strokeWidth={1.7} />
        </button>
      </div>
      {menu && (
        <div
          className="popover tab-menu"
          style={{ left: Math.min(menu.x, innerWidth - 230), top: menu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {menuIsPair ? (
            <>
              <button className="menu-item" onClick={() => (setMenu(null), props.onSwap(menu.index))}>
                <ArrowLeftRight size={15} /> Swap sides
              </button>
              <button className="menu-item" onClick={() => (setMenu(null), props.onSeparate(menu.index))}>
                <Columns2 size={15} /> Separate into two tabs
              </button>
            </>
          ) : (
            menu.index !== props.activeIndex && (
              <button className="menu-item" onClick={() => (setMenu(null), props.onSplit(menu.id))}>
                <Columns2 size={15} /> Open in split view
              </button>
            )
          )}
          <button className="menu-item" onClick={() => (setMenu(null), props.onClose(menu.index))}>
            <X size={15} /> {menuIsPair ? "Close split view" : "Close tab"}
          </button>
        </div>
      )}
    </div>
  );
}
