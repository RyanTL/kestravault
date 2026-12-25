import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Search } from "lucide-react";
import { Popover, anchorOf, type Anchor } from "../database/cells";

/** The gray words in a step's title that open a list: "below button ⌄". */
export function Pick(props: { label: ReactNode; title?: string; empty?: boolean; width?: number; className?: string; children: (close: () => void) => ReactNode }) {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const close = () => setAnchor(null);
  return (
    <>
      <button
        type="button"
        className={`kv-pick${props.empty ? " is-empty" : ""}${anchor ? " is-open" : ""} ${props.className ?? ""}`}
        title={props.title}
        aria-label={props.title}
        aria-haspopup="menu"
        aria-expanded={!!anchor}
        onClick={(e) => setAnchor(anchor ? null : { ...anchorOf(e.currentTarget), width: undefined })}
      >
        <span className="kv-pick-label">{props.label}</span>
        <ChevronDown size={13} strokeWidth={2} />
      </button>
      {anchor && (
        <Popover anchor={anchor} onClose={close} width={props.width ?? 260} className="kv-pick-menu">
          {props.children(close)}
        </Popover>
      )}
    </>
  );
}

export interface PickRow {
  id: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
  group?: string;
  checked?: boolean;
}

/** The list itself: rows in groups, searched when there are many. */
export function PickList(props: { rows: PickRow[]; onPick: (id: string) => void; search?: string; empty?: string; extra?: (query: string) => PickRow[]; /** How many rows to show at most. */ max?: number }) {
  const list = useRef<HTMLDivElement>(null);
  // A long list opens at what's picked. (In braces: scrollIntoView gives a promise in newer browsers, which isn't an effect's cleanup.)
  useEffect(() => {
    list.current?.querySelector('[aria-checked="true"]')?.scrollIntoView({ block: "center" });
  }, []);
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const rows = [...(props.extra?.(q.trim()) ?? []), ...props.rows.filter((r) => r.label.toLowerCase().includes(query))].slice(0, props.max ?? 60);
  return (
    <div ref={list} className="kv-pick-list" role="menu">
      {props.search && (
        <label className="db-picker-search">
          <Search size={14} />
          <input
            autoFocus
            placeholder={props.search}
            aria-label={props.search}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && rows[0] && props.onPick(rows[0].id)}
          />
        </label>
      )}
      {rows.map((r, i) => (
        <div key={r.id}>
          {r.group && r.group !== rows[i - 1]?.group && <div className="db-picker-hint">{r.group}</div>}
          <button type="button" className="menu-item" role={r.checked === undefined ? "menuitem" : "menuitemcheckbox"} aria-checked={r.checked} onClick={() => props.onPick(r.id)}>
            {r.icon && <span className="kv-pick-icon">{r.icon}</span>}
            <span className="kv-pick-text">
              {r.label}
              {r.hint && <span className="kv-pick-hint">{r.hint}</span>}
            </span>
            {r.checked && <Check size={14} />}
          </button>
        </div>
      ))}
      {!rows.length && <div className="db-picker-hint">{props.empty ?? "No results"}</div>}
    </div>
  );
}
