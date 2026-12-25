import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createUser } from "./auth.ts";
import { db } from "./db.ts";
import { handleMcp, type McpContext } from "./mcp.ts";
import { docName, docToMarkdown, getPage, loadDoc, trashPage, updatePage } from "./pages.ts";
import { addProperty, createDatabase, getDatabase } from "./databases.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { noteTimeZone } from "./routines.ts";
import { createRowFromTemplate, createTemplate, deleteTemplate, duplicateTemplate, fireRepeats, listTemplates, onRepeat, setTemplateBody, templateMarkdown, updateTemplate } from "./templates.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const ana = createUser({ email: `a${stamp}@t.local`, name: "Ana", password: "password1", role: "owner" });
const ben = createUser({ email: `b${stamp}@t.local`, name: "Ben", password: "password1", role: "member" });
noteTimeZone(ana.id, "America/New_York");
noteTimeZone(ben.id, "America/New_York");

const at = (text: string) => Date.parse(text);
const NOW = at("2026-12-23T21:30:00-05:00"); // in London it's the 24th already
const told: string[] = [];
onRepeat((id) => void told.push(id));

const journal = (user = ana, extra: Parameters<typeof createTemplate>[2] = {}) => {
  const page = createDatabase({ userId: user.id, title: "Journal" });
  const day = addProperty(page.id, user.id, { type: "date", name: "Day" });
  const who = addProperty(page.id, user.id, { type: "person", name: "Who" });
  return { page, day, who, make: () => createTemplate(page.id, user, { titleMd: "Journal @[Today](date:today)", values: { [day.id]: "today", [who.id]: ["me"] }, ...extra }) };
};
const valuesOf = (row: { id: string; parent_id: string | null }) => getDatabase(row.parent_id!, ana.id).values[row.id] ?? {};
const rows = (id: string) => (db.prepare("SELECT id FROM pages WHERE parent_id = ? AND deleted_at IS NULL ORDER BY position").all(id) as { id: string }[]).map((r) => getPage(r.id)!);
const bodyOf = (id: string) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, loadDoc(docName(id))!);
  return docToMarkdown(doc);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.setSystemTime(NOW);
  told.length = 0;
});
afterAll(() => vi.useRealTimers());

describe("what a template fills in", () => {
  it("today, now and me are the row's", async () => {
    const { page, day, who, make } = journal();
    const t = await make();
    expect(t).toMatchObject({ title: "Journal @Today", titleMd: "Journal @[Today](date:today)", values: { [day.id]: "today", [who.id]: ["me"] } });
    await setTemplateBody(page.id, t.id, ana, "Written @[Now](date:now) by @[Me](user:me)\n\nSince @[x](date:2026-01-02)");
    const row = createRowFromTemplate(page.id, ben.id, t.id, {});
    expect(row).toMatchObject({ title: "Journal @December 23, 2026", title_md: "Journal @[December 23, 2026](date:2026-12-23)" });
    expect(getDatabase(page.id, ana.id).values[row.id]).toMatchObject({ [day.id]: "2026-12-23", [who.id]: [ben.id] });
    expect(bodyOf(row.id)).toBe("Written @[December 23, 2026 9:30 PM](date:2026-12-23T21:30) by @[Ben](user:" + ben.id + ")\n\nSince @[January 2, 2026](date:2026-01-02)");
    // The template still waits.
    expect(templateMarkdown(t.id)).toContain("(date:now)");
  });

  it("goes by the clock the app sends, and by a title that's given", async () => {
    const { page, day, make } = journal();
    const t = await make();
    const row = createRowFromTemplate(page.id, ana.id, t.id, { now: "2027-01-05T08:00", title: "Mine" });
    expect(row.title).toBe("Mine");
    expect(getDatabase(page.id, ana.id).values[row.id]![day.id]).toBe("2027-01-05");
    expect(valuesOf(createRowFromTemplate(page.id, ana.id, t.id, { now: "soon" }))[day.id]).toBe("2026-12-23");
  });

  it("keeps a real person beside me, once", async () => {
    const { page, who, make } = journal(ana);
    const t = await make();
    updateTemplate(page.id, t.id, ana.id, { values: { [who.id]: [ben.id, "me", ana.id] } });
    expect(valuesOf(createRowFromTemplate(page.id, ana.id, t.id, {}))[who.id]).toEqual([ana.id, ben.id]);
  });

  it("leaves what a button does for its click", async () => {
    const { page, make } = journal();
    const t = await make();
    await setTemplateBody(page.id, t.id, ana, '<button>\nHi\n\n```json\n[{"do":"notify","people":["me"],"message":"@[Today](date:today)"}]\n```\n</button>');
    expect(bodyOf(createRowFromTemplate(page.id, ana.id, t.id, {}).id)).toContain("(date:today)");
  });
});

