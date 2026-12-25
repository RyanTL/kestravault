import { describe, expect, it } from "vitest";
import type { QProperty, QRow } from "./dbquery.ts";
import { DEFAULT_CHART, chartCalculations, chartData, chartTicks, cleanChart, type ChartData, type ChartSettings } from "./dbchart.ts";

const row = (id: string, values: QRow["values"]): QRow => ({ id, title: id, position: 0, createdAt: 0, values });
const prop = (id: string, type: QProperty["type"], options: QProperty["options"] = []): QProperty => ({ id, name: id, type, options });
const chart = (c: Partial<ChartSettings> = {}): ChartSettings => ({ ...DEFAULT_CHART, ...c });
const values = (d: ChartData<QRow> | null) => d!.points.map((p) => [p.name, p.value]);

const stage = prop("stage", "select", [{ id: "a", name: "Lead", color: "blue" }, { id: "b", name: "Won", color: "green" }, { id: "c", name: "Lost" }]);
const who = prop("who", "text");
const due = prop("due", "date");
const sum = { propertyId: "worth", fn: "sum" } as const;
const rows = [
  row("1", { stage: "a", worth: 10, who: "x", due: "2026-01-05" }),
  row("2", { stage: "a", worth: 30, who: "y", due: "2026-04-10" }),
  row("3", { stage: "b", worth: 5, who: "x", due: "2026-04-20" }),
  row("4", { worth: 1 }),
];

describe("chartData", () => {
  it("counts rows or measures a property per group, with option colors", () => {
    const d = chartData(rows, chart(), stage, undefined)!;
    expect(values(d)).toEqual([["No stage", 1], ["Lead", 2], ["Won", 1], ["Lost", 0]]);
    expect(d.points.map((p) => p.color)).toEqual([undefined, "blue", "green", "default"]);
    const s = chartData(rows, chart({ y: sum }), stage, undefined)!;
    expect(values(s)).toEqual([["No stage", 1], ["Lead", 40], ["Won", 5], ["Lost", 0]]);
    expect(s.total).toBe(46);
    // Nothing to average is no value, not zero.
    expect(values(chartData(rows, chart({ y: { propertyId: "worth", fn: "average" } }), stage, undefined)).at(-1)).toEqual(["Lost", null]);
  });

  it("sorts by value, leaves out zeros and hidden groups", () => {
    expect(values(chartData(rows, chart({ y: sum, valueSort: "desc" }), stage, undefined, { hideEmpty: true, hidden: ["b"] }))).toEqual([["Lead", 40], ["No stage", 1]]);
    expect(chartData(rows, chart({ y: sum }), stage, undefined, { hidden: ["b"] })!.total).toBe(41);
  });

  it("keeps the months nothing happened in, and runs a total over them", () => {
    const by = { date: "month" } as const;
    expect(values(chartData(rows, chart({ y: sum }), due, undefined, by))).toEqual([
      ["January 2026", 10], ["February 2026", 0], ["March 2026", 0], ["April 2026", 35], ["No due", 1],
    ]);
    expect(values(chartData(rows, chart({ y: sum, cumulative: true }), due, undefined, { ...by, hidden: ["none"] }))).toEqual([
      ["January 2026", 10], ["February 2026", 10], ["March 2026", 10], ["April 2026", 45],
    ]);
    // Newest first, a running total would run backwards.
    expect(values(chartData(rows, chart({ y: sum, cumulative: true }), due, undefined, { ...by, sort: "desc" }))[0]).toEqual(["April 2026", 35]);
    expect(values(chartData(rows, chart(), due, undefined, { date: "year" }))).toEqual([["2026", 3], ["No due", 1]]);
  });

  it("splits each group by a second property", () => {
    const d = chartData(rows, chart({ y: sum }), stage, who)!;
    expect(d.stacked).toBe(true);
    expect(d.series.map((s) => [s.name, s.color])).toEqual([["No who", "gray"], ["x", "blue"], ["y", "orange"]]);
    expect(d.points.find((p) => p.name === "Lead")!.parts.map((p) => p.value)).toEqual([0, 10, 30]);
    expect(d.points.find((p) => p.name === "Lead")!.parts[2]!.rows.map((r) => r.id)).toEqual(["2"]);
    const avg = chartData(rows, chart({ y: { propertyId: "worth", fn: "average" } }), stage, who)!;
    expect(avg.stacked).toBe(false);
    expect(avg.points.find((p) => p.name === "Won")!.parts.map((p) => p.value)).toEqual([null, 5, null]);
    // Splitting by the X axis itself says nothing.
    expect(chartData(rows, chart(), stage, stage)!.series).toEqual([]);
  });

  it("gathers a donut's smallest slices into Other, and drops empty ones", () => {
    const many = Array.from({ length: 12 }, (_, i) => Array.from({ length: i + 1 }, (_x, j) => row(`${i}-${j}`, { who: `w${String(i).padStart(2, "0")}` }))).flat();
    const d = chartData(many, chart({ kind: "donut" }), who, undefined)!;
    expect(d.points).toHaveLength(8);
    expect(d.points.at(-1)).toMatchObject({ name: "Other", value: 1 + 2 + 3 + 4 + 5, color: "gray" });
    expect(new Set(d.points.map((p) => p.color)).size).toBe(8);
    expect(values(chartData(rows, chart({ kind: "donut" }), stage, undefined)).map((v) => v[0])).toEqual(["No stage", "Lead", "Won"]);
  });

  it("needs a property to group by, unless it's one number", () => {
    expect(chartData(rows, chart(), undefined, undefined)).toBeNull();
    expect(chartData(rows, chart({ kind: "number", y: sum }), undefined, undefined)!.total).toBe(46);
  });
});

describe("chart settings", () => {
  it("cleans stored settings of any shape", () => {
    expect(cleanChart(null)).toEqual(DEFAULT_CHART);
    expect(cleanChart({ kind: "pie", y: { propertyId: "p", fn: "earliest_date" }, splitBy: 4, smooth: "yes", legend: false })).toEqual({ ...DEFAULT_CHART, legend: false });
    expect(cleanChart({ kind: "line", y: { propertyId: "p", fn: "sum" } })).toMatchObject({ kind: "line", y: { propertyId: "p", fn: "sum" } });
    expect(chartCalculations("date")).not.toContain("latest_date");
  });

  it("picks round axis steps", () => {
    expect(chartTicks(0, 46)).toEqual([0, 20, 40, 60]);
    expect(chartTicks(0, 2, 4, true)).toEqual([0, 1, 2]);
    expect(chartTicks(-12, 30)).toEqual([-20, 0, 20, 40]);
    expect(chartTicks(0, 0.3)).toEqual([0, 0.1, 0.2, 0.3]);
    expect(chartTicks(0, 0)).toEqual([0, 1]);
  });
});
