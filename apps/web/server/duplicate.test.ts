import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { beforeAll, describe, expect, it } from "vitest";
import { createUser, type User } from "./auth.ts";
import { addProperty, createDatabase, createRow, getDatabase, listViews, setRowValues, updateView } from "./databases.ts";
import { db } from "./db.ts";
import { duplicateWithContents } from "./duplicate.ts";
import { readFile, saveFile } from "./files.ts";
import { appendLinkedView, pageLinkedBlocks } from "./linked-views.ts";
import { appendBlock, appendMarkdown } from "./markdown.ts";
import { FRAGMENT, archivePage, createPage, docName, docToMarkdown, getPage, loadDoc, pageText, storeDoc, trashPage } from "./pages.ts";
import { createTemplate, templateMarkdown, templatesOf } from "./templates.ts";

let owner: User;
beforeAll( () => {
  owner = createUser({ email: "copy@test.dev", name: "Copy", password: "password123", role: "member" });
});

function write(pageId: string, edit: (fragment: Y.XmlFragment) => void): void {
  const doc = new Y.Doc();
  const state = loadDoc(docName(pageId));
  if (state) Y.applyUpdate(doc, state);
  edit(doc.getXmlFragment(FRAGMENT));
  storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, owner.id);
}
function body(pageId: string): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, loadDoc(docName(pageId))!);
  return docToMarkdown(doc, pageId);
}
const children = (id: string) =>
  db.prepare("SELECT id, title FROM pages WHERE parent_id = ? ORDER BY position").all(id) as { id: string; title: string }[];

describe("duplicating a database", () => {
  it("copies its rows with their values, bodies and icons, and leaves the original alone", () => {
    const base = createDatabase({ userId: owner.id, title: "Tasks" });
    const points = addProperty(base.id, owner.id, { name: "Points", type: "number" });
    const when = addProperty(base.id, owner.id, { name: "When", type: "date" });
    const one = createRow(base.id, owner.id, { title: "One", icon: "🐦", values: { [points.id]: 3, [when.id]: "2026-10-01/2026-10-05" } });
    createRow(base.id, owner.id, { title: "Two", markdown: "Never opened" });
    const gone = createRow(base.id, owner.id, { title: "Gone" });
    trashPage(gone.id, owner.id);
    write(one.id, (f) => appendMarkdown(f, "Hello **there**"));

    const copy = duplicateWithContents(base.id, owner.id);
    expect(copy.title).toBe("Tasks (copy)");
    const there = getDatabase(copy.id, owner.id);
    const rows = children(there.id);
    expect(rows.map((r) => r.title)).toEqual(["One", "Two"]);
    const [a, b] = rows;
    const col = (name: string) => there.properties.find((p) => p.name === name)!.id;
    expect(getPage(a!.id)!.icon).toBe("🐦");
    expect(there.values[a!.id]).toMatchObject({ [col("Points")]: 3, [col("When")]: "2026-10-01/2026-10-05" });
    expect(body(a!.id).trim()).toBe("Hello **there**");
    expect(pageText(b!.id)).toContain("Never opened");
    setRowValues(a!.id, owner.id, { [col("Points")]: 8 });
    expect(getDatabase(base.id, owner.id).values[one.id]![points.id]).toBe(3);
  });

  it("keeps relations between its own rows inside the copy, and others as they were", () => {
    const people = createDatabase({ userId: owner.id, title: "People" });
    const ann = createRow(people.id, owner.id, { title: "Ann" });
    const base = createDatabase({ userId: owner.id, title: "Work" });
    const who = addProperty(base.id, owner.id, { name: "Who", type: "relation", config: { databaseId: people.id } } as never);
    const next = addProperty(base.id, owner.id, { name: "Next", type: "relation", config: { databaseId: base.id } } as never);
    const a = createRow(base.id, owner.id, { title: "A", values: { [who.id]: [ann.id] } });
    const b = createRow(base.id, owner.id, { title: "B", values: { [next.id]: [a.id] } });
    updateView(base.id, listViews(base.id)[0]!.id, owner.id, {
      config: { filters: [{ propertyId: who.id, op: "contains", value: ann.id }], collapsedGroups: ["x"] },
    } as never);

    const there = getDatabase(duplicateWithContents(base.id, owner.id).id, owner.id);
    const rows = children(there.id);
    const col = (name: string) => there.properties.find((p) => p.name === name)!.id;
    const [a2, b2] = rows;
    expect(there.values[a2!.id]![col("Who")]).toEqual([ann.id]);
    expect(there.values[b2!.id]![col("Next")]).toEqual([a2!.id]);
    expect(getDatabase(base.id, owner.id).values[b.id]![next.id]).toEqual([a.id]);
    expect(there.views[0]!.config.filters[0]!.propertyId).toBe(col("Who"));
  });

  it("copies its templates and which one is the default", async () => {
    const base = createDatabase({ userId: owner.id, title: "Notes" });
    const n = addProperty(base.id, owner.id, { name: "N", type: "number" });
    await createTemplate(base.id, owner, { title: "Weekly", values: { [n.id]: 5 }, markdown: "## Agenda", isDefault: true });
    const copy = duplicateWithContents(base.id, owner.id);
    const { templates, defaultTemplate } = templatesOf(copy.id);
    expect(templates).toHaveLength(1);
    expect(defaultTemplate).toBe(templates[0]!.id);
    expect(Object.values(templates[0]!.values)).toEqual([5]);
    expect(templateMarkdown(templates[0]!.id)).toContain("## Agenda");
    expect(templatesOf(base.id).templates[0]!.id).not.toBe(templates[0]!.id);
    createRow(base.id, owner.id, { title: "Row" });
    const empty = duplicateWithContents(base.id, owner.id, undefined, { empty: true });
    expect(children(empty.id)).toEqual([]);
    expect(templatesOf(empty.id).templates).toHaveLength(1);
  });
});

