import { describe, expect, it } from "vitest";
import { createUser } from "./auth.ts";
import { importCsv, undoCsv } from "./csv.ts";
import { addProperty, createDatabase, createRow, getDatabase, listProperties, titleName } from "./databases.ts";
import { db } from "./db.ts";
import { createPage, getPage, updatePage } from "./pages.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const ana = createUser({ email: `a${stamp}@t.local`, name: `Ana ${stamp}`, password: "password1", role: "owner" });
const ben = createUser({ email: `b${stamp}@t.local`, name: `Ben ${stamp}`, password: "password1", role: "member" });

/** The rows as {title, column: value}, options and people by name. */
function read(id: string) {
  const d = getDatabase(id, ana.id);
  const rows = db.prepare("SELECT id, title FROM pages WHERE parent_id = ? ORDER BY position").all(id) as { id: string; title: string }[];
  return rows.map((r) => ({
    title: r.title,
    ...Object.fromEntries(
      d.properties.flatMap((p) => {
        const v = d.values[r.id]?.[p.id];
        const name = (x: unknown) => p.options.find((o) => o.id === x)?.name ?? (p.type === "relation" ? getPage(String(x))!.title : x);
        return v === undefined ? [] : [[p.name, Array.isArray(v) ? v.map(name) : name(v)]];
      }),
    ),
  }));
}

describe("a CSV as a new database", () => {
  it("makes typed columns, options and rows", () => {
    const made = importCsv(ana.id, {
      title: "Tasks",
      private: true,
      text: 'Task,Priority,Done,Due,Cost,Tags\nTea,High,Yes,12/24/2026,"$1,200","home, food"\nCall mum,Low,No,,$30,home\nBread,High,No,"January 2, 2027",,"home, food"\n',
    });
    expect(made.database).toMatchObject({ title: "Tasks", private_owner: ana.id });
    expect(titleName(made.database.id)).toBe("Task");
    expect(listProperties(made.database.id).map((p) => [p.name, p.type, (p.config as { format?: string } | null)?.format])).toEqual([
      ["Priority", "select", undefined],
      ["Done", "checkbox", undefined],
      ["Due", "date", undefined],
      ["Cost", "number", "dollar"],
      ["Tags", "multi_select", undefined],
    ]);
    expect(read(made.database.id)).toEqual([
      { title: "Tea", Priority: "High", Done: true, Due: "2026-12-24", Cost: 1200, Tags: ["home", "food"] },
      { title: "Call mum", Priority: "Low", Cost: 30, Tags: ["home"] },
      { title: "Bread", Priority: "High", Due: "2027-01-02", Tags: ["home", "food"] },
    ]);
    expect(made.missed).toEqual([]);
  });

  it("takes the types it's told, and says what didn't fit", () => {
    const made = importCsv(ana.id, { text: `Name,Age,Who,Skip\nA,12,"${ana.name}, Nobody",x\nB,about 12,b${stamp}@t.local,y`, targets: [{ to: "title" }, { type: "number" }, { type: "person" }, null] });
    expect(read(made.database.id)).toEqual([
      { title: "A", Age: 12, Who: [ana.id] },
      { title: "B", Who: [ben.id] },
    ]);
    expect(made.missed).toEqual([
      { column: "Who", count: 1, example: "Nobody" },
      { column: "Age", count: 1, example: "about 12" },
    ]);
  });
});

