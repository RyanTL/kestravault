// @vitest-environment happy-dom
import "fake-indexeddb/auto";
import { Blob as NodeBlob } from "node:buffer";
import { BlockNoteEditor } from "@blocknote/core";
import { blocksToYDoc, yDocToBlocks } from "@blocknote/core/yjs";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { Database, Page } from "../api";
import { openPageCache } from "../editor/pageCache";
import { schema } from "../editor/schema";
import { convertDeviceExport, findManifest } from "../importer/deviceImport";
import type { ImportBlock } from "../importer/blocks";
import type { DraftPage } from "../importer/archiveImport";
import { bodyFor } from "../importer/runImport";
import { readZip, writeZip } from "../importer/zip";
import { idbSet } from "./db";
import { buildDeviceExport, readDeviceCopy, type Manifest } from "./deviceExport";
import type { QueuedOp } from "./ops";

const editor = BlockNoteEditor.create({ schema });
const USER = "u1";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HOME = id(1);
const NOTES = id(2);
const DIARY = id(3);
const TASKS = id(4);
const ROW_A = id(5);
const ROW_B = id(6);
const OFFLINE = id(7);
const IMAGE = id(8);
const QUEUED_FILE = id(9);
const ROW_FILE = id(10);

const page = (p: Partial<Page> & { id: string }): Page => ({
  parentId: null,
  title: "",
  icon: null,
  position: 1,
  private: false,
  createdBy: USER,
  createdAt: 1,
  updatedAt: 1,
  updatedBy: USER,
  deletedAt: null,
  archivedAt: null,
  isDatabase: false,
  aiLocked: false,
  cover: null,
  description: null,
  ...p,
});

const t = (text: string) => [{ type: "text", text, styles: {} }];

async function saveBody(pageId: string, blocks: unknown[]) {
  const doc = new Y.Doc();
  const cache = openPageCache(USER, pageId, doc)!;
  await cache.loaded;
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(blocksToYDoc(editor, blocks as never, "document-store")));
  await new Promise((r) => setTimeout(r, 20));
  cache.destroy();
  doc.destroy();
}

const database: Database = {
  id: TASKS,
  titleName: "Task",
  properties: [
    { id: "p-status", name: "Status", type: "select", position: 1, options: [{ id: "o-todo", name: "To do", color: "red" }, { id: "o-done", name: "Done", color: "green" }] },
    { id: "p-est", name: "Estimate", type: "number", position: 2, options: [], config: { format: "dollar" } },
    { id: "p-rel", name: "Blocks", type: "relation", position: 3, options: [], config: { databaseId: TASKS, syncedPropertyId: null } },
    { id: "p-made", name: "Created", type: "created_time", position: 4, options: [] },
    { id: "p-files", name: "Files", type: "files", position: 5, options: [] },
    { id: "p-id", name: "ID", type: "unique_id", position: 6, options: [], config: { prefix: "TASK" } },
  ],
  views: [],
  values: {
    [ROW_A]: { "p-status": "o-todo", "p-est": 12, "p-rel": [ROW_B], "p-files": [`/api/files/${ROW_FILE} brief.pdf`, "https://example.com/a.png"], "p-id": 4 },
    [ROW_B]: { "p-status": "o-done" },
  },
  tasks: null,
};

async function seed() {
  await idbSet(`r:${USER}:/api/pages`, {
    pages: [
      page({ id: HOME, title: "Home", icon: "🏠", position: 1 }),
      page({ id: NOTES, parentId: HOME, title: "Notes", position: 1 }),
      page({ id: TASKS, parentId: HOME, title: "Tasks", position: 2, isDatabase: true }),
      page({ id: ROW_A, parentId: TASKS, title: "Write it", position: 1 }),
      page({ id: ROW_B, parentId: TASKS, title: "Ship it", position: 2 }),
      page({ id: DIARY, title: "Diary", private: true, position: 2 }),
    ],
    archived: [],
    favorites: [],
  });
  await idbSet(`r:${USER}:/api/databases/${TASKS}`, { database });
  // Waiting in the outbox: a rename, a page made offline, a value changed.
  const outbox: QueuedOp[] = [
    { seq: 1, method: "PATCH", url: `/api/pages/${NOTES}`, body: {}, queuedAt: 2, op: { kind: "updatePage", id: NOTES, patch: { title: "Notes (renamed)" } } },
    { seq: 2, method: "POST", url: "/api/pages", body: {}, queuedAt: 2, op: { kind: "createPage", page: page({ id: OFFLINE, parentId: HOME, title: "Made offline", position: 3 }), body: {} } },
    { seq: 3, method: "PATCH", url: `/api/rows/${ROW_B}`, body: {}, queuedAt: 2, op: { kind: "setValues", databaseId: TASKS, rowId: ROW_B, values: { "p-est": 5 } } },
  ];
  await idbSet(`outbox:${USER}`, outbox);
  await idbSet(`u:${USER}:${QUEUED_FILE}`, { pageId: OFFLINE, name: "scan.pdf", type: "application/pdf", blob: new NodeBlob(["%PDF-1"]) /* clones through fake-indexeddb, unlike happy-dom's */ });
  await idbSet(`t:${USER}:${DIARY}`, "Dear diary\n\n- It rained.");

  await saveBody(HOME, [
    { type: "paragraph", content: t("Welcome home") },
    { type: "pageLink", props: { pageId: NOTES } },
    { type: "database", props: { pageId: TASKS } },
  ]);
  await saveBody(NOTES, [
    { type: "heading", props: { level: 2 }, content: t("Ideas") },
    { type: "paragraph", content: [{ type: "link", href: `/p/${HOME}`, content: t("back home") }] },
    { type: "image", props: { url: `/api/files/${IMAGE}`, name: "cat.png" } },
  ]);
  await saveBody(OFFLINE, [{ type: "file", props: { url: `/api/files/${QUEUED_FILE}`, name: "scan.pdf" } }]);
}

