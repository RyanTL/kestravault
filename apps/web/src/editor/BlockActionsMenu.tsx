import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import { shortcutAction, type BlockAction } from "./blockActions";

// block menu: a click on ⋮⋮, or ⌘/ (PageEditor builds the rows). It
// opens beside the handle with a search field, the block's type, the actions
// in groups with their shortcuts, and at the bottom who last edited the block
// and how long it is. "Turn into" and "Color" open beside it on hover; typing
// searches every action, theirs included, in one flat list. On a phone it's a
// sheet, and those two open in its place.

export interface MenuRow {
  id: string;
  label: string;
  icon?: ReactNode;
  /** The shortcut shown on the right. */
  hint?: string;
  checked?: boolean;
  /** A row that opens another list rather than doing something. */
  sections?: MenuSection[];
  /** `run` opens a picker of its own: it gets the same arrow. */
  opens?: boolean;
  run?: () => void;
}
export interface MenuSection {
  label?: string;
  /** Its rows are listed again in another section ("Last used"): a search leaves them out. */
  repeats?: boolean;
  rows: MenuRow[];
}

const GAP = 8;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));

/** Every match as one list, under the name of the menu or section it comes from. */
export function searchRows(sections: MenuSection[], query: string): MenuSection[] {
  const q = query.trim().toLowerCase();
  const hit = (r: MenuRow) => r.label.toLowerCase().includes(q);
  const own = sections.flatMap((s) => s.rows).filter((r) => !r.sections && hit(r));
  const nested = sections
    .flatMap((s) => s.rows)
    .flatMap((r) => (r.sections ?? []).filter((s) => !s.repeats).map((s) => ({ label: s.label ?? r.label, rows: s.rows.filter(hit) })));
  return [{ rows: own }, ...nested].filter((s) => s.rows.length);
}

