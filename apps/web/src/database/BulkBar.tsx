import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, ChevronRight, Copy, CornerUpRight, FileText, Link as LinkIcon, MoreHorizontal, Search, SlidersHorizontal, Smile, Table, Trash2, X } from "lucide-react";
import type { Property, PropertyValue, SelectOption } from "../api";
import { EmojiPicker } from "../components/EmojiPicker";
import { PageIcon } from "../components/PageIcon";
import { copyText } from "../copyText";
import { linkPageCandidates, pageTrail } from "../editor/linkPages";
import { isReadOnly } from "../../shared/dbschema.ts";
import { pageTitle, type Workspace } from "../store";
import { bulkValues, sharedValue } from "./bulk";
import { Popover, PropertyIcon, ValuePicker, anchorOf, type Anchor } from "./cells";
import type { LinkContext } from "./relation";
import type { Row } from "./query";
import type { DatabaseHandle } from "./useDatabase";

/** Properties one value can be set for on many rows: not the ones that fill themselves in, files or buttons. */
const isBulk = (p: Property) => !isReadOnly(p.type) && p.type !== "files";

type Menu = { kind: "more" | "props" | "move" | "icon"; anchor: Anchor } | { kind: "value"; id: string; anchor: Anchor };

/**
 * The bar over a table with rows selected: how many, a button
 * per property that sets it on all of them, the bin, and ••• for the rest.
 */
