import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BlockNoteEditor, BlockNoteSchema, createInlineContentSpec, defaultInlineContentSpecs } from "@blocknote/core";
import { blocksToYDoc, yDocToBlocks } from "@blocknote/core/yjs";
import { createUser } from "./auth.ts";
import { createDatabase, createRow } from "./databases.ts";
import { db } from "./db.ts";
import { appendMarkdown, inlineToMarkdown, parseInline } from "./markdown.ts";
import {
  FRAGMENT,
  archivePage,
  createPage,
  docName,
  docToMarkdown,
  editPendingImport,
  linesLinking,
  mentionNotices,
  mentionedBy,
  onBacklinks,
  pagePreview,
  resolveMentionUsers,
  restorePage,
  storeDoc,
  trashPage,
  updatePage,
} from "./pages.ts";

// The editor's mention (src/editor/Mention.tsx) with the same config, minus React:
// BlockNote must read what the server writes, and the server what BlockNote writes.
const mention = createInlineContentSpec(
  {
    type: "mention",
    propSchema: { kind: { default: "page", values: ["page", "user", "date"] }, id: { default: "" }, date: { default: "" } },
    content: "none",
  },
  // Never rendered here: the server only reads and writes documents.
  { render: () => ({ dom: (globalThis as unknown as { document: { createElement(t: string): never } }).document.createElement("span") }) },
);
const schema = BlockNoteSchema.create({ inlineContentSpecs: { ...defaultInlineContentSpecs, mention } });
const editor = BlockNoteEditor.create({ schema });

const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const owner = createUser({ email: `mo${stamp}@t.local`, name: "Mira Owner", password: "password1", role: "owner" });
const member = createUser({ email: `mm${stamp}@t.local`, name: `Max ${stamp}`, password: "password1", role: "member" });

function docFrom(markdown: string): Y.Doc {
  const doc = new Y.Doc();
  appendMarkdown(doc.getXmlFragment(FRAGMENT), markdown);
  return doc;
}

const textOf = (id: string) => (db.prepare("SELECT text FROM pages WHERE id = ?").get(id) as { text: string }).text;

function save(pageId: string, doc: Y.Doc, userId: string) {
  storeDoc(docName(pageId), Y.encodeStateAsUpdate(doc), doc, userId);
}

describe("mentions in Markdown", () => {
  it("parses each kind and writes it back the same", () => {
    const md = "See @[Roadmap](/p/abc-1), ask @[Max](user:u1) by @[December 1, 2026](date:2026-12-01) ok";
    const spans = parseInline(md);
    expect(spans.map((s) => s.mention?.kind ?? null)).toEqual([null, "page", null, "user", null, "date", null]);
    expect(inlineToMarkdown(spans)).toBe(md);
  });

  it("leaves an escaped or unknown target as text", () => {
    expect(parseInline("\\@[x](/p/abc)").some((s) => s.mention)).toBe(false);
    expect(parseInline("@[x](https://e.com)")[0]!.mention).toBeUndefined();
    // Plain text that looks like a mention is escaped on the way out.
    const literal = [{ text: "@[x](/p/abc)", styles: {} }];
    expect(parseInline(inlineToMarkdown(literal))).toEqual(literal);
  });

  it("closes marks before a mention", () => {
    const md = inlineToMarkdown([
      { text: "bold ", styles: { bold: {} } },
      { text: "Max", styles: { bold: {} }, mention: { kind: "user", id: "u1", date: "" } },
    ]);
    expect(md).toBe("**bold** @[Max](user:u1)");
  });

  it("is BlockNote's own mention node", () => {
    const doc = docFrom("Hi @[Max](user:u1) on @[x](date:2026-12-01T15:00)");
    const [block] = yDocToBlocks(editor, doc, FRAGMENT);
    expect(block!.content).toEqual([
      { type: "text", text: "Hi ", styles: {} },
      { type: "mention", props: { kind: "user", id: "u1", date: "" } },
      { type: "text", text: " on ", styles: {} },
      { type: "mention", props: { kind: "date", id: "", date: "2026-12-01T15:00" } },
    ]);
  });

  it("reads mentions the editor wrote, with the words they stand for", () => {
    const target = createPage({ userId: owner.id, title: "Launch plan" });
    const doc = blocksToYDoc(
      editor,
      [
        {
          type: "paragraph",
          content: [
            "Read ",
            { type: "mention", props: { kind: "page", id: target.id, date: "" } },
            " with ",
            { type: "mention", props: { kind: "user", id: member.id, date: "" } },
            " ",
            { type: "mention", props: { kind: "date", id: "", date: "2026-12-01" } },
          ],
        },
      ] as never,
      FRAGMENT,
    );
    expect(docToMarkdown(doc)).toBe(
      `Read @[Launch plan](/p/${target.id}) with @[${member.name}](user:${member.id}) @[December 1, 2026](date:2026-12-01)`,
    );
  });
});

