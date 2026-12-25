import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { asAgent, getActivity, listActivity, parseData } from "./activity.ts";
import type { GenerateRequest } from "./ai.ts";
import { createUser, type User } from "./auth.ts";
import { moveBlocks } from "./block-moves.ts";
import {
  addComment,
  blockWith,
  deleteComment,
  editComment,
  inboxComments,
  listComments,
  onCommentsChanged,
  pageReactions,
  react,
  reactToPage,
  resolveComment,
  restoreComments,
} from "./comments.ts";
import { askInThread } from "./comment-ai.ts";
import { db } from "./db.ts";
import { appendMarkdown } from "./markdown.ts";
import { handleMcp, type McpContext } from "./mcp.ts";
import { FRAGMENT, createPage, docName, getPage, loadDoc, pagePost, storeDoc, updatePage, type PageRow } from "./pages.ts";
import { getThread, settled } from "./threads.ts";

const stamp = randomUUID().slice(0, 8);
const alice = createUser({ email: `a${stamp}@cm.local`, name: `Alice ${stamp}`, password: "password1", role: "owner" });
const bob = createUser({ email: `b${stamp}@cm.local`, name: `Bob ${stamp}`, password: "password1", role: "member" });

async function editDoc(pageId: string, user: User, edit: (fragment: Y.XmlFragment) => void) {
  const doc = new Y.Doc();
  const state = loadDoc(docName(pageId));
  if (state) Y.applyUpdate(doc, state);
  doc.transact(() => edit(doc.getXmlFragment(FRAGMENT)));
  storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, user.id);
  doc.destroy();
}
const newPage = async (markdown = "", opts: Partial<Parameters<typeof createPage>[0]> = {}) => {
  const p = createPage({ userId: alice.id, parentId: null, title: "Plans", ...opts });
  if (markdown) await editDoc(p.id, alice, (f) => void appendMarkdown(f, markdown));
  return getPage(p.id)!;
};
const ctx = (user: User): McpContext => ({ user, origin: "https://kv.test", broadcast: () => {}, editDoc });
async function mcp(name: string, args: Record<string, unknown>, user = alice) {
  const r = (await asAgent("Claude Code", () =>
    handleMcp({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, ctx(user)),
  )) as { result: { isError?: boolean; content: { text: string }[]; structuredContent?: Record<string, unknown> } };
  if (r.result.isError) throw new Error(r.result.content[0]!.text);
  return (r.result.structuredContent ?? JSON.parse(r.result.content[0]!.text)) as Record<string, unknown>;
}
/** A model that answers `text` once told to, after running `work`. */
function model(text: string, work?: (req: GenerateRequest) => void) {
  const seen: GenerateRequest[] = [];
  return {
    seen,
    generate: async (req: GenerateRequest) => {
      seen.push(req);
      await Promise.resolve();
      work?.(req);
      req.onDelta(text);
      return text;
    },
  };
}
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(ok()).toBe(true);
};

let page: PageRow;
let events: string[];
beforeEach(async () => {
  page = await newPage("The budget is due Friday.\n\n- pack the **red** bags");
  events = [];
  onCommentsChanged((id) => events.push(id));
});
const list = (user = alice, id = page.id) => listComments(id, user.id);
const add = (body: string, more: Partial<Parameters<typeof addComment>[2]> = {}, user = alice) => addComment(page, user, { body, ...more }).row;
const lastEntry = () => {
  const row = db.prepare("SELECT id FROM page_activity WHERE page_id = ? AND kind = 'comment' ORDER BY rowid DESC LIMIT 1").get(page.id) as { id: string };
  return parseData(getActivity(row.id)!.data)!;
};

