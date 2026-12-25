import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { createUser } from "./auth.ts";
import { getDatabase } from "./databases.ts";
import { readFile, saveFile } from "./files.ts";
import { importPages } from "./import.ts";
import { appendMarkdown } from "./markdown.ts";
import { FRAGMENT, createPage, getPage, pageText, toDto, updatePage } from "./pages.ts";

const stamp = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const owner = createUser({ email: `im${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });
const member = createUser({ email: `im2${stamp}@t.local`, name: "Member", password: "password1", role: "member" });

const body = (markdown: string) => {
  const doc = new Y.Doc();
  appendMarkdown(doc.getXmlFragment(FRAGMENT), markdown);
  return Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
};

describe("importPages", () => {
  it("creates a page tree with the ids, icons, covers and bodies it was given", () => {
    const root = randomUUID();
    const child = randomUUID();
    const { pages, count } = importPages(owner.id, {
      private: true,
      pages: [
        {
          id: root,
          title: "Tracker",
          icon: "💼",
          cover: "https://images.example.com/a.jpg",
          body: body("Intro **bold**"),
          children: [{ id: child, title: "Notes", body: body("- one\n- two") }],
        },
      ],
    });
    expect(count).toBe(2);
    expect(pages.map((p) => p.id)).toEqual([root]);
    expect(toDto(getPage(root)!)).toMatchObject({ title: "Tracker", icon: "💼", cover: "https://images.example.com/a.jpg", private: true });
    expect(getPage(child)!.parent_id).toBe(root);
    expect(pageText(root)).toContain("Intro");
    expect(pageText(child)).toContain("two");
  });

  it("builds a database with typed columns, option colors, hidden columns and row values", () => {
    const dbId = randomUUID();
    const rowId = randomUUID();
    importPages(owner.id, {
      pages: [
        {
          id: dbId,
          title: "Applications",
          database: {
            titleName: "Company",
            properties: [
              { name: "Status", type: "select", options: [{ name: "Applied", color: "blue" }, { name: "Rejected", color: "red" }] },
              { name: "Applied on", type: "date" },
              { name: "Salary", type: "number", numberFormat: "euro" },
              { name: "Place", type: "place" },
              { name: "Seal", type: "verification" }, // unknown here: kept as text
              { name: "Secret", type: "text", hidden: true },
            ],
            rows: [
              {
                id: rowId,
                title: "SpaceX",
                values: { Status: "Rejected", "Applied on": "2026-07-31", Salary: 86000, Place: "CA", Seal: "yes", Secret: "x" },
                body: body("Recruiter details"),
              },
              { id: randomUUID(), title: "Bad date", values: { "Applied on": "July 31", Status: "Applied" } },
            ],
          },
        },
      ],
    });
    const database = getDatabase(dbId, owner.id);
    const prop = (name: string) => database.properties.find((p) => p.name === name)!;
    expect(database.titleName).toBe("Company");
    expect(prop("Salary").config).toEqual({ format: "euro" });
    expect(database.properties.map((p) => [p.name, p.type])).toEqual([
      ["Status", "select"],
      ["Applied on", "date"],
      ["Salary", "number"],
      ["Place", "place"],
      ["Seal", "text"],
      ["Secret", "text"],
    ]);
    expect(prop("Status").options.map((o) => [o.name, o.color])).toEqual([
      ["Applied", "blue"],
      ["Rejected", "red"],
    ]);
    expect(database.views[0]!.config.hidden).toEqual([prop("Secret").id]);
    const row = { values: database.values[rowId]! };
    expect(row.values[prop("Status").id]).toBe(prop("Status").options[1]!.id);
    expect(row.values[prop("Applied on").id]).toBe("2026-07-31");
    expect(row.values[prop("Salary").id]).toBe(86000);
    expect(row.values[prop("Place").id]).toBe("CA");
    expect(row.values[prop("Seal").id]).toBe("yes");
    expect(pageText(rowId)).toContain("Recruiter details");
    // A cell that doesn't fit its column is skipped; the rest of the row still lands.
    const badId = Object.keys(database.values).find((id) => getPage(id)!.title === "Bad date")!;
    const bad = { values: database.values[badId]! };
    expect(bad.values[prop("Status").id]).toBe(prop("Status").options[0]!.id);
    expect(bad.values[prop("Applied on").id]).toBeUndefined();
  });

  it("refuses ids that are taken or malformed, and imports nothing then", () => {
    const taken = createPage({ userId: owner.id, title: "Existing" }).id;
    const fresh = randomUUID();
    expect(() => importPages(owner.id, { pages: [{ id: fresh, title: "A" }, { id: taken, title: "B" }] })).toThrow(/invalid page id/);
    expect(getPage(fresh)).toBeUndefined();
    expect(() => importPages(owner.id, { pages: [{ id: "../x", title: "A" }] })).toThrow(/invalid page id/);
  });

  it("only imports under a parent the user can open, and drops covers it won't show", () => {
    const privateParent = createPage({ userId: owner.id, title: "Mine", private: true });
    expect(() => importPages(member.id, { parentId: privateParent.id, pages: [{ id: randomUUID(), title: "X" }] })).toThrow(/parent not found/);
    const id = randomUUID();
    importPages(owner.id, { pages: [{ id, title: "Y", cover: "javascript:alert(1)" }] });
    expect(getPage(id)!.cover).toBeNull();
  });
});

describe("files", () => {
  it("serves a page's file only to people who can open the page", () => {
    const page = createPage({ userId: owner.id, title: "Private", private: true });
    const id = randomUUID();
    const saved = saveFile({ id, pageId: page.id, userId: owner.id, name: "shot.png", mime: "text/html", data: new Uint8Array([1, 2, 3]) });
    expect(saved.url).toBe(`/api/files/${id}`);
    expect(readFile(id, owner.id)).toMatchObject({ name: "shot.png", mime: "image/png" }); // the extension wins over the claimed type
    expect(readFile(id, member.id)).toBeNull();
    expect(() => saveFile({ id, pageId: page.id, userId: owner.id, name: "again.png", data: new Uint8Array([1]) })).toThrow(/exists/);
    expect(() => saveFile({ id: randomUUID(), pageId: page.id, userId: member.id, name: "x.png", data: new Uint8Array([1]) })).toThrow(/page not found/);
  });

  it("lets a page take one of its files, or an https image, as its cover", () => {
    const page = createPage({ userId: owner.id, title: "Cover me" });
    const { url } = saveFile({ id: randomUUID(), pageId: page.id, userId: owner.id, name: "c.jpg", data: new Uint8Array([1]) });
    expect(updatePage(page.id, owner.id, { cover: url }).cover).toBe(url);
    expect(updatePage(page.id, owner.id, { cover: null }).cover).toBeNull();
    expect(() => updatePage(page.id, owner.id, { cover: "data:text/html,hi" })).toThrow(/invalid cover/);
  });
});

describe("importPages, relations and page details", () => {
  it("links rows to a database made later in the same import, keeping column order, and sorts its view", () => {
    const projects = randomUUID();
    const tasks = randomUUID();
    const launch = randomUUID();
    const write = randomUUID();
    importPages(owner.id, {
      pages: [
        {
          id: projects,
          title: "Projects",
          description: "Everything we ship",
          icon: "lucide:Target:gray",
          database: {
            properties: [
              { name: "Tasks", type: "relation", relationTo: tasks },
              { name: "Stage", type: "select", options: [{ name: "Now" }] },
            ],
            sorts: [{ property: "Stage", direction: "desc" }],
            rows: [{ id: launch, title: "Launch", values: { Tasks: [write], Stage: "Now" } }],
          },
        },
        { id: tasks, title: "Tasks", database: { properties: [], rows: [{ id: write, title: "Write copy" }] } },
      ],
    });
    const database = getDatabase(projects, owner.id);
    expect(database.properties.map((p) => [p.name, p.type])).toEqual([
      ["Tasks", "relation"],
      ["Stage", "select"],
    ]);
    const rel = database.properties[0]!;
    expect(rel.config).toMatchObject({ databaseId: tasks });
    expect(database.values[launch]![rel.id]).toEqual([write]);
    expect(database.views[0]!.config.sorts).toEqual([{ propertyId: database.properties[1]!.id, direction: "desc" }]);
    expect(toDto(getPage(projects)!)).toMatchObject({ description: "Everything we ship", icon: "lucide:Target:gray" });
  });

  it("turns on sub-items for a database exported with them", () => {
    const [id, plan, draft] = [randomUUID(), randomUUID(), randomUUID()];
    const own = (name: string) => ({ name, type: "relation" as const, relationTo: id });
    importPages(owner.id, {
      pages: [
        {
          id,
          title: "Plan",
          database: {
            properties: [own("Parent item"), own("Sub-item")],
            rows: [
              { id: plan, title: "Plan", values: { "Sub-item": [draft] } },
              { id: draft, title: "Draft", values: { "Parent item": [plan] } },
            ],
          },
        },
      ],
    });
    const { subItems, values } = getDatabase(id, owner.id);
    expect(values[draft]![subItems!.parent]).toEqual([plan]);
    expect(values[plan]![subItems!.child]).toEqual([draft]);
  });

  it("turns on dependencies for a database exported with them", () => {
    const [id, a, b] = [randomUUID(), randomUUID(), randomUUID()];
    const own = (name: string) => ({ name, type: "relation" as const, relationTo: id });
    importPages(owner.id, {
      pages: [{ id, title: "Plan", database: { properties: [own("Blocked by"), own("Blocking")], rows: [{ id: a, title: "A", values: {} }, { id: b, title: "B", values: { "Blocked by": [a] } }] } }],
    });
    const { dependencies, values } = getDatabase(id, owner.id);
    expect(values[a]![dependencies!.blocking]).toEqual([b]);
  });

  it("keeps a relation whose target isn't a database as text of the linked titles", () => {
    const db = randomUUID();
    const plain = createPage({ userId: owner.id, title: "Just a page" });
    const row = randomUUID();
    importPages(owner.id, {
      pages: [
        {
          id: db,
          title: "Odd",
          database: { properties: [{ name: "Ref", type: "relation", relationTo: plain.id }], rows: [{ id: row, title: "R", values: { Ref: [plain.id] } }] },
        },
      ],
    });
    const database = getDatabase(db, owner.id);
    expect(database.properties[0]).toMatchObject({ name: "Ref", type: "text" });
    expect(database.values[row]![database.properties[0]!.id]).toBe("Just a page");
  });

  it("accepts emoji, Lucide and image icons and drops anything else", () => {
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    importPages(owner.id, {
      pages: [
        { id: ids[0]!, title: "a", icon: "🐾" },
        { id: ids[1]!, title: "b", icon: "https://example.com/face.png" },
        { id: ids[2]!, title: "c", icon: "<img src=x onerror=alert(1)>" },
        { id: ids[3]!, title: "d", icon: "javascript:alert(1)" },
      ],
    });
    expect(ids.map((id) => getPage(id)!.icon)).toEqual(["🐾", "https://example.com/face.png", null, null]);
    expect(() => updatePage(ids[0]!, owner.id, { icon: "<b>" })).toThrow(/invalid icon/);
  });
});
