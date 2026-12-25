import { beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FORM, newQuestion, type Answers, type AskedForm, type FormSettings } from "../shared/dbform.ts";
import { filesOf } from "../shared/dbfiles.ts";
import { inboxNotices } from "./actions.ts";
import { createUser, type User } from "./auth.ts";
import { addProperty, addView, copyDatabaseSchema, createDatabase, createRow, deleteProperty, getDatabase, updateView } from "./databases.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { fileIdFrom, readFile, saveFile } from "./files.ts";
import { FormError, forgetLimits, formImage, limitWeb, openForm, submitForm } from "./forms.ts";
import { handleMcp } from "./mcp.ts";
import { createPage, getPage, trashPage } from "./pages.ts";

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const ana = createUser({ email: `fa${stamp}@t.local`, name: `Ana ${stamp}`, password: "password1", role: "owner" });
const ben = createUser({ email: `fb${stamp}@t.local`, name: `Ben ${stamp}`, password: "password1", role: "member" });

async function call(name: string, args: Record<string, unknown>, user: User = ana) {
  const reply = (await handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, { user, origin: "https://kv.test", broadcast: () => {}, editDoc: async () => {} })) as {
    result: { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
  };
  if (reply.result.isError) throw new Error(reply.result.content[0]!.text);
  return reply.result.structuredContent as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** A database with a form over some of its properties. */
function rsvp(over: Partial<FormSettings> = {}, isPrivate = false) {
  const id = createDatabase({ userId: ana.id, title: "Guests", private: isPrivate }).id;
  const coming = addProperty(id, ana.id, { type: "select", name: "Coming?", options: ["Yes", "No"] });
  const diet = addProperty(id, ana.id, { type: "multi_select", name: "Diet", options: ["Vegan", "Nuts"] });
  const host = addProperty(id, ana.id, { type: "person", name: "Host" });
  const secret = addProperty(id, ana.id, { type: "text", name: "Internal note" });
  const [yes, no] = coming.options.map((o) => o.id) as [string, string];
  const view = addView(id, ana.id, {
    type: "form",
    config: {
      form: {
        ...DEFAULT_FORM,
        title: "Party",
        questions: [newQuestion("title", { required: true }), newQuestion(coming.id, { required: true, rules: [{ options: [yes], show: [diet.id] }] }), newQuestion(diet.id, { required: true, max: 1 }), newQuestion(host.id)],
        ...over,
      },
    },
  });
  // A new form never starts on the web: that's a choice of its own.
  if (over.access === "web") updateView(id, view.id, ana.id, { config: { ...view.config, form: { ...view.config.form!, access: "web" } } });
  return { id, view: view.id, coming, diet, host, secret, yes, no };
}
const open = (view: string, user: User | null): AskedForm => {
  const o = openForm(view, user);
  if (o.state !== "open") throw new Error(o.state);
  return o.form;
};
const problemsOf = (fn: () => unknown): FormError => {
  try {
    fn();
  } catch (err) {
    return err as FormError;
  }
  throw new Error("it went through");
};
const send = (view: string, user: User | null, answers: Answers) => submitForm(view, user, answers, {});

beforeEach(forgetLimits);

describe("who a form opens for", () => {
  it("people here, by default, and nobody once it's closed", () => {
    const f = rsvp();
    expect(openForm(f.view, null)).toEqual({ state: "signin" });
    expect(open(f.view, ben)).toMatchObject({ title: "Party", as: { name: ben.name }, submitText: "Submit" });
    expect(() => send(f.view, null, { title: "Zed", [f.coming.id]: f.no })).toThrow(/Sign in/);
    const closed = rsvp({ access: "closed" });
    expect(openForm(closed.view, ana)).toEqual({ state: "closed" });
    expect(openForm(closed.view, ana, true).state).toBe("open");
    expect(openForm(closed.view, null, true)).toEqual({ state: "closed" });
    expect(problemsOf(() => send(closed.view, ana, { title: "A" })).status).toBe(404);
  });

  it("says nothing of the rest of the database", () => {
    const f = rsvp({}, true);
    const text = JSON.stringify(open(f.view, ben));
    expect(text).not.toContain("Internal note");
    expect(text).not.toContain(f.secret.id);
    // Ben can fill it out without being able to open what it's in.
    expect(send(f.view, ben, { title: "Ben", [f.coming.id]: f.no })).toMatchObject({ mine: false });
    expect(Object.keys(getDatabase(f.id, ana.id).values)).toHaveLength(1);
  });

  it("anyone on the web: without names, or questions about people", () => {
    const f = rsvp({ access: "web" });
    const form = open(f.view, null);
    expect(form.as).toBeNull();
    expect(form.questions.map((q) => q.id)).toEqual(["title", f.coming.id, f.diet.id]);
    const { pageId, mine } = send(f.view, null, { title: "Zed", [f.coming.id]: f.no });
    expect(mine).toBe(false);
    expect(getPage(pageId)).toMatchObject({ title: "Zed", created_by: null, updated_by: null });
    // Not even when someone here fills it out.
    expect(open(f.view, ana).as).toBeNull();
    expect(getPage(send(f.view, ana, { title: "Quiet", [f.coming.id]: f.no }).pageId)!.created_by).toBeNull();
  });

  it("not in Trash, and not for another kind of view", () => {
    const f = rsvp({ access: "web" });
    const table = getDatabase(f.id, ana.id).views.find((v) => v.type === "table")!;
    expect(openForm(table.id, ana)).toEqual({ state: "missing" });
    trashPage(f.id, ana.id);
    expect(openForm(f.view, null)).toEqual({ state: "missing" });
    expect(openForm("nope", ana)).toEqual({ state: "missing" });
  });
});

describe("a response", () => {
  it("becomes the respondent's row", () => {
    const f = rsvp();
    const { pageId, mine } = send(f.view, ben, { title: " Ben  I. ", [f.coming.id]: f.yes, [f.diet.id]: [f.diet.options[0]!.id], [f.host.id]: [ana.id] });
    expect(mine).toBe(true);
    expect(getPage(pageId)).toMatchObject({ title: "Ben I.", created_by: ben.id });
    expect(getDatabase(f.id, ana.id).values[pageId]).toMatchObject({ [f.coming.id]: f.yes, [f.diet.id]: [f.diet.options[0]!.id], [f.host.id]: [ana.id] });
  });

  it("answers what's asked, and only that", () => {
    const f = rsvp();
    expect(problemsOf(() => send(f.view, ben, {})).problems).toEqual({ title: expect.any(String), [f.coming.id]: expect.any(String) });
    // Coming shows Diet, which is required then.
    expect(Object.keys(problemsOf(() => send(f.view, ben, { title: "B", [f.coming.id]: f.yes })).problems)).toEqual([f.diet.id]);
    expect(Object.keys(problemsOf(() => send(f.view, ben, { title: "B", [f.coming.id]: "made-up" })).problems)).toEqual([f.coming.id]);
    // Hidden questions' answers and properties the form doesn't ask about are left out.
    const { pageId } = send(f.view, ben, { title: "B", [f.coming.id]: f.no, [f.diet.id]: [f.diet.options[0]!.id], [f.secret.id]: "sneaky" });
    const values = getDatabase(f.id, ana.id).values[pageId]!;
    expect(values[f.diet.id]).toBeUndefined();
    expect(values[f.secret.id]).toBeUndefined();
  });

  it("keeps files with the row, for people who can open it", () => {
    const f = rsvp();
    const files = addProperty(f.id, ana.id, { type: "files", name: "Photo" });
    const v = getDatabase(f.id, ana.id).views.find((x) => x.id === f.view)!;
    updateView(f.id, f.view, ana.id, { config: { ...v.config, form: { ...v.config.form!, questions: [newQuestion(files.id, { required: true })] } } });
    expect(problemsOf(() => submitForm(f.view, ben, {}, {})).problems).toHaveProperty(files.id);
    const { pageId } = submitForm(f.view, ben, {}, { [files.id]: [{ name: "me.png", mime: "image/png", data: new Uint8Array([1, 2, 3]) }] });
    const [file] = filesOf(getDatabase(f.id, ana.id).values[pageId]![files.id]);
    expect(file!.name).toBe("me.png");
    expect([...readFile(fileIdFrom(file!.url)!, ana.id)!.data]).toEqual([1, 2, 3]);
    const big = { name: "big.bin", mime: "application/octet-stream", data: new Uint8Array(10 * 1024 * 1024 + 1) };
    expect(problemsOf(() => submitForm(f.view, ben, {}, { [files.id]: [big] })).problems[files.id]).toMatch(/10 MB/);
  });

  it("tells whoever asked to hear of it, but not the one who sent it", () => {
    const f = rsvp({ notify: [ana.id] });
    const before = inboxNotices(ana.id).length;
    send(f.view, ben, { title: "Ben", [f.coming.id]: f.no });
    expect(inboxNotices(ana.id).length).toBe(before + 1);
    expect(JSON.stringify(inboxNotices(ana.id)[0])).toContain("New response to “Party”");
    send(f.view, ana, { title: "Ana", [f.coming.id]: f.no });
    expect(inboxNotices(ana.id).length).toBe(before + 1);
  });

  it("goes on when a question's property is gone", () => {
    const f = rsvp();
    deleteProperty(f.id, f.coming.id, ana.id);
    expect(open(f.view, ben).questions.map((q) => q.id)).not.toContain(f.coming.id);
    expect(getPage(send(f.view, ben, { title: "Still works", [f.diet.id]: [f.diet.options[0]!.id] }).pageId)!.title).toBe("Still works");
  });

  it("offers only the related rows this person can open", () => {
    const f = rsvp();
    const other = createDatabase({ userId: ana.id, title: "Tables" }).id;
    const shared = createRow(other, ana.id, { title: "Table 1" });
    const rel = addProperty(f.id, ana.id, { type: "relation", name: "Table", config: { databaseId: other } });
    const v = getDatabase(f.id, ana.id).views.find((x) => x.id === f.view)!;
    updateView(f.id, f.view, ana.id, { config: { ...v.config, form: { ...v.config.form!, questions: [newQuestion(rel.id)] } } });
    expect(open(f.view, ben).questions[0]!.choices.map((c) => c.name)).toEqual(["Table 1"]);
    const { pageId } = send(f.view, ben, { [rel.id]: [shared.id] });
    expect(getDatabase(f.id, ana.id).values[pageId]![rel.id]).toEqual([shared.id]);
  });
});

describe("limits on the web", () => {
  it("stops one sender, then the form, then the day's files", () => {
    for (let i = 0; i < 10; i++) limitWeb("f", "1.1.1.1", 0, 1000);
    expect(problemsOf(() => limitWeb("f", "1.1.1.1", 0, 1000)).status).toBe(429);
    limitWeb("f", "2.2.2.2", 0, 1000);
    limitWeb("f", "1.1.1.1", 0, 1000 + 11 * 60_000);
    expect(() => limitWeb("g", "3.3.3.3", 600 * 1024 * 1024, 2000)).toThrow(/a lot of responses/);
  });
});

describe("pictures", () => {
  it("shows a form's own icon and cover, and no other file", () => {
    const f = rsvp({ access: "web" });
    const [mine, other] = ["cover", "other"].map((name) => {
      const id = crypto.randomUUID();
      saveFile({ id, pageId: f.id, userId: ana.id, name: `${name}.png`, mime: "image/png", data: new Uint8Array([1]) });
      return id;
    }) as [string, string];
    const v = getDatabase(f.id, ana.id).views.find((x) => x.id === f.view)!;
    updateView(f.id, f.view, ana.id, { config: { ...v.config, form: { ...v.config.form!, cover: `/api/files/${mine}` } } });
    expect(open(f.view, null).cover).toBe(`/form/${f.view}/image/${mine}`);
    expect(formImage(f.view, mine, null)?.name).toBe("cover.png");
    expect(formImage(f.view, other, null)).toBeNull();
  });
});

describe("form views in their database", () => {
  it("starts with default form structure from /form", () => {
    const id = createDatabase({ userId: ana.id, form: true }).id;
    const db = getDatabase(id, ana.id);
    expect(getPage(id)!.title).toBe("New form");
    expect(db.views.map((v) => [v.name, v.type])).toEqual([["Form builder", "form"], ["Responses", "table"]]);
    expect(db.titleName).toBe("Question 1");
    expect(db.properties.map((p) => [p.name, p.type])).toEqual([["Respondent", "created_by"], ["Question 2", "multi_select"]]);
    expect(open(db.views[0]!.id, ben).questions.map((q) => [q.label, q.max])).toEqual([["Question 1", null], ["Question 2", 1]]);
  });

  it("can't turn into another layout, or be made from one", () => {
    const f = rsvp();
    expect(() => updateView(f.id, f.view, ana.id, { type: "table" })).toThrow(/a form asks questions/);
    const table = getDatabase(f.id, ana.id).views[0]!;
    expect(table.config.form).toBeNull();
    expect(() => updateView(f.id, table.id, ana.id, { type: "form" })).toThrow(/a form asks questions/);
  });

  it("copies with its database, asking the copy's own questions, and off the web", () => {
    const f = rsvp({ access: "web" });
    const to = createPage({ userId: ana.id, title: "Copy" }).id;
    copyDatabaseSchema(f.id, to);
    const copy = getDatabase(to, ana.id);
    const form = copy.views.find((v) => v.type === "form")!.config.form!;
    expect(form.access).toBe("workspace");
    const [coming, diet] = ["Coming?", "Diet"].map((n) => copy.properties.find((p) => p.name === n)!.id) as [string, string];
    expect(form.questions.map((q) => q.id).slice(0, 3)).toEqual(["title", coming, diet]);
    expect(form.questions[1]!.rules[0]!.show).toEqual([diet]);
    const twin = duplicateWithContents(f.id, ana.id);
    const theirs = getDatabase(twin.id, ana.id).views.find((v) => v.type === "form")!;
    expect(theirs.config.form!.access).toBe("workspace");
    expect(open(theirs.id, ben).questions).toHaveLength(4);
  });
});

describe("agents", () => {
  it("make a form, change it and read it back", async () => {
    const id = createDatabase({ userId: ana.id, title: "Signups" }).id;
    addProperty(id, ana.id, { type: "select", name: "Coming?", options: ["Yes", "No"] });
    addProperty(id, ana.id, { type: "text", name: "Why not" });
    addProperty(id, ana.id, { type: "created_time", name: "Sent" });
    const all = await call("create_database_view", { database_id: id, name: "Everything", type: "form" });
    expect(all.view.form.questions.map((q: { property: string }) => q.property)).toEqual(["Name", "Tags", "Coming?", "Why not"]);
    const made = await call("create_database_view", {
      database_id: id,
      name: "RSVP",
      type: "form",
      form: { title: "Party", notify: [ben.email, "me"], questions: [{ property: "Name", required: true }, { property: "coming?", label: "Can you make it?" }, { property: "Why not", long_answer: true, show_if: { property: "Coming?", is: ["No"] } }] },
    });
    expect(made.view.form).toEqual({
      link: `https://kv.test/form/${made.view.id}`,
      title: "Party",
      who_can_answer: "workspace",
      notify: [ben.name, ana.name],
      questions: [{ property: "Name", required: true }, { property: "Coming?", label: "Can you make it?" }, { property: "Why not", long_answer: true, show_if: { property: "Coming?", is: ["No"] } }],
    });
    // Read back, it can be sent again as it is.
    const { link: _link, ...same } = made.view.form;
    const again = await call("update_database_view", { database_id: id, view: "RSVP", form: { ...same, who_can_answer: "closed" } });
    expect(again.view.form).toEqual({ ...made.view.form, who_can_answer: "closed" });
    const renamed = await call("update_database_view", { database_id: id, view: "RSVP", form: { title: "Big party" } });
    expect(renamed.view.form.questions).toHaveLength(3);
  });

  it("are told what a form can't do", async () => {
    const f = rsvp();
    const change = (form: object, view = "Form") => call("update_database_view", { database_id: f.id, view, form });
    await expect(change({ who_can_answer: "web" })).rejects.toThrow(/Only a person/);
    await expect(change({ questions: [{ property: "Nope" }] })).rejects.toThrow(/no property "Nope"/);
    await expect(change({ questions: [{ property: "Diet", show_if: { property: "Coming?", is: ["Yes"] } }] })).rejects.toThrow(/doesn't ask/);
    await expect(change({ questions: [{ property: "Coming?" }, { property: "Diet", show_if: { property: "Coming?", is: ["Maybe"] } }] })).rejects.toThrow(/no option "Maybe"/);
    await expect(change({ colour: "red" })).rejects.toThrow(/unknown form settings/);
    await expect(change({ title: "x" }, "Table")).rejects.toThrow(/for form views/);
    addProperty(f.id, ana.id, { type: "created_time", name: "Sent" });
    await expect(change({ questions: [{ property: "Sent" }] })).rejects.toThrow(/fills itself in/);
  });

  it("don't take a form off the web by changing its words", async () => {
    const f = rsvp({ access: "web" });
    await call("update_database_view", { database_id: f.id, view: "Form", form: { title: "New words" } });
    expect(open(f.view, null).title).toBe("New words");
  });
});
