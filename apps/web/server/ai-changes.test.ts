import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { GenerateRequest } from "./ai.ts";
import { ChangesError, keepPage, keepReply, pendingForPage, revertReply } from "./ai-changes.ts";
import { describeToolStart, runAssistantTool } from "./ai-tools.ts";
import { createUser } from "./auth.ts";
import { createDatabase, listProperties, rowValues, createRow } from "./databases.ts";
import { appendMarkdown } from "./markdown.ts";
import type { McpContext } from "./mcp.ts";
import { FRAGMENT, clearPendingImport, createPage, docToMarkdown, getPage, pendingImport } from "./pages.ts";
import { createThread, finishInlineEdit, getThread, recordInlineEdit, settled, startReply } from "./threads.ts";

const stamp = randomUUID().slice(0, 8);
const alice = createUser({ email: `ch${stamp}@t.local`, name: "Alice", password: "password1", role: "owner" });
const bob = createUser({ email: `cb${stamp}@t.local`, name: "Bob", password: "password1", role: "member" });

// Stand-ins for the live collaboration documents.
const docs = new Map<string, Y.Doc>();
const ctx = (user = alice): McpContext => ({
  user,
  origin: "http://localhost",
  broadcast: () => {},
  editDoc: async (pageId, _user, edit) => {
    const doc = docs.get(pageId) ?? new Y.Doc();
    docs.set(pageId, doc);
    doc.transact(() => edit(doc.getXmlFragment(FRAGMENT)));
  },
});
const body = (pageId: string) => docToMarkdown(docs.get(pageId)!).trim();

/** An opened page (live document) with some text. */
function openedPage(title: string, markdown: string) {
  const page = createPage({ userId: alice.id, parentId: null, title, markdown: "" });
  clearPendingImport(page.id, alice.id);
  const doc = new Y.Doc();
  appendMarkdown(doc.getXmlFragment(FRAGMENT), markdown);
  docs.set(page.id, doc);
  return page;
}

/** Run one reply whose "model" calls the given tools in order, then answers. */
async function reply(calls: [string, Record<string, unknown>][]) {
  const t = createThread(alice.id);
  const generate = async (req: GenerateRequest) => {
    for (const [name, args] of calls) await runAssistantTool(name, args, req.workspace!);
    return "Done.";
  };
  const { reply } = startReply({ userId: alice.id, threadId: t.id, content: "Go", system: "", generate, tools: ctx() });
  await settled(t.id);
  return { threadId: t.id, id: reply.id, message: () => getThread(alice.id, t.id)!.messages.at(-1)! };
}

