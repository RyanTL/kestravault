import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { recordEdit } from "./activity.ts";
import { createUser, type User } from "./auth.ts";
import { blockLastEdit, moveBlocks } from "./block-moves.ts";
import { addView, createDatabase, createLink, listViews } from "./databases.ts";
import { db } from "./db.ts";
import { readFile, saveFile } from "./files.ts";
import { appendMarkdown, appendPageBlock } from "./markdown.ts";
import { FRAGMENT, createPage, docName, getPage, loadDoc, storeDoc } from "./pages.ts";

const stamp = randomUUID().slice(0, 8);
const alice = createUser({ email: `a${stamp}@mv.local`, name: "Alice", password: "password1", role: "owner" });
const bob = createUser({ email: `b${stamp}@mv.local`, name: "Bob", password: "password1", role: "member" });

/** The collaboration server's editDoc, on the stored document. */
async function editDoc(pageId: string, user: User, edit: (fragment: Y.XmlFragment) => void) {
  const doc = new Y.Doc();
  const state = loadDoc(docName(pageId));
  if (state) Y.applyUpdate(doc, state);
  doc.transact(() => edit(doc.getXmlFragment(FRAGMENT)));
  storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, user.id);
  doc.destroy();
}
const textOf = (id: string) => (db.prepare("SELECT text FROM pages WHERE id = ?").get(id) as { text: string }).text;
const page = async (markdown: string, opts: Partial<Parameters<typeof createPage>[0]> = {}) => {
  const p = createPage({ userId: alice.id, parentId: null, title: "P", ...opts });
  if (markdown) await editDoc(p.id, alice, (f) => void appendMarkdown(f, markdown));
  return getPage(p.id)!;
};
function docOf(id: string): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, loadDoc(docName(id))!);
  return doc;
}
/** Block ids by the text (or page id, or url) of the block itself. */
function idOf(pageId: string, text: string): string {
  let found = "";
  const walk = (n: Y.XmlFragment | Y.XmlElement) => {
    for (const c of n.toArray()) {
      if (!(c instanceof Y.XmlElement)) continue;
      const content = c.nodeName === "blockContainer" ? (c.get(0) as Y.XmlElement) : undefined;
      if (content && [content.toString(), content.getAttribute("pageId"), content.getAttribute("url")].some((t) => String(t ?? "").includes(text)))
        found ||= String(c.getAttribute("id"));
      walk(c);
    }
  };
  walk(docOf(pageId).getXmlFragment(FRAGMENT));
  if (!found) throw new Error(`no block "${text}"`);
  return found;
}

describe("moveBlocks", () => {
  it("moves blocks with what's nested in them to the end of the other page, and back", async () => {
    const a = await page("one\n\n- two\n  - nested\n\nthree");
    const b = await page("start");
    const two = idOf(a.id, "two");
    const moved = await moveBlocks(a, b, [two, idOf(a.id, "nested")], alice, editDoc);
    expect(textOf(a.id)).toBe("one\n\nthree");
    expect(textOf(b.id)).toBe("start\n\n- two\n  - nested");
    expect(idOf(b.id, "two")).toBe(two); // same id, so comments and links still find it
    expect(moved.from).toEqual({ after: idOf(a.id, "one") });

    await moveBlocks(getPage(b.id)!, getPage(a.id)!, [two], alice, editDoc, { place: moved.from });
    expect(textOf(a.id)).toBe("one\n\n- two\n  - nested\n\nthree");
    expect(textOf(b.id)).toBe("start");
  });

  it("puts a first block and an only nested block back where they were", async () => {
    const a = await page("first\n\n- top\n  - inner");
    const b = await page("");
    for (const text of ["first", "inner"]) {
      const before = textOf(a.id);
      const { from } = await moveBlocks(getPage(a.id)!, getPage(b.id)!, [idOf(a.id, text)], alice, editDoc);
      expect(textOf(a.id)).not.toContain(text);
      await moveBlocks(getPage(b.id)!, getPage(a.id)!, [idOf(b.id, text)], alice, editDoc, { place: from });
      expect(textOf(a.id)).toBe(before);
    }
  });

  it("leaves an empty line when a page's last block goes", async () => {
    const a = await page("only");
    const b = await page("");
    await moveBlocks(a, b, [idOf(a.id, "only")], alice, editDoc);
    expect(docOf(a.id).getXmlFragment(FRAGMENT).toString()).toContain("<paragraph></paragraph>");
  });

  it("takes sub-pages, comments and images along", async () => {
    const a = await page("text");
    const b = await page("", { private: true });
    const child = createPage({ userId: alice.id, parentId: a.id, title: "Child" });
    const file = saveFile({ id: randomUUID(), pageId: a.id, userId: alice.id, name: "x.png", data: new Uint8Array([1, 2]) });
    await editDoc(a.id, alice, (f) => {
      appendPageBlock(f, child.id);
      appendMarkdown(f, `![x](${file.url})`);
    });
    const link = idOf(a.id, child.id);
    const image = idOf(a.id, file.url);
    db.prepare("INSERT INTO comments (id, page_id, block_id, user_id, body, created_at) VALUES (?, ?, ?, ?, 'hi', 1)").run(`c${stamp}`, a.id, image, alice.id);

    const { pages } = await moveBlocks(a, b, [link, image], alice, editDoc);
    expect(pages).toEqual([child.id]);
    expect(getPage(child.id)).toMatchObject({ parent_id: b.id, private_owner: alice.id });
    expect((db.prepare("SELECT page_id FROM comments WHERE id = ?").get(`c${stamp}`) as { page_id: string }).page_id).toBe(b.id);
    // The picture is the new page's own now: private like it, and still there without the old page.
    const url = /\((\/api\/files\/[^)]+)\)/.exec(textOf(b.id))![1]!;
    expect(url).not.toBe(file.url);
    const copy = url.slice("/api/files/".length);
    expect(readFile(copy, alice.id)?.data).toEqual(new Uint8Array([1, 2]));
    expect(readFile(copy, bob.id)).toBeNull();
  });

  it("keeps the blocks in place with copy", async () => {
    const a = await page("- top\n  - inner");
    const b = await page("");
    await moveBlocks(a, b, [idOf(a.id, "inner")], alice, editDoc, { copy: true });
    expect(textOf(a.id)).toBe("- top\n  - inner");
    expect(textOf(b.id)).toBe("- inner");
  });

  it("refuses what can't be moved, and changes nothing", async () => {
    const a = await page("text");
    const child = createPage({ userId: alice.id, parentId: a.id, title: "Child" });
    await editDoc(a.id, alice, (f) => appendPageBlock(f, child.id));
    const before = textOf(a.id);
    const link = idOf(a.id, child.id);
    const mine = await page("", { private: true });
    const database = createDatabase({ userId: alice.id, parentId: null, title: "DB" });
    const run = (to: string, ids = [link], user = alice) => moveBlocks(getPage(a.id)!, getPage(to)!, ids, user, editDoc);
    await expect(run(child.id)).rejects.toThrow("inside itself");
    await expect(run(a.id)).rejects.toThrow("already");
    await expect(run(mine.id, [link], bob)).rejects.toThrow("not found");
    await expect(run(database.id)).rejects.toThrow("database");
    await expect(run(mine.id, ["gone"])).rejects.toThrow("no longer");
    expect(textOf(a.id)).toBe(before);
    expect(getPage(child.id)!.parent_id).toBe(a.id);
  });
});

