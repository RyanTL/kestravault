import type { QFilter, QFilterGroup } from "../../shared/dbquery.ts";
import { describe, expect, it } from "vitest";
import type { Property } from "../api";
import { applyView, filterOps, type Row } from "./query";

const status: Property = {
  id: "s",
  name: "Status",
  type: "select",
  options: [
    { id: "todo", name: "Todo" },
    { id: "done", name: "Done" },
  ],
  position: 1,
};
const points: Property = { id: "n", name: "Points", type: "number", options: [], position: 2 };
const done: Property = { id: "c", name: "Done", type: "checkbox", options: [], position: 3 };
const props = [status, points, done];

const row = (id: string, title: string, values: Row["values"], position: number): Row => ({
  id,
  title,
  icon: null,
  position,
  createdAt: position,
  values,
});
const rows = [
  row("a", "Alpha", { s: "done", n: 3, c: true }, 1),
  row("b", "beta", { s: "todo", n: 10 }, 2),
  row("c", "Gamma", { n: 1 }, 3),
  row("d", "", {}, 4),
];
const ids = (rs: Row[]) => rs.map((r) => r.id);

describe("applyView", () => {
  it("keeps manual order with no sorts or filters", () => {
    expect(ids(applyView(rows, props, { sorts: [], filters: [] }))).toEqual(["a", "b", "c", "d"]);
  });

  it("sorts numbers and puts empty values last in both directions", () => {
    expect(ids(applyView(rows, props, { sorts: [{ propertyId: "n", direction: "asc" }], filters: [] }))).toEqual([
      "c",
      "a",
      "b",
      "d",
    ]);
    expect(ids(applyView(rows, props, { sorts: [{ propertyId: "n", direction: "desc" }], filters: [] }))).toEqual([
      "b",
      "a",
      "c",
      "d",
    ]);
  });

  it("sorts selects by option order and titles case-insensitively", () => {
    expect(ids(applyView(rows, props, { sorts: [{ propertyId: "s", direction: "asc" }], filters: [] }))).toEqual([
      "b",
      "a",
      "c",
      "d",
    ]);
    expect(ids(applyView(rows, props, { sorts: [{ propertyId: "title", direction: "asc" }], filters: [] }))).toEqual([
      "a",
      "b",
      "c",
      "d",
    ]);
  });

  it("ANDs filters and ignores filters still missing a value", () => {
    const filters = [
      { propertyId: "n", op: "gt", value: 2 },
      { propertyId: "c", op: "unchecked" },
      { propertyId: "title", op: "contains", value: "" },
    ];
    expect(ids(applyView(rows, props, { sorts: [], filters }))).toEqual(["b"]);
    expect(ids(applyView(rows, props, { sorts: [], filters: [{ propertyId: "s", op: "is_empty" }] }))).toEqual([
      "c",
      "d",
    ]);
    expect(ids(applyView(rows, props, { sorts: [], filters: [{ propertyId: "title", op: "contains", value: "ET" }] }))).toEqual(
      ["b"],
    );
  });
});

describe("new property types", () => {
  const stage: Property = {
    id: "st",
    name: "Stage",
    type: "status",
    options: [
      { id: "d", name: "Done", group: "complete" },
      { id: "t", name: "Todo", group: "todo" },
      { id: "w", name: "Doing", group: "in_progress" },
    ],
    position: 4,
  };
  const link: Property = { id: "u", name: "Site", type: "url", options: [], position: 5 };
  const made: Property = { id: "m", name: "Created", type: "created_time", options: [], position: 6 };
  const all = [stage, link, made];
  const sample = [
    row("a", "A", { st: "d", u: "https://a.test", m: "2026-11-02T10:00:00.000Z" }, 1),
    row("b", "B", { st: "t", m: "2026-11-05T10:00:00.000Z" }, 2),
    row("c", "C", { st: "w", u: "https://c.test", m: "2026-10-30T10:00:00.000Z" }, 3),
  ];
  const ids = (list: Row[]) => list.map((r) => r.id);

  it("a status sorts by its groups", () => {
    expect(ids(applyView(sample, all, { filters: [], sorts: [{ propertyId: "st", direction: "asc" }] }))).toEqual(["b", "c", "a"]);
  });

  it("filters a status like a select and a url like text", () => {
    expect(ids(applyView(sample, all, { filters: [{ propertyId: "st", op: "is_not", value: "d" }], sorts: [] }))).toEqual(["b", "c"]);
    expect(ids(applyView(sample, all, { filters: [{ propertyId: "u", op: "contains", value: "c.test" }], sorts: [] }))).toEqual(["c"]);
    expect(ids(applyView(sample, all, { filters: [{ propertyId: "u", op: "is_empty" }], sorts: [] }))).toEqual(["b"]);
  });

  it("compares dates inclusively, for dates and created times alike", () => {
    const on = (op: string, value: string) => ids(applyView(sample, all, { filters: [{ propertyId: "m", op, value }], sorts: [] }));
    expect(on("on_or_after", "2026-11-02")).toEqual(["a", "b"]);
    expect(on("after", "2026-11-02")).toEqual(["b"]);
    expect(on("on_or_before", "2026-11-02")).toEqual(["a", "c"]);
    expect(on("is", "2026-10-30")).toEqual(["c"]);
  });
});

