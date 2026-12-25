import { FileText, Plus } from "lucide-react";
import type { DbView, Property, User } from "../api";
import { pageTitle } from "../store";
import { isTextLike } from "../../shared/dbschema.ts";
import { PageIcon } from "../components/PageIcon";
import { ValueView } from "./cells";
import { cardProperties, showsOnCard } from "./cards";
import type { Row } from "./query";
import type { LinkContext } from "./relation";
import type { RowDrag } from "./useRowDrag";
import type { RowTint } from "./rowTint";
import { NewSubItem, TreeToggle, indent, treeLines, type RowTree } from "./subItems";

// ── List ─────────────────────────────────────────────────────────────────────
// list view: one compact line per row, its icon and title on the
// left and the view's visible properties on the right. Clicking opens the row.

export function ListView(props: {
  drag: RowDrag;
  tint: RowTint;
  view: DbView;
  rows: Row[];
  properties: Property[];
  members: User[];
  links: LinkContext;
  onOpen: (id: string) => void;
  onNew: () => void;
  /** Sub-items nested under their parents, when the view shows them so. */
  tree: RowTree | null;
}) {
  const { drag } = props;
  const shown = cardProperties(props.properties, props.view.config.hidden);
  return (
    <div className="db-list" {...drag.groupAttrs(null)}>
      {treeLines(props.rows, props.tree).map((line) => {
        if (line.kind === "new") return <NewSubItem key={`new:${line.parentId}`} parentId={line.parentId} depth={line.depth} tree={props.tree!} />;
        const { row, depth } = line;
        return (
        <div
          key={row.id}
          style={indent(depth)}
          role="link"
          tabIndex={0}
          className={`db-list-row${props.tint(row)} ${drag.dropClass(row.id)}`}
          {...drag.rowAttrs({ rowId: row.id, group: null })}
          {...drag.gripProps({ rowId: row.id, group: null })}
          {...drag.touchProps({ rowId: row.id, group: null })}
          onClick={() => props.onOpen(row.id)}
          onKeyDown={(e) => e.key === "Enter" && props.onOpen(row.id)}
        >
          <span className="db-list-title">
            {props.tree && <TreeToggle row={row} tree={props.tree} />}
            <span className="db-row-icon">{row.icon ? <PageIcon icon={row.icon} size={16} /> : <FileText size={16} />}</span>
            <span className={row.title ? "db-list-name" : "db-list-name db-untitled"}>{pageTitle(row)}</span>
          </span>
          <span className="db-list-props">
            {shown.map((p) =>
              showsOnCard(p, row.values[p.id]) ? (
                <span key={p.id} className={`db-list-prop${isTextLike(p.type) ? " is-text" : ""}`} title={p.name}>
                  <ValueView prop={p} value={row.values[p.id]} members={props.members} links={props.links} rowId={row.id} />
                </span>
              ) : null,
            )}
          </span>
        </div>
        );
      })}
      <button className="db-new-row" onClick={props.onNew}>
        <Plus size={14} /> New
      </button>
    </div>
  );
}
