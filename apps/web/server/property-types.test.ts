import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Step } from "../shared/actions.ts";
import { filesOf } from "../shared/dbfiles.ts";
import { runSteps } from "./actions.ts";
import { createUser, type User } from "./auth.ts";
import {
  addProperty,
  addView,
  copyDatabaseSchema,
  createDatabase,
  createRow,
  deleteProperty,
  duplicateProperty,
  getDatabase,
  pageWithId,
  searchWithIds,
  setRowValues,
  updateProperty,
} from "./databases.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { readFile, saveFile } from "./files.ts";
import { importPages } from "./import.ts";
import { handleMcp } from "./mcp.ts";
import { createPage, getPage, pageText, purgePage, trashPage, updatePage } from "./pages.ts";

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const ana = createUser({ email: `pa${stamp}@t.local`, name: "Ana Reyes", password: "password1", role: "owner" });
const ben = createUser({ email: `pb${stamp}@t.local`, name: "Ben Ito", password: "password1", role: "member" });
/** A prefix no other test in this file has. */
let used = 0;
const prefix = () => `T${String.fromCharCode(65 + (used++ % 26))}${used}`;

const table = (extra: { private?: boolean } = {}) => createDatabase({ userId: ana.id, title: "Tasks", ...extra }).id;
const valuesOf = (databaseId: string, user = ana) => getDatabase(databaseId, user.id).values;

