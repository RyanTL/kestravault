import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type TouchEvent as ReactTouchEvent } from "react";
import type { DropWhere } from "./reorder";
import { dropOnTree, hintTreeDrop, sameTreeDrop, treeDropAt, type TreeDrop } from "../pageDrop";

// ── Dragging rows and cards ──────────────────────────────────────────────────
// One drag for every view, with a mouse or a finger. HTML5 drag and drop does
// nothing on an iPhone, so this follows the pointer itself:
//   - a mouse (or a finger on a row's grip) drags as soon as it moves;
//   - a finger anywhere else on a row drags after a long press, so a swipe
//     still scrolls the page and a tap still opens or edits.
// While dragging, a ghost follows the pointer, the row or card under it shows
// where the drop lands (before / after), and the page scrolls near its edges.
// Elements opt in with the attributes from `rowAttrs` / `groupAttrs`.
// With `toTree`, a row can also leave its view: dropped on the sidebar, it moves
// next to or inside that page (src/pageDrop.ts).

export interface DragItem {
  rowId: string;
  /** The group (table group, board column) it was picked up from; a row with several values sits in several. */
  group: string | null;
}

export interface DropSpot {
  /** The row it lands next to, or null for the end of `group`. */
  rowId: string | null;
  group: string | null;
  where: DropWhere;
}

const LONG_PRESS_MS = 380;
const SLOP = 6;
const EDGE = 56;

interface Session {
  item: DragItem;
  source: HTMLElement;
  mode: "pointer" | "touch";
  started: boolean;
  /** Whether the pointer moved once the drag began: a long press released in place is a "hold", not a drag. */
  travelled: boolean;
  startX: number;
  startY: number;
  x: number;
  y: number;
  /** Where in the source the pointer grabbed it, so the ghost doesn't jump. */
  offX: number;
  offY: number;
  ghost: HTMLElement | null;
  timer: number;
  frame: number;
  scrollY: Element | null;
  scrollX: Element | null;
  spot: DropSpot | null;
  /** The sidebar spot under the pointer, when it's off the view. */
  tree: TreeDrop | null;
  cleanup: (() => void)[];
}

// A database in a page sits inside the editor's text but isn't text itself: the nearest say counts.
const isEditable = (t: EventTarget | null) =>
  t instanceof Element && (!!t.closest("input, textarea, select") || t.closest("[contenteditable]")?.getAttribute("contenteditable") === "true");

function scrollParents(from: Element): { x: Element | null; y: Element | null } {
  let x: Element | null = null;
  let y: Element | null = null;
  for (let el = from.parentElement; el && (!x || !y); el = el.parentElement) {
    const s = getComputedStyle(el);
    if (!y && /(auto|scroll)/.test(s.overflowY) && el.scrollHeight > el.clientHeight) y = el;
    if (!x && /(auto|scroll)/.test(s.overflowX) && el.scrollWidth > el.clientWidth) x = el;
  }
  return { x, y: y ?? document.scrollingElement };
}

