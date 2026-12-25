import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import type { Step } from "../shared/actions.ts";
import { cleanSteps, readSteps } from "../shared/actions.ts";
import { mapButtons, parsePage, withoutTags } from "../shared/markdown.ts";
import { inboxNotices, runSteps, settleMarkdown } from "./actions.ts";
import { createUser } from "./auth.ts";
import { addProperty, createDatabase, createRow, getDatabase, storedRowValues } from "./databases.ts";
import { replaceWithMarkdown } from "./markdown.ts";
import { FRAGMENT, createPage, docToMarkdown, getPage, mentionNotices, pageText, pendingImport } from "./pages.ts";
import { noteTimeZone } from "./routines.ts";
import { createTemplate, updateTemplate } from "./templates.ts";

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const ana = createUser({ email: `aa${stamp}@t.local`, name: `Ana ${stamp}`, password: "password1", role: "owner" });
const ben = createUser({ email: `ab${stamp}@t.local`, name: `Ben ${stamp}`, password: "password1", role: "member" });

const NOW = "2026-12-23T12:30";
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-12-23T17:30:00Z")); // 12:30 in New York
  noteTimeZone(ana.id, "America/New_York");
});
afterAll(() => vi.useRealTimers());

const tasks = createDatabase({ userId: ana.id, title: `Tasks ${stamp}`, parentId: null });
const prop = (name: string, type: string, extra: object = {}) => addProperty(tasks.id, ana.id, { name, type, ...extra } as never);
const status = prop("Stage", "select", { options: ["Todo", "Done"] });
const tags = prop("Colors", "multi_select", { options: ["Red", "Blue"] });
const points = prop("Points", "number");
const due = prop("Due", "date");
const who = prop("Who", "person");
const note = prop("Note", "text");
const ok = prop("Ready", "checkbox");
const option = (p: typeof status, name: string) => p.options.find((o) => o.name === name)!.id;
const made = createPage({ userId: ben.id, title: "Board" });
const run = (steps: Step[], pageId = made.id, user = ana) => runSteps(steps, user, { pageId, now: NOW });
const values = (id: string) => storedRowValues(id);

