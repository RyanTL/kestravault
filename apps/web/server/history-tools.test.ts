import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createUser, type User } from "./auth.ts";
import { runTool, type McpContext } from "./mcp.ts";
import { replaceWithMarkdown } from "./markdown.ts";
import { FRAGMENT, clearPendingImport, createPage, docName, getPage, loadDoc, pageText, storeDoc, trashPage, updatePage } from "./pages.ts";
import { ChangeTracker, revertReply } from "./ai-changes.ts";
import { db } from "./db.ts";

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const ana = createUser({ email: `ha${stamp}@t.local`, name: "Ana", password: "password1", role: "owner" });
const ben = createUser({ email: `hb${stamp}@t.local`, name: "Ben", password: "password1", role: "member" });

/** Edits go through storage, as the server's live documents do, so they land in the history. */
const ctx = (user: User = ana, via = "Claude Code"): McpContext => ({
  user,
  origin: "https://kv.test",
  via,
  broadcast: () => {},
  editDoc: async (pageId, who, edit) => {
    const doc = new Y.Doc();
    const data = loadDoc(docName(pageId));
    if (data) Y.applyUpdate(doc, data);
    edit(doc.getXmlFragment(FRAGMENT));
    storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, who.id);
  },
});

async function call(name: string, args: Record<string, unknown>, user?: User) {
  const r = await runTool(name, args, ctx(user));
  if (!r.ok) throw new Error(r.error);
  return r.result as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const tick = () => new Promise((r) => setTimeout(r, 3));
const write = async (id: string, md: string, user: User) => {
  await ctx(user).editDoc(id, user, (f) => replaceWithMarkdown(f, md));
  await tick();
};

/** A page Ana wrote, Ben changed, and Ana changed again. */
async function edited() {
  const page = createPage({ userId: ana.id, title: "Plan" });
  clearPendingImport(page.id, ana.id);
  await write(page.id, "One", ana);
  await write(page.id, "One\n\nTwo", ben);
  await write(page.id, "One\n\nTwo\n\nThree", ana);
  return page;
}

describe("a page's history for agents", () => {
  it("lists what changed and who did it, and reads the page as it was", async () => {
    const page = await edited();
    const { changes } = await call("get_page_history", { page_id: page.id });
    expect(changes.map((c: { by: string; added?: string[] }) => [c.by, c.added])).toEqual([
      ["Ana", ["Three"]],
      ["Ben", ["Two"]],
      ["Ana", ["One"]],
    ]);
    const was = await call("get_page_version", { page_id: page.id, change_id: changes[1].change_id });
    expect(was).toMatchObject({ title: "Plan", markdown: "One" });
    const { changes: one } = await call("get_page_history", { page_id: page.id, change_id: changes[0].change_id });
    expect(one).toHaveLength(1);
    const { changes: since } = await call("get_page_history", { page_id: page.id, since: changes[1].at });
    expect(since).toHaveLength(1);
    await expect(call("get_page_history", { page_id: page.id, since: "last week" })).rejects.toThrow("ISO 8601");
  });

  it("restores a version, asking first when that undoes later changes", async () => {
    const page = await edited();
    const { changes } = await call("get_page_history", { page_id: page.id });
    const asked = await call("restore_page_version", { page_id: page.id, change_id: changes[1].change_id });
    expect(asked).toMatchObject({ restored: false, would_undo: [{ by: "Ana", added: ["Three"] }] });
    expect(pageText(page.id)).toBe("One\n\nTwo\n\nThree");
    await call("restore_page_version", { page_id: page.id, change_id: changes[1].change_id, user_confirmed: true });
    expect(pageText(page.id)).toBe("One");
    const { changes: after } = await call("get_page_history", { page_id: page.id });
    expect(after[0]).toMatchObject({ by: "Claude Code (for Ana)", removed: ["Two", "Three"] });
    // And back again.
    await call("restore_page_version", { page_id: page.id, change_id: after[0].change_id });
    expect(pageText(page.id)).toBe("One\n\nTwo\n\nThree");
  });

  it("keeps other people's private pages, locked pages and other pages' changes out", async () => {
    const page = await edited();
    const { changes } = await call("get_page_history", { page_id: page.id });
    const other = createPage({ userId: ana.id, title: "Other" });
    await expect(call("get_page_version", { page_id: other.id, change_id: changes[0].change_id })).rejects.toThrow("no change");
    updatePage(page.id, ana.id, { aiLocked: true });
    for (const name of ["get_page_history", "restore_page_version", "get_page_version"])
      await expect(call(name, { page_id: page.id, change_id: changes[0].change_id })).rejects.toThrow(/locked/i);
    const secret = createPage({ userId: ana.id, title: "Secret", private: true });
    await expect(call("get_page_history", { page_id: secret.id }, ben)).rejects.toThrow("not found");
  });
});

describe("Trash for agents", () => {
  it("finds a page there and brings it back with its sub-pages", async () => {
    const page = createPage({ userId: ana.id, title: `Lost ${stamp}`, private: true });
    const sub = createPage({ userId: ana.id, title: "Inside", parentId: page.id });
    await expect(call("restore_page", { page_id: page.id })).rejects.toThrow("isn't in Trash");
    trashPage(page.id, ana.id);
    expect((await call("list_trash", { query: "lost" })).pages.map((p: { id: string }) => p.id)).toContain(page.id);
    expect((await call("list_trash", {})).pages.map((p: { id: string }) => p.id)).not.toContain(sub.id);
    expect((await call("list_trash", {}, ben)).pages.map((p: { id: string }) => p.id)).not.toContain(page.id);
    await expect(call("restore_page", { page_id: page.id }, ben)).rejects.toThrow("not found");
    expect((await call("restore_page", { page_id: page.id })).page.id).toBe(page.id);
    expect([getPage(page.id)!.deleted_at, getPage(sub.id)!.deleted_at]).toEqual([null, null]);
  });

  it("can be undone from the chat's reply", async () => {
    const page = createPage({ userId: ana.id, title: "Back and forth" });
    trashPage(page.id, ana.id);
    const [thread, message] = [`t${stamp}`, `m${stamp}`];
    db.prepare("INSERT INTO ai_threads (id, user_id, title, created_at, updated_at) VALUES (?, ?, 'x', 0, 0)").run(thread, ana.id);
    db.prepare("INSERT INTO ai_messages (id, thread_id, seq, role, content, status, created_at, updated_at) VALUES (?, ?, 1, 'assistant', '', 'done', 0, 0)").run(message, thread);
    const tracker = new ChangeTracker(message, ctx());
    tracker.after("restore_page", await runTool("restore_page", { page_id: page.id }, ctx()));
    await tracker.finish();
    const undone = await revertReply(ana.id, message, "before", ctx());
    expect(undone?.pages).toMatchObject([{ id: page.id, created: false }]);
    expect(getPage(page.id)!.deleted_at).not.toBeNull();
  });
});

describe("backlinks for agents", () => {
  it("come with the page, and with their lines", async () => {
    const target = createPage({ userId: ana.id, title: "Hub" });
    const from = createPage({ userId: ana.id, title: "Notes", markdown: `Start at @[Hub](/p/${target.id}), then go on` });
    expect((await call("get_page", { page_id: target.id })).backlinks).toEqual([{ id: from.id, title: "Notes" }]);
    expect((await call("list_backlinks", { page_id: target.id })).backlinks).toMatchObject([{ id: from.id, lines: ["Start at Hub, then go on"] }]);
    updatePage(from.id, ana.id, { aiLocked: true });
    const [locked] = (await call("list_backlinks", { page_id: target.id })).backlinks;
    expect(locked).toMatchObject({ title: "Notes", lockedFromAi: true });
    expect(locked.lines).toBeUndefined();
  });
});
