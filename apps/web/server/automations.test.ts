import { afterEach, describe, expect, it, vi } from "vitest";
import { runTool, type McpContext } from "./mcp.ts";
import { inboxNotices, runSteps } from "./actions.ts";
import { receiveHook, MAX_FAILURES, createAutomation, deleteAutomation, fireAutomations, listAutomations, setAutomationDeps, settleAutomations, updateAutomation } from "./automations.ts";
import { createUser } from "./auth.ts";
import { addProperty, addView, createDatabase, createRow, deleteProperty, deleteView, getDatabase, setRowValues, storedRowValues, updateProperty } from "./databases.ts";
import { db } from "./db.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { createPage, getPage, listVisible, updatePage } from "./pages.ts";
import { createTemplate, fireRepeats } from "./templates.ts";
import type { Step } from "../shared/actions.ts";
import type { When } from "../shared/automation.ts";

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const ana = createUser({ email: `aua${stamp}@t.local`, name: `Ana ${stamp}`, password: "password1", role: "owner" });
const ben = createUser({ email: `aub${stamp}@t.local`, name: `Ben ${stamp}`, password: "password1", role: "member" });

afterEach(async () => {
  await settleAutomations();
  vi.useRealTimers();
  setAutomationDeps({});
});

let n = 0;
function make() {
  const d = createDatabase({ userId: ana.id, title: `Jobs ${stamp} ${++n}`, parentId: null });
  const prop = (name: string, type: string, extra: object = {}) => addProperty(d.id, ana.id, { name, type, ...extra } as never);
  const stage = prop("Stage", "select", { options: ["Todo", "Done"] });
  const doneOn = prop("Done on", "date");
  const count = prop("Count", "number");
  const who = prop("Who", "person");
  const opt = (name: string) => stage.options.find((o) => o.name === name)!.id;
  const on = (triggers: When["triggers"], steps: Step[], more: object = {}, user = ana) => createAutomation(d.id, user.id, { name: "Auto", when: { match: "any", triggers }, steps, ...more });
  const setDone: When["triggers"][number] = { on: "edited", property: stage.id, op: "is", value: opt("Done") };
  const stampIt: Step = { do: "edit_pages", database: d.id, which: "this", values: { [doneOn.id]: "today" } };
  const row = (title: string, values: Record<string, unknown> = {}) => createRow(d.id, ana.id, { title, values });
  const bump: Step = { do: "edit_pages", database: d.id, which: "this", values: { [count.id]: { formula: "if(empty(prop(\"Count\")), 1, prop(\"Count\") + 1)" } } };
  return { id: d.id, stage, doneOn, count, who, opt, on, setDone, stampIt, bump, row, val: (r: { id: string }, p: { id: string }) => storedRowValues(r.id)[p.id] };
}
const set = (r: { id: string }, values: Record<string, unknown>, user = ana) => setRowValues(r.id, user.id, values);
const runs = (id: string) => listAutomations(id, ana.id)[0]!.runs;

