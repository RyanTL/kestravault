import { describe, expect, it } from "vitest";
import { createUser } from "./auth.ts";
import { DEFAULT_GROUP_SETTINGS } from "../shared/dbgroup.ts";
import { DEFAULT_CHART } from "../shared/dbchart.ts";
import {
  addProperty,
  addView,
  copyDatabaseSchema,
  createDatabase,
  createLink,
  createRow,
  deleteProperty,
  duplicateProperty,
  deleteView,
  getDatabase,
  listProperties,
  rowValues,
  setManyRowValues,
  setRowValues,
  setDependencies,
  setSubItems,
  updateProperty,
  updateView,
  type Property,
} from "./databases.ts";
import { db } from "./db.ts";
import { createPage, getPage, pageText, restorePage, searchPages, toDto, trashPage, updatePage } from "./pages.ts";
import { duplicateWithContents } from "./duplicate.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const owner = createUser({ email: `do${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });
const member = createUser({ email: `dm${stamp}@t.local`, name: "Member", password: "password1", role: "member" });

const newDb = (opts: { private?: boolean } = {}) =>
  createDatabase({ userId: owner.id, title: "Tasks", private: opts.private });

describe("bulk edit, descriptions and formats", () => {
  it("sets values on many rows, or on none if one is refused", () => {
    const page = newDb();
    const points = addProperty(page.id, owner.id, { name: "Points", type: "number" });
    const [a, b] = ["A", "B"].map((title) => createRow(page.id, owner.id, { title }));
    const elsewhere = createRow(newDb().id, owner.id, { title: "C" });
    const at = (id: string) => rowValues(id, owner.id)[points.id];
    setManyRowValues(page.id, owner.id, [a!, b!].map((r) => ({ id: r.id, values: { [points.id]: 3 } })));
    expect([at(a!.id), at(b!.id)]).toEqual([3, 3]);
    expect(() => setManyRowValues(page.id, owner.id, [{ id: a!.id, values: { [points.id]: 9 } }, { id: b!.id, values: { [points.id]: "many" } }])).toThrow();
    expect(() => setManyRowValues(page.id, owner.id, [{ id: a!.id, values: { [points.id]: 9 } }, { id: elsewhere.id, values: {} }])).toThrow(/row not found/);
    expect(at(a!.id)).toBe(3);
    expect(() => setManyRowValues(newDb({ private: true }).id, member.id, [{ id: a!.id, values: {} }])).toThrow(/not found/);
  });

  it("keeps a property's description through edits, copies and an undo of its delete", () => {
    const page = newDb();
    const p = addProperty(page.id, owner.id, { name: "Points", type: "number", description: " How hard it is " });
    expect(p.description).toBe("How hard it is");
    expect(updateProperty(page.id, p.id, owner.id, { name: "Effort" }).description).toBe("How hard it is");
    expect(duplicateProperty(page.id, p.id, owner.id).description).toBe("How hard it is");
    const copy = createPage({ userId: owner.id, title: "Copy" });
    copyDatabaseSchema(page.id, copy.id);
    expect(listProperties(copy.id).find((x) => x.name === "Effort")?.description).toBe("How hard it is");
    expect(updateProperty(page.id, p.id, owner.id, { description: "" }).description).toBeUndefined();
  });

  it("formats what a formula or a rollup works out", () => {
    const page = newDb();
    const price = addProperty(page.id, owner.id, { name: "Price", type: "number" });
    const f = addProperty(page.id, owner.id, { name: "Twice", type: "formula", config: { expression: 'prop("Price") * 2' } });
    // A format alone keeps the expression; a new expression or a rename keeps the format.
    expect(updateProperty(page.id, f.id, owner.id, { config: { format: "euro" } }).config).toMatchObject({ expression: 'prop("Price") * 2', format: "euro" });
    expect(updateProperty(page.id, f.id, owner.id, { config: { expression: 'prop("Price") * 3' } }).config).toMatchObject({ format: "euro" });
    updateProperty(page.id, price.id, owner.id, { name: "Cost" });
    expect(listProperties(page.id).find((x) => x.id === f.id)?.config).toMatchObject({ expression: 'prop("Cost") * 3', format: "euro" });
    expect(duplicateProperty(page.id, f.id, owner.id).config).toMatchObject({ format: "euro" });
    expect(() => updateProperty(page.id, f.id, owner.id, { config: { format: "gold" } })).toThrow(/unknown number format/);
    const rel = addProperty(page.id, owner.id, { name: "Parts", type: "relation", config: { databaseId: page.id } });
    const r = addProperty(page.id, owner.id, { name: "Total", type: "rollup", config: { relationPropertyId: rel.id, targetPropertyId: price.id, function: "sum", format: "dollar" } });
    expect(updateProperty(page.id, r.id, owner.id, { config: { function: "max" } }).config).toMatchObject({ function: "max", format: "dollar" });
  });
});

