import type { Property, ViewConfig } from "../api";
import { rowColors } from "../../shared/dbcolor.ts";
import type { Row } from "./query";

// The classes conditional color gives a row (styles.css, "Conditional color"),
// with a space before them, or "" when no rule colors it. With a property id
// ("title" for the name): that property's cell in a table.
export type RowTint = (row: Row, cell?: string) => string;

export function rowTint(config: Pick<ViewConfig, "colorRules">, properties: Property[]): RowTint {
  const rules = config.colorRules;
  if (!rules?.length) return () => "";
  const now = new Date();
  return (row, cell) => {
    const colors = rowColors(row, properties, rules, now);
    const color = cell ? colors.cells[cell] : colors.row;
    return color ? ` has-color c-${color}` : "";
  };
}
