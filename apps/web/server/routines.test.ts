import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { cleanSchedule, nextRun, readTime, scheduleText, wallClock, zonedTime, type Schedule } from "../shared/routine.ts";
import { runAssistantTool, type ToolActivity } from "./ai-tools.ts";
import { revertReply } from "./ai-changes.ts";
import type { GenerateRequest } from "./ai.ts";
import { createUser, type User } from "./auth.ts";
import { db } from "./db.ts";
import { runTool, type McpContext } from "./mcp.ts";
import { FRAGMENT, createPage, getPage } from "./pages.ts";
import { chatSystemFor } from "./prompts.ts";
import { runDue, runNow, summaryOf, type RunnerDeps } from "./routine-runner.ts";
import { MAX_FAILURES, MAX_ROUTINES, createRoutine, deleteRoutine, getRoutine, inboxRuns, insertRun, listRoutines, markInterruptedRuns, noteTimeZone, timeZoneOf, updateRoutine } from "./routines.ts";
import { deleteThread, getThread } from "./threads.ts";

const user = (name: string): User => createUser({ email: `${name}${randomUUID()}@t.local`, name, password: "password1", role: "member" });
const docs = new Map<string, Y.Doc>();
const ctx = (who: User, via = "Kestra AI"): McpContext => ({
  user: who,
  origin: "https://kv.test",
  via,
  broadcast: () => {},
  editDoc: async (id, _user, edit) => {
    const doc = docs.get(id) ?? new Y.Doc();
    docs.set(id, doc);
    edit(doc.getXmlFragment(FRAGMENT));
  },
});
const call = async (name: string, args: Record<string, unknown>, c: McpContext) => {
  const out = await runTool(name, args, c);
  return out.ok ? (out.result as Record<string, any>) : { error: out.error }; // eslint-disable-line @typescript-eslint/no-explicit-any
};
const answering = (text: string | ((req: GenerateRequest) => Promise<string>), seen: GenerateRequest[] = []): RunnerDeps => ({
  context: (who) => ctx(who),
  changed: () => {},
  generate: async (req) => {
    seen.push(req);
    const out = typeof text === "string" ? text : await text(req);
    req.onUsage?.({ tokens: 900, cost: 0.02 });
    req.onDelta(out);
    return out;
  },
});
const iso = (at: number | null) => at && new Date(at).toISOString();
const daily: Schedule = { every: "day", time: "08:00" };
const make = (who: User, over: Record<string, unknown> = {}) => createRoutine(who.id, { name: "Morning", prompt: "What's due?", schedule: daily, timeZone: "America/New_York", ...over });
const due = (id: string, at: number) => db.prepare("UPDATE routines SET next_run_at = ? WHERE id = ?").run(at, id);

afterEach(() => vi.useRealTimers());