describe("database pages", () => {
  it("creates a database page with a Tags column and a Table view", () => {
    const page = newDb();
    expect(toDto(page).isDatabase).toBe(true);
    const d = getDatabase(page.id, owner.id);
    expect(d.properties.map((p) => [p.name, p.type])).toEqual([["Tags", "multi_select"]]);
    expect(d.views.map((v) => v.type)).toEqual(["table"]);
    expect(toDto(createPage({ userId: owner.id, title: "Plain" })).isDatabase).toBe(false);
  });

  it("rows are child pages that inherit the database's privacy", () => {
    const page = newDb({ private: true });
    const row = createRow(page.id, owner.id, { title: "Secret task" });
    expect(row.parent_id).toBe(page.id);
    expect(row.private_owner).toBe(owner.id);
    expect(() => getDatabase(page.id, member.id)).toThrow(/not found/);
    expect(() => setRowValues(row.id, member.id, {})).toThrow(/not found/);
  });

  it("puts rows from the New button, and pages moved in, at the top", () => {
    const page = newDb();
    const first = createRow(page.id, owner.id, { title: "First" });
    const second = createRow(page.id, owner.id, { title: "Second" });
    const newest = createRow(page.id, owner.id, { title: "Newest", at: "top" });
    const loose = createPage({ userId: owner.id, title: "Loose note" });
    updatePage(loose.id, owner.id, { parentId: page.id });
    const titles = [first, second, newest, loose]
      .map((r) => getPage(r.id)!)
      .sort((a, b) => a.position - b.position)
      .map((r) => r.title);
    // "+ New" under the rows (and imports, AI) still add after the last row.
    expect(titles).toEqual(["Loose note", "Newest", "First", "Second"]);
    // Moving a page under a plain page still puts it last there.
    const plain = createPage({ userId: owner.id, title: "Plain parent" });
    const child = createPage({ userId: owner.id, parentId: plain.id, title: "Child" });
    const other = createPage({ userId: owner.id, title: "Other" });
    updatePage(other.id, owner.id, { parentId: plain.id });
    expect(getPage(other.id)!.position).toBeGreaterThan(getPage(child.id)!.position);
  });

  it("refuses database operations on a plain page", () => {
    const plain = createPage({ userId: owner.id, title: "Plain" });
    expect(() => getDatabase(plain.id, owner.id)).toThrow(/not found/);
    expect(() => createRow(plain.id, owner.id, {})).toThrow(/not found/);
  });
});

