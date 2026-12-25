import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { describe, expect, it } from "vitest";
import {
  RUN_GAP,
  activityDetail,
  asAgent,
  asRestore,
  currentAgent,
  describeData,
  parseData,
  diffText,
  getActivity,
  laterActivity,
  listActivity,
  diffHunks,
  pageEditDetail,
  pageEdits,
  recordEdit,
  restoreAction,
} from "./activity.ts";
import { createUser } from "./auth.ts";
import {
  addProperty,
  addView,
  createDatabase,
  createRow,
  deleteProperty,
  deleteView,
  listProperties,
  listViews,
  restoreDataChange,
  setRowValues,
  updateView,
} from "./databases.ts";
import { db } from "./db.ts";
import { appendMarkdown } from "./markdown.ts";
import { runTool, type McpContext } from "./mcp.ts";
import {
  FRAGMENT,
  createPage,
  docName,
  docToMarkdown,
  loadDoc,
  restorePage,
  storeDoc,
  trashPage,
  updatePage,
} from "./pages.ts";

const stamp = randomUUID().slice(0, 8);
const alice = createUser({ email: `a${stamp}@act.local`, name: "Alice", password: "password1", role: "owner" });
const bob = createUser({ email: `b${stamp}@act.local`, name: "Bob", password: "password1", role: "member" });

/** Save a page body the way the collaboration server does, as `userId`. */
function save(pageId: string, markdown: string, userId?: string) {
  const doc = new Y.Doc();
  appendMarkdown(doc.getXmlFragment(FRAGMENT), markdown);
  storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, userId);
  doc.destroy();
}
const entries = (pageId: string, userId = alice.id) => listActivity(userId, { limit: 100 }).items.filter((i) => i.pageId === pageId);
/** Pretend the page's latest entry happened `ms` ago. */
const age = (pageId: string, ms: number) =>
  db.prepare("UPDATE page_activity SET updated_at = updated_at - ?, started_at = started_at - ? WHERE page_id = ?").run(ms, ms, pageId);

