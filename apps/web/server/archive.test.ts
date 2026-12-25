import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createUser, type User } from "./auth.ts";
import { handleMcp, type McpContext } from "./mcp.ts";
import {
  FRAGMENT,
  aiLockedIds,
  archivePage,
  createPage,
  getPage,
  listVisible,
  searchPages,
  toDto,
  trashPage,
  unarchivePage,
} from "./pages.ts";
import { aiPageContext, chatSystemFor } from "./prompts.ts";

// Archived pages: out of the sidebar list and out of every model-facing path
// (the /mcp tools the built-in chat shares, and the chat's own context), but
// still readable in the app and findable by the app's own search.

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const owner = createUser({ email: `ar${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });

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

const secret = (label: string) => `zq${label}${stamp.replace(/\W/g, "")}`;

let trees = 0;
/** An archived page with a sub-page, each body holding its own secret word. */
function archivedTree() {
  const n = ++trees;
  const parentWord = secret(`aparent${n}x`);
  const childWord = secret(`achild${n}x`);
  const parent = createPage({ userId: owner.id, title: `Old notes ${parentWord}`, markdown: `Archived ${parentWord}` });
  const child = createPage({ userId: owner.id, parentId: parent.id, title: `Old entry ${n}`, markdown: `Archived ${childWord}` });
  archivePage(parent.id, owner.id);
  return { parent, child, parentWord, childWord };
}

describe("archive state", () => {
  it("covers sub-pages and leaves the default page list", () => {
    const { parent, child } = archivedTree();
    expect(toDto(getPage(parent.id)!).archivedAt).toBeTypeOf("number");
    expect(getPage(child.id)!.archived_at).toBe(getPage(parent.id)!.archived_at);
    const live = listVisible(owner.id).map((p) => p.id);
    expect(live).not.toContain(parent.id);
    expect(live).not.toContain(child.id);
    expect(listVisible(owner.id, { archived: "only" }).map((p) => p.id)).toEqual(
      expect.arrayContaining([parent.id, child.id]),
    );
  });

  it("is inherited by a page created under an archived one", () => {
    const { parent } = archivedTree();
    const late = createPage({ userId: owner.id, parentId: parent.id, title: "late" });
    expect(late.archived_at).not.toBeNull();
  });

  it("unarchives the whole subtree, or a sub-page alone at the root", () => {
    const a = archivedTree();
    unarchivePage(a.child.id, owner.id);
    expect(getPage(a.child.id)).toMatchObject({ archived_at: null, parent_id: null });
    expect(getPage(a.parent.id)!.archived_at).not.toBeNull();

    const b = archivedTree();
    unarchivePage(b.parent.id, owner.id);
    expect(getPage(b.parent.id)!.archived_at).toBeNull();
    expect(getPage(b.child.id)).toMatchObject({ archived_at: null, parent_id: b.parent.id });
  });

  it("keeps the archive apart from Trash", () => {
    const { parent } = archivedTree();
    trashPage(parent.id, owner.id);
    expect(listVisible(owner.id, { archived: "only" }).map((p) => p.id)).not.toContain(parent.id);
    expect(listVisible(owner.id, { trash: true }).map((p) => p.id)).toContain(parent.id);
  });
});

describe("search", () => {
  it("finds archived pages in the app, never for AI", () => {
    const { parent, parentWord } = archivedTree();
    expect(searchPages(owner.id, parentWord).map((r) => r.id)).not.toContain(parent.id);
    expect(searchPages(owner.id, parentWord, 20, { withArchived: true }).map((r) => r.id)).toContain(parent.id);
  });
});

describe("MCP tools", () => {
  it("can't find, list or open an archived page", async () => {
    const { parent, child, parentWord } = archivedTree();
    const found = (await tool("search_pages", { query: parentWord })).structuredContent!.results as { id: string }[];
    expect(found.map((r) => r.id)).not.toContain(parent.id);

    const top = (await tool("list_pages", {})).structuredContent!.pages as { id: string }[];
    expect(top.map((p) => p.id)).not.toContain(parent.id);

    for (const id of [parent.id, child.id]) {
      const read = await tool("get_page", { page_id: id });
      expect(read.isError).toBe(true);
      expect(read.content[0]!.text).toContain("not found");
      expect((await tool("append_to_page", { page_id: id, markdown: "x" })).isError).toBe(true);
    }
  });

  it("sees a page again once it's unarchived", async () => {
    const { parent, parentWord } = archivedTree();
    unarchivePage(parent.id, owner.id);
    const read = await tool("get_page", { page_id: parent.id });
    expect(read.isError).toBeFalsy();
    expect(read.structuredContent!.markdown).toContain(parentWord);
  });
});

describe("in-app AI context", () => {
  it("doesn't give the chat an archived page it's looking at", () => {
    const { child, childWord } = archivedTree();
    const context = aiPageContext(owner.id, child.id, aiLockedIds());
    expect(context).toMatchObject({ locked: true });
    expect(context!.text).not.toContain(childWord);
    expect(chatSystemFor(owner, "page", child.id, "what's here?")).not.toContain(childWord);
  });

  it("leaves archived pages out of workspace context", () => {
    const { parentWord, childWord } = archivedTree();
    const open = createPage({ userId: owner.id, title: `Live ${stamp}`, markdown: `notes ${secret("live")}` });
    const system = chatSystemFor(owner, "workspace", open.id, `notes ${parentWord} ${childWord}`);
    expect(system).toContain(secret("live"));
    expect(system).not.toContain(parentWord);
    expect(system).not.toContain(childWord);
  });
});
