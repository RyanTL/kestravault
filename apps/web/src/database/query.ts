import type { PropertyValue } from "../api";
import type { QRow } from "../../shared/dbquery.ts";

// ── View queries ─────────────────────────────────────────────────────────────
// Filtering, sorting and grouping run on the client: a database's rows are
// already loaded (titles from the page tree, values from /api/databases/:id),
// so a view is just a pure function over them. The functions live in
// shared/dbquery.ts, where the server's query_database tool uses the same code.

export { TITLE, applyView, filterOps, matchesFilter, orderedOptions, valueOf, type FilterOp } from "../../shared/dbquery.ts";

export interface Row extends QRow {
  icon: string | null;
  /** The row page's cover image, for gallery cards. */
  cover?: string | null;
  values: Record<string, PropertyValue>;
}