describe("a template that repeats", () => {
  const daily = { unit: "day", time: "08:00" };

  it("adds a row when it's time, once", async () => {
    const { page, day, make } = journal(ana, { repeat: daily });
    const t = await make();
    expect(new Date(t.repeatNext!).toISOString()).toBe("2026-12-24T13:00:00.000Z");
    fireRepeats(t.repeatNext! - 1);
    expect(rows(page.id)).toHaveLength(0);
    fireRepeats(t.repeatNext!);
    fireRepeats(t.repeatNext! + 5000);
    const [row, ...more] = rows(page.id);
    expect(more).toHaveLength(0);
    expect(row).toMatchObject({ title: "Journal @December 24, 2026", created_by: ana.id });
    expect(getDatabase(page.id, ana.id).values[row!.id]![day.id]).toBe("2026-12-24");
    expect(listTemplates(page.id)[0]!.repeatNext).toBe(at("2026-12-25T08:00:00-05:00"));
    expect(told).toEqual([page.id]);
  });

  it("after a while off, adds only the last one missed", async () => {
    const { page, day, make } = journal(ana, { repeat: daily });
    await make();
    fireRepeats(at("2026-12-28T07:00:00-05:00"));
    expect(rows(page.id).map((r) => getDatabase(page.id, ana.id).values[r.id]![day.id])).toEqual(["2026-12-27"]);
  });

  it("puts the newest first", async () => {
    const { page, make } = journal(ana, { repeat: daily });
    await make();
    fireRepeats(at("2026-12-24T09:00:00-05:00"));
    fireRepeats(at("2026-12-25T09:00:00-05:00"));
    expect(rows(page.id).map((r) => r.title)).toEqual(["Journal @December 25, 2026", "Journal @December 24, 2026"]);
  });

  it("stops after its number of times", async () => {
    const { page, make } = journal(ana, { repeat: { ...daily, runs: 2 } });
    await make();
    for (const day of ["24", "25", "26"]) fireRepeats(at(`2026-12-${day}T09:00:00-05:00`));
    expect(rows(page.id)).toHaveLength(2);
    expect(listTemplates(page.id)[0]).toMatchObject({ repeat: null, repeatNext: null });
  });

  it("changes, stops, and says what's wrong", async () => {
    const { page, make } = journal(ana, { repeat: daily });
    const t = await make();
    expect(updateTemplate(page.id, t.id, ben.id, { repeat: { unit: "week", days: [1] } })).toMatchObject({ repeat: { unit: "week", days: [1], time: "00:00", zone: "America/New_York" }, repeatNext: at("2026-12-28T00:00:00-05:00") });
    fireRepeats(at("2026-12-28T00:00:00-05:00"));
    expect(rows(page.id)[0]!.created_by).toBe(ben.id); // whoever set it last
    expect(() => updateTemplate(page.id, t.id, ana.id, { repeat: { unit: "fortnight" } })).toThrow(/days, weeks, months or years/);
    expect(() => updateTemplate(page.id, t.id, ana.id, { repeat: { unit: "day", start: "2026-01-01", until: "2026-02-01" } })).toThrow(/never come/);
    expect(updateTemplate(page.id, t.id, ana.id, { title: "Plain" })).toMatchObject({ title: "Plain", titleMd: null, repeat: { unit: "week" } });
    expect(updateTemplate(page.id, t.id, ana.id, { repeat: null })).toMatchObject({ repeat: null, repeatNext: null });
  });

  it("waits while its database is in the Trash, or it's out of the menu", async () => {
    const { page, make } = journal(ana, { repeat: daily });
    const t = await make();
    trashPage(page.id, ana.id);
    fireRepeats(at("2026-12-24T09:00:00-05:00"));
    expect(rows(page.id)).toHaveLength(0);
    expect(listTemplates(page.id)[0]!.repeatNext).toBe(at("2026-12-25T08:00:00-05:00"));

    const other = journal(ana, { repeat: daily });
    const gone = await other.make();
    deleteTemplate(other.page.id, gone.id, ana.id);
    fireRepeats(at("2026-12-26T09:00:00-05:00"));
    vi.setSystemTime(at("2026-12-26T10:00:00-05:00"));
    expect(updateTemplate(other.page.id, gone.id, ana.id, { restore: true }).repeatNext).toBe(at("2026-12-27T08:00:00-05:00"));
    expect(rows(other.page.id)).toHaveLength(0);
    expect(t.repeat).not.toBeNull();
  });

  it("goes on as the owner when whoever set it can't open the database", async () => {
    const { page, make } = journal(ana);
    const t = await make();
    updateTemplate(page.id, t.id, ben.id, { repeat: daily });
    updatePage(page.id, ana.id, { private: true });
    fireRepeats(at("2026-12-24T09:00:00-05:00"));
    expect(rows(page.id)[0]!.created_by).toBe(ana.id);
  });

  it("a copy doesn't repeat", async () => {
    const { page, day, make } = journal(ana, { repeat: daily });
    const t = await make();
    await setTemplateBody(page.id, t.id, ana, "# Morning");
    const last = await createTemplate(page.id, ana, { title: "Last" });
    const copy = duplicateTemplate(page.id, t.id, ana.id);
    expect(copy).toMatchObject({ title: "Journal @Today (copy)", titleMd: "Journal @[Today](date:today) (copy)", repeat: null, values: { [day.id]: "today" } });
    expect(templateMarkdown(copy.id)).toBe("# Morning");
    expect(listTemplates(page.id).map((x) => x.id)).toEqual([t.id, copy.id, last.id]);
    expect(listTemplates(duplicateWithContents(page.id, ana.id, loadDoc).id).map((x) => [x.title, x.repeat])).toEqual([["Journal @Today", null], ["Journal @Today (copy)", null], ["Last", null]]);
  });
});