export function BulkBar(props: {
  rows: Row[];
  databaseId: string;
  /** The view's columns, in order; ••• has the hidden ones too. */
  properties: Property[];
  allProperties: Property[];
  ws: Workspace;
  handle: DatabaseHandle;
  links: LinkContext;
  onCreateOption: (prop: Property, name: string) => Promise<SelectOption | undefined>;
  /** Open ••• here: a selected row's grip was clicked. */
  menuAt: Anchor | null;
  onMenuShown: () => void;
  onClear: () => void;
}) {
  const { rows, ws, handle, onClear } = props;
  const [menu, setMenu] = useState<Menu | null>(null);
  const [busy, setBusy] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const ids = rows.map((r) => r.id);
  const { menuAt, onMenuShown } = props;
  useEffect(() => {
    if (!menuAt) return;
    setMenu({ kind: "more", anchor: menuAt });
    onMenuShown();
  }, [menuAt, onMenuShown]);

  const run = async (fn: () => Promise<unknown>, done = true) => {
    setMenu(null);
    setBusy(true);
    try {
      await fn();
      if (done) onClear();
    } finally {
      setBusy(false);
    }
  };
  const trash = () => void run(() => ws.trashPages(ids));
  const duplicate = () =>
    void run(async () => {
      for (const id of ids) await ws.duplicatePage(id);
    });
  const move = () => bar.current && setMenu({ kind: "move", anchor: anchorOf(bar.current) });

  // The shortcuts of a selection. They go first: an inline database sits in an editor with keys of its own.
  const keys = useRef({ trash, duplicate, move, onClear });
  keys.current = { trash, duplicate, move, onClear };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const at = document.activeElement;
      if (document.querySelector(".db-popover, .modal-backdrop, .emoji-picker") || (at instanceof HTMLElement && (at.isContentEditable || at.closest("input, textarea, select")))) return;
      const mod = e.metaKey || e.ctrlKey;
      const does =
        e.key === "Escape"
          ? keys.current.onClear
          : !mod && (e.key === "Backspace" || e.key === "Delete")
            ? keys.current.trash
            : mod && !e.shiftKey && e.key.toLowerCase() === "d"
              ? keys.current.duplicate
              : mod && e.shiftKey && e.key.toLowerCase() === "p"
                ? keys.current.move
                : null;
      if (!does) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      does();
    };
    // A click anywhere else lets go of the rows. A finger scrolls with the same touch, so there it takes the ×.
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (e.pointerType === "touch" || t?.closest?.(".db-bulk, .db-pick-row, .db-grip, .db-popover, .db-sheet-backdrop, .emoji-picker, .toast")) return;
      keys.current.onClear();
    };
    addEventListener("keydown", onKey, true);
    addEventListener("pointerdown", onDown, true);
    return () => {
      removeEventListener("keydown", onKey, true);
      removeEventListener("pointerdown", onDown, true);
    };
  }, []);

  const editing = menu?.kind === "value" ? props.allProperties.find((p) => p.id === menu.id) : undefined;
  const shared = editing && sharedValue(editing, rows);
  const set = (prop: Property, value: PropertyValue | null) => handle.setValues(bulkValues(prop, rows, sharedValue(prop, rows), value).map((r) => ({ id: r.id, values: { [prop.id]: r.value } })));
  const hidden = props.allProperties.filter(isBulk);

  return (
    <div className="db-bulk-at">
      <div className={`db-bulk${busy ? " is-busy" : ""}`} role="toolbar" aria-label="Selected rows" ref={bar}>
        <button className="db-bulk-count" title="Clear the selection (Esc)" onClick={onClear}>
          {rows.length} selected <X size={13} />
        </button>
        <div className="db-bulk-props">
          {props.properties.filter(isBulk).map((p) => (
            <button key={p.id} className="db-bulk-btn" title={`Set ${p.name}`} aria-haspopup="dialog" onClick={(e) => setMenu({ kind: "value", id: p.id, anchor: anchorOf(e.currentTarget) })}>
              <PropertyIcon type={p.type} size={14} /> {p.name}
            </button>
          ))}
        </div>
        <button className="db-bulk-btn" title="Move to Trash (Delete)" aria-label="Move to Trash" onClick={trash}>
          <Trash2 size={15} />
        </button>
        <button className="db-bulk-btn" title="More" aria-label="More" aria-haspopup="menu" onClick={(e) => setMenu({ kind: "more", anchor: anchorOf(e.currentTarget) })}>
          <MoreHorizontal size={15} />
        </button>
      </div>

      {menu?.kind === "more" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={240} sheet>
          <div className="db-picker-hint">{rows.length === 1 ? "1 page" : `${rows.length} pages`}</div>
          <button className="menu-item" onClick={() => setMenu({ kind: "icon", anchor: menu.anchor })}>
            <Smile size={15} /> Edit icon
          </button>
          {hidden.length > 0 && (
            <button className="menu-item" onClick={() => setMenu({ kind: "props", anchor: menu.anchor })}>
              <SlidersHorizontal size={15} /> Edit property <ChevronRight size={14} className="menu-check" />
            </button>
          )}
          <div className="menu-sep" />
          <button
            className="menu-item"
            onClick={() => {
              setMenu(null);
              void copyText(ids.map((id) => `${location.origin}/p/${id}`).join("\n"));
            }}
          >
            <LinkIcon size={15} /> {rows.length === 1 ? "Copy link" : "Copy links to all"}
          </button>
          <button className="menu-item" onClick={duplicate}>
            <Copy size={15} /> Duplicate <kbd className="menu-kbd">⌘D</kbd>
          </button>
          <button className="menu-item" onClick={() => setMenu({ kind: "move", anchor: menu.anchor })}>
            <CornerUpRight size={15} /> Move to <kbd className="menu-kbd">⌘⇧P</kbd>
          </button>
          <button className="menu-item danger" onClick={trash}>
            <Trash2 size={15} /> Move to Trash <kbd className="menu-kbd">Del</kbd>
          </button>
        </Popover>
      )}
      {menu?.kind === "props" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={240} sheet>
          <button className="menu-item" onClick={() => setMenu({ kind: "more", anchor: menu.anchor })}>
            <ArrowLeft size={15} /> Edit property
          </button>
          {hidden.map((p) => (
            <button key={p.id} className="menu-item" onClick={() => setMenu({ kind: "value", id: p.id, anchor: menu.anchor })}>
              <PropertyIcon type={p.type} size={15} /> <span className="db-props-name">{p.name}</span>
            </button>
          ))}
        </Popover>
      )}
      {menu?.kind === "value" && editing && (
        <Popover key={editing.id} anchor={menu.anchor} onClose={() => setMenu(null)} width={editing.type === "relation" ? 300 : 260}>
          <ValuePicker
            prop={editing}
            value={shared}
            members={ws.members}
            links={props.links}
            onChange={(v) => set(editing, v)}
            onCreateOption={(name) => props.onCreateOption(editing, name)}
            onClose={() => setMenu(null)}
          />
        </Popover>
      )}
      {menu?.kind === "move" && (
        <Popover anchor={menu.anchor} onClose={() => setMenu(null)} width={300} sheet>
          <MoveTo
            ws={ws}
            moving={new Set([...ids, props.databaseId])}
            onPick={(parentId) =>
              void run(async () => {
                for (const id of ids) await ws.updatePage(id, { parentId });
              })
            }
          />
        </Popover>
      )}
      {menu?.kind === "icon" && (
        <EmojiPicker
          anchor={{ top: menu.anchor.bottom + 4, left: menu.anchor.left }}
          onClose={() => setMenu(null)}
          onPick={(icon) => void run(() => Promise.all(ids.map((id) => ws.updatePage(id, { icon }))), false)}
        />
      )}
    </div>
  );
}

