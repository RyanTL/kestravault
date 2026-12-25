import type { RollupFunction } from "./dbschema.ts";
import { dateEnd, dateStart } from "./dbdate.ts";

// ── Rollup calculations ──────────────────────────────────────────────────────
// A rollup boils the rows a relation links to down to one value. The server
// runs this when it reads a database (the result rides along with the stored
// values), so the app and the MCP tools both see the same numbers.

export interface RolledItem {
  /** The linked row's stored value for the rolled-up property (undefined when empty). */
  value: string | number | boolean | string[] | undefined;
  /** The same value as a person reads it (option and member names, the row title). */
  text: string;
}

export type RollupResult = number | string | string[] | undefined;

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const isEmpty = (v: RolledItem["value"]) => v === undefined || v === "" || v === false || (Array.isArray(v) && v.length === 0);

export function computeRollup(fn: RollupFunction, items: RolledItem[]): RollupResult {
  const total = items.length;
  const filled = items.filter((i) => !isEmpty(i.value));
  const texts = filled.map((i) => i.text).filter(Boolean);
  const numbers = items.map((i) => i.value).filter((v): v is number => typeof v === "number");
  const dates = items.map((i) => i.value).filter((v): v is string => typeof v === "string" && v !== "");
  const percent = (n: number) => (total ? round((n / total) * 100) : 0);
  const checked = items.filter((i) => i.value === true).length;
  const unique = [...new Map(texts.map((t) => [t.toLowerCase(), t])).values()];
  switch (fn) {
    case "count":
      return total;
    case "count_values":
    case "not_empty":
      return filled.length;
    case "unique":
      return unique.length;
    case "empty":
      return total - filled.length;
    case "percent_empty":
      return percent(total - filled.length);
    case "percent_not_empty":
      return percent(filled.length);
    case "sum":
      return round(numbers.reduce((a, b) => a + b, 0));
    case "average":
      return numbers.length ? round(numbers.reduce((a, b) => a + b, 0) / numbers.length) : undefined;
    case "median": {
      if (!numbers.length) return undefined;
      const sorted = [...numbers].sort((a, b) => a - b);
      const mid = Math.floor(sorted.length / 2);
      return round(sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2);
    }
    case "min":
      return numbers.length ? Math.min(...numbers) : undefined;
    case "max":
      return numbers.length ? Math.max(...numbers) : undefined;
    case "range":
      return numbers.length ? round(Math.max(...numbers) - Math.min(...numbers)) : undefined;
    // A range counts from its start for the earliest and to its end for the latest.
    case "earliest_date":
      return dates.length ? dates.map(dateStart).reduce((a, b) => (b < a ? b : a)) : undefined;
    case "latest_date":
      return dates.length ? dates.map(dateEnd).reduce((a, b) => (b > a ? b : a)) : undefined;
    case "checked":
      return checked;
    case "unchecked":
      return total - checked;
    case "percent_checked":
      return percent(checked);
    case "percent_unchecked":
      return percent(total - checked);
    case "show_original":
      return texts.length ? texts : undefined;
    case "show_unique":
      return unique.length ? unique : undefined;
  }
}
