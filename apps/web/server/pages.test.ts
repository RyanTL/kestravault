import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createUser } from "./auth.ts";
import { db } from "./db.ts";
import { appendMarkdown } from "./markdown.ts";
import {
  FRAGMENT,
  canAccess,
  createPage,
  docToMarkdown,
  getPage,
  listVisible,
  refreshPageTexts,
  restorePage,
  searchPages,
  toDto,
  trashPage,
  updatePage,
} from "./pages.ts";

const owner = createUser({ email: `o${Date.now()}@t.local`, name: "Owner", password: "password1", role: "owner" });
const member = createUser({ email: `m${Date.now()}@t.local`, name: "Member", password: "password1", role: "member" });

describe("page tree", () => {
  it("children inherit private visibility from their root", () => {
    const root = createPage({ userId: owner.id, title: "Secret", private: true });
    const child = createPage({ userId: owner.id, parentId: root.id, title: "Child" });
    expect(child.private_owner).toBe(owner.id);
    expect(canAccess(getPage(child.id), member.id)).toBe(false);
    expect(listVisible(member.id).some((p) => p.id === child.id)).toBe(false);
  });

  it("moving a private subtree to the workspace shares every descendant", () => {
    const root = createPage({ userId: owner.id, title: "Draft", private: true });
    const child = createPage({ userId: owner.id, parentId: root.id });
    updatePage(root.id, owner.id, { private: false });
    expect(canAccess(getPage(child.id), member.id)).toBe(true);
  });

  it("keeps a page's font, small text and full width for everyone", () => {
    const page = createPage({ userId: owner.id, title: "Look" });
    expect(toDto(getPage(page.id)!)).toMatchObject({ font: null, smallText: null, fullWidth: null });
    updatePage(page.id, owner.id, { font: "serif", smallText: true, fullWidth: false });
    expect(toDto(getPage(page.id)!)).toMatchObject({ font: "serif", smallText: true, fullWidth: false });
  });

  it("refuses to move a page inside its own descendant", () => {
    const a = createPage({ userId: owner.id, title: "A" });
    const b = createPage({ userId: owner.id, parentId: a.id, title: "B" });
    expect(() => updatePage(a.id, owner.id, { parentId: b.id })).toThrow(/inside itself/);
  });

  it("trash and restore cover the whole subtree", () => {
    const a = createPage({ userId: owner.id, title: "A" });
    const b = createPage({ userId: owner.id, parentId: a.id, title: "B" });
    trashPage(a.id, owner.id);
    expect(getPage(b.id)?.deleted_at).not.toBeNull();
    restorePage(a.id, owner.id);
    expect(getPage(b.id)?.deleted_at).toBeNull();
  });
});

describe("docToMarkdown", () => {
  it("renders BlockNote's Yjs tree as lightweight markdown", () => {
    const doc = new Y.Doc();
    const group = new Y.XmlElement("blockGroup");
    const block = (type: string, text: string, attrs: Record<string, string> = {}) => {
      const container = new Y.XmlElement("blockContainer");
      const content = new Y.XmlElement(type);
      for (const [k, v] of Object.entries(attrs)) content.setAttribute(k, v);
      const t = new Y.XmlText();
      t.insert(0, text);
      content.insert(0, [t]);
      container.insert(0, [content]);
      return container;
    };
    doc.getXmlFragment(FRAGMENT).insert(0, [group]);
    group.insert(0, [
      block("heading", "Plan", { level: "2" }),
      block("bulletListItem", "Ship it"),
      block("checkListItem", "Done", { checked: "true" }),
      block("paragraph", "Plain"),
    ]);
    expect(docToMarkdown(doc)).toBe("## Plan\n\n- Ship it\n- [x] Done\n\nPlain");
  });
});

describe("searching pages with toggles", () => {
  it("finds what's in them, not the word toggle", () => {
    const word = `zebra${randomUUID().slice(0, 6)}`;
    const page = createPage({ userId: owner.id, title: word });
    db.prepare("UPDATE pages SET text = ? WHERE id = ?").run('<toggle heading="h2">\nStripes\n\nBlack and white\n</toggle>', page.id);
    const found = (q: string) => searchPages(owner.id, q).filter((p) => p.id === page.id);
    expect(found(`${word} toggle`)).toEqual([]);
    expect(found(`${word} stripes`)).toHaveLength(1);
    expect(found("Black and white")[0]!.snippet).toBe("## Stripes Black and white");
  });
});