describe("threads", () => {
  it("keeps where a thread is on its first comment and answers under it, reopening it", () => {
    const root = add("Is that right?", { blockId: "b1", quote: "due Friday", anchor: "[1,2]" });
    resolveComment(root.id, alice, true);
    expect(list()[0]!.resolvedAt).not.toBeNull();
    const first = add("Yes", { replyTo: root.id, blockId: "zz", quote: "x" }, bob);
    const second = add("Thanks", { replyTo: first.id });
    expect(list().map((c) => [c.body, c.parentId, c.blockId, c.quote, c.anchor, c.resolvedAt])).toEqual([
      ["Is that right?", null, "b1", "due Friday", "[1,2]", null],
      ["Yes", root.id, null, null, null, null],
      ["Thanks", root.id, null, null, null, null],
    ]);
    // Any comment of the thread resolves the whole of it.
    resolveComment(second.id, bob, true);
    expect(list()[0]!.resolvedAt).not.toBeNull();
    expect(events.every((id) => id === page.id)).toBe(true);
    expect(() => add(" ")).toThrow("Write something first.");
    expect(() => add("x", { replyTo: "nope" })).toThrow("deleted");
  });

  it("lets only its writer edit or delete one, and a reply takes a deleted first comment's place", () => {
    const root = add("One", { blockId: "b1", quote: "due Friday" });
    const reply = add("Two", { replyTo: root.id }, bob);
    add("Three", { replyTo: root.id });
    expect(() => editComment(root.id, bob, { body: "no" })).toThrow("Only its writer");
    expect(() => deleteComment(root.id, bob)).toThrow("Only its writer");
    editComment(root.id, alice, { body: "Uno" });
    expect(list()[0]).toMatchObject({ body: "Uno", editedAt: expect.any(Number) });
    deleteComment(root.id, alice);
    expect(list().map((c) => [c.body, c.parentId, c.quote])).toEqual([
      ["Two", null, "due Friday"],
      ["Three", reply.id, null],
    ]);
  });

  it("puts back an edited and a deleted comment from the history", () => {
    const root = add("One", { blockId: "b1", quote: "due Friday" });
    editComment(root.id, alice, { body: "Uno" });
    expect(listActivity(alice.id, { pageId: page.id }).items.some((e) => JSON.stringify(e).includes("Edited a comment"))).toBe(true);
    restoreComments(page.id, lastEntry(), alice.id);
    expect(list()[0]).toMatchObject({ body: "One", editedAt: null });
    deleteComment(root.id, alice);
    expect(list()).toEqual([]);
    restoreComments(page.id, lastEntry(), alice.id);
    expect(list()[0]).toMatchObject({ id: root.id, body: "One", quote: "due Friday", blockId: "b1" });
  });

  it("counts reactions by emoji", () => {
    const root = add("One");
    react(root.id, alice, "👍", true);
    react(root.id, bob, "👍", true);
    react(root.id, bob, "👍", true);
    react(root.id, bob, "❤️", true);
    expect(list()[0]!.reactions).toEqual([
      { emoji: "👍", userIds: [alice.id, bob.id] },
      { emoji: "❤️", userIds: [bob.id] },
    ]);
    react(root.id, alice, "👍", false);
    expect(list()[0]!.reactions[0]).toEqual({ emoji: "👍", userIds: [bob.id] });
    for (const bad of ["", "ok", "👍 yes", "<b>", "7"]) expect(() => react(root.id, alice, bad, true)).toThrow("one emoji");
  });

  it("counts reactions to the page itself, and tells who's looking", () => {
    const told: string[] = [];
    const stop = onCommentsChanged((id) => void told.push(id));
    reactToPage(page, alice, "🎉", true);
    reactToPage(page, bob, "🎉", true);
    reactToPage(page, bob, "🎉", true);
    reactToPage(page, bob, "👀", true);
    reactToPage(page, alice, "🎉", false);
    expect(pageReactions(page.id)).toEqual([
      { emoji: "🎉", userIds: [bob.id] },
      { emoji: "👀", userIds: [bob.id] },
    ]);
    expect(told).toContain(page.id);
    if (typeof stop === "function") (stop as () => void)();
    for (const bad of ["", "ok", "👍 yes", "7"]) expect(() => reactToPage(page, alice, bad, true)).toThrow("one emoji");
  });

  it("gives a page's text as a post, cut at a line when it's long", async () => {
    expect(pagePost(page.id, alice.id)).toMatchObject({ more: false, markdown: expect.stringContaining("**red** bags") });
    const long = await newPage(Array.from({ length: 400 }, (_, i) => `Line ${i} ${"word ".repeat(12)}`).join("\n\n"));
    const post = pagePost(long.id, alice.id);
    expect(post.more).toBe(true);
    expect(post.markdown.length).toBeLessThanOrEqual(16_100);
    expect(post.markdown).toMatch(/^Line 0 [\s\S]*word\s*$/);
  });

  it("stays out of a private page's comments", async () => {
    const secret = await newPage("mine", { private: true } as never);
    db.prepare("UPDATE pages SET private_owner = ? WHERE id = ?").run(alice.id, secret.id);
    const { row } = addComment(getPage(secret.id)!, alice, { body: "note" });
    for (const fn of [() => resolveComment(row.id, bob, true), () => react(row.id, bob, "👍", true), () => deleteComment(row.id, bob)]) expect(fn).toThrow("not found");
    expect(inboxComments(bob.id).some((c) => c.id === row.id)).toBe(false);
  });

  it("goes with its block to another page", async () => {
    const other = await newPage("start");
    const block = blockWith(page.id, "pack the red bags")!;
    const root = add("Which?", { blockId: block, quote: "red" });
    add("Mine", { replyTo: root.id }, bob);
    add("Stays");
    await moveBlocks(page, other, [block], alice, editDoc);
    expect(list().map((c) => c.body)).toEqual(["Stays"]);
    expect(list(alice, other.id).map((c) => c.body)).toEqual(["Which?", "Mine"]);
  });
});

