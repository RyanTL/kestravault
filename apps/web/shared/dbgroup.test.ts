import { describe, expect, it } from "vitest";
import type { QProperty, QRow } from "./dbquery.ts";
import { NO_GROUP, calculate, calculationSections, calculationsFor, groupMove, groupSeed, groupTableRows, isGroupable, type TableGroup } from "./dbgroup.ts";

const row = (id: string, values: QRow["values"], title = id.toUpperCase()): QRow => ({
  id,
  title,
  position: 0,
  createdAt: 0,
  values,
});
const prop = (id: string, type: QProperty["type"], options: QProperty["options"] = []): QProperty => ({
  id,
  name: id[0]!.toUpperCase() + id.slice(1),
  type,
  options,
});
const shape = (gs: TableGroup<QRow>[]) => gs.map((g) => [g.name, g.rows.map((r) => r.id).join(",")]);
const NOW = new Date(2026, 9, 18, 15, 0); // Sunday, October 18, 2026

describe("groupTableRows", () => {
  const tags = prop("tags", "multi_select", [
    { id: "ai", name: "AI" },
    { id: "career", name: "Career" },
    { id: "unused", name: "Unused" },
  ]);

  it("puts a multi-value row in each of its groups and keeps empty option groups unless hidden", () => {
    const rows = [row("a", { tags: ["ai", "career"] }), row("b", { tags: ["career"] }), row("c", { tags: ["gone"] })];
    expect(shape(groupTableRows(rows, tags))).toEqual([
      ["No Tags", "c"],
      ["AI", "a"],
      ["Career", "a,b"],
      ["Unused", ""],
    ]);
    expect(shape(groupTableRows(rows, tags, { hideEmpty: true })).map((g) => g[0])).toEqual(["No Tags", "AI", "Career"]);
  });

  it("sorts, reorders by hand and flags hidden groups", () => {
    const rows = [row("a", { tags: ["ai"] }), row("b", { tags: ["career"] })];
    expect(groupTableRows(rows, tags, { sort: "desc" }).map((g) => g.name)).toEqual(["Unused", "Career", "AI"]);
    expect(groupTableRows(rows, tags, { order: ["career", "unused"] }).map((g) => g.name)).toEqual(["Career", "Unused", "AI"]);
    expect(groupTableRows(rows, tags, { hidden: ["ai"] }).find((g) => g.key === "ai")?.hidden).toBe(true);
  });

  it("groups relations and people by name", () => {
    const names: Record<string, string> = { p1: "Zebra", p2: "Apple", u1: "Ana" };
    const rows = [row("a", { area: ["p1", "p2"], who: ["u1"] }), row("b", { area: ["p1"] })];
    const opts = { names: (id: string) => names[id] ?? "" };
    expect(shape(groupTableRows(rows, prop("area", "relation"), {}, opts))).toEqual([
      ["Apple", "a"],
      ["Zebra", "a,b"],
    ]);
    expect(shape(groupTableRows(rows, prop("who", "person"), {}, opts))).toEqual([
      ["No Who", "b"],
      ["Ana", "a"],
    ]);
  });

  it("groups a checkbox into Unchecked and Checked", () => {
    const rows = [row("a", { done: true }), row("b", {})];
    expect(shape(groupTableRows(rows, prop("done", "checkbox")))).toEqual([
      ["Unchecked", "b"],
      ["Checked", "a"],
    ]);
  });

  it("groups a status by option or by its To-do / In progress / Complete group", () => {
    const stage = prop("stage", "status", [
      { id: "t", name: "Todo", group: "todo" },
      { id: "w", name: "Doing", group: "in_progress" },
      { id: "r", name: "Review", group: "in_progress" },
      { id: "d", name: "Done", group: "complete" },
    ]);
    const rows = [row("a", { stage: "w" }), row("b", { stage: "r" }), row("c", { stage: "d" })];
    expect(shape(groupTableRows(rows, stage, { status: "group", hideEmpty: true }))).toEqual([
      ["In progress", "a,b"],
      ["Complete", "c"],
    ]);
    expect(groupSeed(stage, "status:in_progress")).toBe("w");
  });

  it("groups dates by day, week, month, year and relative to today", () => {
    const due = prop("due", "date");
    const rows = [
      row("a", { due: "2026-10-18" }),
      row("b", { due: "2026-10-17T09:30" }),
      row("c", { due: "2026-10-22" }),
      row("d", { due: "2026-08-02" }),
      row("e", { due: "2027-03-01" }),
      row("f", { due: "2026-10-05" }),
    ];
    const at = (date: "relative" | "day" | "week" | "month" | "year") => shape(groupTableRows(rows, due, { date }, { now: NOW }));
    expect(at("relative")).toEqual([
      ["August 2026", "d"],
      ["Last 30 days", "f"],
      ["Yesterday", "b"],
      ["Today", "a"],
      ["Next 7 days", "c"],
      ["March 2027", "e"],
    ]);
    expect(at("month").map((g) => g[0])).toEqual(["August 2026", "October 2026", "March 2027"]);
    expect(at("year")).toEqual([
      ["2026", "a,b,c,d,f"],
      ["2027", "e"],
    ]);
    expect(at("week").slice(2, 4)).toEqual([
      ["Oct 11 – Oct 17, 2026", "b"],
      ["Oct 18 – Oct 24, 2026", "a,c"],
    ]);
    expect(at("day")[0]).toEqual(["Aug 2, 2026", "d"]);
    expect(groupSeed(due, "week:2026-10-11")).toBe("2026-10-11");
    expect(groupSeed(due, "rel:tomorrow", {}, NOW)).toBe("2026-10-19");
    expect(groupSeed(prop("made", "created_time"), "day:2026-10-11")).toBeUndefined();
  });

  it("groups text exactly or by first letter, and numbers into ranges", () => {
    const rows = [row("a", { t: "apple" }), row("b", { t: "Avocado" }), row("c", { t: "42 things" })];
    expect(shape(groupTableRows(rows, prop("t", "text"), { text: "alphabetical" }))).toEqual([
      ["#", "c"],
      ["A", "a,b"],
    ]);
    expect(groupTableRows(rows, prop("t", "text")).map((g) => g.name)).toEqual(["42 things", "apple", "Avocado"]);
    const nums = [row("a", { n: 5 }), row("b", { n: 15 }), row("c", { n: 250 }), row("d", { n: -1 })];
    expect(shape(groupTableRows(nums, prop("n", "number"), { numberInterval: 10 }))).toEqual([
      ["Under 0", "d"],
      ["0 to 10", "a"],
      ["10 to 20", "b"],
      ["100 and up", "c"],
    ]);
    expect(groupSeed(prop("n", "number"), "num:10")).toBe(10);
  });

  it("knows what can group", () => {
    expect(["select", "person", "date", "checkbox", "number", "url", "last_edited_time"].every((t) => isGroupable(t as never))).toBe(true);
    expect(isGroupable("rollup")).toBe(false);
  });
});