describe("refreshPageTexts", () => {
  it("rewrites stale text snapshots from the stored document, keeping dates", () => {
    const page = createPage({ userId: owner.id, title: "Links" });
    const doc = new Y.Doc();
    appendMarkdown(doc.getXmlFragment(FRAGMENT), "Read [this](https://example.com).");
    db.prepare("INSERT INTO docs (name, data) VALUES (?, ?)").run(`page:${page.id}`, Y.encodeStateAsUpdate(doc));
    db.prepare("UPDATE pages SET text = ? WHERE id = ?").run("Read this.", page.id);
    const before = getPage(page.id)!.updated_at;

    expect(refreshPageTexts()).toBeGreaterThanOrEqual(1);
    const row = db.prepare("SELECT text FROM pages WHERE id = ?").get(page.id) as { text: string };
    expect(row.text).toBe("Read [this](https://example.com).");
    expect(getPage(page.id)!.updated_at).toBe(before);
  });
});

describe("offline sync", () => {
  it("hands back bodies only for pages the user can open, outside Trash", async () => {
    const { docsForSync, SYNC_BATCH } = await import("./pages.ts");
    const shared = createPage({ userId: owner.id, title: "Shared", markdown: "hello" });
    const secret = createPage({ userId: owner.id, title: "Secret", private: true });
    const gone = createPage({ userId: owner.id, title: "Gone" });
    trashPage(gone.id, owner.id);
    const got = docsForSync(member.id, [shared.id, secret.id, gone.id, "nope"]);
    expect(got.map((d) => d.id)).toEqual([shared.id]);
    expect(got[0]!.text).toBe("hello");
    expect(got[0]!.state).toBeInstanceOf(Uint8Array);
    expect(docsForSync(owner.id, [secret.id]).map((d) => d.id)).toEqual([secret.id]);
    expect(SYNC_BATCH).toBeGreaterThan(0);
  });

  it("builds a body from a never-opened page's Markdown, once, without dating it", async () => {
    const { docName, docsForSync, loadDoc, materializePending, pendingImport, storeDoc } = await import("./pages.ts");
    // What index.ts does through Hocuspocus: open the doc, edit, store it.
    const edits: string[] = [];
    const editDoc = async (pageId: string, edit: (f: Y.XmlFragment) => void) => {
      edits.push(pageId);
      const doc = new Y.Doc();
      const stored = loadDoc(docName(pageId));
      if (stored) Y.applyUpdate(doc, stored);
      doc.transact(() => edit(doc.getXmlFragment(FRAGMENT)));
      storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, owner.id);
    };
    const page = createPage({ userId: owner.id, title: "From AI", markdown: "## Plan\n\n- [x] **Ship** it" });
    const secret = createPage({ userId: owner.id, title: "Mine", private: true, markdown: "secret" });

    await materializePending(member.id, [page.id, secret.id], editDoc);
    expect(edits).toEqual([page.id]); // not a page the member can't open
    expect(pendingImport(page.id)).toBeNull(); // claim-import now finds nothing: no second import
    expect(pendingImport(secret.id)).toBe("secret");
    expect(getPage(page.id)!.updated_at).toBe(page.updated_at);
    expect(getPage(page.id)!.updated_by).toBe(owner.id);

    const [got] = docsForSync(member.id, [page.id]);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, got!.state);
    expect(docToMarkdown(doc)).toBe("## Plan\n\n- [x] **Ship** it");
    expect(doc.getXmlFragment(FRAGMENT).toString()).toContain("<bold>Ship</bold>");
    expect(got!.text).toBe("## Plan\n\n- [x] **Ship** it");

    await materializePending(owner.id, [page.id], editDoc);
    expect(edits).toEqual([page.id]);
  });

  it("keeps what's already in the doc when it builds the body", async () => {
    const { docName, loadDoc, materializePending, storeDoc } = await import("./pages.ts");
    const page = createPage({ userId: owner.id, title: "Typed offline", markdown: "From the server" });
    const editDoc = async (pageId: string, edit: (f: Y.XmlFragment) => void) => {
      const doc = new Y.Doc();
      const stored = loadDoc(docName(pageId));
      if (stored) Y.applyUpdate(doc, stored);
      doc.transact(() => edit(doc.getXmlFragment(FRAGMENT)));
      storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, owner.id);
    };
    await editDoc(page.id, (f) => appendMarkdown(f, "Typed first"));
    await materializePending(owner.id, [page.id], editDoc);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, loadDoc(docName(page.id))!);
    expect(docToMarkdown(doc)).toBe("Typed first\n\nFrom the server");
  });

  it("a sub-page made from the @ menu shows only where it's mentioned", async () => {
    const { docName, loadDoc, placeMovedPage, placeUnplacedSubpages, storeDoc } = await import("./pages.ts");
    const parent = createPage({ userId: owner.id, title: "Trip" });
    const child = createPage({ userId: owner.id, parentId: parent.id, title: "Packing list" });
    const elsewhere = createPage({ userId: owner.id, title: "Elsewhere" });
    const editDoc = async (pageId: string, edit: (f: Y.XmlFragment) => void) => {
      const doc = new Y.Doc();
      const stored = loadDoc(docName(pageId));
      if (stored) Y.applyUpdate(doc, stored);
      doc.transact(() => edit(doc.getXmlFragment(FRAGMENT)));
      storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, owner.id);
    };
    const body = (id: string) => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, loadDoc(docName(id))!);
      return docToMarkdown(doc);
    };
    const line = `Bring the @[Packing list](/p/${child.id})`;
    await editDoc(parent.id, (f) => appendMarkdown(f, line));
    await placeMovedPage(child.id, null, owner.id, editDoc);
    placeUnplacedSubpages();
    expect(body(parent.id)).toBe(line);

    // Moved here from another page, it gets a block of its own even so.
    updatePage(child.id, owner.id, { parentId: elsewhere.id });
    updatePage(child.id, owner.id, { parentId: parent.id });
    await placeMovedPage(child.id, elsewhere.id, owner.id, editDoc);
    expect(body(parent.id)).toBe(`${line}\n\n[Packing list](/p/${child.id})`);
  });

  it("a moved page shows as a page block in its new parent and leaves the old one", async () => {
    const { docName, loadDoc, placeMovedPage, storeDoc } = await import("./pages.ts");
    const { appendBlock } = await import("./markdown.ts");
    const editDoc = async (pageId: string, edit: (f: Y.XmlFragment) => void) => {
      const doc = new Y.Doc();
      const stored = loadDoc(docName(pageId));
      if (stored) Y.applyUpdate(doc, stored);
      doc.transact(() => edit(doc.getXmlFragment(FRAGMENT)));
      storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, owner.id);
    };
    const body = (id: string) => {
      const doc = new Y.Doc();
      const stored = loadDoc(docName(id));
      if (stored) Y.applyUpdate(doc, stored);
      return docToMarkdown(doc);
    };
    const a = createPage({ userId: owner.id, title: "A" });
    const b = createPage({ userId: owner.id, title: "B" });
    const child = createPage({ userId: owner.id, parentId: a.id, title: "Child" });
    await editDoc(a.id, (f) => {
      appendMarkdown(f, "Intro");
      appendBlock(f, "pageLink", { pageId: child.id });
    });
    await editDoc(b.id, (f) => appendMarkdown(f, "Notes"));

    updatePage(child.id, owner.id, { parentId: b.id });
    await placeMovedPage(child.id, a.id, owner.id, editDoc);
    expect(body(a.id)).toBe("Intro");
    expect(body(b.id)).toBe(`Notes\n\n[Child](/p/${child.id})`);

    // Moving it again to where it already is adds nothing.
    await placeMovedPage(child.id, b.id, owner.id, editDoc);
    expect(body(b.id)).toBe(`Notes\n\n[Child](/p/${child.id})`);

    // Moved back, then out to the top level, it leaves both bodies as they were.
    updatePage(child.id, owner.id, { parentId: a.id });
    await placeMovedPage(child.id, b.id, owner.id, editDoc);
    expect(body(a.id)).toBe(`Intro\n\n[Child](/p/${child.id})`);
    updatePage(child.id, owner.id, { parentId: null });
    await placeMovedPage(child.id, a.id, owner.id, editDoc);
    expect(body(a.id)).toBe("Intro");
    expect(body(b.id)).toBe("Notes");

    // A page just made inside another (the sidebar's +) is placed there too.
    const made = createPage({ userId: owner.id, parentId: a.id, title: "New" });
    await placeMovedPage(made.id, null, owner.id, editDoc);
    expect(body(a.id)).toBe(`Intro\n\n[New](/p/${made.id})`);

    // A duplicate goes right below its original.
    const copy = createPage({ userId: owner.id, parentId: a.id, title: "Child (copy)" });
    updatePage(child.id, owner.id, { parentId: a.id });
    await placeMovedPage(child.id, null, owner.id, editDoc);
    await placeMovedPage(copy.id, null, owner.id, editDoc, { after: made.id });
    expect(body(a.id)).toBe(`Intro\n\n[New](/p/${made.id})\n\n[Child (copy)](/p/${copy.id})\n\n[Child](/p/${child.id})`);

    // Trashed, a page leaves its parent's body; restored, it comes back at the end.
    const { unplacePage } = await import("./pages.ts");
    trashPage(made.id, owner.id);
    await unplacePage(made.id, a.id, owner.id, editDoc);
    expect(body(a.id)).toBe(`Intro\n\n[Child (copy)](/p/${copy.id})\n\n[Child](/p/${child.id})`);
    restorePage(made.id, owner.id);
    await placeMovedPage(made.id, null, owner.id, editDoc);
    expect(body(a.id)).toBe(`Intro\n\n[Child (copy)](/p/${copy.id})\n\n[Child](/p/${child.id})\n\n[New](/p/${made.id})`);
  });

  it("places sub-pages made before page blocks in their parent's body, once and in order", async () => {
    const { docName, loadDoc, placeUnplacedSubpages, storeDoc } = await import("./pages.ts");
    const { appendBlock } = await import("./markdown.ts");
    const body = (id: string) => {
      const doc = new Y.Doc();
      const stored = loadDoc(docName(id));
      if (stored) Y.applyUpdate(doc, stored);
      return docToMarkdown(doc);
    };
    const parent = createPage({ userId: owner.id, title: "Work on" });
    const placed = createPage({ userId: owner.id, parentId: parent.id, title: "Placed" });
    const first = createPage({ userId: owner.id, parentId: parent.id, title: "" });
    const second = createPage({ userId: owner.id, parentId: parent.id, title: "Second" });
    const trashed = createPage({ userId: owner.id, parentId: parent.id, title: "Gone" });
    trashPage(trashed.id, owner.id);
    const doc = new Y.Doc();
    appendMarkdown(doc.getXmlFragment(FRAGMENT), "Goals");
    appendBlock(doc.getXmlFragment(FRAGMENT), "pageLink", { pageId: placed.id });
    storeDoc(docName(parent.id), Y.encodeStateAsUpdate(doc), doc, owner.id);
    // A page made from Markdown and never opened, with a sub-page of its own.
    const waiting = createPage({ userId: owner.id, title: "Waiting", markdown: "From Markdown" });
    const inner = createPage({ userId: owner.id, parentId: waiting.id, title: "Inner" });
    const edited = getPage(parent.id)!.updated_at;

    expect(placeUnplacedSubpages()).toBeGreaterThanOrEqual(3);
    expect(body(parent.id)).toBe(
      `Goals\n\n[Placed](/p/${placed.id})\n\n[Untitled](/p/${first.id})\n\n[Second](/p/${second.id})`,
    );
    expect(body(waiting.id)).toBe(`From Markdown\n\n[Inner](/p/${inner.id})`);
    expect(getPage(parent.id)!.updated_at).toBe(edited);
    // Run again, it adds nothing.
    expect(placeUnplacedSubpages()).toBe(0);
  });

  it("makes a page with the id the client chose, once", () => {
    const id = "6f1c2b8e-1d2a-4c3b-9e4f-5a6b7c8d9e0f";
    const page = createPage({ userId: owner.id, title: "Offline note", id });
    expect(page.id).toBe(id);
    expect(() => createPage({ userId: owner.id, id })).toThrow(/invalid page id/);
  });
});