describe("undoing what Kestra AI changed", () => {
  it("restores a rewritten page, then redoes it", async () => {
    const page = openedPage(`Plan ${stamp}`, "Original text");
    const r = await reply([["replace_page_content", { page_id: page.id, markdown: "AI rewrite" }]]);
    expect(body(page.id)).toBe("AI rewrite");
    expect(r.message().changes).toEqual({
      pages: [{ id: page.id, title: page.title, created: false }],
      review: "pending",
    });
    expect(pendingForPage(alice.id, page.id)).toMatchObject({ messageId: r.id, threadId: r.threadId });

    const undone = await revertReply(alice.id, r.id, "before", ctx());
    expect(undone?.review).toBe("undone");
    expect(body(page.id)).toBe("Original text");
    expect(pendingForPage(alice.id, page.id)).toBeNull();

    await revertReply(alice.id, r.id, "after", ctx());
    expect(body(page.id)).toBe("AI rewrite");
    expect(r.message().changes?.review).toBe("kept");
  });

  it("asking again in a chat keeps the earlier reply's changes, which can still be undone", async () => {
    const page = openedPage(`Twice ${stamp}`, "Start");
    const first = await reply([["append_to_page", { page_id: page.id, markdown: "One" }]]);
    expect(first.message().changes?.review).toBe("pending");
    const generate = async (req: GenerateRequest) => {
      await runAssistantTool("append_to_page", { page_id: page.id, markdown: "Two" }, req.workspace!);
      return "Done.";
    };
    startReply({ userId: alice.id, threadId: first.threadId, content: "Again", system: "", generate, tools: ctx() });
    await settled(first.threadId);
    const msgs = getThread(alice.id, first.threadId)!.messages;
    expect(msgs.find((m) => m.id === first.id)?.changes?.review).toBe("kept");
    expect(msgs.at(-1)!.changes?.review).toBe("pending");
    expect(pendingForPage(alice.id, page.id)?.messageId).toBe(msgs.at(-1)!.id);
    keepReply(alice.id, msgs.at(-1)!.id);
    // One Keep on the newest closes the page's banner: nothing older is left waiting.
    expect(pendingForPage(alice.id, page.id)).toBeNull();
  });

  it("Keep on a page's banner keeps every reply still waiting on that page", async () => {
    const page = openedPage(`Banner ${stamp}`, "Start");
    const other = openedPage(`Elsewhere ${stamp}`, "x");
    const a = await reply([["append_to_page", { page_id: page.id, markdown: "A" }]]);
    const b = await reply([["append_to_page", { page_id: page.id, markdown: "B" }]]);
    const c = await reply([["append_to_page", { page_id: other.id, markdown: "C" }]]);
    keepPage(bob.id, page.id); // someone else's Keep touches nothing of Alice's
    expect(pendingForPage(alice.id, page.id)?.messageId).toBe(b.id);
    keepPage(alice.id, page.id);
    expect(pendingForPage(alice.id, page.id)).toBeNull();
    expect(a.message().changes?.review).toBe("kept");
    expect(c.message().changes?.review).toBe("pending");
  });

  it("snapshots a page once per reply, before its first edit", async () => {
    const page = openedPage(`Notes ${stamp}`, "Start");
    const r = await reply([
      ["append_to_page", { page_id: page.id, markdown: "One" }],
      ["append_to_page", { page_id: page.id, markdown: "Two" }],
    ]);
    expect(body(page.id)).toContain("Two");
    await revertReply(alice.id, r.id, "before", ctx());
    expect(body(page.id)).toBe("Start");
  });

  it("asks before undoing over edits made after the reply", async () => {
    const page = openedPage(`Draft ${stamp}`, "Mine");
    const r = await reply([["append_to_page", { page_id: page.id, markdown: "AI line" }]]);
    appendMarkdown(docs.get(page.id)!.getXmlFragment(FRAGMENT), "Typed later");
    await expect(revertReply(alice.id, r.id, "before", ctx())).rejects.toMatchObject({
      status: 409,
      changedSince: [page.title],
    });
    expect(body(page.id)).toContain("Typed later"); // nothing written
    await revertReply(alice.id, r.id, "before", ctx(), true);
    expect(body(page.id)).toBe("Mine");
  });

  it("moves created pages to Trash on undo and back on redo", async () => {
    const r = await reply([["create_page", { title: `Made by AI ${stamp}`, markdown: "Hi" }]]);
    const created = r.message().changes!.pages[0]!;
    expect(created).toMatchObject({ created: true });
    await revertReply(alice.id, r.id, "before", ctx());
    expect(getPage(created.id)?.deleted_at).not.toBeNull();
    await revertReply(alice.id, r.id, "after", ctx());
    expect(getPage(created.id)?.deleted_at).toBeNull();
  });

  it("restores a renamed page and a row's values", async () => {
    const page = openedPage(`Old name ${stamp}`, "x");
    const dbPage = createDatabase({ userId: alice.id, parentId: null, title: `Tasks ${stamp}` });
    const status = listProperties(dbPage.id).find((p) => p.type === "status" || p.type === "select");
    const row = createRow(dbPage.id, alice.id, { title: "Row" });
    const r = await reply([
      ["update_page", { page_id: page.id, title: "New name", icon: "🔥" }],
      ["update_database_row", { row_id: row.id, title: "Renamed row" }],
    ]);
    expect(getPage(page.id)).toMatchObject({ title: "New name", icon: "🔥" });
    await revertReply(alice.id, r.id, "before", ctx());
    expect(getPage(page.id)).toMatchObject({ title: page.title, icon: null });
    expect(getPage(row.id)?.title).toBe("Row");
    if (status) expect(rowValues(row.id, alice.id)[status.id]).toBeUndefined();
  });

  it("puts back every row of a bulk edit", async () => {
    const dbPage = createDatabase({ userId: alice.id, parentId: null, title: `Many ${stamp}` });
    const tags = listProperties(dbPage.id)[0]!;
    const rows = ["A", "B"].map((title) => createRow(dbPage.id, alice.id, { title }));
    const r = await reply([["update_database_rows", { database_id: dbPage.id, row_ids: rows.map((x) => x.id), values: { [tags.name]: ["Soon"] } }]]);
    for (const x of rows) expect(rowValues(x.id, alice.id)[tags.id]).toHaveLength(1);
    await revertReply(alice.id, r.id, "before", ctx());
    for (const x of rows) expect(rowValues(x.id, alice.id)[tags.id]).toBeUndefined();
  });

  it("keeps changes without touching the page, and only for the reply's owner", async () => {
    const page = openedPage(`Keep ${stamp}`, "a");
    const r = await reply([["append_to_page", { page_id: page.id, markdown: "b" }]]);
    expect(() => keepReply(bob.id, r.id)).toThrow(ChangesError);
    await expect(revertReply(bob.id, r.id, "before", ctx(bob))).rejects.toMatchObject({ status: 404 });
    expect(keepReply(alice.id, r.id)?.review).toBe("kept");
    expect(body(page.id)).toContain("b");
  });

  it("restores a page that was never opened (its pending Markdown)", async () => {
    const page = createPage({ userId: alice.id, parentId: null, title: `Imported ${stamp}`, markdown: "Imported note" });
    const r = await reply([["replace_page_content", { page_id: page.id, markdown: "Rewritten" }]]);
    await revertReply(alice.id, r.id, "before", ctx());
    expect(pendingImport(page.id)).toBe("Imported note");
  });

  it("reports no changes for a reply that only read", async () => {
    const page = openedPage(`Read ${stamp}`, "a");
    const r = await reply([["get_page", { page_id: page.id }]]);
    expect(r.message().changes).toBeNull();
    expect(r.message().steps).toHaveLength(1);
  });

  it("names what a step is doing live, without naming pages the user can't open", () => {
    const mine = openedPage(`Visible ${stamp}`, "x");
    const secret = createPage({ userId: bob.id, parentId: null, title: "Bob's diary", markdown: "", private: true });
    expect(describeToolStart("get_page", { page_id: mine.id }, alice.id)).toBe(`Reading ${mine.title}`);
    expect(describeToolStart("append_to_page", { page_id: secret.id }, alice.id)).toBe("Editing a page");
    expect(describeToolStart("search_pages", { query: "plans" }, alice.id)).toBe("Searching pages for “plans”");
  });
});