describe("mentions", () => {
  it("keeps who's mentioned, for the thread and the Inbox", () => {
    const { row } = addComment(page, alice, { bodyMd: `Ask @[x](user:${bob.id}) \\@ noon` });
    expect(list()[0]).toMatchObject({ body: `Ask @${bob.name} @ noon`, bodyMd: `Ask @[${bob.name}](user:${bob.id}) \\@ noon` });
    const reply = add("Sure", { replyTo: row.id }, alice);
    const inbox = inboxComments(bob.id);
    expect(inbox.find((c) => c.id === row.id)).toMatchObject({ mentionsYou: true, reply: false });
    expect(inbox.find((c) => c.id === reply.id)).toMatchObject({ mentionsYou: false, reply: true });
    expect(inboxComments(alice.id).some((c) => c.id === row.id)).toBe(false);
  });
});

describe("Kestra AI in a thread", () => {
  const ask = (text: string, m: ReturnType<typeof model>, more: Partial<Parameters<typeof addComment>[2]> = {}, user = alice) => {
    const { row, mentionsAi } = addComment(getPage(page.id)!, user, { bodyMd: `@[Kestra AI](user:kestra-ai) ${text}`, ...more });
    expect(mentionsAi).toBe(true);
    return { row, res: askInThread({ user, comment: row, ctx: ctx(user), generate: m.generate as never }) };
  };

  it("answers under the comment, and goes on in the same chat", async () => {
    const m = model("Moved to **Monday**.");
    const { row, res } = ask("is it late?", m, { blockId: "b1", quote: "due Friday" });
    expect(res).toEqual({});
    expect(list()[1]).toMatchObject({ parentId: row.id, via: "Kestra AI", body: "", ai: { status: "streaming" } });
    await until(() => list()[1]!.body !== "");
    const answer = list()[1]!;
    expect(answer).toMatchObject({ body: "Moved to Monday.", bodyMd: "Moved to **Monday**.", ai: { status: "done", threadId: expect.any(String) } });
    expect(m.seen[0]!.messages.at(-1)!.content).toContain("due Friday");
    expect(m.seen[0]!.system).toContain("posted in that comment's thread");
    // Bob sees the answer, not whose chat it is.
    expect(list(bob)[1]!.ai).toEqual({ status: "done", current: null, error: null });
    expect(inboxComments(alice.id).some((c) => c.id === answer.id)).toBe(true);
    // It's nobody's to reword.
    expect(() => editComment(answer.id, alice, { body: "x" })).toThrow("Only its writer");

    add("Bob here", { replyTo: row.id }, bob);
    const again = model("Yes.");
    ask("sure?", again, { replyTo: row.id });
    await until(() => list().length === 5 && list()[4]!.body !== "");
    expect(list()[4]!.ai!.threadId).toBe(answer.ai!.threadId);
    expect(again.seen[0]!.system).toContain(`${bob.name}: Bob here`);
    expect(getThread(alice.id, answer.ai!.threadId!)!.messages).toHaveLength(4);
    // Bob asking gets a chat of Bob's own.
    const his = model("Hi Bob.");
    ask("and me?", his, { replyTo: row.id }, bob);
    await until(() => list(bob).at(-1)!.body !== "");
    expect(list(bob).at(-1)!.ai!.threadId).not.toBe(answer.ai!.threadId);
    await settled(answer.ai!.threadId!);
  });

  it("says why it can't on a page it isn't let into", () => {
    updatePage(page.id, alice.id, { aiLocked: true });
    expect(ask("hi", model("no")).res.error).toContain("locked from AI");
    updatePage(page.id, alice.id, { aiLocked: false });
    db.prepare("UPDATE pages SET archived_at = 1 WHERE id = ?").run(page.id);
    expect(ask("hi", model("no")).res.error).toContain("archived");
  });
});