export function useRowDrag(opts: {
  /** Keeps drops inside this view: two databases on one page don't trade rows. */
  scope: string;
  onDrop: (item: DragItem, spot: DropSpot) => void;
  /** Whether the dragged item may land there (a board column that can't take it says no). */
  canDrop?: (item: DragItem, spot: DropSpot) => boolean;
  /** A finger held on a row and lifted without moving it: mobile opens the row's menu. */
  onHold?: (item: DragItem, source: HTMLElement) => void;
  /** Rows are pages: let them be dropped on the sidebar's tree too. */
  toTree?: boolean;
  /** What a table row's ghost says, when it isn't the row's name ("3 rows"). */
  ghostLabel?: (item: DragItem) => string | undefined;
}) {
  const [dragging, setDragging] = useState<DragItem | null>(null);
  const [spot, setSpot] = useState<DropSpot | null>(null);
  const session = useRef<Session | null>(null);
  const latest = useRef(opts);
  latest.current = opts;

  const hitTest = useCallback((s: Session) => {
    const { scope, canDrop, toTree } = latest.current;
    const el = document.elementFromPoint(s.x, s.y);
    let next: DropSpot | null = null;
    let tree: TreeDrop | null = null;
    const row = el?.closest<HTMLElement>("[data-drag-row]");
    if (row && row.dataset.dragScope === scope) {
      const r = row.getBoundingClientRect();
      const horizontal = row.dataset.dragAxis === "x";
      const where: DropWhere = (horizontal ? s.x < r.left + r.width / 2 : s.y < r.top + r.height / 2) ? "before" : "after";
      const group = row.dataset.dragGroup ?? null;
      if (!(row.dataset.dragRow === s.item.rowId && group === s.item.group)) next = { rowId: row.dataset.dragRow!, group, where };
      else next = null;
    } else if (!row) {
      // Over a group's empty space (not another view's rows, or a column header): its end.
      const zone = el?.closest<HTMLElement>("[data-drop-group]");
      if (zone && zone.dataset.dragScope === scope) next = { rowId: null, group: zone.dataset.dropGroup || null, where: "after" };
      else if (toTree) {
        tree = treeDropAt(s.x, s.y);
        // Inside itself is nowhere new.
        if (tree && "pageId" in tree && tree.pageId === s.item.rowId) tree = null;
      }
    }
    if (!sameTreeDrop(tree, s.tree)) {
      s.tree = tree;
      hintTreeDrop(tree);
    }
    if (next && canDrop && !canDrop(s.item, next)) next = null;
    const same =
      next === s.spot || (!!next && !!s.spot && next.rowId === s.spot.rowId && next.group === s.spot.group && next.where === s.spot.where);
    if (!same) {
      s.spot = next;
      setSpot(next);
    }
  }, []);

  const placeGhost = (s: Session) => {
    if (s.ghost) s.ghost.style.transform = `translate(${s.x - s.offX}px, ${s.y - s.offY}px)`;
  };

  const finish = useCallback(
    (drop: boolean) => {
      const s = session.current;
      if (!s) return;
      session.current = null;
      clearTimeout(s.timer);
      cancelAnimationFrame(s.frame);
      s.cleanup.forEach((fn) => fn());
      s.ghost?.remove();
      document.documentElement.classList.remove("kv-row-dragging");
      if (s.tree) hintTreeDrop(null);
      if (s.started) {
        // The click that ends a drag mustn't open the row it was dropped on.
        const swallow = (e: Event) => {
          e.stopPropagation();
          e.preventDefault();
        };
        addEventListener("click", swallow, true);
        // A finger's click can trail its touchend by a moment (and would close a menu a hold just opened).
        setTimeout(() => removeEventListener("click", swallow, true), s.mode === "touch" ? 400 : 0);
        setDragging(null);
        setSpot(null);
        if (s.mode === "touch" && !s.travelled) {
          if (drop) latest.current.onHold?.(s.item, s.source);
        } else if (drop && s.tree) dropOnTree(s.item.rowId, s.tree);
        else if (drop && s.spot) latest.current.onDrop(s.item, s.spot);
      }
    },
    [],
  );

  const autoScroll = useCallback(() => {
    const s = session.current;
    if (!s?.started) return;
    const step = (dist: number) => (dist < EDGE ? Math.ceil(((EDGE - dist) / EDGE) * 14) : 0);
    let moved = false;
    if (s.scrollY) {
      const doc = s.scrollY === document.scrollingElement;
      const r = doc ? { top: 0, bottom: innerHeight } : s.scrollY.getBoundingClientRect();
      const dy = step(s.y - r.top) ? -step(s.y - r.top) : step(r.bottom - s.y);
      if (dy) {
        s.scrollY.scrollTop += dy;
        moved = true;
      }
    }
    if (s.scrollX) {
      const r = s.scrollX.getBoundingClientRect();
      const dx = step(s.x - r.left) ? -step(s.x - r.left) : step(r.right - s.x);
      if (dx) {
        s.scrollX.scrollLeft += dx;
        moved = true;
      }
    }
    if (moved) hitTest(s);
    s.frame = requestAnimationFrame(autoScroll);
  }, [hitTest]);

  const start = useCallback(
    (s: Session) => {
      s.started = true;
      document.documentElement.classList.add("kv-row-dragging");
      const r = s.source.getBoundingClientRect();
      s.offX = Math.min(s.startX - r.left, 40);
      s.offY = s.startY - r.top;
      // A table row can't live outside its table, so it travels as a pill with
      // its name; a card travels as itself.
      let ghost: HTMLElement;
      if (s.source.tagName === "TR") {
        ghost = document.createElement("div");
        ghost.className = "db-drag-ghost is-row";
        ghost.textContent = latest.current.ghostLabel?.(s.item) ?? s.source.querySelector(".db-title-cell")?.textContent?.replace(/Open$/, "").trim() ?? "";
        ghost.textContent ||= "Untitled";
        s.offX = 16;
        s.offY = 16;
      } else {
        ghost = s.source.cloneNode(true) as HTMLElement;
        ghost.classList.add("db-drag-ghost");
        ghost.style.width = `${r.width}px`;
      }
      document.body.appendChild(ghost);
      s.ghost = ghost;
      const parents = scrollParents(s.source);
      s.scrollY = parents.y;
      s.scrollX = parents.x;
      placeGhost(s);
      setDragging(s.item);
      navigator.vibrate?.(8);
      hitTest(s);
      s.frame = requestAnimationFrame(autoScroll);
    },
    [autoScroll, hitTest],
  );

  const move = useCallback(
    (x: number, y: number) => {
      const s = session.current;
      if (!s) return;
      s.x = x;
      s.y = y;
      if (!s.started) {
        if (Math.hypot(x - s.startX, y - s.startY) < SLOP) return;
        if (s.mode === "pointer") start(s);
        else return finish(false); // moved before the long press: it's a scroll
      }
      if (!s.travelled && Math.hypot(x - s.startX, y - s.startY) >= SLOP) s.travelled = true;
      placeGhost(s);
      hitTest(s);
    },
    [finish, hitTest, start],
  );

  const begin = (item: DragItem, source: HTMLElement, mode: Session["mode"], x: number, y: number): Session => {
    finish(false);
    const s: Session = {
      item,
      source,
      mode,
      started: false,
      travelled: false,
      startX: x,
      startY: y,
      x,
      y,
      offX: 0,
      offY: 0,
      ghost: null,
      timer: 0,
      frame: 0,
      scrollY: null,
      scrollX: null,
      spot: null,
      tree: null,
      cleanup: [],
    };
    session.current = s;
    return s;
  };

  useEffect(() => () => finish(false), [finish]);

  /** A row's grip (or a whole card, with a mouse): drags as soon as the pointer moves. */
  const onGripDown = (item: DragItem, e: ReactPointerEvent<HTMLElement>, source?: HTMLElement | null) => {
    if (e.button !== 0 || isEditable(e.target)) return;
    // A finger on a card (not a grip) waits for a long press instead.
    if (e.pointerType === "touch" && !(e.target as Element).closest(".db-grip")) return;
    const el = source ?? (e.currentTarget.closest("[data-drag-row]") as HTMLElement | null) ?? e.currentTarget;
    if ((e.target as Element).closest(".db-grip")) e.preventDefault(); // no text selection while dragging by the grip
    const s = begin(item, el, "pointer", e.clientX, e.clientY);
    const onMove = (ev: PointerEvent) => move(ev.clientX, ev.clientY);
    const onUp = () => finish(true);
    const onCancel = () => finish(false);
    const onKey = (ev: KeyboardEvent) => ev.key === "Escape" && finish(false);
    addEventListener("pointermove", onMove);
    addEventListener("pointerup", onUp);
    addEventListener("pointercancel", onCancel);
    addEventListener("keydown", onKey);
    s.cleanup.push(() => {
      removeEventListener("pointermove", onMove);
      removeEventListener("pointerup", onUp);
      removeEventListener("pointercancel", onCancel);
      removeEventListener("keydown", onKey);
    });
  };

  /** A finger held on a row: drags after a long press, so swipes still scroll. */
  const onTouchStart = (item: DragItem, e: ReactTouchEvent<HTMLElement>) => {
    if (e.touches.length !== 1 || isEditable(e.target) || (e.target as Element).closest(".db-grip")) return;
    const t = e.touches[0]!;
    const el = (e.currentTarget.closest("[data-drag-row]") as HTMLElement | null) ?? e.currentTarget;
    const s = begin(item, el, "touch", t.clientX, t.clientY);
    s.timer = window.setTimeout(() => session.current === s && start(s), LONG_PRESS_MS);
    // Not passive: once the drag starts, the finger moves the row, not the page.
    const onMove = (ev: TouchEvent) => {
      if (s.started) ev.preventDefault();
      const p = ev.touches[0];
      if (p) move(p.clientX, p.clientY);
    };
    const onEnd = () => finish(true);
    const onCancel = () => finish(false);
    const noMenu = (ev: Event) => ev.preventDefault();
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    document.addEventListener("touchcancel", onCancel);
    el.addEventListener("contextmenu", noMenu);
    s.cleanup.push(() => {
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onEnd);
      document.removeEventListener("touchcancel", onCancel);
      el.removeEventListener("contextmenu", noMenu);
    });
  };

  const { scope } = opts;
  return {
    dragging,
    spot,
    /** Attributes for a draggable row or card. `axis: "x"` for cards laid out in a row (a gallery). */
    rowAttrs: (item: DragItem, axis: "x" | "y" = "y") => ({
      "data-drag-row": item.rowId,
      "data-drag-group": item.group ?? undefined,
      "data-drag-scope": scope,
      "data-drag-axis": axis,
    }),
    /** Attributes for a group or column, so a drop on its empty space lands at its end. */
    groupAttrs: (group: string | null) => ({ "data-drop-group": group ?? "", "data-drag-scope": scope }),
    /** Handlers for a grip, or for a whole card (a mouse drags it from anywhere; a finger long-presses). */
    gripProps: (item: DragItem) => ({
      onPointerDown: (e: ReactPointerEvent<HTMLElement>) => onGripDown(item, e),
    }),
    touchProps: (item: DragItem) => ({
      onTouchStart: (e: ReactTouchEvent<HTMLElement>) => onTouchStart(item, e),
    }),
    /** The class a row or card gets: being dragged, or the drop landing before / after it. */
    dropClass: (rowId: string, group: string | null = null) => {
      const parts: string[] = [];
      if (dragging?.rowId === rowId && dragging.group === group) parts.push("is-dragging");
      if (spot?.rowId === rowId && spot.group === group) parts.push(spot.where === "before" ? "is-drop-before" : "is-drop-after");
      return parts.join(" ");
    },
    isGroupTarget: (group: string | null) => !!spot && spot.rowId === null && spot.group === group,
  };
}

export type RowDrag = ReturnType<typeof useRowDrag>;