describe("edits from the Ask AI card", () => {
  it("are saved as a chat whose card undoes them", async () => {
    const page = openedPage(`Inline ${stamp}`, "Original text");
    const { threadId, messageId } = await recordInlineEdit({
      userId: alice.id,
      pageId: page.id,
      request: "Improve writing\n\n> Original text",
      result: "Better text",
      ctx: ctx(),
    });
    // The client applies the edit, then says it reached the server.
    await ctx().editDoc(page.id, alice, (f) => {
      f.delete(0, f.length);
      appendMarkdown(f, "Better text");
    });
    expect(await finishInlineEdit(alice.id, messageId, ctx())).toBe(true);

    const { thread, messages } = getThread(alice.id, threadId)!;
    expect(thread.title).toBe("Improve writing");
    expect(thread.pageId).toBe(page.id);
    expect(messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Improve writing\n\n> Original text"],
      ["assistant", "Better text"],
    ]);
    expect(messages[1]!.changes?.review).toBe("kept");
    expect(pendingForPage(alice.id, page.id)).toBeNull(); // no review banner

    await revertReply(alice.id, messageId, "before", ctx());
    expect(body(page.id)).toBe("Original text");
    await revertReply(alice.id, messageId, "after", ctx());
    expect(body(page.id)).toBe("Better text");
  });

  it("can't be finished by someone else", async () => {
    const page = openedPage(`Inline2 ${stamp}`, "Text");
    const { messageId } = await recordInlineEdit({ userId: alice.id, pageId: page.id, request: "Shorter", result: "T", ctx: ctx() });
    expect(await finishInlineEdit(bob.id, messageId, ctx(bob))).toBe(false);
  });
});