async function call(name: string, args: Record<string, unknown>, user: User = ana) {
  const reply = (await handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { user, origin: "https://kv.test", broadcast: () => {}, editDoc: async () => {} })) as {
    result: { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
  };
  if (reply.result.isError) throw new Error(reply.result.content[0]!.text);
  return reply.result.structuredContent as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const upload = (pageId: string, name = "plan.pdf", userId = ana.id) => {
  const id = randomUUID();
  saveFile({ id, pageId, userId, name, data: new Uint8Array([1, 2, 3]) });
  return `/api/files/${id}`;
};

describe("Files & media", () => {
  it("holds uploads and links by name, and refuses anything else", () => {
    const id = table();
    const files = addProperty(id, ana.id, { type: "files", name: "Files" });
    const row = createRow(id, ana.id, { title: "One" });
    const own = upload(row.id);
    setRowValues(row.id, ana.id, { [files.id]: [`${own} Plan.pdf`, "https://example.com/a.png", "https://example.com/b A site"] });
    expect(filesOf(valuesOf(id)[row.id]![files.id])).toEqual([
      { url: own, name: "Plan.pdf" },
      { url: "https://example.com/a.png", name: "a.png" },
      { url: "https://example.com/b", name: "A site" },
    ]);
    expect(() => setRowValues(row.id, ana.id, { [files.id]: ["javascript:alert(1)"] })).toThrow();
    expect(pageText(row.id)).toContain("Plan.pdf");
    setRowValues(row.id, ana.id, { [files.id]: [] });
    expect(valuesOf(id)[row.id]?.[files.id]).toBeUndefined();
  });

  it("copies a file when its row is duplicated, so deleting the original keeps it", () => {
    const id = table();
    const files = addProperty(id, ana.id, { type: "files" });
    const row = createRow(id, ana.id, { title: "One" });
    const own = upload(row.id);
    setRowValues(row.id, ana.id, { [files.id]: [`${own} Plan.pdf`] });
    const copy = duplicateWithContents(row.id, ana.id);
    const [there] = filesOf(valuesOf(id)[copy.id]![files.id]);
    expect(there!.name).toBe("Plan.pdf");
    expect(there!.url).not.toBe(own);
    trashPage(row.id, ana.id);
    purgePage(row.id, ana.id);
    expect(readFile(there!.url.slice("/api/files/".length), ana.id)?.data).toHaveLength(3);
  });

  it("turns links in text into files, and files into their names", () => {
    const id = table();
    const text = addProperty(id, ana.id, { type: "text", name: "Notes" });
    const row = createRow(id, ana.id, { values: { [text.id]: "see https://example.com/a.png and [b](https://example.com/b.pdf)" } });
    updateProperty(id, text.id, ana.id, { type: "files" });
    expect(filesOf(valuesOf(id)[row.id]![text.id])).toEqual([
      { url: "https://example.com/a.png", name: "a.png" },
      { url: "https://example.com/b.pdf", name: "b" },
    ]);
  });

  it("can be a gallery's card preview, until it's deleted", () => {
    const id = table();
    const files = addProperty(id, ana.id, { type: "files" });
    const view = addView(id, ana.id, { type: "gallery", config: { cardPreview: "property", previewProperty: files.id, fitMedia: true } });
    expect(view.config).toMatchObject({ cardPreview: "property", previewProperty: files.id, fitMedia: true });
    const copy = createPage({ userId: ana.id, title: "Copy" });
    copyDatabaseSchema(id, copy.id);
    const there = getDatabase(copy.id, ana.id);
    expect(there.views.find((v) => v.type === "gallery")!.config.previewProperty).toBe(there.properties.find((p) => p.type === "files")!.id);
    deleteProperty(id, files.id, ana.id);
    expect(getDatabase(id, ana.id).views.find((v) => v.type === "gallery")!.config.cardPreview).toBe("cover");
  });
});

describe("IDs", () => {
  it("number every row once, oldest first, and never give a number twice", () => {
    const id = table();
    const [a, b] = [createRow(id, ana.id, { title: "A" }), createRow(id, ana.id, { title: "B" })];
    const prop = addProperty(id, ana.id, { type: "unique_id", name: "ID" });
    expect([valuesOf(id)[a.id]![prop.id], valuesOf(id)[b.id]![prop.id]]).toEqual([1, 2]);
    trashPage(b.id, ana.id);
    const c = createRow(id, ana.id, { title: "C", at: "top" });
    expect(valuesOf(id)[c.id]![prop.id]).toBe(3);
    purgePage(b.id, ana.id);
    const last = createRow(id, ana.id, { title: "D" });
    expect(valuesOf(id)[last.id]![prop.id]).toBe(4);
    const copy = duplicateWithContents(a.id, ana.id);
    expect(valuesOf(id)[copy.id]![prop.id]).toBe(5);
    expect(() => setRowValues(a.id, ana.id, { [prop.id]: 9 })).toThrow();
  });

  it("are one to a database, and don't duplicate or change type", () => {
    const id = table();
    const prop = addProperty(id, ana.id, { type: "unique_id" });
    expect(() => addProperty(id, ana.id, { type: "unique_id" })).toThrow();
    expect(() => duplicateProperty(id, prop.id, ana.id)).toThrow();
    expect(() => updateProperty(id, prop.id, ana.id, { type: "text" })).toThrow();
  });

  it("find their page by prefix, for those who can open it", () => {
    const p = prefix();
    const id = table({ private: true });
    const prop = addProperty(id, ana.id, { type: "unique_id", config: { prefix: p.toLowerCase() } });
    expect(prop.config).toEqual({ prefix: p });
    const row = createRow(id, ana.id, { title: "Hidden" });
    getDatabase(id, ana.id);
    expect(pageWithId(`${p.toLowerCase()}-1`, ana.id)?.id).toBe(row.id);
    expect(pageWithId(`${p}-1`, ben.id)).toBeNull();
    expect(searchWithIds(ana.id, `${p}-1`)[0]?.id).toBe(row.id);
    // One database has a prefix, so TASK-1 is one page; a copy counts under its own.
    expect(() => addProperty(table(), ana.id, { type: "unique_id", config: { prefix: p } })).toThrow(/already used/);
    expect(() => updateProperty(id, prop.id, ana.id, { config: { prefix: "1x" } })).toThrow(/2 to 10/);
    const copy = createPage({ userId: ana.id, title: "Copy" });
    copyDatabaseSchema(id, copy.id);
    expect(getDatabase(copy.id, ana.id).properties.find((x) => x.type === "unique_id")!.config).not.toEqual({ prefix: p });
  });

  it("keep their numbers when imported", () => {
    const id = randomUUID();
    const rows = [7, 3].map((n) => ({ id: randomUUID(), title: `Row ${n}`, values: { ID: n } }));
    const p = prefix();
    importPages(ana.id, { pages: [{ id, title: "Old tasks", database: { properties: [{ name: "ID", type: "unique_id", prefix: p }], rows } }] });
    const prop = getDatabase(id, ana.id).properties.find((x) => x.type === "unique_id")!;
    expect(rows.map((r) => valuesOf(id)[r.id]![prop.id])).toEqual([7, 3]);
    const next = createRow(id, ana.id, { title: "Next" });
    expect(valuesOf(id)[next.id]![prop.id]).toBe(8);
  });
});

describe("Created by and Last edited by", () => {
  it("follow the row's page", () => {
    const id = table();
    const by = addProperty(id, ana.id, { type: "created_by" });
    const last = addProperty(id, ana.id, { type: "last_edited_by" });
    const row = createRow(id, ana.id, { title: "Mine" });
    expect(valuesOf(id)[row.id]).toMatchObject({ [by.id]: [ana.id], [last.id]: [ana.id] });
    updatePage(row.id, ben.id, { title: "Ours" });
    expect(valuesOf(id)[row.id]).toMatchObject({ [by.id]: [ana.id], [last.id]: [ben.id] });
    expect(() => setRowValues(row.id, ana.id, { [by.id]: [ben.id] })).toThrow();
  });
});

describe("button properties", () => {
  it("keep their steps, act on their row, and follow a copy of the database", async () => {
    const id = table();
    const done = addProperty(id, ana.id, { type: "checkbox", name: "Done" });
    const steps: Step[] = [
      { do: "insert_blocks", where: "below", markdown: "no page to put this in" },
      { do: "edit_pages", database: id, which: "this", values: { [done.id]: true } },
      { do: "page_icon", icon: "✅" },
    ];
    const button = addProperty(id, ana.id, { type: "button", name: "Finish", config: { steps } });
    expect((button.config as { steps: Step[] }).steps.map((s) => s.do)).toEqual(["edit_pages", "page_icon"]);
    const [a, b] = [createRow(id, ana.id, { title: "A" }), createRow(id, ana.id, { title: "B" })];
    const ran = await runSteps(steps.slice(1), ana, { pageId: a.id, now: "2026-12-23T12:00" });
    expect(ran.done.edited).toBe(1);
    expect(valuesOf(id)[a.id]![done.id]).toBe(true);
    expect(getPage(a.id)!.icon).toBe("✅");
    expect(valuesOf(id)[b.id]?.[done.id]).toBeUndefined();
    const copy = createPage({ userId: ana.id, title: "Copy" });
    copyDatabaseSchema(id, copy.id);
    const there = getDatabase(copy.id, ana.id).properties;
    expect((there.find((x) => x.type === "button")!.config as { steps: Step[] }).steps[0]).toEqual({
      do: "edit_pages",
      database: copy.id,
      which: "this",
      values: { [there.find((x) => x.name === "Done")!.id]: true },
    });
    expect(() => setRowValues(a.id, ana.id, { [button.id]: "x" })).toThrow();
  });
});

describe("for agents", () => {
  it("make, read and fill the new types by name", async () => {
    const p = prefix();
    const { database } = await call("create_database", {
      title: "Bugs",
      properties: [
        { name: "Shots", type: "files" },
        { name: "Key", type: "unique_id", prefix: p },
        { name: "Reporter", type: "created_by" },
        { name: "Closed", type: "checkbox" },
        { name: "Close", type: "button", actions: [{ do: "edit_pages", which: "this", values: { Closed: true } }] },
      ],
    });
    await call("add_database_rows", { database_id: database.id, rows: [{ title: "Crash", values: { Shots: ["https://example.com/a.png"] } }, { title: "Typo" }] });
    const read = await call("query_database", { database_id: database.id, filters: [{ property: "Key", op: "eq", value: `${p}-1` }] });
    expect(read.rows).toHaveLength(1);
    expect(read.rows[0].values).toMatchObject({ Key: `${p}-1`, Reporter: "Ana Reyes", Shots: [{ url: "https://example.com/a.png", name: "a.png" }] });
    const page = await call("get_page", { page_id: `${p}-1` });
    expect(JSON.stringify(page)).toContain("Crash");
    await expect(call("update_page_properties", { page_id: read.rows[0].id, values: { Key: 5 } })).rejects.toThrow();
  });
});
