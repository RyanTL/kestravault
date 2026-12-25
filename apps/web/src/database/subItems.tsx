import type { CSSProperties } from "react";
import { ChevronRight, Plus } from "lucide-react";
import type { ViewConfig } from "../api";
import type { Row } from "./query";
import type { SubItemFilter, SubItemShow } from "../../shared/dbtree.ts";

// ── Sub-items ────────────────────────────────────────────────────────────────
// Rows nested under other rows (shared/dbtree.ts), in a table or a list: an
// arrow before the name folds a row's sub-items open, with "+ New sub-item"
// after them. Which are open is kept on this device, for each view block.

export interface RowTree {
  kids: Map<string, Row[]>;
  open: string[];
  onToggle: (id: string) => void;
  /** Add a row under this one. */
  onNew: (parentId: string) => void;
}

type Line = { kind: "row"; row: Row; depth: number } | { kind: "new"; parentId: string; depth: number };

/** The lines a table or list draws: rows, their open sub-items under them, and a "+ New sub-item" after those. */
export function treeLines(rows: Row[], tree: RowTree | null, depth = 0): Line[] {
  if (!tree) return rows.map((row) => ({ kind: "row", row, depth }));
  return rows.flatMap((row): Line[] => [
    { kind: "row", row, depth },
    ...(tree.open.includes(row.id)
      ? [...treeLines(tree.kids.get(row.id) ?? [], tree, depth + 1), { kind: "new" as const, parentId: row.id, depth: depth + 1 }]
      : []),
  ]);
}

export const indent = (depth: number) => ({ "--db-depth": depth }) as CSSProperties;

/** The arrow before a row's name. A row with no sub-items shows it only under the pointer, to add the first. */
export function TreeToggle(props: { row: Row; tree: RowTree }) {
  const { row, tree } = props;
  const count = tree.kids.get(row.id)?.length ?? 0;
  const open = tree.open.includes(row.id);
  return (
    <button
      className={`icon-btn db-tree-toggle${count ? "" : " is-empty"}`}
      aria-expanded={open}
      title={open ? "Hide sub-items" : count ? `Show ${count} ${count === 1 ? "sub-item" : "sub-items"}` : "Add sub-items"}
      onClick={(e) => {
        e.stopPropagation();
        tree.onToggle(row.id);
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <ChevronRight size={14} className={open ? "is-open" : ""} />
    </button>
  );
}

export function NewSubItem(props: { parentId: string; depth: number; tree: RowTree }) {
  return (
    <button className="db-new-row db-new-sub" style={indent(props.depth)} onClick={() => props.tree.onNew(props.parentId)}>
      <Plus size={14} /> New sub-item
    </button>
  );
}

const SHOW_LABEL: Record<SubItemShow, string> = { nested: "Nested in toggle", flat: "Flattened list", parents: "Parents only" };
const FILTER_LABEL: Record<SubItemFilter, string> = { both: "Parents and sub-items", parents: "Parents only", sub_items: "Sub-items only" };

/** The Sub-items panel: how this view shows them, and turning them off for the database. */
export function SubItemsMenu(props: { config: ViewConfig; nests: boolean; onChange: (patch: Partial<ViewConfig>) => void; onOff: () => void }) {
  const { config, nests } = props;
  const show = config.subItemShow ?? "nested";
  // Cards have no toggles: a board or gallery shows every row, or only parents.
  const shows: SubItemShow[] = nests ? ["nested", "flat", "parents"] : ["flat", "parents"];
  const current = !nests && show === "nested" ? "flat" : show;
  return (
    <div className="db-config">
      <label className="db-config-field">
        <span>Show as</span>
        <select className="db-select" value={current} onChange={(e) => props.onChange({ subItemShow: e.target.value as SubItemShow })}>
          {shows.map((s) => (
            <option key={s} value={s}>
              {SHOW_LABEL[s]}
            </option>
          ))}
        </select>
      </label>
      {current === "nested" && (
        <label className="db-config-field">
          <span>Filters apply to</span>
          <select className="db-select" value={config.subItemFilter ?? "both"} onChange={(e) => props.onChange({ subItemFilter: e.target.value as SubItemFilter })}>
            {(["both", "parents", "sub_items"] as const).map((f) => (
              <option key={f} value={f}>
                {FILTER_LABEL[f]}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="menu-sep" />
      <button className="menu-item" onClick={props.onOff}>
        Turn off sub-items
      </button>
      <div className="db-config-note">Turning them off keeps the Parent item and Sub-item properties and their links.</div>
    </div>
  );
}