describe("property values", () => {
  it("stores and returns every property type", () => {
    const page = newDb();
    const text = addProperty(page.id, owner.id, { name: "Notes", type: "text" });
    const num = addProperty(page.id, owner.id, { name: "Points", type: "number" });
    const sel = addProperty(page.id, owner.id, { name: "Status", type: "select", options: ["Todo", "Done"] });
    const multi = listProperties(page.id).find((p) => p.type === "multi_select")!;
    updateProperty(page.id, multi.id, owner.id, { options: ["a", "b"] });
    const tags = listProperties(page.id).find((p) => p.id === multi.id)!;
    const date = addProperty(page.id, owner.id, { name: "Due", type: "date" });
    const check = addProperty(page.id, owner.id, { name: "Done", type: "checkbox" });
    const person = addProperty(page.id, owner.id, { name: "Owner", type: "person" });

    const row = createRow(page.id, owner.id, {
      title: "Ship databases",
      values: {
        [text.id]: "hello",
        [num.id]: "3.5",
        [sel.id]: sel.options[1]!.id,
        [tags.id]: [tags.options[0]!.id, tags.options[0]!.id, tags.options[1]!.id],
        [date.id]: "2026-10-16",
        [check.id]: true,
        [person.id]: [owner.id, member.id],
      },
    });
    expect(rowValues(row.id, owner.id)).toEqual({
      [text.id]: "hello",
      [num.id]: 3.5,
      [sel.id]: sel.options[1]!.id,
      [tags.id]: [tags.options[0]!.id, tags.options[1]!.id],
      [date.id]: "2026-10-16",
      [check.id]: true,
      [person.id]: [owner.id, member.id],
    });
    expect(getDatabase(page.id, owner.id).values[row.id]).toEqual(rowValues(row.id, owner.id));
  });

  it("treats empty values as cleared and stores nothing for them", () => {
    const page = newDb();
    const text = addProperty(page.id, owner.id, { name: "Notes", type: "text" });
    const check = addProperty(page.id, owner.id, { name: "Done", type: "checkbox" });
    const row = createRow(page.id, owner.id, { values: { [text.id]: "x", [check.id]: true } });
    setRowValues(row.id, owner.id, { [text.id]: "   ", [check.id]: false });
    expect(rowValues(row.id, owner.id)).toEqual({});
  });

  it("rejects values of the wrong shape without applying any of the write", () => {
    const page = newDb();
    const num = addProperty(page.id, owner.id, { name: "Points", type: "number" });
    const sel = addProperty(page.id, owner.id, { name: "Status", type: "select", options: ["Todo"] });
    const date = addProperty(page.id, owner.id, { name: "Due", type: "date" });
    const person = addProperty(page.id, owner.id, { name: "Owner", type: "person" });
    const row = createRow(page.id, owner.id, { values: { [num.id]: 1 } });
    expect(() => setRowValues(row.id, owner.id, { [num.id]: 2, [sel.id]: "nope" })).toThrow(/invalid value/);
    expect(rowValues(row.id, owner.id)).toEqual({ [num.id]: 1 });
    expect(() => setRowValues(row.id, owner.id, { [num.id]: "abc" })).toThrow(/invalid value/);
    expect(() => setRowValues(row.id, owner.id, { [date.id]: "next tuesday" })).toThrow(/invalid value/);
    expect(() => setRowValues(row.id, owner.id, { [person.id]: ["ghost"] })).toThrow(/invalid value/);
    expect(() => setRowValues(row.id, owner.id, { "no-such-prop": 1 })).toThrow(/property not found/);
  });

  it("a failed createRow leaves no orphan row behind", () => {
    const page = newDb();
    const num = addProperty(page.id, owner.id, { name: "Points", type: "number" });
    expect(() => createRow(page.id, owner.id, { title: "bad", values: { [num.id]: "x" } })).toThrow();
    expect(Object.keys(getDatabase(page.id, owner.id).values)).toHaveLength(0);
  });

  it("removing a select option clears it from rows", () => {
    const page = newDb();
    const sel = addProperty(page.id, owner.id, { name: "Status", type: "select", options: ["Todo", "Done"] });
    const tags = listProperties(page.id).find((p) => p.type === "multi_select")!;
    const withTags = updateProperty(page.id, tags.id, owner.id, { options: ["a", "b"] });
    const row = createRow(page.id, owner.id, {
      values: { [sel.id]: sel.options[0]!.id, [withTags.id]: withTags.options.map((o) => o.id) },
    });
    updateProperty(page.id, sel.id, owner.id, { options: [sel.options[1]] });
    updateProperty(page.id, withTags.id, owner.id, { options: [withTags.options[1]] });
    expect(rowValues(row.id, owner.id)).toEqual({ [withTags.id]: [withTags.options[1]!.id] });
  });

  it("converts values when a property changes type", () => {
    const page = newDb();
    const text = addProperty(page.id, owner.id, { name: "Kind", type: "text" });
    const a = createRow(page.id, owner.id, { values: { [text.id]: "Bug" } });
    const b = createRow(page.id, owner.id, { values: { [text.id]: "Feature" } });
    const sel = updateProperty(page.id, text.id, owner.id, { type: "select" });
    expect(sel.options.map((o) => o.name).sort()).toEqual(["Bug", "Feature"]);
    expect(rowValues(a.id, owner.id)[sel.id]).toBe(sel.options.find((o) => o.name === "Bug")!.id);

    const multi = updateProperty(page.id, text.id, owner.id, { type: "multi_select" });
    expect(rowValues(b.id, owner.id)[multi.id]).toEqual([multi.options.find((o) => o.name === "Feature")!.id]);

    updateProperty(page.id, text.id, owner.id, { type: "text" });
    expect(rowValues(b.id, owner.id)[text.id]).toBe("Feature");

    updateProperty(page.id, text.id, owner.id, { type: "number" });
    expect(rowValues(b.id, owner.id)).toEqual({}); // "Feature" isn't a number
  });

  it("renaming a text property keeps its values", () => {
    const page = newDb();
    const text = addProperty(page.id, owner.id, { name: "Notes", type: "text" });
    const row = createRow(page.id, owner.id, { values: { [text.id]: "keep me" } });
    updateProperty(page.id, text.id, owner.id, { name: "Details", options: [] });
    expect(rowValues(row.id, owner.id)[text.id]).toBe("keep me");
  });

  it("deleting a property drops its values and view references", () => {
    const page = newDb();
    const num = addProperty(page.id, owner.id, { name: "Points", type: "number" });
    const row = createRow(page.id, owner.id, { values: { [num.id]: 5 } });
    const view = getDatabase(page.id, owner.id).views[0]!;
    updateView(page.id, view.id, owner.id, {
      config: { sorts: [{ propertyId: num.id, direction: "desc" }], filters: [{ propertyId: num.id, op: "gt", value: 1 }] },
    });
    deleteProperty(page.id, num.id, owner.id);
    expect(rowValues(row.id, owner.id)).toEqual({});
    const after = getDatabase(page.id, owner.id).views[0]!;
    expect(after.config.sorts).toEqual([]);
    expect(after.config.filters).toEqual([]);
  });

  it("trashed rows drop out of the database listing", () => {
    const page = newDb();
    const num = addProperty(page.id, owner.id, { name: "Points", type: "number" });
    const row = createRow(page.id, owner.id, { values: { [num.id]: 5 } });
    trashPage(row.id, owner.id);
    expect(getDatabase(page.id, owner.id).values[row.id]).toBeUndefined();
    expect(getPage(row.id)?.deleted_at).not.toBeNull();
  });
});

