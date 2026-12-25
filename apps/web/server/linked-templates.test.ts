import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createUser, type User } from "./auth.ts";
import { handleMcp, type McpContext } from "./mcp.ts";
import { FRAGMENT, createPage, docName, docToMarkdown, getPage, loadDoc, pageText, placeMovedPage, storeDoc, updatePage } from "./pages.ts";
import { addProperty, createDatabase, deleteView, getDatabase, listViews, updateView } from "./databases.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { linkedBlocks } from "./linked-views.ts";
import {
  canOpenTemplateDoc,
  createRowFromTemplate,
  createTemplate,
  deleteTemplate,
  setDefaultTemplate,
  setTemplateBody,
  templateDocName,
  templateMarkdown,
  templatesOf,
  updateTemplate,
} from "./templates.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const owner = createUser({ email: `lo${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });
const member = createUser({ email: `lm${stamp}@t.local`, name: "Member", password: "password1", role: "member" });

// Live documents stand-in: edits land here and are stored, as the collaboration server does.
const docs = new Map<string, Y.Doc>();
const ctx = (user: User = owner): McpContext => ({
  user,
  origin: "https://kv.test",
  broadcast: () => {},
  editDoc: async (pageId, _user, edit) => {
    const doc = docs.get(pageId) ?? new Y.Doc();
    docs.set(pageId, doc);
    edit(doc.getXmlFragment(FRAGMENT));
    storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc);
  },
});