describe("schedules", () => {
  it("read what people and agents send", () => {
    expect(readTime("8:00")).toBe("08:00");
    expect(readTime("8am")).toBe("08:00");
    expect(readTime("12 am")).toBe("00:00");
    expect(readTime("8:30 PM")).toBe("20:30");
    for (const bad of ["8", "25:00", "13pm", "8:70", "", null]) expect(readTime(bad)).toBeNull();
    expect(cleanSchedule({ every: "weekday", time: "8:00" })).toEqual({ every: "week", time: "08:00", days: [1, 2, 3, 4, 5] });
    expect(cleanSchedule({ every: "week", time: "09:00", days: ["thursday", "Mon", 1] })).toEqual({ every: "week", time: "09:00", days: [1, 4] });
    expect(() => cleanSchedule({ every: "week", time: "09:00", days: ["someday"] })).toThrow("at least one day");
    expect(() => cleanSchedule({ every: "week", time: "09:00", days: [] })).toThrow("at least one day");
    expect(() => cleanSchedule({ every: "hour", time: "09:00" })).toThrow("how often");
    expect(() => cleanSchedule({ every: "once", time: "09:00", date: "2027-02-30" })).toThrow("date");
    expect(() => cleanSchedule({ every: "month", time: "09:00", day: 0 })).toThrow("1 to 31");
    expect(() => cleanSchedule({ every: "day" })).toThrow("time");
  });

  it("say when they run", () => {
    expect(scheduleText(daily)).toBe("Every day at 8:00 AM");
    expect(scheduleText({ every: "week", time: "08:00", days: [1, 2, 3, 4, 5] })).toBe("Every weekday at 8:00 AM");
    expect(scheduleText({ every: "week", time: "21:30", days: [0, 1, 4] })).toBe("Every Monday, Thursday and Sunday at 9:30 PM");
    expect(scheduleText({ every: "month", time: "12:00", day: 22 })).toBe("Every month on the 22nd at 12:00 PM");
    expect(scheduleText({ every: "month", time: "00:05", day: 31 })).toBe("Every month on the last day at 12:05 AM");
    expect(scheduleText({ every: "once", time: "15:00", date: "2027-01-05" })).toBe("On January 5, 2027 at 3:00 PM");
  });

  it("find the next time, on that place's clock", () => {
    const ny = "America/New_York";
    const at = Date.parse("2026-12-23T17:00:00Z"); // Wednesday, noon there
    expect(iso(nextRun(daily, ny, at))).toBe("2026-12-24T13:00:00.000Z");
    expect(iso(nextRun({ every: "day", time: "13:00" }, ny, at))).toBe("2026-12-23T18:00:00.000Z");
    expect(iso(nextRun({ every: "day", time: "12:00" }, ny, at))).toBe("2026-12-24T17:00:00.000Z"); // not again right now
    expect(iso(nextRun({ every: "week", time: "09:00", days: [1] }, ny, at))).toBe("2026-12-28T14:00:00.000Z");
    expect(iso(nextRun({ every: "month", time: "09:00", day: 31 }, ny, Date.parse("2027-02-01T12:00:00Z")))).toBe("2027-02-28T14:00:00.000Z");
    expect(iso(nextRun({ every: "month", time: "09:00", day: 5 }, "Asia/Kolkata", at))).toBe("2027-01-05T03:30:00.000Z");
    expect(nextRun({ every: "once", time: "09:00", date: "2026-12-23" }, ny, at)).toBeNull();
    // Already tomorrow in Tokyo.
    expect(iso(nextRun({ every: "day", time: "08:00" }, "Asia/Tokyo", at))).toBe("2026-12-23T23:00:00.000Z");
  });

  it("keep the clock's time across daylight saving", () => {
    const ny = "America/New_York";
    expect(iso(nextRun(daily, ny, Date.parse("2027-03-13T20:00:00Z")))).toBe("2027-03-14T12:00:00.000Z");
    expect(iso(nextRun(daily, ny, Date.parse("2027-11-06T20:00:00Z")))).toBe("2027-11-07T13:00:00.000Z");
    // 2:30 doesn't exist that night: right after the jump. 1:30 comes twice in autumn: once, the first.
    expect(wallClock(zonedTime(2027, 3, 14, "02:30", ny), ny)).toMatchObject({ d: 14, h: 3, min: 30 });
    const half: Schedule = { every: "day", time: "01:30" };
    const first = nextRun(half, ny, Date.parse("2027-11-07T04:00:00Z"))!;
    expect(iso(first)).toBe("2027-11-07T05:30:00.000Z");
    expect(iso(nextRun(half, ny, first))).toBe("2027-11-08T06:30:00.000Z");
    expect(iso(zonedTime(2027, 1, 1, "00:00", "Pacific/Kiritimati"))).toBe("2026-12-31T10:00:00.000Z");
  });
});