describe("views", () => {
  it("a board view groups by a select, creating Status if there is none", () => {
    const page = newDb();
    const board = addView(page.id, owner.id, { type: "board" });
    const status = listProperties(page.id).find((p) => p.id === board.config.groupBy)!;
    expect(status.name).toBe("Status");
    expect(status.options.map((o) => o.name)).toEqual(["Not started", "In progress", "Done"]);
  });

  it("sanitises stored view configs", () => {
    const page = newDb();
    const view = getDatabase(page.id, owner.id).views[0]!;
    const updated = updateView(page.id, view.id, owner.id, {
      name: "  Mine ",
      config: { sorts: [{ propertyId: "title", direction: "sideways" }, { nope: 1 }], filters: "bad", hidden: [3] },
    });
    expect(updated.name).toBe("Mine");
    expect(updated.config).toEqual({
      sorts: [{ propertyId: "title", direction: "asc" }],
      filters: [],
      filterMode: "and",
      advancedFilter: null,
      wrap: {},
      freeze: null,
      columnCalculation: null,
      widths: {},
      groupBy: null,
      collapsedGroups: [],
      groupSettings: DEFAULT_GROUP_SETTINGS,
      subGroupBy: null,
      subGroupSettings: DEFAULT_GROUP_SETTINGS,
      collapsedSubGroups: [],
      calculations: {},
      dateProperty: null,
      calendarShow: "month",
      showWeekends: true,
      showAuthor: true, placeProperty: null,
      colorRules: [],
      timelineZoom: "week",
      timelineTable: true,
      hidden: [],
      cardPreview: "cover",
      previewProperty: null,
      fitMedia: false,
      cardSize: "medium",
      chart: DEFAULT_CHART,
      subItemShow: "nested",
      subItemFilter: "both",
      dashboard: { rows: [] },
      form: null,
    });
  });

  it("cleans an advanced filter, wrapping and a board's calculation, and forgets a deleted property in them", () => {
    const page = newDb();
    const num = addProperty(page.id, owner.id, { type: "number", name: "Cost" });
    const view = getDatabase(page.id, owner.id).views[0]!;
    const rule = { propertyId: num.id, op: "gt", value: 1 };
    const name = { propertyId: "title", op: "contains", value: "a" };
    const deep = { mode: "and", items: [{ mode: "or", items: [rule, { mode: "and", items: [name, { mode: "and", items: [rule] }] }] }, name, 7] };
    const updated = updateView(page.id, view.id, owner.id, {
      config: { ...view.config, advancedFilter: deep, wrap: { title: true, [num.id]: false, x: "no" }, columnCalculation: { propertyId: num.id, fn: "sum" } },
    });
    expect(updated.config.advancedFilter).toEqual({ mode: "and", items: [{ mode: "or", items: [rule, { mode: "and", items: [name] }] }, name] });
    expect(updated.config.wrap).toEqual({ title: true, [num.id]: false });
    expect(updated.config.columnCalculation).toEqual({ propertyId: num.id, fn: "sum" });
    deleteProperty(page.id, num.id, owner.id);
    const after = getDatabase(page.id, owner.id).views[0]!.config;
    expect(after.advancedFilter).toEqual({ mode: "and", items: [{ mode: "or", items: [{ mode: "and", items: [name] }] }, name] });
    expect(after.wrap).toEqual({ title: true });
    expect(after.columnCalculation).toBeNull();
  });

  it("gives a chart an X axis, copies its settings, and forgets a deleted property in them", () => {
    const page = newDb();
    const num = addProperty(page.id, owner.id, { type: "number", name: "Cost" });
    const kind = addProperty(page.id, owner.id, { type: "select", name: "Kind" });
    const view = addView(page.id, owner.id, { type: "chart", config: { chart: { y: { propertyId: num.id, fn: "sum" }, splitBy: num.id } } });
    expect(view).toMatchObject({ name: "Chart", config: { groupBy: kind.id, chart: { ...DEFAULT_CHART, y: { propertyId: num.id, fn: "sum" }, splitBy: num.id } } });
    const copy = createPage({ userId: owner.id, title: "Copy" });
    copyDatabaseSchema(page.id, copy.id);
    const there = getDatabase(copy.id, owner.id);
    const cost = there.properties.find((p) => p.name === "Cost")!.id;
    expect(cost).not.toBe(num.id);
    expect(there.views.find((v) => v.type === "chart")!.config.chart).toMatchObject({ y: { propertyId: cost, fn: "sum" }, splitBy: cost });
    deleteProperty(page.id, num.id, owner.id);
    expect(getDatabase(page.id, owner.id).views.find((v) => v.id === view.id)!.config.chart).toEqual(DEFAULT_CHART);
  });

  it("keeps a table's column widths within bounds", () => {
    const page = newDb();
    const view = getDatabase(page.id, owner.id).views[0]!;
    const updated = updateView(page.id, view.id, owner.id, {
      config: { ...view.config, widths: { title: 320, a: 10, b: 99999, c: "wide", d: 150.4 } },
    });
    expect(updated.config.widths).toEqual({ title: 320, a: 60, b: 1200, d: 150 });
  });

  it("adds gallery and list views, keeping a gallery's card settings", () => {
    const page = newDb();
    const tags = getDatabase(page.id, owner.id).properties[0]!;
    const gallery = addView(page.id, owner.id, { type: "gallery", config: { cardPreview: "none", cardSize: "large", hidden: [tags.id] } });
    expect(gallery).toMatchObject({ name: "Gallery", type: "gallery" });
    expect(gallery.config).toMatchObject({ cardPreview: "none", cardSize: "large", hidden: [tags.id] });
    const list = addView(page.id, owner.id, { type: "list" });
    expect(list).toMatchObject({ name: "List", type: "list" });
    expect(list.config).toMatchObject({ cardPreview: "cover", cardSize: "medium", hidden: [] });
    // Unknown settings fall back to the defaults instead of being stored.
    const odd = updateView(page.id, gallery.id, owner.id, { config: { cardPreview: "video", cardSize: "huge" } });
    expect(odd.config).toMatchObject({ cardPreview: "cover", cardSize: "medium" });
    // Deleting a property drops it from the cards it was hidden on.
    updateView(page.id, gallery.id, owner.id, { config: { cardSize: "small", hidden: [tags.id] } });
    deleteProperty(page.id, tags.id, owner.id);
    expect(getDatabase(page.id, owner.id).views.find((v) => v.id === gallery.id)!.config).toMatchObject({ cardSize: "small", hidden: [] });
  });

  it("keeps at least one view", () => {
    const page = newDb();
    const [only] = getDatabase(page.id, owner.id).views;
    expect(() => deleteView(page.id, only!.id, owner.id)).toThrow(/at least one view/);
    const extra = addView(page.id, owner.id, { type: "table", name: "Second" });
    deleteView(page.id, only!.id, owner.id);
    expect(getDatabase(page.id, owner.id).views.map((v) => v.id)).toEqual([extra.id]);
  });

  it("duplicating a database copies its schema and remaps view references", () => {
    const page = newDb();
    const num = addProperty(page.id, owner.id, { name: "Points", type: "number" });
    const view = getDatabase(page.id, owner.id).views[0]!;
    updateView(page.id, view.id, owner.id, { config: { sorts: [{ propertyId: num.id, direction: "desc" }] } });
    const copy = createPage({ userId: owner.id, title: "Copy" });
    copyDatabaseSchema(page.id, copy.id);
    const d = getDatabase(copy.id, owner.id);
    const copiedNum = d.properties.find((p) => p.name === "Points")!;
    expect(copiedNum.id).not.toBe(num.id);
    expect(d.views[0]!.config.sorts).toEqual([{ propertyId: copiedNum.id, direction: "desc" }]);
  });

  it("duplicating a database keeps a gallery's card settings", () => {
    const page = newDb();
    const tags = getDatabase(page.id, owner.id).properties[0]!;
    addView(page.id, owner.id, { type: "gallery", config: { cardPreview: "none", cardSize: "small", hidden: [tags.id] } });
    const copy = createPage({ userId: owner.id, title: "Copy" });
    copyDatabaseSchema(page.id, copy.id);
    const d = getDatabase(copy.id, owner.id);
    const gallery = d.views.find((v) => v.type === "gallery")!;
    expect(gallery.config).toMatchObject({ cardPreview: "none", cardSize: "small", hidden: [d.properties[0]!.id] });
  });
});