let nextId = 1;
async function call(name: string, args: Record<string, unknown>, user?: User) {
  const reply = (await handleMcp({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }, ctx(user))) as {
    result: { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean };
  };
  if (reply.result.isError) throw new Error(reply.result.content[0]!.text);
  return reply.result.structuredContent as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

async function tasks() {
  const { database } = await call("create_database", {
    title: `Tasks ${nextId}`,
    properties: [
      { name: "Status", type: "status" },
      { name: "Sprint", type: "select", options: ["S1", "S2"] },
      { name: "Assignee", type: "person" },
    ],
  });
  await call("add_database_rows", {
    database_id: database.id,
    rows: [
      { title: "Write spec", values: { Status: "In progress", Sprint: "S1", Assignee: [owner.email] } },
      { title: "Ship it", values: { Status: "Not started", Sprint: "S2" } },
      { title: "Fix bug", values: { Status: "Done", Sprint: "S1", Assignee: [member.email] } },
    ],
  });
  return database as { id: string; title: string };
}

describe("linked views of databases", () => {
  it("shows a database in an HQ page with views of its own", async () => {
    const db = await tasks();
    const { page: hq } = await call("create_page", { title: "HQ", markdown: "## My tasks" });
    const mine = await call("create_linked_database_view", {
      page_id: hq.id,
      database: db.title,
      name: "My tasks",
      type: "table",
      filters: [{ property: "Assignee", op: "contains", value: "me" }],
    });
    expect(mine.view).toMatchObject({ name: "My tasks", type: "table", filters: [{ property: "Assignee", op: "contains", value: "Owner" }] });
    await call("append_to_page", { page_id: hq.id, markdown: "## Current sprint" });
    const sprint = await call("create_linked_database_view", {
      page_id: hq.id,
      database: db.id,
      name: "Current sprint",
      type: "board",
      group_by: "Status",
      filters: [{ property: "Sprint", op: "is", value: "S1" }],
    });
    expect(sprint.linked_view).not.toBe(mine.linked_view);

    // The source keeps its own views; each block has its own.
    expect(listViews(db.id).map((v) => v.name)).toEqual(["Table"]);
    expect(listViews(db.id, mine.linked_view).map((v) => v.name)).toEqual(["My tasks"]);

    // The page body reads them in order, and get_page names their ids.
    expect(pageText(hq.id)).toBe(
      `## My tasks\n\n[Linked view of database: ${db.title}](/p/${db.id})\n\n## Current sprint\n\n[Linked view of database: ${db.title}](/p/${db.id})`,
    );
    const read = await call("get_page", { page_id: hq.id });
    expect(read.linkedViews).toEqual([
      { linked_view: mine.linked_view, database: db.title, database_id: db.id, views: ["My tasks"] },
      { linked_view: sprint.linked_view, database: db.title, database_id: db.id, views: ["Current sprint"] },
    ]);

    // Its views are queried, added to and changed through linked_view.
    const q = await call("query_database", { database_id: db.id, view: "My tasks", linked_view: mine.linked_view });
    expect(q.rows.map((r: { title: string }) => r.title)).toEqual(["Write spec"]);
    await expect(call("query_database", { database_id: db.id, view: "My tasks" })).rejects.toThrow(/no view "My tasks"/);
    await call("create_database_view", { database_id: db.id, linked_view: mine.linked_view, name: "Done", type: "list", filters: [{ property: "Status", op: "is", value: "Done" }] });
    await call("update_database_view", { database_id: db.id, linked_view: mine.linked_view, view: "Done", name: "Finished" });
    const linked = await call("get_database", { database_id: db.id, linked_view: mine.linked_view });
    expect(linked.views.map((v: { name: string }) => v.name)).toEqual(["My tasks", "Finished"]);
    expect(linked.rowCount).toBe(3);
    await call("delete_database_view", { database_id: db.id, linked_view: mine.linked_view, view: "Finished" });
    await expect(call("delete_database_view", { database_id: db.id, linked_view: mine.linked_view, view: "My tasks" })).rejects.toThrow(
      /at least one view/,
    );
    await expect(call("get_database", { database_id: db.id, linked_view: "not-a-real-link-id" })).rejects.toThrow(/no linked view/);

    // The app reads a linked view's views with ?link=.
    expect(getDatabase(db.id, owner.id, { linkId: sprint.linked_view }).views.map((v) => v.name)).toEqual(["Current sprint"]);
  });

  it("starts from the database's first view, and refuses a database page as the host", async () => {
    const db = await tasks();
    const page = createPage({ userId: owner.id, title: "Dash" });
    const r = await call("create_linked_database_view", { page_id: page.id, database: db.id });
    expect(r.view).toMatchObject({ name: "Table", type: "table" });
    await expect(call("create_linked_database_view", { page_id: db.id, database: db.id })).rejects.toThrow(/is a database/);
    await expect(call("create_linked_database_view", { page_id: page.id, database: db.id, colour: "red" })).rejects.toThrow(/unknown setting "colour"/);
  });

  it("follows the source database's permissions", async () => {
    const secret = createDatabase({ userId: owner.id, title: `Secret ${stamp}`, private: true });
    const shared = createPage({ userId: owner.id, title: "Shared HQ" });
    await call("create_linked_database_view", { page_id: shared.id, database: secret.id });
    // The member can open the page but not the database it shows.
    const read = await call("get_page", { page_id: shared.id }, member);
    expect(read.linkedViews[0].database).toBe("(not available)");
    expect(() => getDatabase(secret.id, member.id, { linkId: read.linkedViews[0].linked_view })).toThrow(/not found/);
    await expect(call("create_linked_database_view", { page_id: shared.id, database: secret.id }, member)).rejects.toThrow(/no database/);
  });

  it("isn't mistaken for the database's own block when the database moves", async () => {
    const host = createPage({ userId: owner.id, title: "Host" });
    const db = createDatabase({ userId: owner.id, title: "Inline", parentId: host.id });
    const moved = createPage({ userId: owner.id, title: "Elsewhere" });
    await call("create_linked_database_view", { page_id: host.id, database: db.id });
    updatePage(db.id, owner.id, { parentId: moved.id });
    await placeMovedPage(db.id, host.id, owner.id, (id, edit) => ctx().editDoc(id, owner, edit));
    expect(linkedBlocks(docs.get(host.id)!.getXmlFragment(FRAGMENT))).toHaveLength(1);
  });

  it("gives a duplicated page views of its own", async () => {
    const db = await tasks();
    const page = createPage({ userId: owner.id, title: "Original" });
    const { linked_view } = await call("create_linked_database_view", { page_id: page.id, database: db.id, name: "Mine", type: "table" });
    const copy = duplicateWithContents(page.id, owner.id);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, loadDoc(docName(copy.id))!);
    const [block] = linkedBlocks(doc.getXmlFragment(FRAGMENT));
    expect(block!.linkId).not.toBe(linked_view);
    expect(listViews(db.id, block!.linkId).map((v) => v.name)).toEqual(["Mine"]);
    const view = listViews(db.id, block!.linkId)[0]!;
    updateView(db.id, view.id, owner.id, { name: "Copy's" });
    expect(listViews(db.id, linked_view).map((v) => v.name)).toEqual(["Mine"]);
    // The source's own single view is still its only one.
    expect(() => deleteView(db.id, listViews(db.id)[0]!.id, owner.id)).toThrow(/a database needs at least one view/);
  });

  it("makes a block with no views start from the database's first view", () => {
    const db = createDatabase({ userId: owner.id, title: "Fresh" });
    const views = getDatabase(db.id, owner.id, { linkId: "pasted-block-1234" }).views;
    expect(views.map((v) => ({ name: v.name, linkId: v.linkId }))).toEqual([{ name: "Table", linkId: "pasted-block-1234" }]);
    expect(() => getDatabase(db.id, owner.id, { linkId: "bad id!" })).toThrow(/invalid linked view/);
  });
});