describe("relations and rollups", () => {
  const project: Property = {
    id: "pr",
    name: "Project",
    type: "relation",
    options: [],
    position: 7,
    config: { databaseId: "projects", syncedPropertyId: null },
  };
  const rollup = (id: string, fn: string): Property => ({
    id,
    name: fn,
    type: "rollup",
    options: [],
    position: 8,
    config: { relationPropertyId: "pr", targetPropertyId: "title", function: fn as never },
  });
  const total = rollup("tot", "sum");
  const first = rollup("first", "earliest_date");
  const names = rollup("names", "show_original");
  const all = [project, total, first, names];
  const sample = [
    row("a", "A", { pr: ["site", "app"], tot: 8, first: "2026-02-01", names: ["Website", "App"] }, 1),
    row("b", "B", { pr: ["app"], tot: 0, first: "2026-03-01", names: ["App"] }, 2),
    row("c", "C", { tot: 0 }, 3),
  ];
  const ids = (list: Row[]) => list.map((r) => r.id);
  const run = (filters: { propertyId: string; op: string; value?: string | number | null }[], sorts: { propertyId: string; direction: "asc" | "desc" }[] = []) =>
    ids(applyView(sample, all, { filters, sorts }, (id) => ({ site: "Website", app: "App" })[id] ?? id));

  it("filters a relation by a linked row, and by whether it has any", () => {
    expect(run([{ propertyId: "pr", op: "contains", value: "app" }])).toEqual(["a", "b"]);
    expect(run([{ propertyId: "pr", op: "does_not_contain", value: "site" }])).toEqual(["b", "c"]);
    expect(run([{ propertyId: "pr", op: "is_empty" }])).toEqual(["c"]);
    expect(run([{ propertyId: "pr", op: "is_not_empty" }])).toEqual(["a", "b"]);
    expect(run([{ propertyId: "pr", op: "contains", value: null }])).toEqual(["a", "b", "c"]); // no value yet: everything
    expect(filterOps("relation").map((o) => o.op)).toEqual(["contains", "does_not_contain", "is_empty", "is_not_empty"]);
  });

  it("sorts a relation by the first linked row's name", () => {
    // A's first link is Website, B's is App: App sorts first; a row with none sorts last either way.
    expect(run([], [{ propertyId: "pr", direction: "asc" }])).toEqual(["b", "a", "c"]);
    expect(run([], [{ propertyId: "pr", direction: "desc" }])).toEqual(["a", "b", "c"]);
  });

  it("filters and sorts a rollup like the value it produces", () => {
    expect(filterOps("rollup", total.config).map((o) => o.op)).toContain("gt"); // a number
    expect(filterOps("rollup", first.config).map((o) => o.op)).toContain("on_or_after"); // a date
    expect(filterOps("rollup", names.config).map((o) => o.op)).toContain("contains"); // text
    expect(run([{ propertyId: "tot", op: "gt", value: 0 }])).toEqual(["a"]);
    expect(run([{ propertyId: "tot", op: "eq", value: 0 }])).toEqual(["b", "c"]); // a count of 0 isn't "empty"
    expect(run([{ propertyId: "tot", op: "is_empty" }])).toEqual([]);
    expect(run([{ propertyId: "first", op: "before", value: "2026-02-15" }])).toEqual(["a"]);
    expect(run([{ propertyId: "names", op: "contains", value: "WEB" }])).toEqual(["a"]);
    expect(run([{ propertyId: "names", op: "is_empty" }])).toEqual(["c"]);
    expect(run([], [{ propertyId: "tot", direction: "desc" }])).toEqual(["a", "b", "c"]);
    expect(run([], [{ propertyId: "first", direction: "desc" }])).toEqual(["b", "a", "c"]);
  });
});