describe("a CSV into a database that's there", () => {
  const setup = () => {
    const goals = createDatabase({ userId: ana.id, title: "Goals" });
    createRow(goals.id, ana.id, { title: "Run, far" });
    createRow(goals.id, ana.id, { title: "Read" });
    const page = createDatabase({ userId: ana.id, title: "Tasks" });
    const add = (name: string, type: string, extra = {}) => addProperty(page.id, ana.id, { name, type, ...extra });
    add("Stage", "select", { options: ["Doing"] });
    add("Goal", "relation", { config: { databaseId: goals.id, twoWay: true, syncedName: "Tasks" } });
    add("Shots", "files");
    add("ID", "unique_id");
    createRow(page.id, ana.id, { title: "Old" });
    return { page, goals };
  };

  it("adds its rows under the ones there, with new options, linked rows and new columns", () => {
    const { page, goals } = setup();
    const made = importCsv(ana.id, {
      databaseId: page.id,
      text: 'name,stage,Goal,ID,Points,Shots\nOld,doing,"Run, far, Read",TASK-9,3,https://example.com/a.png\nNew,Later,Missing,,4,\n',
    });
    expect(made.added.map((a) => [a.name, a.type])).toEqual([["Points", "number"]]);
    expect(made.rows).toHaveLength(2);
    expect(read(page.id)).toEqual([
      { title: "Old", ID: 1 },
      { title: "Old", Stage: "Doing", Goal: ["Run, far", "Read"], ID: 2, Points: 3, Shots: ["https://example.com/a.png"] },
      { title: "New", Stage: "Later", ID: 3, Points: 4 },
    ]);
    expect(made.missed).toEqual([{ column: "Goal", count: 1, example: "Missing" }]);
    expect(read(goals.id)[1]).toMatchObject({ title: "Read", Tasks: ["Old"] });
  });

  it("is all or nothing", () => {
    const { page } = setup();
    const many = `Name,Stage\n${Array.from({ length: 300 }, (_, i) => `r${i},s${i}`).join("\n")}`;
    expect(() => importCsv(ana.id, { databaseId: page.id, text: many })).toThrow("too many options");
    expect(read(page.id)).toHaveLength(1);
    const other = listProperties(page.id).find((p) => p.name === "ID")!;
    expect(() => importCsv(ana.id, { databaseId: page.id, text: "A,B\n1,2", targets: [{ to: other.id }, null] })).toThrow("filled in automatically");
    expect(() => importCsv(ana.id, { databaseId: page.id, text: "A,B\n1,2", targets: [{ to: "title" }, { to: "title" }] })).toThrow("two columns");
    expect(() => importCsv(ana.id, { text: "A\n1", targets: [null] })).toThrow("at least one");
  });

  it("only for people who can open it, and never links rows they can't", () => {
    const mine = createDatabase({ userId: ana.id, title: "Mine", private: true });
    expect(() => importCsv(ben.id, { databaseId: mine.id, text: "Name\nx" })).toThrow("not found");
    const secret = createPage({ userId: ana.id, title: "Secret", private: true });
    expect(() => importCsv(ben.id, { parentId: secret.id, text: "Name\nx" })).toThrow("not found");
  });
});

it("takes a big file in one go", () => {
  const text = `Name,Stage,Due\n${Array.from({ length: 1500 }, (_, i) => `Row ${i},${["A", "B", "C"][i % 3]},2026-12-${String((i % 28) + 1).padStart(2, "0")}`).join("\n")}`;
  expect(importCsv(ana.id, { text }).rows).toHaveLength(1500);
}, 30_000);

describe("undo", () => {
  it("takes the rows and columns back, and keeps what someone changed since in Trash", () => {
    const goals = createDatabase({ userId: ana.id, title: "Goals" });
    createRow(goals.id, ana.id, { title: "Read" });
    const page = createDatabase({ userId: ana.id, title: "Tasks" });
    addProperty(page.id, ana.id, { name: "Goal", type: "relation", config: { databaseId: goals.id, twoWay: true, syncedName: "Tasks" } });
    const old = createRow(page.id, ana.id, { title: "Old" });
    const made = importCsv(ana.id, { databaseId: page.id, text: "Name,Goal,Points\nA,Read,1\nB,Read,2" });
    updatePage(made.rows[1]!, ana.id, { title: "B, changed" });
    const back = { databaseId: page.id, rows: [...made.rows, old.id], added: made.added.map((a) => a.id) };
    expect(() => undoCsv(ben.id, { ...back, databaseId: "x" })).toThrow("not found");
    undoCsv(ana.id, back);
    expect(getPage(made.rows[0]!)).toBeUndefined();
    expect(getPage(made.rows[1]!)?.deleted_at).toBeTruthy();
    expect(listProperties(page.id).map((p) => p.name)).toEqual(["Tags", "Goal"]);
    expect(read(goals.id)).toEqual([expect.objectContaining({ title: "Read" })]);
  });

  it("puts a new database in Trash", () => {
    const made = importCsv(ana.id, { text: "Name\nA" });
    undoCsv(ana.id, { databaseId: made.database.id, made: true });
    expect(getPage(made.database.id)?.deleted_at).toBeTruthy();
  });
});
