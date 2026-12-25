import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createUser, type User } from "./auth.ts";
import { createDatabase, createRow } from "./databases.ts";
import { handleMcp, type McpContext } from "./mcp.ts";
import {
  FRAGMENT,
  aiLockedIds,
  createPage,
  getPage,
  isAiLocked,
  pageText,
  titleMatches,
  toDto,
  updatePage,
} from "./pages.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { aiPageContext, chatSystemFor } from "./prompts.ts";

// Pages locked from AI: every model-facing path (the /mcp tools the built-in
// chat shares, and the chat's own page and workspace context) sees only titles.

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const owner = createUser({ email: `lo${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });

const ctx = (user: User = owner): McpContext => ({
  user,
  origin: "https://kv.test",
  broadcast: () => {},
  editDoc: async (_pageId, _user, edit) => edit(new Y.Doc().getXmlFragment(FRAGMENT)),
});

let nextId = 1;
async function tool(name: string, args: Record<string, unknown>) {
  const reply = (await handleMcp({ jsonrpc: "2.0", id: nextId++, method: "tools/call", params: { name, arguments: args } }, ctx())) as {
    result: { content: { text: string }[]; structuredContent?: Record<string, any>; isError?: boolean }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  return reply.result;
}
async function call(name: string, args: Record<string, unknown>) {
  const r = await tool(name, args);
  if (r.isError) throw new Error(r.content[0]!.text);
  return r.structuredContent!;
}

/** A word only that page's body holds, so a leak is easy to spot anywhere. */
const secret = (label: string) => `zq${label}${stamp.replace(/\W/g, "")}`;

let trees = 0;
/** A locked page with a sub-page, each body holding its own secret word. */
function lockedTree() {
  const n = ++trees;
  const parentWord = secret(`parent${n}x`);
  const childWord = secret(`child${n}x`);
  const parent = createPage({ userId: owner.id, title: `Diary ${stamp}`, markdown: `Dear diary ${parentWord}` });
  const child = createPage({ userId: owner.id, parentId: parent.id, title: `Entry ${stamp}`, markdown: `Today ${childWord}` });
  updatePage(parent.id, owner.id, { aiLocked: true });
  return { parent, child, parentWord, childWord };
}

describe("lock state", () => {
  it("is inherited by sub-pages and lifted by unlocking", () => {
    const { parent, child } = lockedTree();
    expect(isAiLocked(parent.id)).toBe(true);
    expect(isAiLocked(child.id)).toBe(true);
    expect(aiLockedIds().has(child.id)).toBe(true);
    // Only the page that was locked carries the flag; the child inherits it.
    expect(toDto(getPage(parent.id)!).aiLocked).toBe(true);
    expect(toDto(getPage(child.id)!).aiLocked).toBe(false);

    updatePage(parent.id, owner.id, { aiLocked: false });
    expect(isAiLocked(child.id)).toBe(false);
    expect(aiLockedIds().has(parent.id)).toBe(false);
  });

  it("follows a page moved out from under a locked one", () => {
    const { child } = lockedTree();
    updatePage(child.id, owner.id, { parentId: null });
    expect(isAiLocked(child.id)).toBe(false);
  });

  it("is kept by a duplicate", () => {
    const { parent } = lockedTree();
    expect(isAiLocked(duplicateWithContents(parent.id, owner.id).id)).toBe(true);
  });

  it("matches titles word by word", () => {
    expect(titleMatches("Medical records 2026", "medical 2026")).toBe(true);
    expect(titleMatches("Medical records", "dentist")).toBe(false);
  });
});

describe("MCP tools on locked pages", () => {
  it("search finds a locked page by title only, without a snippet", async () => {
    const { parent, parentWord } = lockedTree();
    const byBody = await call("search_pages", { query: parentWord });
    expect(byBody.results).toEqual([]);
    const byTitle = await call("search_pages", { query: `Diary ${stamp}` });
    const hit = byTitle.results.find((r: { id: string }) => r.id === parent.id);
    expect(hit).toMatchObject({ lockedFromAi: true, snippet: "" });
  });

  it("get_page shows the title, path and sub-page titles but no body", async () => {
    const { parent, child, parentWord, childWord } = lockedTree();
    const page = await call("get_page", { page_id: parent.id });
    expect(page).toMatchObject({ title: `Diary ${stamp}`, lockedFromAi: true, markdown: null });
    expect(page.subpages).toEqual([{ id: child.id, title: `Entry ${stamp}`, isDatabase: false }]);
    expect(JSON.stringify(page)).not.toContain(parentWord);

    const sub = await call("get_page", { page_id: child.id });
    expect(sub).toMatchObject({ lockedFromAi: true, markdown: null });
    expect(JSON.stringify(sub)).not.toContain(childWord);
  });

  it("lists the children of a locked page by title", async () => {
    const { parent, child } = lockedTree();
    const { pages } = await call("list_pages", { parent_id: parent.id });
    expect(pages).toEqual([expect.objectContaining({ id: child.id, lockedFromAi: true })]);
  });

  it("refuses every change to a locked page or its sub-pages", async () => {
    const { parent, child } = lockedTree();
    const attempts: [string, Record<string, unknown>][] = [
      ["append_to_page", { page_id: child.id, markdown: "hi" }],
      ["replace_page_content", { page_id: parent.id, markdown: "hi" }],
      ["update_page", { page_id: child.id, title: "Renamed" }],
      ["update_page", { page_id: child.id, parent_id: null }], // would lift the inherited lock
      ["trash_page", { page_id: parent.id }],
      ["add_comment", { page_id: parent.id, body: "hi" }],
      ["create_page", { title: "Inside", parent_id: parent.id }],
    ];
    for (const [name, args] of attempts) {
      const r = await tool(name, args);
      expect(r.isError, name).toBe(true);
      expect(r.content[0]!.text, name).toContain("locked from AI");
    }
    expect(getPage(child.id)).toMatchObject({ parent_id: parent.id, title: `Entry ${stamp}` });
    expect(getPage(parent.id)!.deleted_at).toBeNull();
  });

  it("can't unlock a page", async () => {
    const { parent } = lockedTree();
    const r = await tool("update_page", { page_id: parent.id, ai_locked: false });
    expect(r.isError).toBe(true);
    expect(isAiLocked(parent.id)).toBe(true);
  });

  it("a locked database lists row titles only and can't be queried", async () => {
    const database = createDatabase({ userId: owner.id, parentId: null, title: `Health ${stamp}` });
    createRow(database.id, owner.id, { title: "Checkup", markdown: secret("row") });
    updatePage(database.id, owner.id, { aiLocked: true });

    const read = await call("get_database", { database_id: database.id });
    expect(read).toMatchObject({ lockedFromAi: true, rowCount: 1, rows: [{ title: "Checkup", lockedFromAi: true }] });
    expect(read.properties).toBeUndefined();
    expect((await tool("query_database", { database_id: database.id })).isError).toBe(true);
    expect((await tool("add_database_rows", { database_id: database.id, rows: [{ title: "x" }] })).isError).toBe(true);
  });

  it("a locked row in an open database keeps its values hidden", async () => {
    const database = createDatabase({ userId: owner.id, parentId: null, title: `Contacts ${stamp}` });
    await call("add_database_property", { database_id: database.id, name: "Note", type: "text" });
    const open = createRow(database.id, owner.id, { title: "Open row", values: {} });
    const hidden = createRow(database.id, owner.id, { title: "Hidden row", values: {} });
    await call("update_database_row", { row_id: open.id, values: { Note: "visible note" } });
    await call("update_database_row", { row_id: hidden.id, values: { Note: secret("value") } });
    updatePage(hidden.id, owner.id, { aiLocked: true });

    const read = await call("get_database", { database_id: database.id });
    expect(read.rows.find((r: { id: string }) => r.id === hidden.id)).toEqual({ id: hidden.id, title: "Hidden row", lockedFromAi: true });
    expect(read.rows.find((r: { id: string }) => r.id === open.id).values).toMatchObject({ Note: "visible note" });

    const q = await call("query_database", { database_id: database.id, filters: [{ property: "Note", op: "contains", value: secret("value") }] });
    expect(q).toMatchObject({ matched: 0, lockedRowsLeftOut: 1 });

    const page = await call("get_page", { page_id: database.id });
    expect(page.markdown).toContain("Hidden row");
    expect(page.markdown).toContain("visible note");
    for (const r of [read, q, page]) expect(JSON.stringify(r)).not.toContain(secret("value"));
    expect((await tool("update_database_row", { row_id: hidden.id, values: { Note: "x" } })).isError).toBe(true);
    // Export (not AI) still has everything.
    expect(pageText(database.id)).toContain(secret("value"));
  });
});

describe("in-app AI context on locked pages", () => {
  it("gives the chat only the current page's title", () => {
    const { child, childWord } = lockedTree();
    const context = aiPageContext(owner.id, child.id, aiLockedIds());
    expect(context).toMatchObject({ locked: true });
    expect(context!.text).not.toContain(childWord);

    const system = chatSystemFor(owner, "page", child.id, "what did I write today?");
    expect(system).toContain(`Entry ${stamp}`);
    expect(system).toContain("locked from AI");
    expect(system).not.toContain(childWord);
  });

  it("leaves locked pages out of workspace context", () => {
    const { parentWord, childWord } = lockedTree();
    const open = createPage({ userId: owner.id, title: `Open ${stamp}`, markdown: `diary notes ${secret("open")}` });
    const system = chatSystemFor(owner, "workspace", open.id, `diary ${parentWord} ${childWord}`);
    expect(system).toContain(secret("open"));
    expect(system).not.toContain(parentWord);
    expect(system).not.toContain(childWord);
  });
});

describe("relations and rollups across a lock", () => {
  async function linked() {
    const { database: salaries } = await call("create_database", {
      title: `Salaries ${stamp}`,
      properties: [{ name: "Amount", type: "number" }],
    });
    await call("add_database_rows", {
      database_id: salaries.id,
      rows: [{ title: "Alice", values: { Amount: 7000 } }, { title: "Bob", values: { Amount: 900 } }],
    });
    const { database: teams } = await call("create_database", {
      title: `Teams ${stamp}`,
      properties: [{ name: "People", type: "relation", relation: { database: salaries.id, two_way: true, synced_property_name: "Team" } }],
    });
    await call("add_database_property", {
      database_id: teams.id,
      name: "Payroll",
      type: "rollup",
      rollup: { relation: "People", property: "Amount", function: "sum" },
    });
    const { rows } = await call("add_database_rows", { database_id: teams.id, rows: [{ title: "Core", values: { People: ["Alice", "Bob"] } }] });
    const alice = (await call("get_database", { database_id: salaries.id })).rows.find((r: { title: string }) => r.title === "Alice");
    return { teams, core: rows[0], alice };
  }

  it("rollups leave out linked rows locked from AI", async () => {
    const { teams, alice } = await linked();
    expect((await call("get_database", { database_id: teams.id })).rows[0].values.Payroll).toBe(7900);
    updatePage(alice.id, owner.id, { aiLocked: true });

    const read = await call("get_database", { database_id: teams.id });
    expect(read.rows[0].values.Payroll).toBe(900);
    const q = await call("query_database", { database_id: teams.id });
    expect(q.rows[0].values.Payroll).toBe(900);
    // On its own: the digits can also turn up inside a random page id.
    for (const r of [read, q]) expect(JSON.stringify(r)).not.toMatch(/(?<![\w-])7900(?![\w-])/);
  });

  it("won't link or unlink a locked row through a two-way relation", async () => {
    const { core, alice } = await linked();
    updatePage(alice.id, owner.id, { aiLocked: true });
    const unlink = await tool("update_database_row", { row_id: core.id, values: { People: { remove: ["Alice"] } } });
    expect(unlink.isError).toBe(true);
    expect(unlink.content[0]!.text).toContain("locked from AI");
    // Links to unlocked rows still change, leaving the locked one alone.
    const ok = await call("update_database_row", { row_id: core.id, values: { People: { remove: ["Bob"] } } });
    expect(ok.title).toBe("Core");
  });
});