describe("blockLastEdit", () => {
  const at = (pageId: string, text: string) => {
    const doc = docOf(pageId);
    return blockLastEdit(pageId, doc, idOf(pageId, text));
  };
  const spread = (pageId: string) =>
    // Runs join within ten minutes; age what's there so the next edit is its own.
    db.prepare("UPDATE page_activity SET started_at = started_at - 3600000, updated_at = updated_at - 3600000 WHERE page_id = ?").run(pageId);

  it("names who brought in the block's text as it reads now", async () => {
    const p = await page("alpha\n\nbeta");
    await editDoc(p.id, alice, (f) => void appendMarkdown(f, "gamma"));
    spread(p.id);
    await editDoc(p.id, bob, (f) => void appendMarkdown(f, "1. delta"));
    expect(at(p.id, "delta")?.userId).toBe(bob.id);
    expect(at(p.id, "gamma")?.userId).toBe(alice.id);
    expect(at(p.id, "delta")!.at).toBeGreaterThan(at(p.id, "gamma")!.at);
  });

  it("carries the agent it was done through", async () => {
    const p = await page("x");
    spread(p.id);
    const before = textOf(p.id);
    await editDoc(p.id, alice, (f) => void appendMarkdown(f, "by agent"));
    db.prepare("DELETE FROM page_activity WHERE page_id = ?").run(p.id);
    recordEdit(p.id, alice.id, { beforeText: before, afterText: textOf(p.id) }, { via: "Claude" });
    expect(at(p.id, "by agent")?.via).toBe("Claude");
  });

  it("says nothing when it can't tell: repeated, empty or unknown blocks", async () => {
    const p = await page("same\n\nsame\n\n---");
    expect(at(p.id, "same")).toBeNull();
    expect(blockLastEdit(p.id, docOf(p.id), "nope")).toBeNull();
    db.prepare("DELETE FROM page_activity WHERE page_id = ?").run(p.id);
    await editDoc(p.id, alice, () => {});
    expect(at(p.id, "same")).toBeNull();
  });
});

it("a duplicated linked view gets a copy of each of its views", () => {
  const database = createDatabase({ userId: alice.id, parentId: null, title: "DB" });
  const { linkId } = createLink(database.id, alice.id, { type: "board", name: "Mine" });
  addView(database.id, alice.id, { type: "list", name: "Second", linkId });
  const copy = createLink(database.id, alice.id, { copyOf: linkId });
  expect(copy.linkId).not.toBe(linkId);
  expect(listViews(database.id, copy.linkId).map((v) => [v.name, v.type])).toEqual([["Mine", "board"], ["Second", "list"]]);
});