describe("agents", () => {
  const ctx: McpContext = { user: ana, origin: "https://kv.test", broadcast: () => {}, editDoc: async () => {} };
  const call = async (name: string, args: object) => {
    const res = (await handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx)) as { result: { content: { text: string }[]; isError?: boolean } };
    if (res.result.isError) throw new Error(res.result.content[0]!.text);
    return JSON.parse(res.result.content[0]!.text);
  };

  it("make one that repeats and fills itself in", async () => {
    const { page } = journal();
    const { template } = await call("create_database_template", {
      database_id: page.id,
      title: "Review @[Today](date:today)",
      values: { Day: "Today", Who: ["me", "Ben"] },
      markdown: "For @[Me](user:me) and @[Ben](user:Ben)",
      repeat: { unit: "week", days: ["Monday"], time: "9am" },
    });
    expect(template).toMatchObject({
      title: "Review @[Today](date:today)",
      values: { Day: "today", Who: ["me", "Ben"] },
      markdown: `For @[Me](user:me) and @[Ben](user:${ben.id})`,
      repeat: "every week on Monday at 9:00 AM (America/New_York), from 2026-12-24",
      next: "2026-12-28T14:00:00.000Z",
    });
    fireRepeats(at(template.next));
    const { rows: made } = await call("get_database", { database_id: page.id });
    expect(made).toMatchObject([{ title: "Review @December 28, 2026", values: { Day: "2026-12-28", Who: ["Ana", "Ben"] } }]);
    const { template: off } = await call("update_database_template", { database_id: page.id, template: template.id, repeat: null });
    expect(off.repeat).toBeUndefined();
    await expect(call("update_database_template", { database_id: page.id, template: template.id, repeat: { unit: "week", days: [] } })).rejects.toThrow(/at least one day/);
  });
});