describe("a routine", () => {
  it("belongs to one person, who can change, pause and delete it", () => {
    const ana = user("ana");
    const ben = user("ben");
    const r = make(ana);
    expect(r).toMatchObject({ when: "Every day at 8:00 AM", paused: false, runs: [] });
    expect(listRoutines(ben.id)).toEqual([]);
    for (const go of [() => updateRoutine(ben.id, r.id, { paused: true }), () => deleteRoutine(ben.id, r.id), () => getRoutine(ben.id, r.id)]) expect(go).toThrow("not found");
    expect(() => runNow(ben.id, r.id, answering("x"))).toThrow("not found");
    expect(updateRoutine(ana.id, r.id, { paused: true })).toMatchObject({ paused: true, nextRunAt: null });
    expect(updateRoutine(ana.id, r.id, { paused: false }).nextRunAt).toBeGreaterThan(Date.now());
    expect(updateRoutine(ana.id, r.id, { schedule: { every: "month", day: 3, time: "7pm" } }).when).toBe("Every month on the 3rd at 7:00 PM");
    expect(() => updateRoutine(ana.id, r.id, { prompt: "  " })).toThrow("something to do");
    expect(() => updateRoutine(ana.id, r.id, { timeZone: "Mars/Olympus" })).toThrow("Unknown time zone");
    expect(() => make(ana, { schedule: { every: "once", date: "2020-01-01", time: "08:00" } })).toThrow("passed");
    deleteRoutine(ana.id, r.id);
    expect(listRoutines(ana.id)).toEqual([]);
    for (let i = 0; i < MAX_ROUTINES; i++) make(ana);
    expect(() => make(ana)).toThrow(`${MAX_ROUTINES} routines`);
  });

  it("uses the person's own time zone unless told another", () => {
    const cy = user("cy");
    noteTimeZone(cy.id, "Europe/Paris");
    noteTimeZone(cy.id, "Not/AZone");
    expect(timeZoneOf(cy.id)).toBe("Europe/Paris");
    expect(make(cy, { timeZone: undefined }).timeZone).toBe("Europe/Paris");
    expect(chatSystemFor(cy, "none", undefined, "hi")).toMatch(/It's \w+, .*\(Europe\/Paris\)/);
  });

  it("runs at its time in its own chat, and lands in the Inbox", async () => {
    const dee = user("dee");
    const r = make(dee);
    const seen: GenerateRequest[] = [];
    const deps = answering("## Due today\n\n- **Taxes**, see [the page](/p/1)", seen);
    const now = Date.now();
    expect(runDue(deps, now).length).toBe(0);
    due(r.id, now - 1000);
    await Promise.all(runDue(deps, now));
    expect(seen[0]!.system).toContain("nobody is there to answer");
    expect(seen[0]!.system).toContain("(America/New_York)");
    expect(seen[0]!.maxSpend).toBeGreaterThan(0);
    const after = getRoutine(dee.id, r.id);
    expect(after.nextRunAt).toBeGreaterThan(now);
    expect(after.runs).toMatchObject([{ status: "done", tokens: 900, cost: 0.02 }]);
    const chat = getThread(dee.id, after.threadId!)!;
    expect(chat.thread.title).toBe("Morning");
    expect(chat.messages.map((m) => m.content)).toEqual(["What's due?", "## Due today\n\n- **Taxes**, see [the page](/p/1)"]);
    expect(inboxRuns(dee.id)).toMatchObject([{ kind: "routine", title: "Morning", body: "Due today Taxes, see the page", threadId: after.threadId }]);
    expect(runDue(deps, now).length).toBe(0); // once

    // Again: the same chat, with what came before.
    due(r.id, now - 1000);
    await Promise.all(runDue(deps, now));
    expect(getRoutine(dee.id, r.id).threadId).toBe(after.threadId);
    expect(seen[1]!.messages).toHaveLength(3);

    // Its chat deleted: a new one.
    deleteThread(dee.id, after.threadId!);
    await runNow(dee.id, r.id, deps);
    expect(getRoutine(dee.id, r.id).threadId).not.toBe(after.threadId);
    expect(getRoutine(dee.id, r.id).threadId).toBeTruthy();
  });

  it("waits while its chat is answering, and runs two at a time", async () => {
    const eli = user("eli");
    const now = Date.now();
    const ids = [1, 2, 3].map((n) => make(eli, { name: `R${n}` }).id);
    ids.forEach((id, i) => due(id, now - 1000 + i));
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    const deps = answering(async () => (await gate, "ok"));
    const first = runDue(deps, now);
    expect(first).toHaveLength(2);
    expect(runDue(deps, now)).toHaveLength(0);
    expect(getRoutine(eli.id, ids[0]!).runs[0]!.status).toBe("running");
    expect(() => runNow(eli.id, ids[0]!, deps)).toThrow("running already");
    go();
    await Promise.all(first);
    await Promise.all(runDue(deps, now));
    expect(listRoutines(eli.id).map((r) => r.runs[0]?.status)).toEqual(["done", "done", "done"]);
  });

  it("skips what's long past, except a one-time one", async () => {
    const fia = user("fia");
    const now = Date.now();
    const a = make(fia);
    const b = make(fia, { schedule: { every: "once", date: "2099-01-01", time: "09:00" } });
    due(a.id, now - 7 * 3_600_000);
    due(b.id, now - 7 * 3_600_000);
    const db4 = answering("Call mum.");
    // The first look only starts one; the other is noted as missed.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2099-01-01T20:00:00Z") });
    due(a.id, Date.now() - 7 * 3_600_000);
    await Promise.all(runDue(db4, Date.now()));
    vi.useRealTimers();
    expect(getRoutine(fia.id, a.id).runs).toMatchObject([{ status: "missed" }]);
    expect(getRoutine(fia.id, a.id).nextRunAt).toBeGreaterThan(now);
    expect(getRoutine(fia.id, b.id)).toMatchObject({ nextRunAt: null, runs: [{ status: "done" }] });
    expect(inboxRuns(fia.id).map((r) => r.status).sort()).toEqual(["done", "missed"]);
  });

  it("says when it failed, and stops trying after a while", async () => {
    const gus = user("gus");
    const r = make(gus);
    const deps = answering(async () => {
      throw new Error("The plan's limit was reached.");
    });
    for (let i = 0; i < MAX_FAILURES; i++) {
      expect(getRoutine(gus.id, r.id).paused).toBe(false);
      await runNow(gus.id, r.id, deps);
    }
    expect(getRoutine(gus.id, r.id)).toMatchObject({ paused: true, pauseReason: expect.stringContaining("limit was reached") });
    expect(inboxRuns(gus.id)[0]).toMatchObject({ status: "error", body: "The plan's limit was reached." });
    expect(updateRoutine(gus.id, r.id, { paused: false })).toMatchObject({ paused: false, pauseReason: null });
    insertRun(r.id, { dueAt: 1, status: "running" });
    expect(markInterruptedRuns()).toBeGreaterThan(0);
    expect(getRoutine(gus.id, r.id).runs[0]).toMatchObject({ status: "error", error: expect.stringContaining("restarted") });
  });

  it("works as its person, can be undone, and can't make more routines", async () => {
    const hal = user("hal");
    const ivy = user("ivy");
    const secret = createPage({ userId: ivy.id, title: "Secret", private: true, markdown: "x" });
    const page = createPage({ userId: hal.id, title: "Log", private: true });
    const r = make(hal);
    const labels: ToolActivity[] = [];
    await runNow(hal.id, r.id, answering(async (req) => {
      const tools = { ...req.workspace!, onTool: (a: ToolActivity) => void (labels.push(a), req.workspace!.onTool(a)) };
      await runAssistantTool("update_page", { page_id: page.id, title: "Log, Dec 23" }, tools);
      await runAssistantTool("get_page", { page_id: secret.id }, tools);
      await runAssistantTool("save_routine", { name: "More", instructions: "x", schedule: daily }, tools);
      await runAssistantTool("save_routine", { routine_id: r.id, paused: true }, tools);
      return "Done.";
    }));
    expect(labels.map((l) => l.ok)).toEqual([true, false, false, false]);
    expect(listRoutines(hal.id)).toHaveLength(1);
    expect(getPage(page.id)!.title).toBe("Log, Dec 23");
    const reply = getThread(hal.id, getRoutine(hal.id, r.id).threadId!)!.messages.at(-1)!;
    await revertReply(hal.id, reply.id, "before", ctx(hal));
    expect(getPage(page.id)!.title).toBe("Log");
  });

  it("can be set up by asking", async () => {
    const jo = user("jo");
    noteTimeZone(jo.id, "America/New_York");
    const labels: ToolActivity[] = [];
    const tools = { ctx: ctx(jo), onTool: (a: ToolActivity) => void labels.push(a) };
    await runAssistantTool("save_routine", { name: "Due", instructions: "List what's due today.", schedule: { every: "weekday", time: "08:00" } }, tools);
    const [r] = listRoutines(jo.id);
    expect(r).toMatchObject({ when: "Every weekday at 8:00 AM", timeZone: "America/New_York" });
    expect(labels[0]).toMatchObject({ label: "Set up the routine Due", routineId: r!.id });
    expect((await call("list_routines", {}, ctx(jo, "Claude Code"))).routines).toMatchObject([{ name: "Due", next_run: expect.stringContaining("8:00 AM"), last_run: null }]);
    expect((await call("save_routine", { routine_id: r!.id, paused: true }, ctx(jo))).routine).toMatchObject({ paused: true, next_run: null });
    expect((await call("save_routine", { name: "x", instructions: "y" }, ctx(jo))).error).toContain("time");
    await expect(runAssistantTool("delete_routine", { routine_id: r!.id }, tools)).rejects.toThrow("isn't available");
    expect(await call("delete_routine", { routine_id: r!.id }, ctx(jo, "Claude Code"))).toMatchObject({ ok: true });
    expect(listRoutines(jo.id)).toEqual([]);
  });
});

it("sums an answer up in a line", () => {
  expect(summaryOf("# Hi\n\n1. [x] one `two`\n- [ ] @[Page](/p/1) **bold**\n\n```\ncode\n```\nEnd")).toBe("Hi one two Page bold End");
  expect(summaryOf("a".repeat(500))).toHaveLength(280);
});