describe("row text for search and AI", () => {
  const stocked = () => {
    const page = newDb();
    const status = addProperty(page.id, owner.id, { name: "Status", type: "select", options: ["Todo", "Done"] });
    const points = addProperty(page.id, owner.id, { name: "Points", type: "number" });
    const who = addProperty(page.id, owner.id, { name: "Owner", type: "person" });
    const done = addProperty(page.id, owner.id, { name: "Shipped", type: "checkbox" });
    const row = createRow(page.id, owner.id, {
      title: `Launch ${stamp}`,
      values: { [status.id]: status.options[1]!.id, [points.id]: 5, [who.id]: [member.id], [done.id]: true },
    });
    return { page, row, status, points, who, done };
  };

  it("snapshots a row's values with option and person names resolved", () => {
    const { row } = stocked();
    expect(pageText(row.id)).toBe("Status: Done · Points: 5 · Owner: Member · Shipped: Yes");
  });

  it("finds rows by property value and shows it in the snippet", () => {
    const { row, points } = stocked();
    const marker = `zq${stamp.replace(/\W/g, "")}`;
    const notes = addProperty(row.parent_id!, owner.id, { name: "Notes", type: "text" });
    setRowValues(row.id, owner.id, { [notes.id]: marker, [points.id]: null });
    const hit = searchPages(owner.id, marker).find((r) => r.id === row.id);
    expect(hit?.snippet).toContain(`Notes: ${marker}`);
    expect(hit?.snippet).not.toContain("Points");
    expect(searchPages(member.id, marker).map((r) => r.id)).toContain(row.id);
  });

  it("refreshes when a property is renamed, its options change, or it changes type", () => {
    const { page, row, status, points } = stocked();
    updateProperty(page.id, status.id, owner.id, { name: "State" });
    expect(pageText(row.id)).toContain("State: Done");
    updateProperty(page.id, status.id, owner.id, { options: [{ id: status.options[1]!.id, name: "Finished" }] });
    expect(pageText(row.id)).toContain("State: Finished");
    updateProperty(page.id, status.id, owner.id, { options: [] });
    expect(pageText(row.id)).not.toContain("State");
    updateProperty(page.id, points.id, owner.id, { type: "text" });
    expect(pageText(row.id)).toContain("Points: 5");
  });

  it("refreshes when a property is deleted", () => {
    const { page, row, who } = stocked();
    deleteProperty(page.id, who.id, owner.id);
    expect(pageText(row.id)).toBe("Status: Done · Points: 5 · Shipped: Yes");
  });

  it("gives a database page a compact table of its rows", () => {
    const { page, row } = stocked();
    createRow(page.id, owner.id, { title: "Second | piped" });
    const text = pageText(page.id);
    expect(text).toContain("| Name | Properties |");
    expect(text).toContain(`| Launch ${stamp} | Status: Done · Points: 5 · Owner: Member · Shipped: Yes |`);
    expect(text).toContain("| Second \\| piped |  |");
    trashPage(row.id, owner.id);
    expect(pageText(page.id)).not.toContain("Launch");
    expect(pageText(newDb().id)).toContain("no rows");
  });

  it("a row moved out of its database drops its property text", () => {
    const { row } = stocked();
    updatePage(row.id, owner.id, { parentId: null });
    expect(pageText(row.id)).toBe("");
  });
});