describe("board columns", () => {
  const status = prop("status", "status", [
    { id: "todo", name: "Not started", group: "todo" },
    { id: "doing", name: "In progress", group: "in_progress" },
    { id: "done", name: "Done", group: "complete" },
  ]);
  const tags = prop("tags", "multi_select", [
    { id: "ai", name: "AI" },
    { id: "web", name: "Web" },
    { id: "ops", name: "Ops" },
  ]);

  it("keeps an empty \"No <name>\" column to drop cards into, unless the property is never empty", () => {
    const rows = [row("a", { status: "todo", done: true, made: "2026-10-18T09:00:00.000Z" })];
    expect(groupTableRows(rows, status, {}, { keepNone: true })[0]).toMatchObject({ key: NO_GROUP, name: "No Status", rows: [] });
    expect(groupTableRows(rows, status)[0]!.key).toBe("todo");
    expect(groupTableRows(rows, prop("done", "checkbox"), {}, { keepNone: true }).map((g) => g.key)).toEqual(["unchecked", "checked"]);
    expect(groupTableRows(rows, prop("made", "created_time"), {}, { keepNone: true, now: NOW }).some((g) => g.key === NO_GROUP)).toBe(false);
    expect(groupTableRows(rows, status, { hideEmpty: true }, { keepNone: true }).map((g) => g.key)).toEqual(["todo"]);
  });

  it("moves a single value to the column it's dropped in, and empties it in \"No <name>\"", () => {
    expect(groupMove(status, "todo", "todo", "done")).toBe("done");
    expect(groupMove(status, "todo", "todo", NO_GROUP)).toBeNull();
    expect(groupMove(status, "todo", "todo", "todo")).toBeUndefined();
    expect(groupMove(status, "todo", "status:todo", "status:complete", { status: "group" })).toBe("done");
    expect(groupMove(prop("done", "checkbox"), false, "unchecked", "checked")).toBe(true);
    expect(groupMove(prop("done", "checkbox"), true, "checked", NO_GROUP)).toBeUndefined();
    expect(groupMove(prop("n", "number"), 5, "num:0", "num:20")).toBe(20);
    expect(groupMove(prop("site", "url"), "a.test", "text:a.test", "text:b.test")).toBe("b.test");
  });

  it("swaps only the column a multi-value card came from", () => {
    expect(groupMove(tags, ["ai", "web"], "ai", "ops")).toEqual(["web", "ops"]);
    expect(groupMove(tags, ["ai", "web"], "ai", "web")).toEqual(["web"]);
    expect(groupMove(tags, undefined, NO_GROUP, "web")).toEqual(["web"]);
    expect(groupMove(tags, ["ai", "web"], "web", NO_GROUP)).toBeNull();
    expect(groupMove(prop("owner", "person"), ["u1", "u2"], "u2", "u3")).toEqual(["u1", "u3"]);
    expect(groupMove(prop("project", "relation"), ["p1"], "p1", "p2")).toEqual(["p2"]);
  });

  it("moves a date to the dropped column's day, keeping its time", () => {
    const due = prop("due", "date");
    expect(groupMove(due, "2026-10-02", "month:2026-10", "month:2026-12")).toBe("2026-12-01");
    expect(groupMove(due, "2026-10-02T09:30", "day:2026-10-02", "day:2026-10-05")).toBe("2026-10-05T09:30");
    expect(groupMove(due, "2026-10-02", "rel:yesterday", "rel:today", {}, NOW)).toBe("2026-10-18");
  });

  it("refuses a drop where no single value means the column", () => {
    expect(groupMove(prop("site", "url"), "apple.test", "alpha:A", "alpha:B", { text: "alphabetical" })).toBeUndefined();
    expect(groupMove(prop("made", "created_time"), "2026-10-18T09:00:00.000Z", "rel:today", "rel:yesterday", {}, NOW)).toBeUndefined();
  });
});