describe("mentions in the workspace", () => {
  it("keeps a page's text current when a page it mentions is renamed", () => {
    const target = createPage({ userId: owner.id, title: "Old name" });
    const source = createPage({ userId: owner.id, title: "Notes" });
    save(source.id, docFrom(`See @[x](/p/${target.id})`), owner.id);
    expect(textOf(source.id)).toBe(`See @[Old name](/p/${target.id})`);
    updatePage(target.id, owner.id, { title: "New name" });
    expect(textOf(source.id)).toBe(`See @[New name](/p/${target.id})`);
    expect(mentionedBy(target.id, owner.id).map((p) => p.id)).toEqual([source.id]);
  });

  it("doesn't spell out a private page's title in a shared page", () => {
    const secret = createPage({ userId: owner.id, title: "Salary review", private: true });
    const shared = createPage({ userId: owner.id, title: "Team" });
    save(shared.id, docFrom(`@[x](/p/${secret.id})`), owner.id);
    expect(textOf(shared.id)).toBe(`@[Private page](/p/${secret.id})`);
    // Nor does it list as a backlink for someone who can't open the source.
    const mine = createPage({ userId: owner.id, title: "Mine", private: true });
    save(mine.id, docFrom(`@[x](/p/${shared.id})`), owner.id);
    expect(mentionedBy(shared.id, member.id)).toEqual([]);
  });

  it("tells a person they were mentioned, once per line, by someone else", () => {
    const page = createPage({ userId: owner.id, title: `Plan ${stamp}` });
    const doc = docFrom(`Ping @[x](user:${member.id}) about this`);
    save(page.id, doc, owner.id);
    // Editing that line again, with the mention still in it, tells them nothing new.
    const texts: Y.XmlText[] = [];
    const find = (n: Y.XmlElement | Y.XmlFragment) =>
      n.toArray().forEach((c) => (c instanceof Y.XmlText ? texts.push(c) : c instanceof Y.XmlElement && find(c)));
    find(doc.getXmlFragment(FRAGMENT));
    texts[texts.length - 1]!.insert(texts[texts.length - 1]!.length, "!");
    save(page.id, doc, owner.id);
    const notes = mentionNotices(member.id).filter((n) => n.page_id === page.id);
    expect(notes).toHaveLength(1);
    expect(notes[0]!.by_user).toBe(owner.id);
    expect(notes[0]!.quote).toBe(`Ping @${member.name} about this`);
    // Mentioning yourself isn't a notification.
    save(page.id, docFrom(`Me @[x](user:${owner.id})`), owner.id);
    expect(mentionNotices(owner.id).filter((n) => n.page_id === page.id)).toEqual([]);
  });

  it("doesn't tell someone about a page they can't open", () => {
    const page = createPage({ userId: owner.id, title: "Private plan", private: true });
    save(page.id, docFrom(`@[x](user:${member.id})`), owner.id);
    expect(mentionNotices(member.id).filter((n) => n.page_id === page.id)).toEqual([]);
  });

  it("tells them when an agent writes the page before anyone opens it, and not again when it opens", () => {
    const page = createPage({ userId: owner.id, title: `Agent ${stamp}`, markdown: `- Hi **@[x](user:${member.id})**` });
    const notes = mentionNotices(member.id).filter((n) => n.page_id === page.id);
    expect(notes.map((n) => n.quote)).toEqual([`Hi @${member.name}`]);
    save(page.id, docFrom(`Hi @[x](user:${member.id})`), owner.id);
    expect(mentionNotices(member.id).filter((n) => n.page_id === page.id)).toHaveLength(1);
  });

  it("lets agents name people by email or name", () => {
    expect(resolveMentionUsers(`@[M](user:${member.email.toUpperCase()})`)).toBe(`@[M](user:${member.id})`);
    expect(resolveMentionUsers(`@[M](user:${encodeURIComponent(member.name)})`)).toBe(`@[M](user:${member.id})`);
    expect(resolveMentionUsers("@[M](user:nobody)")).toBe("@[M](user:nobody)");
  });
});