export function BlockActionsMenu(props: {
  /** The handle (or the block, for ⌘/) the menu opens beside. */
  anchor: { left: number; top: number; bottom: number };
  /** Under the handle instead of beside it. */
  under?: boolean;
  /** A short menu with no search field. */
  plain?: boolean;
  /** On a phone: a sheet from the bottom of the screen. */
  sheet?: boolean;
  /** The block's type, over the actions. */
  title: string;
  sections: MenuSection[];
  footer?: ReactNode;
  /** A shortcut pressed while it's open; the menu is closed first. */
  onShortcut: (action: Exclude<BlockAction, "menu">) => void;
  onDelete?: () => void;
  onClose: () => void;
}) {
  const { sheet, under, onClose } = props;
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(-1);
  // The row whose list is open, and the row chosen in that list (-1: the keyboard is still in the main one).
  const [openId, setOpenId] = useState<string | null>(null);
  const [subSel, setSubSel] = useState(-1);
  const menu = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const hover = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Lists open under a mouse that's lying still; only a mouse that moves chooses a row.
  const mouse = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const hovered = useRef<string>(undefined);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const [subPos, setSubPos] = useState<{ top: number; left: number } | null>(null);

  const searching = !!q.trim();
  const shown = useMemo(() => (searching ? searchRows(props.sections, q) : props.sections), [props.sections, q, searching]);
  const rows = shown.flatMap((s) => s.rows);
  const openRow = searching ? undefined : rows.find((r) => r.id === openId && r.sections);
  const subRows = openRow?.sections?.flatMap((s) => s.rows) ?? [];

  useEffect(() => () => clearTimeout(hover.current), []);
  // Once it's placed: a hidden field can't take the focus. (On a phone, a tap on it brings the keyboard up.)
  const placed = !!pos;
  useEffect(() => {
    if (placed) input.current?.focus({ preventScroll: true });
  }, [placed]);
  useEffect(() => {
    setSel(searching ? 0 : -1);
    setOpenId(null);
    setSubSel(-1);
  }, [q, searching]);

  // Beside the handle, its middle on the handle's, kept inside the window. Placed once: it doesn't jump as a search shortens it.
  const { left, top, bottom } = props.anchor;
  useLayoutEffect(() => {
    const el = menu.current;
    if (!el || sheet) return;
    if (under)
      return setPos({
        left: clamp(left, GAP, innerWidth - el.offsetWidth - GAP),
        top: bottom + 4 + el.offsetHeight > innerHeight - GAP && top - 4 - el.offsetHeight >= GAP ? top - 4 - el.offsetHeight : clamp(bottom + 4, GAP, Math.max(GAP, innerHeight - el.offsetHeight - GAP)),
      });
    setPos({
      left: clamp(left - el.offsetWidth - 4, GAP, innerWidth - el.offsetWidth - GAP),
      top: clamp((top + bottom) / 2 - el.offsetHeight / 2, GAP, Math.max(GAP, innerHeight - el.offsetHeight - GAP)),
    });
  }, [left, top, bottom, sheet, under]);
  // The footer's "Last edited" arrives after: grow upwards if there's no room below.
  useLayoutEffect(() => {
    const el = menu.current;
    if (el && !sheet) setPos((p) => (p && p.top + el.offsetHeight > innerHeight - GAP ? { ...p, top: Math.max(GAP, innerHeight - el.offsetHeight - GAP) } : p));
  }, [props.footer, sheet]);

  useLayoutEffect(() => {
    const el = sub.current;
    const from = menu.current?.getBoundingClientRect();
    const row = menu.current?.querySelector(`[data-row="${openRow?.id}"]`)?.getBoundingClientRect();
    if (!el || !from || !row || sheet) return setSubPos(null);
    const right = from.right - 2;
    setSubPos({
      left: right + el.offsetWidth > innerWidth - GAP ? Math.max(GAP, from.left - el.offsetWidth + 2) : right,
      top: clamp(row.top - 6, GAP, Math.max(GAP, innerHeight - el.offsetHeight - GAP)),
    });
  }, [openRow?.id, sheet, pos]);

  useEffect(() => {
    const active = subSel >= 0 ? sub.current : menu.current;
    active?.querySelector(".is-selected")?.scrollIntoView({ block: "nearest" });
  }, [sel, subSel, q]);

  const open = (row: MenuRow, withKeyboard: boolean) => {
    clearTimeout(hover.current);
    setOpenId(row.id);
    setSubSel(withKeyboard ? 0 : -1);
  };
  const closeList = () => {
    setOpenId(null);
    setSubSel(-1);
  };
  const choose = (row: MenuRow | undefined) => {
    if (!row) return;
    if (row.sections) return open(row, true);
    onClose();
    row.run?.();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    e.stopPropagation(); // the page behind has shortcuts of its own
    hovered.current = undefined;
    if (e.nativeEvent.isComposing) return;
    const action = shortcutAction(e.nativeEvent);
    if (action) {
      e.preventDefault();
      onClose();
      if (action !== "menu") props.onShortcut(action);
      return;
    }
    const inSub = subSel >= 0 && !!openRow;
    const step = (by: number) => {
      const list = inSub ? subRows : rows;
      if (!list.length) return;
      const at = inSub ? subSel : sel;
      const next = at < 0 ? (by > 0 ? 0 : list.length - 1) : (at + by + list.length) % list.length;
      if (inSub) return setSubSel(next);
      setSel(next);
      setOpenId(null);
    };
    const caretAtEnd = input.current?.selectionStart === q.length;
    if (e.key === "ArrowDown") step(1);
    else if (e.key === "ArrowUp") step(-1);
    else if (e.key === "Enter") choose(inSub ? subRows[subSel] : rows[sel]);
    else if (e.key === "ArrowRight" && !inSub && caretAtEnd && rows[sel]?.sections) open(rows[sel], true);
    else if (e.key === "ArrowLeft" && inSub) closeList();
    else if (e.key === "Escape") {
      if (inSub) closeList();
      else onClose();
    } else if (e.key === "Tab") {
      // Keep the focus in the menu.
    } else if (e.key === "Delete" && !q && props.onDelete) {
      onClose();
      props.onDelete();
    } else return;
    e.preventDefault();
  };

  const list = (sections: MenuSection[], selected: number, isSub: boolean) => {
    let i = -1;
    return sections.map((s, n) => (
      <div key={s.label ?? n} className="kv-bm-section" role="group" aria-label={s.label}>
        {s.label && <div className="kv-slash-label">{s.label}</div>}
        {s.rows.map((r) => {
          const at = ++i;
          return (
            <div
              key={r.id}
              data-row={r.id}
              role={r.checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-checked={r.checked}
              aria-haspopup={r.sections ? "menu" : undefined}
              aria-expanded={r.sections ? openRow?.id === r.id : undefined}
              className={`kv-slash-item${at === selected || (!isSub && openRow?.id === r.id) ? " is-selected" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => {
                const key = `${isSub}:${r.id}`;
                if (sheet || !mouse.current?.moved || hovered.current === key) return;
                hovered.current = key;
                clearTimeout(hover.current);
                if (isSub) return setSubSel(at);
                setSel(at);
                setSubSel(-1);
                // A moment's grace, so a diagonal move to the open list doesn't close it on the way.
                if (openId !== r.id) hover.current = setTimeout(() => setOpenId(r.sections && !searching ? r.id : null), openId ? 140 : 40);
              }}
              onClick={() => (r.sections && !sheet ? open(r, false) : choose(r))}
            >
              <span className="kv-slash-icon">{r.icon}</span>
              <span className="kv-slash-title">{r.label}</span>
              {r.checked && <Check size={15} className="kv-bm-check" />}
              {r.hint && <span className="kv-slash-hint">{r.hint}</span>}
              {(r.sections || r.opens) && <ChevronRight size={14} className="kv-bm-more" />}
            </div>
          );
        })}
      </div>
    ));
  };

  const inPlace = sheet && openRow;
  return createPortal(
    <div
      className={`kv-bm-layer${sheet ? " is-sheet" : ""}`}
      onKeyDown={onKeyDown}
      onMouseMoveCapture={({ clientX: x, clientY: y }) => {
        const last = mouse.current;
        mouse.current = { x, y, moved: !!last && (last.x !== x || last.y !== y) };
      }}
    >
      <div
        className="kv-bm-backdrop"
        onMouseDown={(e) => {
          e.preventDefault();
          if (!sheet) onClose();
        }}
        // On a phone, on the tap's click, so the tap doesn't land on what's under it.
        onClick={onClose}
      />
      <div
        ref={menu}
        className="kv-slash kv-bm"
        role="menu"
        aria-label="Block actions"
        style={sheet ? undefined : { ...pos, visibility: pos ? "visible" : "hidden" }}
      >
        {inPlace ? (
          <button className="kv-bm-back" onClick={() => setOpenId(null)}>
            <ChevronLeft size={18} /> {openRow.label}
          </button>
        ) : (
          <div className={`kv-bm-search${props.plain ? " is-plain" : ""}`}>
            <input
              ref={input}
              value={q}
              readOnly={props.plain}
              placeholder="Search actions…"
              aria-label="Search actions"
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
        )}
        <div className="kv-slash-list">
          {!searching && !inPlace && <div className="kv-slash-label">{props.title}</div>}
          {inPlace ? list(openRow.sections!, -1, true) : list(shown, sel, false)}
        </div>
        {!searching && !inPlace && props.footer && <div className="kv-bm-footer">{props.footer}</div>}
      </div>
      {openRow && !sheet && (
        <div
          ref={sub}
          className="kv-slash kv-bm kv-bm-sub"
          role="menu"
          aria-label={openRow.label}
          style={{ ...subPos, visibility: subPos ? "visible" : "hidden" }}
          onMouseEnter={() => clearTimeout(hover.current)}
        >
          <div className="kv-slash-list">{list(openRow.sections!, subSel, true)}</div>
        </div>
      )}
    </div>,
    document.body,
  );
}