describe("templates for new rows", () => {
  it("are made, listed, used and removed by agents", async () => {
    const db = await tasks();
    const made = await call("create_database_template", {
      database_id: db.id,
      title: "Bug report",
      icon: "🐞",
      values: { Status: "In progress", Sprint: "S2", Assignee: [owner.email] },
      markdown: "## Steps to reproduce\n\n1. \n\n## Expected\n\n## Actual",
      default: true,
    });
    expect(made.template).toMatchObject({
      title: "Bug report",
      icon: "🐞",
      default: true,
      values: { Status: "In progress", Sprint: "S2", Assignee: ["Owner"] },
    });
    expect(made.template.markdown).toContain("## Steps to reproduce");

    const read = await call("get_database", { database_id: db.id });
    expect(read.templates.map((t: { title: string }) => t.title)).toEqual(["Bug report"]);

    const { rows } = await call("add_database_rows", {
      database_id: db.id,
      rows: [
        { template: "Bug report", values: { Sprint: "S1" }, markdown: "Seen on iOS." },
        { title: "Crash on launch", template: "default" },
        { title: "Plain row" },
      ],
    });
    const [fromTemplate, named, plain] = rows as { id: string; title: string }[];
    expect(fromTemplate!.title).toBe("Bug report");
    expect(getPage(fromTemplate!.id)!.icon).toBe("🐞");
    expect(pageText(fromTemplate!.id)).toContain("Sprint: S1");
    expect(pageText(fromTemplate!.id)).toContain("Status: In progress");
    expect(pageText(fromTemplate!.id)).toContain("## Steps to reproduce");
    expect(pageText(fromTemplate!.id)).toMatch(/## Actual\n\nSeen on iOS\.$/);
    expect(named!.title).toBe("Crash on launch");
    expect(pageText(named!.id)).toContain("## Expected");
    expect(getPage(plain!.id)!.icon).toBeNull();
    expect(pageText(plain!.id)).not.toContain("Steps to reproduce");

    await expect(
      call("add_database_rows", { database_id: db.id, rows: [{ title: "x" }, { title: "y", template: "Feature" }] }),
    ).rejects.toThrow(/row 2: no template "Feature". Templates: "Bug report"/);

    const changed = await call("update_database_template", {
      database_id: db.id,
      template: "bug report",
      title: "Bug",
      values: { Assignee: null, Sprint: "S1" },
      markdown: "Describe it.",
      default: false,
    });
    expect(changed.template).toEqual({ id: made.template.id, title: "Bug", icon: "🐞", values: { Status: "In progress", Sprint: "S1" }, markdown: "Describe it." });

    await call("delete_database_template", { database_id: db.id, template: "Bug" });
    expect((await call("get_database", { database_id: db.id })).templates).toBeUndefined();
    await expect(call("add_database_rows", { database_id: db.id, rows: [{ template: "Bug" }] })).rejects.toThrow(/no templates yet/);
    await call("update_database_template", { database_id: db.id, template: "Bug", restore: true });
    expect((await call("get_database", { database_id: db.id })).templates).toHaveLength(1);
  });

  it("back the app's New button: a default, values by id, a body edited live", async () => {
    const db = createDatabase({ userId: owner.id, title: "Notes" });
    const kind = addProperty(db.id, owner.id, { name: "Kind", type: "select", options: [{ id: "", name: "Meeting" }] });
    const meeting = kind.options[0]!.id;
    const t = await createTemplate(db.id, owner, { title: "Meeting notes", values: { [kind.id]: meeting } });
    expect(templatesOf(db.id)).toMatchObject({ templates: [{ id: t.id, title: "Meeting notes", icon: null, values: { [kind.id]: meeting }, position: 1 }], defaultTemplate: null });
    setDefaultTemplate(db.id, owner.id, t.id);
    expect(templatesOf(db.id).defaultTemplate).toBe(t.id);

    // The body is a document of its own, opened by whoever can open the database.
    await setTemplateBody(db.id, t.id, owner, "- [ ] Agenda\n- [ ] Action items");
    expect(templateMarkdown(t.id)).toBe("- [ ] Agenda\n- [ ] Action items");
    expect(canOpenTemplateDoc(templateDocName(t.id), owner.id)).toBe(true);
    expect(canOpenTemplateDoc(templateDocName("nope"), owner.id)).toBe(false);

    const row = createRowFromTemplate(db.id, owner.id, t.id, { title: "Standup", at: "top" });
    expect(getPage(row.id)!.title).toBe("Standup");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, loadDoc(docName(row.id))!);
    expect(docToMarkdown(doc)).toBe("- [ ] Agenda\n- [ ] Action items");
    expect(getDatabase(db.id, owner.id).values[row.id]).toEqual({ [kind.id]: meeting });

    // Values stay checked: an option that's gone drops out of the template.
    expect(() => updateTemplate(db.id, t.id, owner.id, { values: { [kind.id]: "no-such-option" } })).toThrow(/invalid value/);
    deleteTemplate(db.id, t.id, owner.id);
    expect(templatesOf(db.id)).toEqual({ templates: [], defaultTemplate: null });
    expect(() => createRowFromTemplate(db.id, owner.id, t.id, {})).toThrow(/template not found/);
  });

  it("stay private with their database", async () => {
    const secret = createDatabase({ userId: owner.id, title: `Private ${stamp}`, private: true });
    const t = await createTemplate(secret.id, owner, { title: "Mine" });
    expect(canOpenTemplateDoc(templateDocName(t.id), member.id)).toBe(false);
    await expect(createTemplate(secret.id, member, { title: "Theirs" })).rejects.toThrow(/not found/);
    expect(() => createRowFromTemplate(secret.id, member.id, t.id, {})).toThrow(/not found/);
  });
});