describe("over MCP", () => {
  it("comments on text, answers, resolves, reacts and reads it all back", async () => {
    const on = (await mcp("add_comment", { page_id: page.id, body: `@[b](user:${bob.email}) check a\\b`, quote: "the red bags" })) as { id: string };
    expect(list()[0]).toMatchObject({ via: "Claude Code", quote: "the red bags", blockId: blockWith(page.id, "pack"), body: `@${bob.name} check a\\b` });
    await expect(mcp("add_comment", { page_id: page.id, body: "x", quote: "Friday. pack" })).rejects.toThrow("isn't in one block");
    await mcp("add_comment", { page_id: page.id, body: "Done", reply_to: on.id }, bob);
    await mcp("update_comment", { comment_id: on.id, add_reaction: "🎉", body: "check it" });
    expect(((await mcp("get_page", { page_id: page.id })) as { open_comments: number }).open_comments).toBe(1);
    const read = (await mcp("list_comments", { page_id: page.id })) as { threads: Record<string, unknown>[] };
    expect(read.threads).toHaveLength(1);
    expect(read.threads[0]).toMatchObject({
      id: on.id, mine: true, edited: true, body: "check it", on: "the red bags",
      reactions: [{ emoji: "🎉", by: [alice.name] }],
      replies: [{ body: "Done", by: `Claude Code (for ${bob.name})` }],
    });
    await mcp("update_comment", { comment_id: on.id, resolved: true }, bob);
    expect(await mcp("list_comments", { page_id: page.id })).toMatchObject({ threads: [] });
    expect(await mcp("list_comments", { page_id: page.id, include_resolved: true })).toMatchObject({ threads: [{ resolved: true }] });
    await expect(mcp("update_comment", { comment_id: on.id })).rejects.toThrow("nothing to change");
    await expect(mcp("delete_comment", { comment_id: on.id }, bob)).rejects.toThrow("Only its writer");
    await mcp("delete_comment", { comment_id: on.id });
    expect(list().map((c) => c.body)).toEqual(["Done"]);
    reactToPage(page, bob, "🚀", true);
    expect(await mcp("list_comments", { page_id: page.id })).toMatchObject({ page: { reactions: [{ emoji: "🚀", by: [bob.name] }] } });
  });

  it("doesn't start Kestra AI, and keeps out of a page locked from AI", async () => {
    await mcp("add_comment", { page_id: page.id, body: "@[Kestra AI](user:kestra-ai) hello" });
    expect(list()).toHaveLength(1);
    const { id } = list()[0]!;
    updatePage(page.id, alice.id, { aiLocked: true });
    for (const [tool, args] of [
      ["list_comments", { page_id: page.id }],
      ["add_comment", { page_id: page.id, body: "x" }],
      ["update_comment", { comment_id: id, resolved: true }],
      ["delete_comment", { comment_id: id }],
    ] as const)
      await expect(mcp(tool, args)).rejects.toThrow(/locked/i);
  });
});