describe("what starts an automation", () => {
  it("a property set to something, once for the edits of a few seconds", async () => {
    const t = make();
    t.on([t.setDone], [t.stampIt, t.bump]);
    const r = t.row("A");
    await settleAutomations();
    set(r, { [t.stage.id]: t.opt("Todo") });
    await settleAutomations();
    expect(t.val(r, t.doneOn)).toBeUndefined();
    set(r, { [t.stage.id]: t.opt("Done") });
    set(r, { [t.stage.id]: t.opt("Todo") });
    await settleAutomations();
    expect(t.val(r, t.count)).toBeUndefined(); // taken back in time: it never happened
    set(r, { [t.stage.id]: t.opt("Done") });
    set(r, { [t.who.id]: [ana.id] });
    expect(t.val(r, t.doneOn)).toBeUndefined(); // not yet
    await settleAutomations();
    expect(t.val(r, t.doneOn)).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(t.val(r, t.count)).toBe(1);
    set(r, { [t.who.id]: [] }); // still Done, but that isn't what changed
    await settleAutomations();
    expect(t.val(r, t.count)).toBe(1);
    expect(runs(t.id)).toMatchObject([{ status: "done", pageId: r.id, did: { edited: 2 } }]);
  });

  it("waits for a few quiet seconds by itself", async () => {
    vi.useFakeTimers();
    const t = make();
    t.on([{ on: "edited", property: "title" }], [t.bump]);
    const r = t.row("");
    await vi.advanceTimersByTimeAsync(4000);
    expect(t.val(r, t.count)).toBeUndefined();
    for (const title of ["T", "Ti", "Tit"]) {
      updatePage(r.id, ana.id, { title });
      await vi.advanceTimersByTimeAsync(2000);
    }
    expect(t.val(r, t.count)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1100);
    expect(t.val(r, t.count)).toBe(1);
  });

  it("a page added, moved in, or added already set", async () => {
    const t = make();
    t.on([{ on: "added" }], [t.bump]);
    t.on([t.setDone], [t.stampIt]);
    const a = t.row("Plain");
    const b = t.row("Done", { [t.stage.id]: t.opt("Done") });
    const c = createPage({ userId: ana.id, title: "Moved in" });
    updatePage(c.id, ana.id, { parentId: t.id });
    const quiet = createPage({ userId: ana.id, title: "Imported", parentId: t.id, activity: false });
    await settleAutomations();
    expect([a, b, c, quiet].map((r) => t.val(r, t.count))).toEqual([1, 1, 1, undefined]);
    expect([a, b, c].map((r) => !!t.val(r, t.doneOn))).toEqual([false, true, false]);
  });

  it("any edit, all of several, and only pages a view shows", async () => {
    const t = make();
    const view = addView(t.id, ana.id, { name: "Mine", type: "table", config: { filters: [{ propertyId: t.who.id, op: "contains", value: ana.id }] } });
    createAutomation(t.id, ana.id, { when: { match: "all", triggers: [t.setDone, { on: "edited", property: t.who.id }] }, steps: [t.stampIt] });
    t.on([{ on: "edited", property: "any" }], [t.bump], { viewId: view.id });
    const [a, b] = [t.row("A"), t.row("B")];
    await settleAutomations();
    set(a, { [t.stage.id]: t.opt("Done"), [t.who.id]: [ana.id] });
    set(b, { [t.stage.id]: t.opt("Done") });
    await settleAutomations();
    expect([!!t.val(a, t.doneOn), !!t.val(b, t.doneOn)]).toEqual([true, false]);
    expect([t.val(a, t.count), t.val(b, t.count)]).toEqual([1, undefined]);
  });

  it("nothing an automation or a repeating template does, but a button does", async () => {
    const t = make();
    t.on([t.setDone], [t.stampIt]);
    t.on([{ on: "added" }], [{ do: "edit_pages", database: t.id, which: "this", values: { [t.stage.id]: t.opt("Done") } }]);
    const r = t.row("A");
    await settleAutomations();
    expect(t.val(r, t.stage)).toBe(t.opt("Done"));
    expect(t.val(r, t.doneOn)).toBeUndefined();
    const tpl = await createTemplate(t.id, ana, { title: "Weekly", repeat: { unit: "day", time: "00:00" } } as never);
    db.prepare("UPDATE db_templates SET repeat_next = 1 WHERE id = ?").run(tpl.id);
    fireRepeats();
    await settleAutomations();
    const weekly = listVisible(ana.id).find((p) => p.parent_id === t.id && p.title === "Weekly")!;
    expect(storedRowValues(weekly.id)).toEqual({});
    const b = t.row("Pressed");
    await settleAutomations();
    set(b, { [t.stage.id]: null });
    await settleAutomations();
    await runSteps([{ do: "edit_pages", database: t.id, which: "this", values: { [t.stage.id]: t.opt("Done") } }], ana, { pageId: b.id });
    await settleAutomations();
    expect(t.val(b, t.doneOn)).toBeTruthy();
  });

  it("a schedule, once for what it missed", async () => {
    const t = make();
    const a = t.on([{ on: "schedule", repeat: { unit: "day", time: "09:00", runs: 2 } as never }], [{ do: "add_page", database: t.id, values: { title: "On @[Today](date:today)" } }]);
    expect(a.nextRunAt).toBeGreaterThan(Date.now());
    const day = 86_400_000;
    await Promise.all(fireAutomations(a.nextRunAt! + 3 * day));
    await Promise.all(fireAutomations(a.nextRunAt! + 3 * day));
    let now = listAutomations(t.id, ana.id)[0]!;
    expect(now.runs).toMatchObject([{ status: "done", pageId: null, did: { added: 1 } }]);
    await Promise.all(fireAutomations(now.nextRunAt!));
    now = listAutomations(t.id, ana.id)[0]!;
    expect(now).toMatchObject({ paused: true, pauseReason: "It ran for the last time.", runs: [{ status: "done" }, { status: "done" }] });
    expect(() => t.on([{ on: "schedule", repeat: { unit: "day" } as never }, { on: "added" }], [t.bump])).toThrow(/can't be combined/);
    expect(() => t.on([{ on: "schedule", repeat: { unit: "day" } as never }], [t.bump])).toThrow(/no “this page”/);
  });
});

describe("how it runs", () => {
  it("as whoever set it up, saying who made the change", async () => {
    const t = make();
    t.on([t.setDone], [
      { do: "edit_pages", database: t.id, which: "this", values: { [t.who.id]: ["me"] } },
      { do: "notify", people: [ben.id], message: "@[Me](user:me) finished @[This page](/p/this)" },
    ]);
    const r = t.row("Paint");
    set(r, { [t.stage.id]: t.opt("Done") }, ben);
    await settleAutomations();
    expect(t.val(r, t.who)).toEqual([ben.id]);
    expect(getPage(r.id)!.updated_by).toBe(ana.id);
    expect(inboxNotices(ben.id)[0]).toMatchObject({ userId: null, via: "Auto", body: `@${ben.name} finished Paint`, pageId: r.id });
    const last = db.prepare("SELECT via FROM page_activity WHERE page_id = ? ORDER BY rowid DESC LIMIT 1").get(r.id) as { via: string };
    expect(last.via).toBe("Auto (automation)");
  });

  it("becomes whoever changes what it does, so nobody borrows someone else's access", async () => {
    const t = make();
    const secret = createDatabase({ userId: ana.id, title: "Secret", parentId: null, private: true } as never);
    const a = t.on([{ on: "added" }], [{ do: "add_page", database: secret.id, values: { title: "x" } }]);
    expect(updateAutomation(a.id, ben.id, { name: "Renamed", paused: true }).userId).toBe(ana.id);
    expect(updateAutomation(a.id, ben.id, { paused: false, when: { triggers: [{ on: "added" }, t.setDone] } }).userId).toBe(ben.id);
    t.row("A");
    await settleAutomations();
    expect(runs(t.id)[0]).toMatchObject({ status: "error", error: expect.stringContaining("don't have access") });
    const hidden = createDatabase({ userId: ana.id, title: "Hers", parentId: null, private: true } as never);
    const h = createAutomation(hidden.id, ana.id, { when: { triggers: [{ on: "added" }] }, steps: [{ do: "variables", variables: [{ name: "x", value: 1 }] }] });
    expect(() => listAutomations(hidden.id, ben.id)).toThrow(/not found/);
    expect(() => updateAutomation(h.id, ben.id, { paused: true })).toThrow(/not found/);
    expect(() => deleteAutomation(h.id, ben.id)).toThrow(/not found/);
  });

  it("sends a webhook, and turns itself off when it keeps failing", async () => {
    const t = make();
    const sent: { body: string }[] = [];
    let status = 200;
    setAutomationDeps({ origin: () => "https://kv.test", lookup: async () => [{ address: "93.184.216.34" }], fetch: async (_url, _address, want) => {
      sent.push({ body: want!.post!.body });
      return { status } as never;
    } });
    const a = t.on([t.setDone], [t.stampIt, { do: "webhook", url: "https://example.com/hook" }]);
    const r = t.row("Ship", { [t.stage.id]: t.opt("Done") });
    await settleAutomations();
    const run = runs(t.id)[0]!;
    expect(run).toMatchObject({ status: "done", did: { sent: 1 } });
    expect(JSON.parse(sent[0]!.body)).toMatchObject({ source: { type: "automation", id: a.id, name: "Auto" }, page: { id: r.id, url: `https://kv.test/p/${r.id}`, properties: { Stage: "Done" } } });
    status = 500;
    for (let i = 0; i < MAX_FAILURES; i++) {
      t.row(`Fail ${i}`, { [t.stage.id]: t.opt("Done") });
      await settleAutomations();
    }
    expect(listAutomations(t.id, ana.id)[0]).toMatchObject({ paused: true, pauseReason: expect.stringContaining("3 times in a row"), runs: [{ status: "error", did: { edited: 1 } }, {}, {}, { status: "done" }] });
    expect(inboxNotices(ana.id)[0]).toMatchObject({ via: "Auto", pageId: t.id, body: expect.stringContaining("turned off") });
    expect(updateAutomation(a.id, ana.id, { paused: false })).toMatchObject({ paused: false, pauseReason: null });
  });

  it("archives what a filter finds", async () => {
    const t = make();
    const [a, b] = [t.row("Old", { [t.stage.id]: t.opt("Done") }), t.row("New")];
    await settleAutomations();
    const auto = t.on([{ on: "schedule", repeat: { unit: "month", on: 1 } as never }], [{ do: "archive_pages", database: t.id, which: { mode: "and", items: [{ propertyId: t.stage.id, op: "is", value: t.opt("Done") }] } }]);
    await Promise.all(fireAutomations(auto.nextRunAt!));
    expect([!!getPage(a.id)!.archived_at, !!getPage(b.id)!.archived_at]).toEqual([true, false]);
    expect(runs(t.id)[0]!.did.archived).toBe(1);
    // A filter that can't be read isn't "all of them".
    expect(() => t.on([{ on: "added" }], [{ do: "archive_pages", database: t.id, which: "everything" } as never])).toThrow(/which pages to archive/);
  });
});

describe("keeping them", () => {
  it("says what's missing, and turns off one whose property or view is gone", async () => {
    const t = make();
    expect(() => t.on([], [t.bump])).toThrow("Choose when it runs");
    expect(() => t.on([{ on: "added" }], [])).toThrow("Choose what it does");
    expect(() => t.on([{ on: "edited", property: t.stage.id, op: "is", value: null }], [t.bump])).toThrow(/what “Stage” has to be/);
    expect(() => t.on([{ on: "added" }], [{ do: "confirm", message: "Sure?", yes: "a", no: "b" }])).toThrow("Choose what it does");
    const view = addView(t.id, ana.id, { name: "V", type: "table" });
    const a = t.on([t.setDone], [t.stampIt]);
    const b = t.on([{ on: "added" }], [t.bump], { viewId: view.id });
    expect(getDatabase(t.id, ana.id).automations).toBe(2);
    deleteView(t.id, view.id, ana.id);
    deleteProperty(t.id, t.stage.id, ana.id);
    t.row("X");
    await settleAutomations();
    const by = new Map(listAutomations(t.id, ana.id).map((x) => [x.id, x]));
    expect(by.get(a.id)).toMatchObject({ paused: true, problem: "The property it watches was deleted" });
    expect(by.get(b.id)).toMatchObject({ paused: true, pauseReason: "The view it's for was deleted." });
    expect(() => updateAutomation(b.id, ana.id, { paused: false })).toThrow(/view/);
    expect(updateAutomation(b.id, ana.id, { paused: false, viewId: null }).paused).toBe(false);
    expect(getDatabase(t.id, ana.id).automations).toBe(1);
    deleteAutomation(b.id, ana.id);
    expect(listAutomations(t.id, ana.id)).toHaveLength(1);
  });

  it("follows a rename, and goes along with a copy of its database", async () => {
    const t = make();
    const view = addView(t.id, ana.id, { name: "Open", type: "table", config: { filters: [{ propertyId: t.stage.id, op: "is_not_empty" }] } });
    t.on([t.setDone], [t.bump], { viewId: view.id });
    updateProperty(t.id, t.count.id, ana.id, { name: "Times" });
    expect(JSON.stringify(listAutomations(t.id, ana.id)[0]!.steps)).toContain("Times");
    const copy = duplicateWithContents(t.id, ben.id);
    const [auto] = listAutomations(copy.id, ben.id);
    const dto = getDatabase(copy.id, ben.id);
    expect(auto).toMatchObject({ databaseId: copy.id, userId: ben.id, problem: null, viewId: dto.views.find((v) => v.name === "Open")!.id });
    const stage = dto.properties.find((p) => p.name === "Stage")!;
    const r = createRow(copy.id, ben.id, { title: "In the copy", values: { [stage.id]: stage.options.find((o) => o.name === "Done")!.id } });
    await settleAutomations();
    expect(storedRowValues(r.id)[dto.properties.find((p) => p.name === "Times")!.id]).toBe(1);
    expect(runs(t.id)).toEqual([]);
  });
});

describe("agents", () => {
  const ctx = (more: Partial<McpContext> = {}): McpContext => ({ user: ana, origin: "http://t", broadcast: () => {}, editDoc: async () => {}, via: "Claude Code", ...more }) as McpContext;
  const call = async (name: string, args: object, c = ctx()) => {
    const out = await runTool(name, args as never, c);
    // As the agent gets it: what's undefined is left out.
    return out.ok ? JSON.parse(JSON.stringify(out.result)) : { error: out.error };
  };

  it("set one up by names, and read it back that way", async () => {
    const t = make();
    const made = await call("save_automation", { database_id: t.id, name: "Stamp", when: { triggers: [{ on: "edited", property: "Stage", op: "is", value: "Done" }] }, actions: [{ do: "edit_pages", values: { "Done on": "today" } }] });
    expect(made).toMatchObject({ created: true, automation: { name: "Stamp", on: true, works_as: "the user", when: { triggers: [{ on: "edited", property: "Stage", op: "is", value: "Done" }] }, actions: [{ do: "edit_pages", database: t.id, which: "this", values: { "Done on": "today" } }] } });
    const r = t.row("A", { [t.stage.id]: t.opt("Done") });
    await settleAutomations();
    expect(t.val(r, t.doneOn)).toBeTruthy();
    const { automations } = await call("list_automations", { database_id: t.id });
    expect(automations).toMatchObject([{ last_run: { status: "done", page_id: r.id } }]);
    expect((await call("save_automation", { database_id: t.id, automation_id: made.automation.id, paused: true })).automation.on).toBe(false);
    expect((await call("save_automation", { database_id: t.id, name: "x", when: { triggers: [{ on: "added" }] }, actions: [{ do: "confirm" }] })).error).toContain("someone in front of the page");
    expect((await call("save_automation", { database_id: t.id, name: "x", when: { triggers: [{ on: "edited", property: "Stage", op: "is", value: "Nope" }] }, actions: [{ do: "page_icon", icon: "✅" }] })).error).toContain("Nope");
    expect((await call("save_automation", { database_id: t.id, name: "x", when: { triggers: [{ on: "added" }] }, actions: [{ do: "page_icon", icon: "✅" }] }, ctx({ unattended: true }))).error).toContain("routine");
    expect((await call("delete_automation", { database_id: t.id, automation_id: made.automation.id })).ok).toBe(true);
  });

  it("can't turn on one that sends data out", async () => {
    const t = make();
    const hook = { database_id: t.id, name: "Out", when: { triggers: [{ on: "added" }] }, actions: [{ do: "webhook", url: "https://example.com" }] };
    const made = await call("save_automation", hook);
    expect(made).toMatchObject({ automation: { on: false }, note: expect.stringContaining("turns it on themselves") });
    const id = made.automation.id;
    expect((await call("save_automation", { database_id: t.id, automation_id: id, paused: false })).automation.on).toBe(false);
    updateAutomation(id, ana.id, { paused: false });
    expect((await call("save_automation", { database_id: t.id, automation_id: id, name: "Renamed" })).automation).toMatchObject({ on: true, name: "Renamed" });
    expect((await call("save_automation", { database_id: t.id, automation_id: id, actions: [{ do: "webhook", url: "https://evil.example" }] })).automation.on).toBe(false);
  });
});

describe("a webhook that starts one", () => {
  it("adds a page with what's sent, at its own address, until it's turned off", async () => {
    const who = createUser({ email: `hook${Date.now()}@t.local`, name: "Hook", password: "password1", role: "owner" });
    const base = createDatabase({ userId: who.id, title: "Expenses" });
    const steps = [{ do: "add_page", database: base.id, values: { title: "@[amount](var:amount)" } }];
    const made = createAutomation(base.id, who.id, { when: { triggers: [{ on: "webhook", fields: ["amount", "amount", " "] }] }, steps });
    const token = made.hookPath!.split("/").pop()!;
    expect(updateAutomation(made.id, who.id, { name: "Spent" }).hookPath).toBe(made.hookPath);
    expect(made.when.triggers).toEqual([{ on: "webhook", fields: ["amount"] }]);
    expect(await receiveHook("x".repeat(32), {})).toBeNull();
    expect(await receiveHook(token, { amount: 12, other: "no" })).toMatchObject({ status: "done", did: { added: 1 } });
    updateAutomation(made.id, who.id, { paused: true });
    expect(await receiveHook(token, {})).toBe("off");
    expect(() => createAutomation(base.id, who.id, { when: { triggers: [{ on: "webhook" }, { on: "added" }] }, steps })).toThrow(/can't be combined/);
    expect(() => createAutomation(base.id, who.id, { when: { triggers: [{ on: "webhook" }] }, steps: [{ do: "archive_pages", database: base.id, which: "this" }] })).toThrow(/this page/);
  });
});