describe("duplicating a page", () => {
  it("copies its sub-pages and databases, and points its blocks and links at the copies", () => {
    const page = createPage({ userId: owner.id, title: "Trip" });
    const sub = createPage({ userId: owner.id, title: "Packing", parentId: page.id });
    createPage({ userId: owner.id, title: "Socks", parentId: sub.id });
    const away = createPage({ userId: owner.id, title: "Elsewhere" });
    const old = createPage({ userId: owner.id, title: "Old", parentId: page.id });
    archivePage(old.id, owner.id);
    const inline = createDatabase({ userId: owner.id, title: "Costs", parentId: page.id });
    createRow(inline.id, owner.id, { title: "Hotel" });
    write(page.id, (f) => {
      appendMarkdown(f, `See [packing](/p/${sub.id}) and @[Packing](/p/${sub.id}), not [this](/p/${away.id})`);
      appendBlock(f, "pageLink", { pageId: sub.id });
      appendBlock(f, "database", { pageId: inline.id });
      appendLinkedView(f, inline.id, "linked-view-12345");
    });
    getDatabase(inline.id, owner.id, { linkId: "linked-view-12345" });

    const copy = duplicateWithContents(page.id, owner.id);
    const kids = children(copy.id);
    expect(kids.map((k) => k.title)).toEqual(["Packing", "Costs"]);
    expect(children(kids[0]!.id).map((k) => k.title)).toEqual(["Socks"]);
    expect(children(kids[1]!.id).map((k) => k.title)).toEqual(["Hotel"]);
    const text = body(copy.id);
    expect(text).not.toContain(sub.id);
    expect(text).not.toContain(inline.id);
    expect(text).toContain(`[packing](/p/${kids[0]!.id})`);
    expect(text).toContain(`/p/${away.id}`);
    const [linked] = pageLinkedBlocks(copy.id);
    expect(linked!.databaseId).toBe(kids[1]!.id);
    expect(linked!.linkId).not.toBe("linked-view-12345");
    expect(listViews(kids[1]!.id, linked!.linkId)).toHaveLength(1);
    expect(db.prepare("SELECT target_id FROM page_mentions WHERE source_id = ? AND kind = 'page'").all(copy.id)).toEqual([{ target_id: kids[0]!.id }]);
    expect(body(page.id)).toContain(sub.id);
  });

  it("gives the copy files of its own", () => {
    const page = createPage({ userId: owner.id, title: "Album" });
    const { id, url } = saveFile({ id: randomUUID(), pageId: page.id, userId: owner.id, name: "a.png", data: new Uint8Array([1, 2, 3]) });
    write(page.id, (f) => appendBlock(f, "image", { url }));
    const copy = duplicateWithContents(page.id, owner.id);
    const mine = /\/api\/files\/([0-9a-f-]{36})/.exec(body(copy.id))![1]!;
    expect(mine).not.toBe(id);
    expect(readFile(mine, owner.id)).toMatchObject({ pageId: copy.id, name: "a.png" });
  });

  it("isn't for someone who can't open it", () => {
    const other = createUser({ email: "copy2@test.dev", name: "Other", password: "password123", role: "member" });
    const page = createPage({ userId: owner.id, title: "Mine", private: true });
    expect(() => duplicateWithContents(page.id, other.id)).toThrow("not found");
    expect(getPage(duplicateWithContents(page.id, owner.id).id)!.private_owner).toBe(owner.id);
  });
});
