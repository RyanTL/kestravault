import { describe, expect, it } from "vitest";
import { rowColors, type ColorRule } from "./dbcolor.ts";
import type { QProperty, QRow } from "./dbquery.ts";

const props: QProperty[] = [
  { id: "due", name: "Due", type: "date", options: [] },
  { id: "points", name: "Points", type: "number", options: [] },
];
const row = (values: Record<string, string | number>): QRow => ({ id: "r", title: "Row", position: 0, values }) as unknown as QRow;
const rule = (r: Partial<ColorRule>): ColorRule => ({ propertyId: "points", op: "is_not_empty", value: null, color: "green", target: "row", ...r });
const now = new Date(2026, 11, 23, 12);

describe("rowColors", () => {
  it("gives a row the first rule it matches, with days that stay current", () => {
    const rules = [rule({ propertyId: "due", op: "before", value: "today", color: "red" }), rule({})];
    expect(rowColors(row({ due: "2026-12-22", points: 1 }), props, rules, now).row).toBe("red");
    expect(rowColors(row({ due: "2026-12-23", points: 1 }), props, rules, now).row).toBe("green");
    expect(rowColors(row({}), props, rules, now)).toEqual({ row: null, cells: {} });
  });

  it("colors one property's cell beside the row's own color", () => {
    const rules = [rule({ op: "gt", value: 5, color: "yellow", target: "property" }), rule({ propertyId: "title", op: "contains", value: "ro", color: "blue" })];
    expect(rowColors(row({ points: 8 }), props, rules, now)).toEqual({ row: "blue", cells: { points: "yellow" } });
  });

  it("ignores a rule that's unfinished, about a property that's gone, or that no longer fits its type", () => {
    const rules = [rule({ op: "gt" }), rule({ propertyId: "gone" }), rule({ op: "within", value: "past_week" })];
    expect(rowColors(row({ points: 8 }), props, rules, now)).toEqual({ row: null, cells: {} });
  });
});