describe("mentions in a page title", () => {
  it("keeps the words in title and the mentions in title_md", () => {
    const target = createPage({ userId: owner.id, title: "Roadmap" });
    const page = createPage({ userId: owner.id, title: "" });
    const row = updatePage(page.id, owner.id, {
      titleMd: `Review @[x](/p/${target.id}) with @[x](user:${member.id}) @[x](date:2026-12-01)`,
    });
    expect(row.title).toBe(`Review Roadmap with @${member.name} @December 1, 2026`);
    expect(row.title_md).toBe(
      `Review @[Roadmap](/p/${target.id}) with @[${member.name}](user:${member.id}) @[December 1, 2026](date:2026-12-01)`,
    );
    // The person is told once; the page counts as a backlink.
    expect(mentionNotices(member.id).filter((n) => n.page_id === page.id).map((n) => n.quote)).toEqual([row.title]);
    updatePage(page.id, owner.id, { titleMd: row.title_md! + "!" });
    expect(mentionNotices(member.id).filter((n) => n.page_id === page.id)).toHaveLength(1);
    expect(mentionedBy(target.id, owner.id).map((p) => p.id)).toContain(page.id);
  });

  it("follows a rename of the page it mentions, and a plain rename drops the mentions", () => {
    const target = createPage({ userId: owner.id, title: "Draft" });
    const page = createPage({ userId: owner.id, title: "" });
    updatePage(page.id, owner.id, { titleMd: `Notes on @[x](/p/${target.id})` });
    updatePage(target.id, owner.id, { title: "Final" });
    const row = db.prepare("SELECT title, title_md FROM pages WHERE id = ?").get(page.id) as { title: string; title_md: string };
    expect(row.title).toBe("Notes on Final");
    expect(row.title_md).toBe(`Notes on @[Final](/p/${target.id})`);
    expect(updatePage(page.id, owner.id, { title: "Plain" }).title_md).toBeNull();
    expect(mentionedBy(target.id, owner.id).map((p) => p.id)).not.toContain(page.id);
  });

  it("keeps body mentions when the title changes, and the other way round", () => {
    const target = createPage({ userId: owner.id, title: "Spec" });
    const page = createPage({ userId: owner.id, title: "" });
    save(page.id, docFrom(`See @[x](/p/${target.id})`), owner.id);
    updatePage(page.id, owner.id, { titleMd: `About @[x](/p/${target.id})` });
    updatePage(page.id, owner.id, { title: "Plain" });
    expect(mentionedBy(target.id, owner.id).map((p) => p.id)).toContain(page.id);
  });
});

describe("backlinks", () => {
  const from = (id: string, user = owner) => mentionedBy(id, user.id).map((p) => p.id);

  it("counts mentions, links in the text and links to a page, and goes with them", () => {
    const target = createPage({ userId: owner.id, title: "Hub" });
    const linked = createPage({ userId: owner.id, title: "Links" });
    const changed: string[] = [];
    onBacklinks((id) => changed.push(id));
    save(linked.id, docFrom(`Intro\n\n- Read [the **hub**](https://kv.test/p/${target.id}#abc) first`), owner.id);
    expect(from(target.id)).toEqual([linked.id]);
    expect(changed).toEqual([target.id]);
    expect(linesLinking(linked.id, target.id)).toEqual(["Read the hub first"]);
    save(linked.id, docFrom("Intro"), owner.id);
    expect(from(target.id)).toEqual([]);
    expect(changed).toEqual([target.id, target.id]);
  });

  it("is there for a page an agent wrote that nobody opened yet", () => {
    const target = createPage({ userId: owner.id, title: "Spec" });
    const page = createPage({ userId: owner.id, title: "By an agent", markdown: `See @[Spec](/p/${target.id})` });
    expect(from(target.id)).toEqual([page.id]);
    editPendingImport(page.id, owner.id, "More", "append");
    expect(from(target.id)).toEqual([page.id]);
    editPendingImport(page.id, owner.id, "Something else", "replace");
    expect(from(target.id)).toEqual([]);
  });

  it("doesn't count being a sub-page, Trash, the Archive or a page someone can't open", () => {
    const parent = createPage({ userId: owner.id, title: "Parent" });
    const child = createPage({ userId: owner.id, title: "Child", parentId: parent.id });
    save(parent.id, docFrom(`[Child](/p/${child.id})`), owner.id);
    expect(from(child.id)).toEqual([]);
    const secret = createPage({ userId: owner.id, title: "Secret", private: true, markdown: `@[Child](/p/${child.id})` });
    expect(from(child.id)).toEqual([secret.id]);
    expect(from(child.id, member)).toEqual([]);
    trashPage(secret.id, owner.id);
    expect(from(child.id)).toEqual([]);
    restorePage(secret.id, owner.id);
    archivePage(secret.id, owner.id);
    expect(from(child.id)).toEqual([]);
  });
});

describe("the card on a hovered link", () => {
  it("has a page's first lines, cut between lines", () => {
    const page = createPage({ title: "Long", userId: owner.id });
    save(page.id, docFrom(["## Goal", "Ship **it**", ...Array.from({ length: 80 }, (_, i) => `Line ${i} ${"word ".repeat(10)}`.trim())].join("\n\n")), owner.id);
    const md = pagePreview(page.id, owner.id);
    expect(md.startsWith("## Goal\n\nShip **it**\n\nLine 0 word")).toBe(true);
    expect(md.length).toBeLessThanOrEqual(1500);
    expect(md.endsWith("word")).toBe(true);
  });

  it("has a database's first rows, as mentions, and none of their values", () => {
    const base = createDatabase({ userId: owner.id, title: "Leads" });
    const rows = Array.from({ length: 10 }, (_, i) => createRow(base.id, owner.id, { title: `Row [${i}]` }));
    trashPage(rows[0]!.id, owner.id);
    const spans = parseInline(pagePreview(base.id, owner.id)).filter((s) => s.mention);
    expect(spans).toHaveLength(8);
    expect(spans[0]!.mention).toMatchObject({ kind: "page", id: rows[1]!.id });
  });
});