describe("a button's steps on the server", () => {
  it("add a page with values the click fills in", async () => {
    const { added, done, changed } = await run([
      {
        do: "add_page",
        database: tasks.id,
        values: {
          title: "Standup @[Today](date:today) by @[Me](user:me)",
          [status.id]: option(status, "Todo"),
          [due.id]: "tomorrow",
          [who.id]: ["me", "creator"],
          [note.id]: "From @[This page](/p/this) at @[Now](date:now)",
          [points.id]: { formula: "2 + 3" },
        },
      },
    ]);
    expect(done.added).toBe(1);
    expect(changed).toEqual([tasks.id]);
    const row = getPage(added!)!;
    expect(row.title).toBe(`Standup @December 23, 2026 by @${ana.name}`);
    expect(row.title_md).toContain("(date:2026-12-23)");
    expect(row.title_md).toContain(`(user:${ana.id})`);
    expect(values(added!)).toEqual({ [status.id]: option(status, "Todo"), [due.id]: "2026-12-24", [who.id]: [ana.id, ben.id], [note.id]: "From Board at @December 23, 2026 12:30 PM", [points.id]: 5 });
  });

  it("start a new page from a template", async () => {
    const t = await createTemplate(tasks.id, ana, { title: "Bug" } as never);
    updateTemplate(tasks.id, t.id, ana.id, { values: { [points.id]: 8 } } as never);
    const { added } = await run([{ do: "add_page", database: tasks.id, template: t.id, values: { title: "" } }]);
    expect(getPage(added!)!.title).toBe("Bug");
    expect(values(added!)[points.id]).toBe(8);
  });

  it("edit the pages a filter finds, adding, removing, working out and clearing", async () => {
    const row = (title: string, v: Record<string, unknown>) => createRow(tasks.id, ana.id, { title, values: v }).id;
    const a = row("Edit A", { [status.id]: option(status, "Todo"), [tags.id]: [option(tags, "Red")], [points.id]: 1, [note.id]: "x" });
    const b = row("Edit B", { [status.id]: option(status, "Done"), [points.id]: 5 });
    const { done } = await run([
      {
        do: "edit_pages",
        database: tasks.id,
        which: { mode: "and", items: [{ propertyId: "title", op: "contains", value: "Edit" }, { propertyId: status.id, op: "is", value: option(status, "Todo") }] },
        values: { [status.id]: option(status, "Done"), [tags.id]: { add: [option(tags, "Blue")] }, [points.id]: { formula: 'prop("Points") + 1' }, [note.id]: null, [ok.id]: { toggle: true }, title: { formula: 'prop("Name") + "!"' } },
      },
    ]);
    expect(done.edited).toBe(1);
    expect(getPage(a)!.title).toBe("Edit A!");
    expect(values(a)).toEqual({ [status.id]: option(status, "Done"), [tags.id]: [option(tags, "Red"), option(tags, "Blue")], [points.id]: 2, [ok.id]: true });
    expect(values(b)[points.id]).toBe(5);
    // On the page itself.
    await run([{ do: "edit_pages", database: tasks.id, which: "this", values: { [tags.id]: { remove: [option(tags, "Red")] }, [ok.id]: { toggle: true } } }], a);
    expect(values(a)[tags.id]).toEqual([option(tags, "Blue")]);
    expect(values(a)[ok.id]).toBeUndefined();
    await expect(run([{ do: "edit_pages", database: tasks.id, which: "this", values: { [points.id]: 1 } }])).rejects.toThrow(/This page isn't in the database/);
  });

  it("change nothing when a formula can't be worked out", async () => {
    const a = createRow(tasks.id, ana.id, { title: "Whole", values: { [points.id]: 1 } }).id;
    const step = { do: "edit_pages", database: tasks.id, which: "all", values: { [points.id]: 9, [status.id]: { formula: '"Nope"' } } } as Step;
    await expect(run([step])).rejects.toThrow('"Stage" has no option "Nope"');
    expect(values(a)[points.id]).toBe(1);
  });

  it("use variables, worked out from the page the button is on", async () => {
    const a = createRow(tasks.id, ana.id, { title: "Source", values: { [points.id]: 4 } }).id;
    const { added, vars } = await run(
      [
        { do: "variables", variables: [{ name: "Twice", value: { formula: 'prop("Points") * 2' } }, { name: "Who", value: "by @[Me](user:me)" }] },
        { do: "add_page", database: tasks.id, values: { title: "@[Twice](var:Twice) points @[Who](var:Who)", [points.id]: { formula: 'prop("Twice") + 1' } } },
      ],
      a,
    );
    expect(vars).toEqual({ Twice: 8, Who: `by @${ana.name}` });
    expect(getPage(added!)!.title).toBe(`8 points by @${ana.name}`);
    expect(values(added!)[points.id]).toBe(9);
  });

  it("tell people, but only those who can open the page", async () => {
    const mine = createPage({ userId: ana.id, title: "Secret", private: true });
    expect((await run([{ do: "notify", people: [ben.id, "me"], message: "Look at @[This page](/p/this)" }], mine.id)).done.notified).toBe(1);
    expect(inboxNotices(ben.id)).toEqual([]);
    await run([{ do: "notify", people: ["creator"], message: "Done @[Today](date:today)" }]);
    expect(inboxNotices(ben.id)).toMatchObject([{ kind: "notice", pageTitle: "Board", body: "Done @December 23, 2026", userId: ana.id }]);
  });

  it("send a webhook to a public address only", async () => {
    const a = createRow(tasks.id, ana.id, { title: "Hook", values: { [status.id]: option(status, "Done"), [who.id]: [ben.id] } }).id;
    const sent: { url: string; body: unknown; headers: unknown }[] = [];
    const deps = {
      lookup: async (h: string) => [{ address: h === "inside.test" ? "10.0.0.4" : "93.184.216.34" }],
      fetch: async (url: URL, _address: string, want?: { post?: { body: string; headers: object } }) => {
        sent.push({ url: url.href, body: JSON.parse(want!.post!.body), headers: want!.post!.headers });
        return { status: url.pathname === "/bad" ? 500 : 204, location: null, body: new Uint8Array() };
      },
    };
    const hook = (url: string) => runSteps([{ do: "webhook", url, headers: { "X-Key": "k" } }], ana, { pageId: a, now: NOW, origin: "https://kv.test" }, deps);
    await hook("https://hooks.test/in");
    expect(sent[0]).toMatchObject({ url: "https://hooks.test/in", headers: { "X-Key": "k" }, body: { page: { title: "Hook", url: `https://kv.test/p/${a}`, properties: { Stage: "Done", Who: [ben.name] } } } });
    await expect(hook("https://hooks.test/bad")).rejects.toThrow("answered with an error (500)");
    await expect(hook("http://inside.test/x")).rejects.toThrow("private network");
    await expect(hook("http://localhost/x")).rejects.toThrow("private network");
    process.env.KV_WEBHOOK_HOSTS = "inside.test";
    await hook("http://inside.test/x");
    delete process.env.KV_WEBHOOK_HOSTS;
    expect(sent).toHaveLength(3);
  });

  it("do no more than whoever clicked could", async () => {
    const hidden = createDatabase({ userId: ana.id, title: "Mine", parentId: null, private: true } as never);
    await expect(run([{ do: "add_page", database: hidden.id, values: {} }], made.id, ben)).rejects.toThrow("don't have access");
    const secret = createPage({ userId: ana.id, title: "x", private: true });
    await expect(run([], secret.id, ben)).rejects.toThrow("page not found");
  });
});

const doc = (md: string) => {
  const d = new Y.Doc();
  replaceWithMarkdown(d.getXmlFragment(FRAGMENT), md);
  return d;
};
const stepsIn = (md: string) => {
  let steps: unknown[] = [];
  mapButtons(md, (json) => (steps = JSON.parse(json || "[]") as unknown[]));
  return steps;
};
const button = (steps: unknown[], attrs = "") => `<button${attrs}>\nLog it\n\n\`\`\`json\n${JSON.stringify(steps)}\n\`\`\`\n</button>`;

describe("a button as Markdown", () => {
  it("is written by name, kept by id and read back by name", () => {
    const wrote = settleMarkdown(
      button(
        [
          { do: "add_page", database: tasks.title, values: { Name: "Log @[Today](date:today)", stage: "Done", Who: ["me", ben.email], Due: "today", Points: { formula: "1" } } },
          { do: "edit_pages", database: tasks.id, which: { mode: "and", items: [{ property: "Stage", op: "is", value: "Todo" }] }, values: { Colors: { add: ["Red"] } } },
          { do: "notify", people: [ben.name], message: "Hi" },
          { do: "open", page: "new" },
        ],
        ' icon="📋" style="tint" effect="confetti"',
      ),
      ana,
    );
    const [block] = parsePage(wrote);
    expect(block).toMatchObject({ type: "button", props: { label: "Log it", icon: "📋", style: "tint", effect: "confetti" } });
    expect(readSteps(block!.props!.actions)).toEqual([
      { do: "add_page", database: tasks.id, values: { title: "Log @[Today](date:today)", [status.id]: option(status, "Done"), [who.id]: ["me", ben.id], [due.id]: "today", [points.id]: { formula: "1" } } },
      { do: "edit_pages", database: tasks.id, which: { mode: "and", items: [{ propertyId: status.id, op: "is", value: option(status, "Todo") }] }, values: { [tags.id]: { add: [option(tags, "Red")] } } },
      { do: "notify", people: [ben.id], message: "Hi" },
      { do: "open", page: "new" },
    ]);
    const read = docToMarkdown(doc(wrote), made.id);
    expect(stepsIn(read)).toEqual([
      { do: "add_page", database: tasks.id, database_title: tasks.title, values: { Name: "Log @[Today](date:today)", Stage: "Done", Who: ["me", ben.name], Due: "today", Points: { formula: "1" } } },
      { do: "edit_pages", database: tasks.id, database_title: tasks.title, which: { mode: "and", items: [{ property: "Stage", op: "is", value: "Todo" }] }, values: { Colors: { add: ["Red"] } } },
      { do: "notify", people: [ben.name], message: "Hi" },
      { do: "open", page: "new" },
    ]);
    // Read, sent back unchanged, it's the same button.
    expect(docToMarkdown(doc(settleMarkdown(read, ana)), made.id)).toBe(read);
  });

  it("holds blocks to insert, tags and code among them", () => {
    const inside = "## Notes @[Today](date:today)\n\n- [ ] One\n\n```\ncode\n```\n\n<callout icon=\"💡\">\nTip\n</callout>";
    const md = settleMarkdown(button([{ do: "insert_blocks", where: "above", markdown: inside }]), ana);
    const [block, ...rest] = parsePage(`Before\n\n${md}\n\nAfter`).slice(1);
    expect(readSteps(block!.props!.actions)).toEqual([{ do: "insert_blocks", where: "above", markdown: inside }]);
    expect(rest).toMatchObject([{ type: "paragraph", text: "After" }]);
  });

  it("settles today and me outside a button right away", () => {
    expect(settleMarkdown("Due @[Today](date:today) for @[Me](user:me)", ana)).toBe(`Due @[Today](date:2026-12-23) for @[Me](user:${ana.id})`);
  });

  it("says what's wrong with one an agent wrote", () => {
    const bad = (steps: unknown[]) => () => settleMarkdown(button(steps), ana);
    expect(() => settleMarkdown("<button>\nGo\n\n```json\n[{]\n```\n</button>", ana)).toThrow('the button "Go" can\'t be saved: its steps aren\'t valid JSON');
    expect(bad([{ do: "fly" }])).toThrow('"fly" isn\'t a step; steps are insert_blocks');
    expect(bad([{ do: "add_page", database: "Nowhere" }])).toThrow("there's no database called \"Nowhere\"");
    expect(bad([{ do: "add_page", database: tasks.id, values: { Wat: 1 } }])).toThrow('no property "Wat"');
    expect(bad([{ do: "edit_pages", database: tasks.id, which: { items: [{ property: "Stage", op: "like", value: "x" }] }, values: {} }])).toThrow('"like" isn\'t a condition for "Stage"');
  });

  it("isn't what the page says or whom it mentions", () => {
    const md = button([{ do: "notify", people: [ben.id], message: `Hey @[Ben](user:${ben.id})` }]);
    expect(withoutTags(`Top\n\n${md}`)).toBe("Top\n\nLog it");
    const before = mentionNotices(ben.id).length;
    createPage({ userId: ana.id, title: "With a button", markdown: md });
    expect(mentionNotices(ben.id)).toHaveLength(before);
  });

  it("reads by name on a page nobody opened yet", () => {
    const md = settleMarkdown(button([{ do: "add_page", database: tasks.id, values: { Stage: "Todo" } }]), ana);
    const page = createPage({ userId: ana.id, title: "Fresh", markdown: md });
    expect(pageText(page.id)).toContain('"values":{"Stage":"Todo"}');
    expect(pendingImport(page.id)).toContain(status.id);
  });

  it("keeps names from readers of a page that's less private than the database", () => {
    const hidden = createDatabase({ userId: ana.id, title: "Hidden plans", parentId: null, private: true } as never);
    const read = docToMarkdown(doc(settleMarkdown(button([{ do: "add_page", database: hidden.id, values: { Name: "x" } }]), ana)), made.id);
    expect(read).not.toContain("Hidden plans");
    expect(getDatabase(hidden.id, ana.id).id).toBe(hidden.id);
  });

  it("reads only what a step can hold", () => {
    expect(cleanSteps([{ do: "add_page", database: 4, values: { a: { b: 1 }, c: "x" } }, null, { do: "nope" }, { do: "open", url: " https://a.b " }])).toEqual([
      { do: "add_page", database: "4", values: { c: "x" } },
      { do: "open", url: "https://a.b" },
    ]);
  });
});
