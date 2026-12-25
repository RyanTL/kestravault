import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import { createUser } from "./auth.ts";
import { moveBlocks } from "./block-moves.ts";
import { db } from "./db.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { readFile, saveFile } from "./files.ts";
import { appendBlock, appendMarkdown, containerIn, removeContainers, replaceWithMarkdown } from "./markdown.ts";
import { mapSynced, parsePage } from "../shared/markdown.ts";
import { FRAGMENT, createPage, docName, getPage, loadDoc, pageText, placeMovedPage, purgePage, searchPages, storeDoc, unplacePage, updatePage } from "./pages.ts";
import { canOpenSynced, createSynced, linkSynced, restoreSynced, snapshot, syncedDocName, syncedInfo, unsyncAll } from "./synced.ts";

const owner = createUser({ email: "sync-a@test.dev", name: "Ann", password: "password123", role: "owner" });
const other = createUser({ email: "sync-b@test.dev", name: "Ben", password: "password123", role: "member" });

function edit(name: string, change: (fragment: Y.XmlFragment) => void, user = owner): void {
  const doc = new Y.Doc();
  const state = loadDoc(name);
  if (state) Y.applyUpdate(doc, state);
  change(doc.getXmlFragment(FRAGMENT));
  storeDoc(name, Y.encodeStateAsUpdate(doc), doc, user.id);
}
const editBody = async (ref: string, user: { id: string }, change: (f: Y.XmlFragment) => void) =>
  edit(ref.startsWith("synced:") ? ref : docName(ref), change, user as typeof owner);
const write = (pageId: string, change: (f: Y.XmlFragment) => void) => edit(docName(pageId), change);
const show = (pageId: string, id: string) => write(pageId, (f) => appendBlock(f, "syncedBlock", { syncedId: id }));
const drop = (pageId: string, id: string) =>
  write(pageId, (f) => {
    const block = ids(f).find(([, el]) => (el.get(0) as Y.XmlElement).getAttribute("syncedId") === id)![1];
    removeContainers(f, [block]);
  });
const ids = (f: Y.XmlFragment): [string, Y.XmlElement][] =>
  ((f.get(0) as Y.XmlElement).toArray() as Y.XmlElement[]).map((el) => [String(el.getAttribute("id")), el]);
const blockIds = (name: string): string[] => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, loadDoc(name)!);
  return ids(doc.getXmlFragment(FRAGMENT)).map(([id]) => id);
};
const home = (id: string) => syncedInfo(id, owner.id).homeId;
const texts = (pageId: string, user = owner) => pageText(pageId, { userId: user.id });

/** A page with a synced block on it, holding `markdown`. */
function original(markdown: string, opts: { private?: boolean } = {}) {
  const page = createPage({ userId: owner.id, title: `Home ${randomUUID().slice(0, 6)}`, private: opts.private });
  write(page.id, (f) => appendMarkdown(f, markdown));
  const id = randomUUID();
  const blocks = blockIds(docName(page.id));
  createSynced({ id, page, user: owner, blockIds: blocks });
  write(page.id, (f) => {
    f.delete(0, f.length);
    appendBlock(f, "syncedBlock", { syncedId: id });
  });
  return { page, id };
}