describe("diffText", () => {
  it("lists added and removed lines, ignoring blanks and unchanged lines", () => {
    const d = diffText("# Plan\n\nkeep\nold line\nend", "# Plan\n\nkeep\nnew line\n- [ ] a task\nend");
    expect(d.added).toEqual(["new line", "a task"]);
    expect(d.removed).toEqual(["old line"]);
    expect(d.addedCount).toBe(2);
    expect(d.removedCount).toBe(1);
  });

  it("shows only the first few lines but counts them all", () => {
    const d = diffText("", Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n"));
    expect(d.added).toHaveLength(3);
    expect(d.addedCount).toBe(10);
  });
});

describe("page history", () => {
  it("records a new page and folds its maker's first edits into it", () => {
    const page = createPage({ userId: alice.id, title: "Roadmap" });
    save(page.id, "First idea", alice.id);
    save(page.id, "First idea\n\nSecond idea", alice.id);
    const [entry, ...rest] = entries(page.id);
    expect(rest).toHaveLength(0);
    expect(entry).toMatchObject({ kind: "created", userId: alice.id, pageTitle: "Roadmap" });
    expect(entry!.diff?.added).toEqual(["First idea", "Second idea"]);
  });

  it("batches one person's run of edits, and starts a new entry for someone else or after a pause", () => {
    const page = createPage({ userId: alice.id, title: "Notes", activity: false });
    save(page.id, "a", alice.id); // its first save is the body appearing, not an edit
    expect(entries(page.id)).toHaveLength(0);
    save(page.id, "a\n\nb", alice.id);
    save(page.id, "a\n\nb\n\nc", alice.id);
    expect(entries(page.id)).toHaveLength(1);
    expect(entries(page.id)[0]).toMatchObject({ kind: "edited", diff: { added: ["b", "c"] } });

    save(page.id, "a\n\nc", bob.id);
    const [bobs, alices] = entries(page.id);
    expect(bobs).toMatchObject({ kind: "edited", userId: bob.id, diff: { removed: ["b"], added: [] } });
    expect(alices!.userId).toBe(alice.id);

    age(page.id, RUN_GAP + 1000);
    save(page.id, "a\n\nc\n\nd", bob.id);
    expect(entries(page.id)).toHaveLength(3);
  });

  it("drops a run that ends where it started", () => {
    const page = createPage({ userId: alice.id, title: "Draft", activity: false });
    save(page.id, "same", alice.id);
    save(page.id, "same\n\noops", bob.id);
    save(page.id, "same", bob.id);
    expect(entries(page.id)).toHaveLength(0);
  });

  it("records renames, Trash and restore", () => {
    const page = createPage({ userId: alice.id, title: "Old name", activity: false });
    updatePage(page.id, bob.id, { title: "New name" });
    expect(entries(page.id)[0]).toMatchObject({ kind: "edited", title: { from: "Old name", to: "New name" } });
    trashPage(page.id, alice.id);
    expect(entries(page.id)[0]).toMatchObject({ kind: "trashed", inTrash: true });
    restorePage(page.id, alice.id);
    expect(entries(page.id)[0]).toMatchObject({ kind: "restored", inTrash: false });
  });

  it("includes everyone's comments, and hides private pages from others", () => {
    const shared = createPage({ userId: bob.id, title: "Shared", activity: false });
    db.prepare("INSERT INTO comments (id, page_id, user_id, body, created_at) VALUES (?, ?, ?, ?, ?)").run(
      randomUUID(),
      shared.id,
      bob.id,
      "Looks good",
      Date.now(),
    );
    expect(entries(shared.id, alice.id)[0]).toMatchObject({ kind: "commented", body: "Looks good" });

    const secret = createPage({ userId: alice.id, title: "Secret", private: true });
    recordEdit(secret.id, alice.id, { beforeTitle: "Secret", afterTitle: "Very secret" });
    expect(entries(secret.id, alice.id).length).toBeGreaterThan(0);
    expect(entries(secret.id, bob.id)).toHaveLength(0);
  });

  it("names the agent that edited as a person, keeps its run apart, and keeps the page from before it", async () => {
    const page = createPage({ userId: alice.id, title: "Plan", activity: false });
    save(page.id, "Keep this", alice.id);
    save(page.id, "Keep this\n\nMine", alice.id);
    // An agent with Alice's token, through the MCP tools, the way /mcp runs them.
    const ctx: McpContext = {
      user: { id: alice.id, email: "", name: "Alice", color: "", role: "owner" },
      origin: "https://kv.test",
      broadcast: () => {},
      via: "Grok bot",
      editDoc: async (pageId, user, edit) => {
        const doc = new Y.Doc();
        const stored = loadDoc(docName(pageId));
        if (stored) Y.applyUpdate(doc, stored);
        edit(doc.getXmlFragment(FRAGMENT));
        storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, user.id, { via: currentAgent() });
        doc.destroy();
      },
    };
    const out = await runTool("replace_page_content", { page_id: page.id, markdown: "Rewritten by the bot" }, ctx);
    expect(out.ok).toBe(true);
    await runTool("update_page", { page_id: page.id, title: "Bot plan" }, ctx);

    const [bot, own] = entries(page.id);
    expect(bot).toMatchObject({
      via: "Grok bot",
      userId: alice.id,
      title: { from: "Plan", to: "Bot plan" },
      diff: { added: ["Rewritten by the bot"], removed: ["Keep this", "Mine"] },
      restore: "revert",
    });
    expect(own).toMatchObject({ via: null, diff: { added: ["Mine"] } });

    // Restore has the document from just before the bot's run.
    const row = getActivity(bot!.id)!;
    const before = new Y.Doc();
    Y.applyUpdate(before, new Uint8Array(row.before_doc!));
    expect(docToMarkdown(before)).toBe("Keep this\n\nMine");
    expect(laterActivity(row)).toBe(0);
    expect(laterActivity(getActivity(own!.id)!)).toBe(1);

    // And the full list of what it changed.
    expect(activityDetail(alice.id, bot!.id)?.diff?.removed).toEqual(["Keep this", "Mine"]);
    expect(activityDetail(bob.id, bot!.id)).not.toBeNull();
  });

  it("gives a restore its own entry, even inside the person's open run", () => {
    const base = createDatabase({ userId: alice.id, title: "Inbox restore" });
    const notes = addProperty(base.id, alice.id, { name: "Notes", type: "text" });
    const row = createRow(base.id, alice.id, { title: "Row" });
    setRowValues(row.id, alice.id, { [notes.id]: "First" });
    setRowValues(row.id, alice.id, { [notes.id]: "Second" });
    const [run] = entries(row.id);
    asRestore(() => restoreDataChange("values", row.id, parseData(getActivity(run!.id)!.data), alice.id));
    const [restore, original] = entries(row.id);
    expect(restore).toMatchObject({ lines: ["Notes: Second → empty"] });
    expect(original).toMatchObject({ lines: ["Notes: empty → Second"] });
  });

  it("describes comment changes", () => {
    const snap = (resolved_at: number | null) => ({ body: "Hi", resolved_at });
    expect(
      describeData("comment", {
        a: { label: "Hi", before: snap(null), after: snap(5) },
        b: { label: "Bye", before: snap(5), after: snap(null) },
        c: { label: "Gone", before: snap(null), after: null },
      }),
    ).toEqual(["Resolved a comment: “Hi”", "Reopened a comment: “Bye”", "Deleted a comment: “Gone”"]);
  });

  it("offers the right way back for each kind of entry", () => {
    const base = { has_doc: 0, before_title: null, after_title: null };
    expect(restoreAction({ ...base, kind: "edited", has_doc: 1 }, false)).toBe("revert");
    expect(restoreAction({ ...base, kind: "edited", before_title: "a", after_title: "b" }, false)).toBe("revert");
    expect(restoreAction({ ...base, kind: "created" }, false)).toBe("trash");
    expect(restoreAction({ ...base, kind: "created" }, true)).toBeNull();
    expect(restoreAction({ ...base, kind: "trashed" }, true)).toBe("untrash");
    expect(restoreAction({ ...base, kind: "trashed" }, false)).toBeNull();
  });

  it("records an agent's changes to row values and restores them", () => {
    const base = createDatabase({ userId: alice.id, title: "Leads" });
    const notes = addProperty(base.id, alice.id, { name: "Notes", type: "text" });
    const row = createRow(base.id, alice.id, { title: "Acme", values: { [notes.id]: "Warm lead" } });
    expect(entries(row.id).filter((e) => e.kind === "values")).toHaveLength(0); // part of making the row

    asAgent("Grok bot", () => {
      setRowValues(row.id, alice.id, { [notes.id]: "Not interested" });
      setRowValues(row.id, alice.id, { [notes.id]: "Spam" }); // same run
    });
    const [entry] = entries(row.id);
    expect(entry).toMatchObject({ kind: "values", via: "Grok bot", lines: ["Notes: Warm lead → Spam"], restore: "revert" });

    const stored = getActivity(entry!.id)!;
    restoreDataChange("values", row.id, parseData(stored.data), alice.id);
    expect(db.prepare("SELECT value FROM db_values WHERE page_id = ? AND property_id = ?").get(row.id, notes.id)).toEqual({
      value: JSON.stringify("Warm lead"),
    });
    expect(entries(row.id)[0]).toMatchObject({ kind: "values", via: null, lines: ["Notes: Spam → Warm lead"] });
  });

  it("brings back a deleted column with its values and the views that used it", () => {
    const base = createDatabase({ userId: alice.id, title: "Deals" });
    const stage = addProperty(base.id, alice.id, { name: "Stage", type: "select", options: [{ name: "Won" }] });
    const won = stage.options[0]!.id;
    const row = createRow(base.id, alice.id, { title: "Big deal", values: { [stage.id]: won } });
    const view = listViews(base.id)[0]!;
    updateView(base.id, view.id, alice.id, { config: { ...view.config, sorts: [{ propertyId: stage.id, direction: "asc" }] } });

    age(base.id, RUN_GAP + 1000);
    deleteProperty(base.id, stage.id, bob.id);
    const [deleted] = entries(base.id);
    expect(deleted).toMatchObject({ kind: "column", userId: bob.id, lines: ["Deleted column “Stage”"] });

    restoreDataChange("column", base.id, parseData(getActivity(deleted!.id)!.data), alice.id);
    expect(listProperties(base.id).find((p) => p.id === stage.id)?.name).toBe("Stage");
    expect(db.prepare("SELECT value FROM db_values WHERE page_id = ? AND property_id = ?").get(row.id, stage.id)).toEqual({
      value: JSON.stringify(won),
    });
    expect(listViews(base.id).find((v) => v.id === view.id)!.config.sorts).toEqual([{ propertyId: stage.id, direction: "asc" }]);
    expect(entries(base.id)[0]).toMatchObject({ kind: "column", lines: ["Added column “Stage” (select)"] });
  });

  it("restores a renamed or deleted view", () => {
    const base = createDatabase({ userId: alice.id, title: "Board" });
    const extra = addView(base.id, alice.id, { name: "Mine", type: "table" });
    age(base.id, RUN_GAP + 1000);
    updateView(base.id, extra.id, bob.id, { name: "Bob's" });
    deleteView(base.id, extra.id, bob.id);
    const [entry] = entries(base.id);
    expect(entry).toMatchObject({ kind: "view", lines: ["Deleted view “Mine”"] });
    restoreDataChange("view", base.id, parseData(getActivity(entry!.id)!.data), alice.id);
    expect(listViews(base.id).find((v) => v.id === extra.id)?.name).toBe("Mine");
  });

  it("pages through older entries", () => {
    const page = createPage({ userId: alice.id, title: "Busy", activity: false });
    for (let i = 0; i < 5; i++) {
      recordEdit(page.id, i % 2 ? alice.id : bob.id, { beforeTitle: `t${i}`, afterTitle: `t${i + 1}` });
      age(page.id, 1); // distinct times
    }
    const first = listActivity(alice.id, { limit: 2 });
    expect(first.items).toHaveLength(2);
    const second = listActivity(alice.id, { limit: 2, before: first.next! });
    expect(second.items.every((i) => i.at < first.items[1]!.at)).toBe(true);
  });
});