describe("calculate", () => {
  const rows = [row("a", { n: 2, d: "2026-10-01", c: true }), row("b", { n: 4, d: "2026-10-11" }), row("c", {}, "")];

  it("counts, sums and works out dates for column footers", () => {
    expect(calculate("count", rows, "n")).toEqual({ kind: "number", value: 3 });
    expect(calculate("empty", rows, "title")).toEqual({ kind: "number", value: 1 });
    expect(calculate("sum", rows, "n")).toEqual({ kind: "number", value: 6 });
    expect(calculate("average", rows, "n")).toEqual({ kind: "number", value: 3 });
    expect(calculate("percent_checked", rows, "c")?.kind).toBe("percent");
    expect(calculate("earliest_date", rows, "d")).toEqual({ kind: "date", value: "2026-10-01" });
    expect(calculate("date_range", rows, "d")).toEqual({ kind: "days", value: 10 });
    expect(calculate("min", [], "n")).toBeUndefined();
  });

  it("puts every calculation a column offers in exactly one menu section", () => {
    for (const type of ["title", "text", "number", "date", "checkbox"] as const) {
      const listed = calculationSections(type).flatMap((s) => s.fns);
      expect([...listed].sort()).toEqual([...calculationsFor(type)].sort());
    }
    expect(calculationSections("number").map((s) => s.label)).toEqual(["Number", "Count", "Percent"]);
    expect(calculationSections("date")[0]).toEqual({ label: "Date", fns: ["earliest_date", "latest_date", "date_range"] });
  });

  it("offers each column type its own calculations", () => {
    expect(calculationsFor("number")).toContain("sum");
    expect(calculationsFor("date")).toContain("date_range");
    expect(calculationsFor("checkbox")).not.toContain("empty");
    expect(calculationsFor("title")).not.toContain("sum");
  });
});