describe("sub-items", () => {
  const withRows = () => {
    const page = newDb();
    const sub = setSubItems(page.id, owner.id, true)!;
    const row = (title: string, parent?: string) => createRow(page.id, owner.id, { title, values: parent ? { [sub.parent]: [parent] } : {} }).id;
    const plan = row("Plan");
    const draft = row("Draft", plan);
    const sign = row("Sign", draft);
    const value = (id: string, prop: string) => getDatabase(page.id, owner.id).values[id]?.[prop] ?? [];
    return { page, sub, row, plan, draft, sign, value };
  };

  it("adds a hidden two-way relation to itself, and keeps it when turned off", () => {
    const { page, sub, plan, draft, value } = withRows();
    const d = getDatabase(page.id, owner.id);
    expect(d.subItems).toEqual(sub);
    expect(d.properties.filter((p) => p.type === "relation").map((p) => p.name)).toEqual(["Parent item", "Sub-item"]);
    expect(d.views[0]!.config.hidden).toEqual([sub.parent, sub.child]);
    expect(value(plan, sub.child)).toEqual([draft]);
    expect(setSubItems(page.id, owner.id, false)).toBeNull();
    expect(getDatabase(page.id, owner.id).subItems).toBeNull();
    expect(value(draft, sub.parent)).toEqual([plan]);
    // Links made meanwhile may give a row two parents: it keeps one.
    const other = createRow(page.id, owner.id, { title: "Other" }).id;
    setRowValues(draft, owner.id, { [sub.parent]: [plan, other] });
    expect(setSubItems(page.id, owner.id, true)).toEqual(sub);
    expect(value(draft, sub.parent)).toEqual([plan]);
    expect(value(other, sub.child)).toEqual([]);
    deleteProperty(page.id, sub.child, owner.id);
    expect(getDatabase(page.id, owner.id).subItems).toBeNull();
  });

  it("gives a row one parent, and refuses a loop", () => {
    const { sub, row, plan, draft, sign, value } = withRows();
    const party = row("Party");
    setRowValues(draft, owner.id, { [sub.parent]: [party] });
    expect(value(plan, sub.child)).toEqual([]);
    expect(value(party, sub.child)).toEqual([draft]);
    // From the parent's side, taking a row on moves it too.
    setRowValues(plan, owner.id, { [sub.child]: [draft] });
    expect(value(draft, sub.parent)).toEqual([plan]);
    expect(value(party, sub.child)).toEqual([]);
    expect(() => setRowValues(plan, owner.id, { [sub.parent]: [sign] })).toThrow(/sub-item of itself/);
    expect(() => setRowValues(sign, owner.id, { [sub.child]: [plan] })).toThrow(/sub-item of itself/);
    expect(() => setRowValues(plan, owner.id, { [sub.parent]: [plan] })).toThrow(/sub-item of itself/);
    expect(value(plan, sub.parent)).toEqual([]);
  });

  it("trashes and restores sub-items with their parent", () => {
    const { plan, draft, sign, row } = withRows();
    const gone = row("Gone", plan);
    trashPage(gone, owner.id);
    db.prepare("UPDATE pages SET deleted_at = deleted_at - 5 WHERE id = ?").run(gone);
    trashPage(plan, owner.id);
    expect([plan, draft, sign].every((id) => getPage(id)!.deleted_at !== null)).toBe(true);
    restorePage(plan, owner.id);
    expect([plan, draft, sign].every((id) => getPage(id)!.deleted_at === null)).toBe(true);
    // One trashed on its own before stays there.
    expect(getPage(gone)!.deleted_at).not.toBeNull();
  });

  it("copies a row's values and sub-items, and a database's setting", () => {
    const { page, sub, plan, draft, value } = withRows();
    const cost = addProperty(page.id, owner.id, { type: "number", name: "Cost" });
    setRowValues(draft, owner.id, { [cost.id]: 7 });
    const copy = duplicateWithContents(plan, owner.id);
    const [twin] = value(copy.id, sub.child) as string[];
    expect(twin).not.toBe(draft);
    expect(getPage(twin!)!.title).toBe("Draft");
    expect(value(twin!, cost.id)).toBe(7);
    expect((value(twin!, sub.child) as string[]).map((id) => getPage(id)!.title)).toEqual(["Sign"]);
    expect(value(plan, sub.child)).toEqual([draft]);

    const schema = createPage({ userId: owner.id, title: "Copy" });
    copyDatabaseSchema(page.id, schema.id);
    const there = getDatabase(schema.id, owner.id);
    expect(there.subItems).not.toBeNull();
    expect(there.subItems!.parent).not.toBe(sub.parent);
    const a = createRow(schema.id, owner.id, { title: "A" });
    const b = createRow(schema.id, owner.id, { title: "B", values: { [there.subItems!.parent]: [a.id] } });
    expect(getDatabase(schema.id, owner.id).values[a.id]![there.subItems!.child]).toEqual([b.id]);
  });
});