describe("database filters", () => {
  const due: Property = { id: "due", name: "Due", type: "date", options: [], position: 7 };
  const all = [status, points, done, due];
  // Monday 19 October 2026, local time.
  const now = new Date(2026, 9, 19, 12);
  const dated = [
    row("y", "Yesterday", { due: "2026-10-18", s: "todo" }, 1),
    row("t", "Today", { due: "2026-10-19", s: "done" }, 2),
    row("w", "Next week", { due: "2026-10-26" }, 3),
    row("m", "Last month", { due: "2026-09-10", s: "todo" }, 4),
  ];
  const run = (filters: { propertyId: string; op: string; value?: Row["values"][string] | null }[], filterMode?: "and" | "or") =>
    ids(applyView(dated, all, { sorts: [], filters, filterMode }, undefined, now));

  it("compares with days relative to today", () => {
    expect(run([{ propertyId: "due", op: "before", value: "today" }])).toEqual(["y", "m"]);
    expect(run([{ propertyId: "due", op: "is", value: "today" }])).toEqual(["t"]);
    expect(run([{ propertyId: "due", op: "on_or_after", value: "one_week_from_now" }])).toEqual(["w"]);
  });

  it("matches ranges with is within", () => {
    expect(run([{ propertyId: "due", op: "within", value: "past_week" }])).toEqual(["y", "t"]);
    expect(run([{ propertyId: "due", op: "within", value: "next_week" }])).toEqual(["t", "w"]);
    expect(run([{ propertyId: "due", op: "within", value: "this_month" }])).toEqual(["y", "t", "w"]);
    expect(run([{ propertyId: "due", op: "within", value: "this_week" }])).toEqual(["y", "t"]);
  });

  it("matches any of several choices", () => {
    expect(run([{ propertyId: "s", op: "is", value: ["todo", "done"] }])).toEqual(["y", "t", "m"]);
    expect(run([{ propertyId: "s", op: "is_not", value: ["todo"] }])).toEqual(["t", "w"]);
  });

  it("keeps rows matching any filter in an or view", () => {
    const filters = [
      { propertyId: "s", op: "is", value: "done" },
      { propertyId: "due", op: "within", value: "next_week" },
    ];
    expect(run(filters, "and")).toEqual(["t"]);
    expect(run(filters, "or")).toEqual(["t", "w"]);
    expect(run([], "or")).toEqual(["y", "t", "w", "m"]);
  });

  it("mixes and / or groups in an advanced filter, ignoring unfinished rules", () => {
    const advanced = (advancedFilter: QFilterGroup, filters: QFilter[] = []) =>
      ids(applyView(dated, all, { sorts: [], filters, advancedFilter }, undefined, now));
    const done: QFilter = { propertyId: "s", op: "is", value: "done" };
    const past: QFilter = { propertyId: "due", op: "before", value: "2026-10-01" };
    const noStatus: QFilter = { propertyId: "s", op: "is_empty" };
    expect(advanced({ mode: "or", items: [done, past] })).toEqual(["t", "m"]);
    expect(advanced({ mode: "or", items: [noStatus, { mode: "and", items: [{ ...done, value: "todo" }, past] }] })).toEqual(["w", "m"]);
    // On top of the simple filters.
    expect(advanced({ mode: "or", items: [done, past] }, [done])).toEqual(["t"]);
    // A rule with no value yet, or on a deleted property, doesn't let everything into an "or" group.
    expect(advanced({ mode: "or", items: [done, { propertyId: "s", op: "is", value: null }, { propertyId: "gone", op: "is", value: "x" }] })).toEqual(["t"]);
    expect(advanced({ mode: "or", items: [{ mode: "and", items: [] }] })).toEqual(["y", "t", "w", "m"]);
  });

  it("filters text by its start and end", () => {
    expect(run([{ propertyId: "title", op: "starts_with", value: "next" }])).toEqual(["w"]);
    expect(run([{ propertyId: "title", op: "ends_with", value: "DAY" }])).toEqual(["y", "t"]);
    expect(filterOps("text").map((o) => o.op)).toContain("starts_with");
    expect(filterOps("date").map((o) => o.op)).toContain("within");
  });
});