async function exportZip() {
  await seed();
  const copy = await readDeviceCopy(USER, (doc) => yDocToBlocks(editor, doc, "document-store"));
  // The service worker's cache isn't in this test environment: add the image it would hold.
  copy.files.set(ROW_FILE, { id: ROW_FILE, name: null, type: "application/pdf", data: new Uint8Array([37, 80, 68, 70]) });
  copy.files.set(IMAGE, { id: IMAGE, name: null, type: "image/png", data: new Uint8Array([137, 80, 78, 71]) });
  const files = buildDeviceExport(copy, { toMarkdown: (b) => editor.blocksToMarkdownLossy(b as never), source: "http://kv.test", now: 1 });
  return readZip(writeZip(files));
}

const text = (data: Uint8Array | undefined) => new TextDecoder().decode(data);
const hex = (s: string) => s.replace(/-/g, "");

describe("device export", () => {
  it("writes the page tree as Markdown, databases as CSV, and the files it has", async () => {
    const zip = await exportZip();
    const home = `Home ${hex(HOME)}`;
    const notes = `${home}/Notes (renamed) ${hex(NOTES)}.md`;
    const tasks = `${home}/Tasks ${hex(TASKS)}`;
    expect([...zip.keys()].sort()).toEqual(
      [
        `${home}.md`,
        notes,
        `${home}/Made offline ${hex(OFFLINE)}.md`,
        `${home}/Made offline ${hex(OFFLINE)}/scan.pdf`,
        `${home}/Notes (renamed) ${hex(NOTES)}/cat.png`,
        `${tasks}.csv`,
        `${tasks}/Write it ${hex(ROW_A)}.md`,
        `${tasks}/Write it ${hex(ROW_A)}/brief.pdf`,
        `${tasks}/Ship it ${hex(ROW_B)}.md`,
        `Diary ${hex(DIARY)}.md`,
        "kestravault.json",
      ].sort(),
    );
    const homeMd = text(zip.get(`${home}.md`));
    expect(homeMd).toContain("# Home");
    expect(homeMd).toContain(`[Notes (renamed)](Home%20${hex(HOME)}/Notes%20%28renamed%29%20${hex(NOTES)}.md)`);
    expect(homeMd).toContain(`[Tasks](Home%20${hex(HOME)}/Tasks%20${hex(TASKS)}.csv)`);
    const notesMd = text(zip.get(notes));
    expect(notesMd).toContain("## Ideas");
    expect(notesMd).toContain(`[back home](../Home%20${hex(HOME)}.md)`);
    expect(notesMd).toContain(`Notes%20%28renamed%29%20${hex(NOTES)}/cat.png`);
    // The queued value change is in; the computed column is listed but empty.
    // With a BOM, so spreadsheet apps read it as UTF-8 (TextDecoder drops it).
    expect([...zip.get(`${tasks}.csv`)!.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(text(zip.get(`${tasks}.csv`))).toBe("Task,Status,Estimate,Blocks,Created,Files,ID\nWrite it,To do,12,Ship it,,\"brief.pdf, a.png\",TASK-4\nShip it,Done,5,,,,\n");
    expect(text(zip.get(`${tasks}/Write it ${hex(ROW_A)}.md`))).toBe("# Write it\n\nStatus: To do\nEstimate: 12\nBlocks: Ship it\nFiles: brief.pdf, a.png\nID: TASK-4\n");
    // A body never saved on the device still has its text (the server's Markdown of it).
    expect(text(zip.get(`Diary ${hex(DIARY)}.md`))).toBe("# Diary\n\nDear diary\n\n- It rained.\n");
    expect(zip.get(`${home}/Notes (renamed) ${hex(NOTES)}/cat.png`)).toEqual(new Uint8Array([137, 80, 78, 71]));

    const manifest = JSON.parse(text(zip.get("kestravault.json"))) as Manifest;
    expect(manifest.pages.map((p) => p.title)).toEqual(["Home", "Notes (renamed)", "Tasks", "Write it", "Ship it", "Made offline", "Diary"]);
    expect(manifest.files.map((f) => f.name).sort()).toEqual(["brief.pdf", "cat.png", "scan.pdf"]);
  });

  it("comes back as the same tree, databases and files through the importer", async () => {
    const zip = await exportZip();
    let n = 100;
    const draft = convertDeviceExport(zip, findManifest(zip)!, {
      newId: () => id(n++),
      parseMarkdown: (md) => editor.tryParseMarkdownToBlocks(md) as unknown as ImportBlock[],
    });
    expect(draft.count).toBe(7);
    expect(draft.groups.map((g) => [g.private, g.pages.map((p) => p.title)])).toEqual([
      [false, ["Home"]],
      [true, ["Diary"]],
    ]);
    const home = draft.groups[0]!.pages[0]!;
    expect(home.icon).toBe("🏠");
    expect(home.children.map((p) => p.title)).toEqual(["Notes (renamed)", "Tasks", "Made offline"]);
    const [notes, tasks, offline] = home.children as [DraftPage, DraftPage, DraftPage];
    // Every id is new, and what pointed at the old ones follows.
    expect(home.id).not.toBe(HOME);
    const homeBody = JSON.stringify(home.blocks);
    expect(homeBody).toContain(notes.id);
    expect(homeBody).toContain(tasks.id);
    expect(homeBody).not.toContain(NOTES);
    expect(JSON.stringify(notes.blocks)).toContain(`/p/${home.id}`);

    const d = tasks.database!;
    expect(d.titleName).toBe("Task");
    expect(d.properties).toEqual([
      { name: "Status", type: "select", options: [{ name: "To do", color: "red" }, { name: "Done", color: "green" }] },
      { name: "Estimate", type: "number", numberFormat: "dollar" },
      { name: "Blocks", type: "relation", relationTo: tasks.id },
      { name: "Files", type: "files" },
      { name: "ID", type: "unique_id", prefix: "TASK" },
    ]);
    const [a, b] = d.rows as [DraftPage, DraftPage];
    const brief = draft.files.find((f) => f.name === "brief.pdf")!;
    expect(a.values).toEqual({ Status: "To do", Estimate: 12, Blocks: [b.id], Files: [`/api/files/${brief.id} brief.pdf`, "https://example.com/a.png"], ID: 4 });
    expect(b.values).toEqual({ Status: "Done", Estimate: 5 });

    const imageUrl = /\/api\/files\/([0-9a-f-]{36})/.exec(JSON.stringify(notes.blocks))![1];
    expect(draft.files.map((f) => [f.name, f.pageId]).sort()).toEqual([
      ["brief.pdf", a.id],
      ["cat.png", notes.id],
      ["scan.pdf", offline.id],
    ]);
    expect(draft.files.find((f) => f.name === "cat.png")!.id).toBe(imageUrl);

    const diary = draft.groups[1]!.pages[0]!;
    // A body known only as Markdown comes back formatted.
    expect(diary.blocks.map((b) => [b.type, (b.content as { text: string }[])[0]!.text])).toEqual([
      ["paragraph", "Dear diary"],
      ["bulletListItem", "It rained."],
    ]);
    // Bodies build into the editor's document again.
    for (const p of [home, notes, offline, diary]) expect(bodyFor(p.blocks)).toBeTruthy();
  });

  it("puts a synced block's content on each page showing it", async () => {
    await seed();
    await saveBody("synced:s-1", [{ type: "heading", props: { level: 3 }, content: t("Shared") }, { type: "pageLink", props: { pageId: NOTES } }]);
    await idbSet(`r:${USER}:/api/synced/s-2`, { synced: { id: "s-2", access: true, text: "Only its text" } });
    await saveBody(ROW_A, [
      { type: "syncedBlock", props: { syncedId: "s-1" } },
      { type: "bulletListItem", content: t("List"), children: [{ type: "syncedBlock", props: { syncedId: "s-1" } }, { type: "syncedBlock", props: { syncedId: "s-2" } }] },
    ]);
    const copy = await readDeviceCopy(USER, (doc) => yDocToBlocks(editor, doc, "document-store"));
    const body = copy.bodies.get(ROW_A) as { blocks: { id: string; type: string; children: { id: string; type: string }[] }[] };
    const [heading, link, list] = body.blocks;
    expect([heading!.type, link!.type, list!.type, ...list!.children.map((b) => b.type)]).toEqual(["heading", "pageLink", "bulletListItem", "heading", "pageLink", "paragraph"]);
    expect(list!.children[0]!.id).not.toBe(heading!.id);
    expect(JSON.stringify(body)).toContain("Only its text");
  });

  it("says so when the device has no copy", async () => {
    await expect(readDeviceCopy("nobody", () => [])).rejects.toThrow(/no copy of the workspace/);
  });
});