describe("duplicating a property", () => {
  it("copies its settings and values, beside the original", () => {
    const page = newDb();
    const stage = addProperty(page.id, owner.id, { type: "select", name: "Stage", options: ["New", "Won"] });
    addProperty(page.id, owner.id, { type: "text", name: "Last" });
    const rows = createRow(page.id, owner.id, { title: "A", values: { [stage.id]: stage.options[1]!.id } });
    const copy = duplicateProperty(page.id, stage.id, owner.id);
    expect(copy).toMatchObject({ name: "Stage (1)", type: "select", options: stage.options });
    expect(duplicateProperty(page.id, copy.id, owner.id).name).toBe("Stage (2)");
    const d = getDatabase(page.id, owner.id);
    expect(d.values[rows.id]![copy.id]).toBe(stage.options[1]!.id);
    expect(d.properties.map((p) => p.name).slice(-4)).toEqual(["Stage", "Stage (1)", "Stage (2)", "Last"]);

    // A two-way relation's copy leaves the other side alone.
    const rel = addProperty(page.id, owner.id, { type: "relation", name: "Next", config: { databaseId: page.id, twoWay: true } });
    const twin = duplicateProperty(page.id, rel.id, owner.id);
    expect(twin.config).toEqual({ databaseId: page.id, syncedPropertyId: null });
  });
});

describe("frozen columns and sub-groups", () => {
  it("are kept with a view, and forget a deleted property", () => {
    const page = newDb();
    const [a, b] = ["A", "B"].map((name) => addProperty(page.id, owner.id, { type: "select", name, options: ["x"] })) as [Property, Property];
    const view = getDatabase(page.id, owner.id).views[0]!;
    const save = (config: object) => updateView(page.id, view.id, owner.id, { config: { ...view.config, ...config } }).config;
    expect(save({ groupBy: a.id, subGroupBy: a.id }).subGroupBy).toBeNull();
    expect(save({ groupBy: a.id, subGroupBy: b.id, freeze: b.id })).toMatchObject({ subGroupBy: b.id, freeze: b.id });
    const copy = createPage({ userId: owner.id, title: "Copy" });
    copyDatabaseSchema(page.id, copy.id);
    const there = getDatabase(copy.id, owner.id);
    expect(there.views[0]!.config.subGroupBy).toBe(there.properties.find((p) => p.name === "B")!.id);
    deleteProperty(page.id, b.id, owner.id);
    expect(getDatabase(page.id, owner.id).views[0]!.config).toMatchObject({ groupBy: a.id, subGroupBy: null, freeze: a.id });
  });
});

