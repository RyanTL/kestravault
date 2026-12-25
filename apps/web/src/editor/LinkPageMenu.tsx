import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { insertOrUpdateBlockForSlashMenu } from "@blocknote/core";
import { FileText, Search, Table } from "lucide-react";
import type { Page } from "../api";
import { useDirectory } from "../directory";
import { PageIcon } from "../components/PageIcon";
import { pageTitle } from "../store";
import { linkPageCandidates, pageTrail } from "./linkPages";
import type { Editor } from "./schema";

// The page picker behind "Link to page": same shell as the slash menu, with a
// search field. Choosing a note inserts a pageLink block on the line the
// slash command was typed on. With `onPickDatabase` it's the database picker
// behind "Linked view of database", listing databases only; with `move`, the
// block menu's "Move to" and "Page in", listing pages (and databases, where
// blocks become rows) the blocks can go to.

export function LinkPageMenu(props: {
  editor: Editor;
  blockId: string;
  onClose: () => void;
  onPickDatabase?: (page: Page) => void;
  move?: { exclude: ReadonlySet<string>; label?: string; onPick: (page: Page) => void };
}) {
  const { pages: all } = useDirectory();
  const picksDatabase = !!props.onPickDatabase;
  const { move } = props;
  const exclude = move?.exclude;
  const pages = useMemo(
    () =>
      picksDatabase
        ? new Map([...all].filter(([, p]) => p.isDatabase))
        : exclude
          ? new Map([...all].filter(([id]) => !exclude.has(id)))
          : all,
    [all, picksDatabase, exclude],
  );
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const [box, setBox] = useState<{ top: number; left: number } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const items = useMemo(() => linkPageCandidates(pages.values(), q), [pages, q]);
  const index = items.length ? Math.min(sel, items.length - 1) : 0;

  useEffect(() => setSel(0), [q]);
  useEffect(() => {
    inputRef.current?.focus();
    // Opened from the block menu, which hands the focus back to the editor a frame later as it closes.
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);
  useEffect(() => {
    listRef.current?.querySelector(`[data-i="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index, items]);

  useLayoutEffect(() => {
    const place = () => {
      const menu = menuRef.current;
      const anchor = props.editor.domElement?.querySelector(`[data-id="${CSS.escape(props.blockId)}"]`);
      const rect = anchor?.getBoundingClientRect();
      if (!menu || !rect) return;
      const margin = 8;
      const w = menu.offsetWidth;
      const h = menu.offsetHeight;
      let left = rect.left;
      let top = rect.bottom + 4;
      if (left + w > window.innerWidth - margin) left = Math.max(margin, window.innerWidth - w - margin);
      if (top + h > window.innerHeight - margin && rect.top - h - 4 > margin) top = rect.top - h - 4;
      setBox((prev) => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [props.editor, props.blockId, items.length]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      props.onClose();
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [props.onClose]);

  const choose = (page: Page) => {
    const block = props.editor.getBlock(props.blockId);
    props.onClose();
    if (move) return move.onPick(page);
    if (!block || !Array.isArray(block.content)) return;
    props.editor.focus();
    props.editor.setTextCursorPosition(block, "end");
    if (props.onPickDatabase) props.onPickDatabase(page);
    else insertOrUpdateBlockForSlashMenu(props.editor, { type: "pageLink", props: { pageId: page.id } });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSel(items.length ? (index + 1) % items.length : 0);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSel(items.length ? (index - 1 + items.length) % items.length : 0);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const page = items[index];
      if (page) choose(page);
    } else if (e.key === "Escape") {
      e.preventDefault();
      props.onClose();
      props.editor.focus();
    }
  };

  return createPortal(
    <div
      ref={menuRef}
      className="kv-slash kv-linkpage"
      role="listbox"
      aria-label={move ? "Move to" : picksDatabase ? "Linked view of database" : "Link to page"}
      style={{
        position: "fixed",
        top: box?.top ?? 0,
        left: box?.left ?? 0,
        zIndex: 1000,
        visibility: box ? "visible" : "hidden",
      }}
      onKeyDown={onKeyDown}
    >
      <div className="kv-linkpage-search">
        <Search size={15} />
        <input
          ref={inputRef}
          value={q}
          placeholder={move ? (move.label ?? "Move to…") : picksDatabase ? "Search for a database…" : "Search for a page…"}
          aria-label={picksDatabase ? "Search for a database" : "Search for a page"}
          onChange={(e) => setQ(e.target.value)}
        />
      </div>
      <div className="kv-slash-list" ref={listRef}>
        {!!items.length && (
          <div className="kv-slash-label">{q.trim() ? (picksDatabase ? "Databases" : "Pages") : "Recent"}</div>
        )}
        {items.map((p, i) => {
          const trail = pageTrail(all, p);
          return (
            <div
              key={p.id}
              data-i={i}
              id={`kv-linkpage-item-${i}`}
              role="option"
              aria-selected={i === index}
              className={`kv-slash-item kv-linkpage-row${i === index ? " is-selected" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setSel(i)}
              onClick={() => choose(p)}
            >
              <span className="kv-slash-icon">
                <PageIcon
                  icon={p.icon}
                  size={16}
                  fallback={
                    p.isDatabase ? <Table size={16} strokeWidth={1.6} /> : <FileText size={16} strokeWidth={1.6} />
                  }
                />
              </span>
              <span className="kv-linkpage-text">
                <span className="kv-slash-title">{pageTitle(p)}</span>
                {trail && <span className="kv-linkpage-path">{trail}</span>}
              </span>
            </div>
          );
        })}
        {!items.length && (
          <div className="kv-slash-empty">
            {picksDatabase
              ? q.trim()
                ? "No matching databases"
                : "No databases yet"
              : q.trim()
                ? "No matching pages"
                : move
                  ? "No other pages yet"
                  : "No pages to link yet"}
          </div>
        )}
      </div>
      <div
        className="kv-slash-footer"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          props.onClose();
          props.editor.focus();
        }}
      >
        <span>Close menu</span>
        <span className="kv-slash-hint">esc</span>
      </div>
    </div>,
    document.body,
  );
}
