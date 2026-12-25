import * as Y from "yjs";
import { describe, expect, it, vi } from "vitest";
import { settleMarkdown } from "./actions.ts";
import { createUser, type User } from "./auth.ts";
import { addProperty, createDatabase, createRow } from "./databases.ts";
import { allowForBlock, allowedBlocks, blockData, databasesFor } from "./htmlBlocks.ts";
import { runTool, type McpContext } from "./mcp.ts";
import { FRAGMENT, createPage, docName, getPage, loadDoc, pageText, storeDoc, updatePage } from "./pages.ts";
import { chatSystemFor, htmlPrompt } from "./prompts.ts";

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const ana = createUser({ email: `ha${stamp}@t.local`, name: `Ana ${stamp}`, password: "password1", role: "owner" });
const ben = createUser({ email: `hb${stamp}@t.local`, name: `Ben ${stamp}`, password: "password1", role: "member" });
const broadcast = vi.fn();
async function editDoc(pageId: string, user: User, edit: (fragment: Y.XmlFragment) => void) {
  const doc = new Y.Doc();
  const state = loadDoc(docName(pageId));
  if (state) Y.applyUpdate(doc, state);
  doc.transact(() => edit(doc.getXmlFragment(FRAGMENT)));
  storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, user.id);
  doc.destroy();
}
const ctx = (user: User): McpContext => ({ user, origin: "http://kestra.test", broadcast, editDoc });

const name = `Chores ${stamp}`;
const chores = createDatabase({ userId: ana.id, title: name, parentId: null, private: true } as never);
addProperty(chores.id, ana.id, { name: "Stage", type: "select", options: ["Todo", "Done"] } as never);
addProperty(chores.id, ana.id, { name: "Points", type: "number" } as never);
const other = createDatabase({ userId: ana.id, title: `Other ${stamp}`, parentId: null });
const elsewhere = createRow(other.id, ana.id, { title: "Elsewhere" } as never);

type Row = { id: string; title: string; values: Record<string, unknown> };

describe("a block's live data", () => {
  it("adds, changes and reads rows with values by name, the title's column among them", async () => {
    const added = (await blockData("add", chores.id, { values: { Name: "Sweep", Stage: "Todo", Points: 3 } }, ctx(ana))) as Row;
    expect(added).toMatchObject({ title: "Sweep", values: { Name: "Sweep", Stage: "Todo", Points: 3 } });
    await blockData("add", chores.id, { values: { Name: "Dust", Stage: "Todo", Points: 1 } }, ctx(ana));
    broadcast.mockClear();
    const changed = (await blockData("update", chores.id, { row: added.id, values: { Stage: "Done" } }, ctx(ana))) as Row;
    expect(changed).toMatchObject({ title: "Sweep", values: { Stage: "Done", Points: 3 } });
    expect(broadcast).toHaveBeenCalledWith({ type: "database", pageId: chores.id });
    const rows = (await blockData("rows", chores.id, { filter: { property: "Stage", op: "is", value: "Todo" } }, ctx(ana))) as Row[];
    expect(rows.map((r) => r.title)).toEqual(["Dust"]);
    const sorted = (await blockData("rows", chores.id, { sort: [{ property: "Points", direction: "desc" }] }, ctx(ana))) as Row[];
    expect(sorted.map((r) => r.values.Points)).toEqual([3, 1]);
    expect(await blockData("info", chores.id, {}, ctx(ana))).toEqual({
      id: chores.id,
      title: name,
      titleProperty: "Name",
      properties: [{ name: "Name", type: "title" }, { name: "Tags", type: "multi_select" }, { name: "Stage", type: "select", options: ["Todo", "Done"] }, { name: "Points", type: "number" }],
    });
  });

  it("is only what the person looking at it may open, and only rows of that database", async () => {
    await expect(blockData("rows", chores.id, {}, ctx(ben))).rejects.toThrow("can't open");
    await expect(blockData("add", chores.id, { values: { Name: "No" } }, ctx(ben))).rejects.toThrow("can't open");
    await expect(blockData("update", chores.id, { row: elsewhere.id, values: { Name: "Moved" } }, ctx(ana))).rejects.toThrow("isn't in this database");
    await expect(blockData("rows", elsewhere.id, {}, ctx(ana))).rejects.toThrow("can't open");
    await expect(blockData("delete", chores.id, {}, ctx(ana))).rejects.toThrow("isn't something");
    expect(getPage(elsewhere.id)!.title).toBe("Elsewhere");
  });

  it("still works for the person when the database is locked from AI, which the AI isn't told about", async () => {
    expect(databasesFor(ana, "", `a chart of my ${name.toLowerCase()}`, new Set())).toContain(`"${name}" (${chores.id}), 2 rows: Name [title], Tags [multi_select], Stage [select: Todo | Done], Points [number]`);
    updatePage(chores.id, ana.id, { aiLocked: true });
    expect((await blockData("rows", chores.id, {}, ctx(ana))) as Row[]).toHaveLength(2);
    expect(databasesFor(ana, "", name, new Set([chores.id]))).not.toContain(name);
    expect(() => settleMarkdown(`<html-block reads="${name}">\n<p>\n</html-block>`, ana, new Set([chores.id]))).toThrow("no database called");
    updatePage(chores.id, ana.id, { aiLocked: false });
  });
});

describe("what a person let a block use", () => {
  it("is remembered for them alone, and nothing else is", () => {
    const block = "0cbbfb5d-4b91-4b40-a995-336b8794c47a";
    expect(allowForBlock(ana.id, block, ["net:cdn.example.com", `read:${chores.id}`, "net:*", "all", 3])).toEqual(["net:cdn.example.com", `read:${chores.id}`]);
    allowForBlock(ana.id, block, ["net:cdn.example.com"]);
    expect(allowedBlocks(ana.id)[block]).toHaveLength(2);
    expect(allowedBlocks(ben.id)).toEqual({});
  });
});

describe("agents and HTML blocks", () => {
  it("write one with a database by its title, and read it back with its name and id", async () => {
    const page = createPage({ userId: ana.id, title: "Board" });
    const markdown = `<html-block edits="${name}">\n\`\`\`html\n<title>Board</title>\n<p>Hi</p>\n\`\`\`\n</html-block>`;
    expect(await runTool("replace_page_content", { page_id: page.id, markdown }, ctx(ana))).toMatchObject({ ok: true });
    expect(pageText(page.id)).toContain(`edits="${name} (${chores.id})"`);
    expect(await runTool("replace_page_content", { page_id: page.id, markdown: markdown.replace(name, "Nothing") }, ctx(ana))).toMatchObject({ ok: false, error: expect.stringContaining('no database called "Nothing"') as string });
  });

  it("don't fill the chat's context with its code", () => {
    const page = createPage({ userId: ana.id, title: "Long", markdown: `Words\n\n<html-block name="Big">\n${"<p>zzz</p>\n".repeat(300)}</html-block>` } as never);
    const system = chatSystemFor(ana, "page", page.id, "What's here?");
    expect(system).toContain("Words");
    expect(system).toContain('name="Big"');
    expect(system).not.toContain("zzz");
    expect(htmlPrompt("Make it blue", "<p>", "T", "", "")).toContain("<block>\n<p>\n</block>");
  });
});