/** Where the rows go: any page or database, but the ones they're in or hold. */
function MoveTo(props: { ws: Workspace; moving: ReadonlySet<string>; onPick: (pageId: string) => void }) {
  const { ws, moving } = props;
  const [q, setQ] = useState("");
  const pages = useMemo(() => {
    const { byId } = ws.tree;
    const own = [...moving];
    const database = own.at(-1);
    const inside = (id: string) => {
      for (let p = byId.get(id); p; p = p.parentId ? byId.get(p.parentId) : undefined) if (p.id !== database && moving.has(p.id)) return true;
      return false;
    };
    return linkPageCandidates(ws.pages.filter((p) => p.id !== database && !inside(p.id)), q);
  }, [ws.pages, ws.tree, moving, q]);
  return (
    <div>
      <label className="db-picker-search">
        <Search size={14} />
        <input autoFocus placeholder="Move to…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && pages[0] && props.onPick(pages[0].id)} />
      </label>
      <div className="db-move-list">
        {pages.map((p) => {
          const trail = pageTrail(ws.tree.byId, p);
          return (
            <button key={p.id} className="menu-item" title={trail || undefined} onClick={() => props.onPick(p.id)}>
              <PageIcon icon={p.icon} size={15} fallback={p.isDatabase ? <Table size={15} /> : <FileText size={15} />} />
              <span className="db-props-name">{pageTitle(p)}</span>
              {trail && <span className="db-move-trail">{trail}</span>}
            </button>
          );
        })}
        {!pages.length && <div className="db-picker-hint">No pages match.</div>}
      </div>
    </div>
  );
}

/** A box to select a row, or (`some`: a dash) a whole table's, in the margin beside it. */
export function PickBox(props: { on: boolean; some?: boolean; label: string; onClick: (e: { shiftKey: boolean }) => void }) {
  return (
    <button
      className={`db-pick-row${props.on ? " is-on" : ""}`}
      role="checkbox"
      aria-checked={props.some ? "mixed" : props.on}
      aria-label={props.label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={(e) => {
        e.stopPropagation();
        // Out of a cell or the page's text, so the selection's keys are its own.
        (document.activeElement as HTMLElement | null)?.blur();
        props.onClick(e);
      }}
    >
      <span className={`db-check${props.on || props.some ? " is-on" : ""}`}>{props.some ? <span className="db-pick-dash" /> : props.on && <Check size={11} strokeWidth={3} />}</span>
    </button>
  );
}