describe("synced blocks", () => {
  it("read as Markdown with their content, and an edit in one place shows in every page", () => {
    const { page, id } = original("Status: **green**");
    const copy = createPage({ userId: owner.id, title: "Copy" });
    show(copy.id, id);
    expect(texts(page.id)).toBe(`<synced-block id="${id}">\nStatus: **green**\n</synced-block>`);
    expect(texts(copy.id)).toBe(`<synced-block-reference id="${id}">\nStatus: **green**\n</synced-block-reference>`);
    edit(syncedDocName(id), (f) => void replaceWithMarkdown(f, "Status: red zebra"));
    expect(texts(page.id)).toContain("red zebra");
    expect(texts(copy.id)).toContain("red zebra");
    expect(syncedInfo(id, owner.id)).toMatchObject({ access: true, homeId: page.id, pages: [page.id, copy.id], hidden: 0 });
    // Search finds it once, on the original's page.
    expect(searchPages(owner.id, "zebra").map((r) => r.id)).toEqual([page.id]);
  });

  it("follow the original's page for who may read them", () => {
    const { page, id } = original("Salary: 10", { private: true });
    const shared = createPage({ userId: owner.id, title: "Shared" });
    show(shared.id, id);
    expect(canOpenSynced(id, other.id)).toBe(false);
    expect(syncedInfo(id, other.id)).toEqual({ id, access: false });
    expect(texts(shared.id, other)).not.toContain("Salary");
    expect(texts(shared.id)).toContain("Salary");
    // Nor an AI, when that page is locked from it.
    expect(pageText(shared.id, { userId: owner.id, aiLocked: new Set([page.id]) })).not.toContain("Salary");
    // Deleting the private original doesn't open it to everyone.
    drop(page.id, id);
    expect(home(id)).toBe(page.id);
    purgePage(page.id, owner.id);
    expect(canOpenSynced(id, other.id)).toBe(false);
    expect(texts(shared.id)).toContain("Salary");
  });

  it("move to another page showing them when the original goes, with their files and sub-pages", () => {
    const { page, id } = original("Hello");
    const { id: file, url } = saveFile({ id: randomUUID(), pageId: page.id, userId: owner.id, name: "a.png", data: new Uint8Array([1]) });
    const sub = createPage({ userId: owner.id, title: "Inside", parentId: page.id });
    edit(syncedDocName(id), (f) => {
      appendBlock(f, "image", { url });
      appendBlock(f, "pageLink", { pageId: sub.id });
    });
    const copy = createPage({ userId: owner.id, title: "Copy" });
    show(copy.id, id);
    purgePage(page.id, owner.id);
    expect(home(id)).toBe(copy.id);
    expect(readFile(file, owner.id)?.pageId).toBe(copy.id);
    expect(getPage(sub.id)).toMatchObject({ parent_id: copy.id });
    expect(texts(copy.id)).toContain(`<synced-block id="${id}">\nHello`);
    // The last page showing it takes it along.
    purgePage(copy.id, owner.id);
    expect(syncedInfo(id, owner.id).missing).toBe(true);
    expect(loadDoc(syncedDocName(id))).toBeNull();
  });

  it("keep a trashed sub-page's block when the synced block itself was removed, so undo brings back both", async () => {
    const { page, id } = original("Hello");
    const sub = createPage({ userId: owner.id, title: "Inside", parentId: page.id });
    edit(syncedDocName(id), (f) => appendBlock(f, "pageLink", { pageId: sub.id }));
    drop(page.id, id);
    await unplacePage(sub.id, page.id, owner.id, (p, change) => editBody(p, owner, change));
    show(page.id, id);
    expect(texts(page.id)).toContain(`/p/${sub.id}`);
    // Trashed from the sidebar, with the block still there: it leaves it, as it would the page.
    await unplacePage(sub.id, page.id, owner.id, (p, change) => editBody(p, owner, change));
    expect(texts(page.id)).not.toContain(`/p/${sub.id}`);
  });

  it("count as their page's text for its history, mentions and sub-pages", async () => {
    const { page, id } = original("One");
    edit(syncedDocName(id), (f) => void appendMarkdown(f, `Hi @[Ben](user:${other.id})`));
    const runs = db.prepare("SELECT after_text, before_doc FROM page_activity WHERE page_id = ? ORDER BY updated_at DESC, rowid DESC").all(page.id) as { after_text: string }[];
    expect(runs[0]!.after_text).toContain("Hi @[Ben]");
    expect(db.prepare("SELECT 1 FROM mention_notices WHERE page_id = ? AND user_id = ?").get(page.id, other.id)).toBeTruthy();
    const sub = createPage({ userId: owner.id, title: "Sub", parentId: page.id });
    edit(syncedDocName(id), (f) => appendBlock(f, "pageLink", { pageId: sub.id }));
    const away = createPage({ userId: owner.id, title: "Away" });
    updatePage(sub.id, owner.id, { parentId: away.id });
    await placeMovedPage(sub.id, page.id, owner.id, (ref, change) => editBody(ref, owner, change));
    expect(texts(page.id)).not.toContain(sub.id);
    expect(texts(away.id)).toContain(sub.id);
  });

  it("come back as they were with a saved copy of their page", async () => {
    const { page, id } = original("Before");
    const saved = snapshot(page.id, loadDoc(docName(page.id))!)!;
    edit(syncedDocName(id), (f) => void replaceWithMarkdown(f, "After"));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, saved);
    await restoreSynced(doc, owner);
    expect(texts(page.id)).toContain("Before");
  });

  it("are made and edited in Markdown by agents", async () => {
    const page = createPage({ userId: owner.id, title: "Agent" });
    const body = await linkSynced("Top\n\n<synced-block>\nShared line\n</synced-block>\n\nEnd", page.id, owner);
    write(page.id, (f) => void replaceWithMarkdown(f, body));
    const id = /synced-block id="([^"]+)"/.exec(texts(page.id))![1]!;
    expect(texts(page.id)).toBe(`Top\n\n<synced-block id="${id}">\nShared line\n</synced-block>\n\nEnd`);
    const copy = createPage({ userId: owner.id, title: "Agent copy" });
    write(copy.id, (f) => void appendMarkdown(f, `<synced-block-reference id="${id}"></synced-block-reference>`));
    expect(texts(copy.id)).toContain("Shared line");
    const next = await linkSynced(texts(copy.id).replace("Shared line", "Shared _line_ 2"), copy.id, owner);
    write(copy.id, (f) => void replaceWithMarkdown(f, next));
    expect(texts(page.id)).toContain("Shared _line_ 2");
    // Someone who can't read it can't write it either.
    const secret = original("Secret", { private: true });
    await linkSynced(`<synced-block-reference id="${secret.id}">\nhacked\n</synced-block-reference>`, copy.id, other);
    expect(texts(secret.page.id)).toContain("Secret");
  });

  it("turn into plain blocks everywhere with Unsync all", async () => {
    const { page, id } = original("- a\n  - b");
    const { url } = saveFile({ id: randomUUID(), pageId: page.id, userId: owner.id, name: "p.png", data: new Uint8Array([1]) });
    edit(syncedDocName(id), (f) => appendBlock(f, "image", { url }));
    const copy = createPage({ userId: owner.id, title: "Copy" });
    show(copy.id, id);
    const inside = blockIds(syncedDocName(id));
    expect((await unsyncAll(id, owner)).sort()).toEqual([page.id, copy.id].sort());
    expect(texts(page.id)).toMatch(/^- a\n {2}- b\n\n!\[/);
    expect(blockIds(docName(page.id)).slice(0, 2)).toEqual(inside);
    expect(blockIds(docName(copy.id))).not.toContain(inside[0]);
    const mine = /files\/([0-9a-f-]{36})/.exec(texts(copy.id))![1]!;
    expect(readFile(mine, owner.id)?.pageId).toBe(copy.id);
    expect(syncedInfo(id, owner.id).pages).toEqual([]);
  });

  it("are one more copy on a duplicated page, and blocks move in and out of them", async () => {
    const { page, id } = original("Inside");
    write(page.id, (f) => void appendMarkdown(f, "Outside"));
    const dup = duplicateWithContents(page.id, owner.id);
    expect(texts(dup.id)).toContain(`<synced-block-reference id="${id}">\nInside`);
    expect(home(id)).toBe(page.id);
    const outside = blockIds(docName(page.id)).at(-1)!;
    await moveBlocks(getPage(page.id)!, getPage(page.id)!, [outside], owner, editBody, { to: syncedDocName(id) });
    expect(blockIds(syncedDocName(id))).toContain(outside);
    expect(texts(dup.id)).toContain("Inside\n\nOutside");
    const doc = new Y.Doc();
    Y.applyUpdate(doc, loadDoc(docName(page.id))!);
    expect(containerIn(doc.getXmlFragment(FRAGMENT), outside)).toBeUndefined();
  });
});

describe("synced blocks in Markdown", () => {
  it("parse as one block by id, or as what's in them without one", () => {
    const id = randomUUID();
    expect(parsePage(`<synced-block url="https://example.com/x#${id}">\nHi\n</synced-block>`)).toEqual([
      { type: "syncedBlock", props: { syncedId: id }, children: [] },
    ]);
    expect(parsePage("<synced-block>\nHi\n\n- a\n</synced-block>").map((b) => b.type)).toEqual(["paragraph", "bulletListItem"]);
  });
  it("leave tags in code alone", () => {
    const code = "```\n<synced-block>\nx\n</synced-block>\n```";
    expect(mapSynced(code, () => "gone")).toBe(code);
  });
});
