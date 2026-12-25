import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createUser, type User } from "./auth.ts";
import { addProperty, createDatabase, createRow, getDatabase, setRowReminders, setRowValues, updateProperty } from "./databases.ts";
import { db } from "./db.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { replaceWithMarkdown } from "./markdown.ts";
import { runTool, type McpContext } from "./mcp.ts";
import { FRAGMENT, clearPendingImport, createPage, docName, docToMarkdown, loadDoc, restorePage, storeDoc, trashPage, updatePage } from "./pages.ts";
import { fireDue, inboxReminders, rezoneReminders, upcomingReminders } from "./reminders.ts";
import { noteTimeZone } from "./routines.ts";

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const ana = createUser({ email: `ra${stamp}@t.local`, name: "Ana", password: "password1", role: "owner" });
const ben = createUser({ email: `rb${stamp}@t.local`, name: "Ben", password: "password1", role: "member" });

const at = (iso: string) => Date.parse(iso);
const NOON = at("2026-12-23T17:00:00Z"); // noon in New York

beforeAll(() => vi.useFakeTimers({ toFake: ["Date"] }));
afterAll(() => vi.useRealTimers());
beforeEach(() => {
  vi.setSystemTime(NOON);
  db.exec("DELETE FROM reminders; DELETE FROM reminder_notices");
  for (const u of [ana, ben]) noteTimeZone(u.id, "America/New_York");
});

/** Save a page's body as an editor would: the same blocks stay the same blocks. */
function write(pageId: string, md: string, user: User) {
  const doc = new Y.Doc();
  const data = loadDoc(docName(pageId));
  if (data) Y.applyUpdate(doc, data);
  replaceWithMarkdown(doc.getXmlFragment(FRAGMENT), md);
  storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, user.id);
  return doc;
}
function page(md: string, user = ana, opts: { private?: boolean } = {}) {
  const p = createPage({ userId: user.id, title: "Trip", ...opts });
  clearPendingImport(p.id, user.id);
  write(p.id, md, user);
  return p;
}
const next = (u: User) => upcomingReminders(u.id).map((r) => `${new Date(r.at).toISOString()} ${r.line}`);
const got = (u: User) => inboxReminders(u.id).map((r) => `${r.pageTitle}: ${r.quote}`);

describe("a reminder in a page", () => {
  it("is read and written as Markdown", () => {
    const md = "Call the hotel @[December 25, 2026 9:00 AM](date:2026-12-25T09:00?remind=30m)";
    const p = page(md);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, loadDoc(docName(p.id))!);
    expect(docToMarkdown(doc)).toBe(md);
  });

  it("goes off once, in the Inbox of who set it", () => {
    page("Call the hotel @[x](date:2026-12-25T09:00?remind=30m)");
    expect(next(ana)).toEqual(["2026-12-25T13:30:00.000Z Call the hotel @December 25, 2026 9:00 AM"]);
    fireDue(at("2026-12-25T13:29:00Z"));
    expect(got(ana)).toEqual([]);
    fireDue(at("2026-12-25T13:30:00Z"));
    fireDue(at("2026-12-25T13:31:00Z"));
    expect(got(ana)).toEqual(["Trip: Call the hotel @December 25, 2026 9:00 AM"]);
    expect(got(ben)).toEqual([]);
    expect(next(ana)).toEqual([]);
  });

  it("is for the people mentioned beside it, when they can open the page", () => {
    page(`@[Ben](user:${ben.id}) please pack @[x](date:2026-12-24?remind=0d)`);
    expect(next(ana)).toEqual([]);
    expect(next(ben)).toHaveLength(1);
    page(`@[Ben](user:${ben.id}) secret @[x](date:2026-12-24?remind=0d)`, ana, { private: true });
    expect(next(ben)).toHaveLength(1);
    fireDue(at("2026-12-24T14:00:00Z"));
    expect(got(ben)).toEqual(["Trip: @Ben please pack @December 24, 2026"]);
  });

  it("follows its date, stays whose it is when someone else edits, and goes when it's removed", () => {
    const p = page("Pack @[x](date:2026-12-25?remind=1d)");
    write(p.id, "Hello\n\nPack the bags @[x](date:2026-12-25?remind=1d)", ben);
    expect(next(ben)).toEqual([]);
    expect(next(ana)).toEqual(["2026-12-24T14:00:00.000Z Pack the bags @December 25, 2026"]);
    fireDue(at("2026-12-24T14:00:00Z"));
    // A new date after it went off: it waits again. Other edits don't bring it back.
    write(p.id, "Pack all the bags @[x](date:2026-12-25?remind=1d)", ana);
    expect(next(ana)).toEqual([]);
    write(p.id, "Pack all the bags @[x](date:2026-12-28?remind=1d)", ana);
    expect(next(ana)).toEqual(["2026-12-27T14:00:00.000Z Pack all the bags @December 28, 2026"]);
    write(p.id, "Pack all the bags @[x](date:2026-12-28)", ana);
    expect(next(ana)).toEqual([]);
  });

  it("doesn't go off for a time already past when it's set", () => {
    page("Late @[x](date:2026-12-23T09:00?remind=0m)");
    fireDue(NOON + 60_000);
    expect(got(ana)).toEqual([]);
  });

  it("works in a page an agent wrote that nobody has opened, and goes off once after it's opened", () => {
    const p = createPage({ userId: ana.id, title: "Agent", markdown: "Pay rent @[x](date:2026-12-24?remind=0d)" });
    expect(next(ana)).toHaveLength(1);
    fireDue(at("2026-12-24T14:00:00Z"));
    clearPendingImport(p.id, ana.id);
    write(p.id, "Pay rent @[x](date:2026-12-24?remind=0d)", ben);
    fireDue(at("2026-12-24T14:05:00Z"));
    expect(got(ana)).toEqual(["Agent: Pay rent @December 24, 2026"]);
    expect(got(ben)).toEqual([]);
  });

  it("keeps quiet while its page is in Trash, and waits again once it's back", () => {
    const p = page("Pack @[x](date:2026-12-25?remind=0d)");
    trashPage(p.id, ana.id);
    expect(next(ana)).toEqual([]);
    restorePage(p.id, ana.id);
    expect(next(ana)).toHaveLength(1);
    trashPage(p.id, ana.id);
    fireDue(at("2026-12-25T14:00:00Z"));
    restorePage(p.id, ana.id);
    expect(got(ana)).toEqual([]);
  });

  it("follows its person to another time zone", () => {
    page("Swim @[x](date:2026-12-25T09:00?remind=0m)");
    expect(noteTimeZone(ana.id, "Europe/Madrid")).toBe(true);
    rezoneReminders(ana.id);
    expect(next(ana)[0]).toContain("2026-12-25T08:00:00.000Z");
    expect(noteTimeZone(ana.id, "Europe/Madrid")).toBe(false);
  });
});