describe("dependencies", () => {
  const plan = () => {
    const page = newDb();
    const due = addProperty(page.id, owner.id, { type: "date", name: "When" });
    const deps = setDependencies(page.id, owner.id, { avoidWeekends: false })!;
    const row = (title: string, date?: string, after?: string) =>
      createRow(page.id, owner.id, { title, values: { ...(date ? { [due.id]: date } : {}), ...(after ? { [deps.blockedBy]: [after] } : {}) } }).id;
    const a = row("Write", "2026-12-07/2026-12-08");
    const b = row("Review", "2026-12-09", a);
    const c = row("Ship", "2026-12-10", b);
    const date = (id: string) => getDatabase(page.id, owner.id).values[id]![due.id];
    return { page, due, deps, a, b, c, date };
  };

  it("runs on a two-way relation, kept when turned off", () => {
    const page = newDb();
    addView(page.id, owner.id, { type: "timeline" });
    const deps = setDependencies(page.id, owner.id, true)!;
    const d = getDatabase(page.id, owner.id);
    expect(d.dependencies).toEqual({ ...deps, shift: "overlap", avoidWeekends: true });
    expect(d.properties.filter((p) => p.type === "relation").map((p) => p.name)).toEqual(["Blocked by", "Blocking"]);
    expect(d.views.map((v) => v.config.hidden.length)).toEqual(d.views.map((v) => (v.type === "table" ? 0 : 2)));
    expect(setDependencies(page.id, owner.id, { shift: "keep" })).toMatchObject({ blockedBy: deps.blockedBy, shift: "keep", avoidWeekends: true });
    expect(() => setDependencies(page.id, owner.id, { shift: "maybe" as "keep" })).toThrow(/must be one of/);
    expect(setDependencies(page.id, owner.id, false)).toBeNull();
    expect(setDependencies(page.id, owner.id, true)).toEqual(deps);
    deleteProperty(page.id, deps.blocking, owner.id);
    expect(getDatabase(page.id, owner.id).dependencies).toBeNull();
  });

  it("refuses rows that wait for themselves", () => {
    const { deps, a, c } = plan();
    expect(() => setRowValues(a, owner.id, { [deps.blockedBy]: [c] })).toThrow(/waiting for itself/);
    expect(() => setRowValues(c, owner.id, { [deps.blocking]: [a] })).toThrow(/waiting for itself/);
    expect(() => setRowValues(a, owner.id, { [deps.blockedBy]: [a] })).toThrow(/waiting for itself/);
  });

  it("moves the rows that would overlap, but not trashed or locked ones", () => {
    const { due, a, b, c, date } = plan();
    const heard: string[] = [];
    setRowValues(a, owner.id, { [due.id]: "2026-12-07/2026-12-10" }, { onShift: (id) => heard.push(id) });
    expect([date(b), date(c)]).toEqual(["2026-12-11", "2026-12-12"]);
    expect(heard).toEqual([b, c]);
    setRowValues(a, owner.id, { [due.id]: "2026-12-20" }, { locked: new Set([b]) });
    expect([date(b), date(c)]).toEqual(["2026-12-11", "2026-12-12"]);
    trashPage(c, owner.id);
    setRowValues(b, owner.id, { [due.id]: "2026-12-25" });
    restorePage(c, owner.id);
    expect(date(c)).toBe("2026-12-12");
  });

  it("keeps the time between when asked, and come along in a copy", () => {
    const { page, due, a, b, c, date } = plan();
    setDependencies(page.id, owner.id, { shift: "keep" });
    setRowValues(a, owner.id, { [due.id]: "2026-12-05/2026-12-06" });
    expect([date(b), date(c)]).toEqual(["2026-12-07", "2026-12-08"]);
    const schema = createPage({ userId: owner.id, title: "Copy" });
    copyDatabaseSchema(page.id, schema.id);
    const copy = getDatabase(schema.id, owner.id);
    expect(copy.dependencies).toMatchObject({ shift: "keep", avoidWeekends: false });
    expect(copy.properties.map((p) => p.id)).toContain(copy.dependencies!.blockedBy);
  });
});

describe("dashboards", () => {
  const board = () => {
    const page = newDb();
    const other = newDb();
    const cost = addProperty(page.id, owner.id, { type: "number", name: "Cost" });
    const mine = createLink(page.id, owner.id, { type: "table", config: { sorts: [{ propertyId: cost.id, direction: "asc" }] } });
    const theirs = createLink(other.id, owner.id, { type: "list" });
    const view = addView(page.id, owner.id, { type: "dashboard" });
    const widgets = [
      { id: "a", databaseId: page.id, linkId: mine.linkId, width: 1 },
      { id: "b", databaseId: other.id, linkId: theirs.linkId, width: 1 },
    ];
    updateView(page.id, view.id, owner.id, { config: { ...view.config, dashboard: { rows: [{ height: 300, widgets }] } } });
    return { page, other, cost, view, widgets };
  };
  const layoutOf = (databaseId: string, linkId?: string) => getDatabase(databaseId, owner.id, { linkId }).views.find((v) => v.type === "dashboard")!.config.dashboard.rows[0]!.widgets;

  it("keep the widgets they're given, and stay dashboards", () => {
    const { page, view, widgets } = board();
    expect(layoutOf(page.id).map((w) => [w.linkId, w.width])).toEqual(widgets.map((w) => [w.linkId, 0.5]));
    expect(() => updateView(page.id, view.id, owner.id, { type: "table" })).toThrow(/holds other views/);
    expect(() => updateView(page.id, getDatabase(page.id, owner.id).views[0]!.id, owner.id, { type: "dashboard" })).toThrow(/holds other views/);
  });

  it("get widgets of their own when copied", () => {
    const { page, other, cost, widgets } = board();
    const copy = duplicateWithContents(page.id, owner.id);
    const [a, b] = layoutOf(copy.id);
    expect([a!.databaseId, b!.databaseId]).toEqual([copy.id, other.id]);
    expect([a!.linkId, b!.linkId].some((id) => widgets.some((w) => w.linkId === id))).toBe(false);
    const sort = getDatabase(copy.id, owner.id, { linkId: a!.linkId }).views[0]!.config.sorts[0]!.propertyId;
    expect(sort).not.toBe(cost.id);
    expect(getDatabase(copy.id, owner.id).properties.map((p) => p.id)).toContain(sort);
    expect(getDatabase(other.id, owner.id, { linkId: b!.linkId }).views[0]!.type).toBe("list");

    // Shown in another page, it's a copy too.
    const view = getDatabase(page.id, owner.id).views.find((v) => v.type === "dashboard")!;
    const { linkId } = createLink(page.id, owner.id, { type: "dashboard", config: view.config });
    expect(layoutOf(page.id, linkId)[0]!.linkId).not.toBe(widgets[0]!.linkId);
    const schema = createPage({ userId: owner.id, title: "Copy" });
    copyDatabaseSchema(page.id, schema.id);
    expect(layoutOf(schema.id).map((w) => w.databaseId)).toEqual([schema.id, other.id]);
  });
});