describe("page edits (the Edited button)", () => {
  it("lists who edited a page, through which agent, down to who made it", () => {
    const page = createPage({ userId: alice.id, title: "Plan" });
    save(page.id, "Start", alice.id);
    age(page.id, RUN_GAP + 1000);
    asAgent("Claude", () => save(page.id, "Start\n\nMore", bob.id));
    const [edit, created] = pageEdits(page.id);
    expect(edit).toMatchObject({ kind: "edited", userId: bob.id, via: "Claude" });
    expect(created).toMatchObject({ kind: "created", userId: alice.id, via: null });

    // Bob's own edit isn't Claude's: it's a line of its own.
    save(page.id, "Start\n\nMore\n\nMine", bob.id);
    expect(pageEdits(page.id).map((e) => [e.kind, e.via])).toEqual([
      ["edited", null],
      ["edited", "Claude"],
      ["created", null],
    ]);
  });

  it("makes one line of one person's runs in a row, and leaves out comments and no-op runs", () => {
    const page = createPage({ userId: alice.id, title: "Log", activity: false });
    save(page.id, "a", alice.id);
    save(page.id, "a\n\nb", bob.id);
    age(page.id, RUN_GAP + 1000);
    save(page.id, "a\n\nb\n\nc", bob.id);
    age(page.id, RUN_GAP + 1000);
    save(page.id, "a\n\nb\n\nc\n\noops", alice.id);
    save(page.id, "a\n\nb\n\nc", alice.id); // undone: changed nothing
    const edits = pageEdits(page.id);
    expect(edits.map((e) => [e.kind, e.userId])).toEqual([
      ["edited", bob.id],
      ["created", alice.id], // made before the history was kept: from the page itself
    ]);
  });
});