describe("a reminder on a row's date", () => {
  function tasks() {
    const base = createDatabase({ userId: ana.id, title: "Tasks" });
    const due = addProperty(base.id, ana.id, { name: "Due", type: "date" });
    const row = createRow(base.id, ana.id, { title: "File taxes", values: { [due.id]: "2026-12-30" } });
    return { base, due, row, of: () => getDatabase(base.id, ana.id).reminders[row.id]?.[due.id] };
  }

  it("is set, follows the date and is for who set it", () => {
    const { due, row, of } = tasks();
    setRowReminders(row.id, ben.id, { [due.id]: "1w" });
    expect(of()).toBe("1w");
    expect(next(ben)).toEqual([]); // a week before is this morning, which has passed
    setRowValues(row.id, ana.id, { [due.id]: "2027-01-10T15:00" });
    expect(of()).toBe("2d");
    expect(next(ben)).toEqual(["2027-01-08T14:00:00.000Z Due: January 10, 2027 3:00 PM"]);
    fireDue(at("2027-01-08T14:00:00Z"));
    expect(got(ben)).toEqual(["File taxes: Due: January 10, 2027 3:00 PM"]);
  });

  it("goes with its date, and when the column stops being a date", () => {
    const { base, due, row, of } = tasks();
    setRowReminders(row.id, ana.id, { [due.id]: "0d" });
    setRowValues(row.id, ana.id, { [due.id]: null });
    expect(of()).toBeUndefined();
    expect(next(ana)).toEqual([]);
    expect(() => setRowReminders(row.id, ana.id, { [due.id]: "0d" })).toThrow("no date");
    setRowValues(row.id, ana.id, { [due.id]: "2026-12-30" });
    setRowReminders(row.id, ana.id, { [due.id]: "0d" });
    updateProperty(base.id, due.id, ana.id, { type: "text" });
    expect(next(ana)).toEqual([]);
    expect(() => setRowReminders(row.id, ana.id, { [due.id]: "0d" })).toThrow("isn't a date");
  });

  it("refuses words it doesn't know, and rows this person can't open", () => {
    const { due, row, base } = tasks();
    expect(() => setRowReminders(row.id, ana.id, { [due.id]: "soon" })).toThrow("one of 0m");
    updatePage(base.id, ana.id, { private: true });
    expect(() => setRowReminders(row.id, ben.id, { [due.id]: "0d" })).toThrow("not found");
  });

  it("is copied with the database", async () => {
    const { base, due, row } = tasks();
    setRowReminders(row.id, ana.id, { [due.id]: "1d" });
    const copy = duplicateWithContents(base.id, ana.id);
    expect(Object.values(getDatabase(copy.id, ana.id).reminders).map((r) => Object.values(r))).toEqual([["1d"]]);
  });

  it("is written and read by agents", async () => {
    const { base, row } = tasks();
    const ctx: McpContext = { user: ana, origin: "https://kv.test", via: "Claude", broadcast: () => {}, editDoc: async () => {} };
    const call = async (name: string, args: Record<string, unknown>) => {
      const r = await runTool(name, args, ctx);
      if (!r.ok) throw new Error(r.error);
      return r.result as { values: unknown; rows: { values: unknown }[] };
    };
    const set = await call("update_database_row", { row_id: row.id, values: { Due: { start: "2026-12-31T10:00", remind: "1h" } } });
    expect(set.values).toEqual({ Due: { start: "2026-12-31T10:00", remind: "1h" } });
    // A plain date later moves it; null takes it off.
    await call("update_database_row", { row_id: row.id, values: { Due: "2026-12-31T12:00" } });
    expect(next(ana)).toEqual(["2026-12-31T16:00:00.000Z Due: December 31, 2026 12:00 PM"]);
    await call("add_database_rows", { database_id: base.id, rows: [{ title: "Vote", values: { Due: { start: "2026-12-26", remind: "0d" } } }] });
    const read = await call("query_database", { database_id: base.id });
    expect(read.rows.map((r) => r.values)).toContainEqual({ Due: { start: "2026-12-26", remind: "0d" } });
    await call("update_database_row", { row_id: row.id, values: { Due: { start: "2026-12-31T12:00", remind: null } } });
    expect(next(ana)).toEqual(["2026-12-26T14:00:00.000Z Due: December 26, 2026"]);
    await expect(call("update_database_row", { row_id: row.id, values: { Due: { start: "2026-12-31", remind: "3h" } } })).rejects.toThrow("remind");
  });
});
