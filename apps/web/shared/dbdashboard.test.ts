import { describe, expect, it } from "vitest";
import { canPlace, cleanDashboard, dashboardWidgets, placeWidget, removeWidget, resizeRow, resizeWidget, swapWidget, widgetFilters, type DashboardLayout } from "./dbdashboard.ts";
import { TITLE, type QProperty } from "./dbquery.ts";

const w = (id: string) => ({ id, databaseId: "db", linkId: `l-${id}` });
const build = (...rows: string[][]): DashboardLayout => cleanDashboard({ rows: rows.map((ids) => ({ height: 300, widgets: ids.map(w) })) });
const ids = (d: DashboardLayout) => d.rows.map((r) => r.widgets.map((x) => x.id).join(""));

describe("a dashboard's layout", () => {
  it("keeps to four in a row and twelve in all, and drops what isn't a widget", () => {
    expect(cleanDashboard(null)).toEqual({ rows: [] });
    expect(ids(build(["a", "b", "c", "d", "e"], [], ["a", "f"]))).toEqual(["abcd", "f"]);
    const many = build(...Array.from({ length: 5 }, (_, r) => ["a", "b", "c", "d"].map((x) => x + r)));
    expect(dashboardWidgets(many)).toHaveLength(12);
    expect(canPlace(many, "new", { newRow: 0 })).toBe(false);
    expect(cleanDashboard({ rows: [{ height: 9, widgets: [w("a"), { ...w("b"), width: 3 }, { id: 1 }] }] }).rows[0]).toMatchObject({ height: 120, widgets: [{ width: 0.25 }, { width: 0.75 }] });
  });

  it("adds, moves and removes widgets", () => {
    let d = placeWidget({ rows: [] }, w("a"), { newRow: 0 });
    d = placeWidget(d, w("b"), { beside: "a", where: "after" });
    d = placeWidget(d, w("c"), { newRow: 1 });
    expect(ids(d)).toEqual(["ab", "c"]);
    expect(d.rows[0]!.widgets.map((x) => x.width)).toEqual([0.5, 0.5]);
    expect(ids(placeWidget(d, w("c"), { beside: "a", where: "before" }))).toEqual(["cab"]);
    expect(ids(placeWidget(d, w("a"), { newRow: 2 }))).toEqual(["b", "c", "a"]);
    expect(ids(removeWidget(d, "c"))).toEqual(["ab"]);
    expect(ids(swapWidget(d, "b", 1))).toEqual(["ac", "b"]);
    expect(swapWidget(d, "c", 1)).toBe(d);
    const full = build(["a", "b", "c", "d"], ["e"]);
    expect(canPlace(full, "e", { beside: "a", where: "after" })).toBe(false);
    expect(ids(placeWidget(full, w("d"), { beside: "a", where: "before" }))).toEqual(["dabc", "e"]);
  });

  it("resizes between two widgets, and a row", () => {
    const d = build(["a", "b"]);
    expect(resizeWidget(d, "a", 0.2).rows[0]!.widgets.map((x) => x.width)).toEqual([0.7, 0.30000000000000004]);
    expect(resizeWidget(d, "a", 0.9).rows[0]!.widgets[0]!.width).toBe(0.85);
    expect(resizeWidget(d, "b", 0.2)).toBe(d);
    expect(resizeRow(d, 0, 5000).rows[0]!.height).toBe(1200);
  });
});

describe("a dashboard's filters", () => {
  const prop = (id: string, name: string, type: QProperty["type"], options: string[] = []): QProperty => ({ id, name, type, options: options.map((o) => ({ id: `${id}-${o}`, name: o })) });
  const from = { databaseId: "a", title: TITLE, properties: [prop("s", "Status", "select", ["Open", "Done"]), prop("n", "Cost", "number")] };
  const to = { databaseId: "b", title: { ...TITLE, name: "Company" }, properties: [prop("x", "status", "select", ["Done", "Open"]), prop("y", "Cost", "text")] };
  const rules = {
    filters: [
      { propertyId: "s", op: "is", value: "s-Done" },
      { propertyId: "n", op: "gt", value: 3 },
      { propertyId: "title", op: "contains", value: "x" },
    ],
    advancedFilter: { mode: "or" as const, items: [{ propertyId: "s", op: "is", value: ["s-Open"] }] },
  };

  it("reach another database by the property's name and type", () => {
    expect(widgetFilters(rules, from, to)).toEqual({
      filters: [{ propertyId: "x", op: "is", value: "x-Done" }],
      filterMode: "and",
      advancedFilter: { mode: "or", items: [{ propertyId: "x", op: "is", value: ["x-Open"] }] },
    });
    expect(widgetFilters(rules, from, from).filters).toEqual(rules.filters);
  });
});