describe("what an edit changed, and where", () => {
  it("shows changed lines with context, under their heading, and a line to find them by", () => {
    const before = "# Intro\n\nHello\n\n# Plan\n\n- [ ] One\n\n- [ ] Two\n\n- [ ] Three\n\nEnd";
    const after = "# Intro\n\nHello\n\n# Plan\n\n- [ ] One\n\n- [x] Two\n\n- [ ] Three\n\nEnd";
    const { hunks, more } = diffHunks(before, after);
    expect(more).toBe(0);
    expect(hunks).toHaveLength(1);
    expect(hunks[0]!.where).toBe("Plan");
    expect(hunks[0]!.anchor).toBe("Two");
    expect(hunks[0]!.lines.map((l) => [l.op, l.style, l.text])).toEqual([
      ["same", "h1", "Plan"],
      ["same", "todo", "One"],
      ["del", "todo", "Two"],
      ["add", "done", "Two"],
      ["same", "todo", "Three"],
      ["same", "p", "End"],
    ]);
  });

  it("puts far-apart changes in separate stretches, and finds a deletion by the text after it", () => {
    const lines = Array.from({ length: 20 }, (_, i) => `Line ${i}`);
    const after = [...lines];
    after[1] = "Line one";
    after.splice(15, 1);
    const { hunks } = diffHunks(lines.join("\n"), after.join("\n"));
    expect(hunks).toHaveLength(2);
    expect(hunks[0]!.where).toBeNull();
    expect(hunks[1]!.lines.filter((l) => l.op === "del").map((l) => l.text)).toEqual(["Line 15"]);
    expect(hunks[1]!.anchor).toBe("Line 16");
  });

  it("opens a line of the Activity on everything its runs changed", () => {
    const page = createPage({ userId: alice.id, title: "Spec", activity: false });
    save(page.id, "# Goals\n\nShip it", alice.id);
    asAgent("Claude", () => {
      save(page.id, "# Goals\n\nShip it\n\nWrite tests", bob.id);
      updatePage(page.id, bob.id, { title: "Spec v2" });
    });
    const [line] = pageEdits(page.id);
    expect(line).toMatchObject({ via: "Claude", userId: bob.id });
    const detail = pageEditDetail(page.id, line!.ids);
    expect(detail.title).toEqual({ from: "Spec", to: "Spec v2" });
    expect(detail.hunks[0]!.where).toBe("Goals");
    expect(detail.hunks[0]!.lines.filter((l) => l.op === "add").map((l) => l.text)).toEqual(["Write tests"]);
    // Entries of another page aren't read.
    expect(pageEditDetail(createPage({ userId: alice.id, title: "Other" }).id, line!.ids).hunks).toEqual([]);
  });
});
