import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { createUser } from "./auth.ts";
import { db, ftsReady, syncPagesFts } from "./db.ts";
import {
  FRAGMENT,
  createPage,
  docName,
  ftsQuery,
  purgePage,
  restorePage,
  searchPages,
  storeDoc,
  trashPage,
  updatePage,
} from "./pages.ts";

const stamp = Date.now();
const owner = createUser({ email: `so${stamp}@t.local`, name: "Owner", password: "password1", role: "owner" });
const member = createUser({ email: `sm${stamp}@t.local`, name: "Member", password: "password1", role: "member" });

// A word no other test page contains, so results are only this test's pages.
let n = 0;
const word = () => `zq${stamp.toString(36)}x${(n++).toString(36)}`;
const ids = (userId: string, q: string) => searchPages(userId, q).map((r) => r.id);

function docWith(text: string): Y.Doc {
  const doc = new Y.Doc();
  const group = new Y.XmlElement("blockGroup");
  const container = new Y.XmlElement("blockContainer");
  const para = new Y.XmlElement("paragraph");
  const t = new Y.XmlText();
  t.insert(0, text);
  para.insert(0, [t]);
  container.insert(0, [para]);
  group.insert(0, [container]);
  doc.getXmlFragment(FRAGMENT).insert(0, [group]);
  return doc;
}

afterEach(() => vi.restoreAllMocks());

describe("page search (FTS5)", () => {
  it("is available in this Node's SQLite", () => {
    expect(ftsReady).toBe(true);
  });

  it("matches words in the title and in the body", () => {
    const warn = vi.spyOn(console, "warn");
    const w = word();
    const inTitle = createPage({ userId: owner.id, title: `Notes about ${w}` });
    const inBody = createPage({ userId: owner.id, title: "Plain", markdown: `Some body text with ${w} inside.` });
    expect(ids(owner.id, w).sort()).toEqual([inTitle.id, inBody.id].sort());
    const hit = searchPages(owner.id, w).find((r) => r.id === inBody.id);
    expect(hit?.snippet).toContain(w);
    expect(warn).not.toHaveBeenCalled(); // served by FTS, not the LIKE fallback
  });

  it("matches a prefix of a word, and every word of a multi-word query", () => {
    const w = word();
    const page = createPage({ userId: owner.id, title: `${w}ology handbook` });
    createPage({ userId: owner.id, title: `${w}ology only` });
    expect(ids(owner.id, w.slice(0, -1))).toContain(page.id);
    expect(ids(owner.id, `${w} hand`)).toEqual([page.id]);
  });

  it("ranks a title match above a body match", () => {
    const w = word();
    const body = createPage({ userId: owner.id, title: "Body first", markdown: `${w} ${w} ${w} appears here` });
    const title = createPage({ userId: owner.id, title: w });
    // The body page was created first and is updated later, so recency alone would rank it first.
    updatePage(body.id, owner.id, { title: "Body first, edited" });
    expect(ids(owner.id, w)).toEqual([title.id, body.id]);
  });

  it("excludes trashed pages and pages the user can't see", () => {
    const w = word();
    const shared = createPage({ userId: owner.id, title: `${w} shared` });
    const secret = createPage({ userId: owner.id, title: `${w} secret`, private: true });
    const trashed = createPage({ userId: owner.id, title: `${w} trashed` });
    trashPage(trashed.id, owner.id);
    expect(ids(member.id, w)).toEqual([shared.id]);
    expect(ids(owner.id, w).sort()).toEqual([shared.id, secret.id].sort());
    restorePage(trashed.id, owner.id);
    expect(ids(member.id, w)).toContain(trashed.id);
  });

  it("follows edits to the title and the body", () => {
    const before = word();
    const after = word();
    const body = word();
    const page = createPage({ userId: owner.id, title: before });
    updatePage(page.id, owner.id, { title: after });
    expect(ids(owner.id, before)).toEqual([]);
    expect(ids(owner.id, after)).toEqual([page.id]);
    storeDoc(docName(page.id), new Uint8Array(), docWith(`fresh ${body} text`), owner.id);
    expect(ids(owner.id, body)).toEqual([page.id]);
  });

  it("drops deleted pages, including cascaded children", () => {
    const w = word();
    const parent = createPage({ userId: owner.id, title: `${w} parent` });
    const child = createPage({ userId: owner.id, parentId: parent.id, title: `${w} child` });
    expect(ids(owner.id, w)).toHaveLength(2);
    purgePage(parent.id, owner.id);
    expect(ids(owner.id, w)).toEqual([]);
    const left = db.prepare("SELECT COUNT(*) AS n FROM pages_fts WHERE page_id IN (?, ?)").get(parent.id, child.id) as {
      n: number;
    };
    expect(left.n).toBe(0);
  });

  it("handles quotes, stars and other FTS syntax as plain text", () => {
    const w = word();
    const page = createPage({ userId: owner.id, title: `${w} "quoted" title` });
    for (const q of [`"${w}`, `${w}"`, `${w}*`, `*${w}`, `${w} AND`, `NEAR(${w})`, `${w} -x`, `title:${w}`, `(${w}`]) {
      expect(() => searchPages(owner.id, q)).not.toThrow();
    }
    expect(ids(owner.id, `"${w}`)).toEqual([page.id]);
    expect(ids(owner.id, `${w} "quoted"`)).toEqual([page.id]);
    expect(searchPages(owner.id, "*")).toBeInstanceOf(Array);
    expect(searchPages(owner.id, `" '`)).toBeInstanceOf(Array);
    expect(ftsQuery(`a"b *`)).toBe(`"a""b"*`);
    expect(ftsQuery("  ")).toBeNull();
  });

  it("falls back to LIKE matching when the FTS query fails", () => {
    const w = word();
    const page = createPage({ userId: owner.id, title: `${w} fallback` });
    const prepare = db.prepare.bind(db);
    vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
      if (sql.includes("pages_fts MATCH")) throw new Error("no such module: fts5");
      return prepare(sql);
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(ids(owner.id, w)).toEqual([page.id]);
  });

  it("rebuilds the index when it has drifted from the pages", () => {
    const w = word();
    const page = createPage({ userId: owner.id, title: w });
    db.prepare("DELETE FROM pages_fts WHERE page_id = ?").run(page.id);
    expect(ids(owner.id, w)).toEqual([]);
    expect(syncPagesFts()).toBe(true);
    expect(ids(owner.id, w)).toEqual([page.id]);
    expect(syncPagesFts()).toBe(false);
  });
});
