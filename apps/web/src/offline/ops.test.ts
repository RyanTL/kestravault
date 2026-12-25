import { describe, expect, it } from "vitest";
import type { Database, Page } from "../api";
import { applyOps, opFor, pendingPageIds, queuedPageResponse, queuedResponse, type Op } from "./ops";

const page = (id: string, parentId: string | null = null, extra: Partial<Page> = {}): Page => ({
  id,
  parentId,
  title: id,
  icon: null,
  position: 1,
  private: false,
  createdBy: "u",
  createdAt: 1,
  updatedAt: 1,
  updatedBy: "u",
  deletedAt: null,
  archivedAt: null,
  isDatabase: false,
  aiLocked: false,
  cover: null,
  description: null,
  ...extra,
});

const ctx = (pages: Page[]) => ({ userId: "u", pages, now: 100 });

describe("which writes work offline", () => {
  it("makes a page only when the app chose its id", () => {
    expect(opFor("POST", "/api/pages", { title: "x" }, ctx([]))).toBeNull();
    const op = opFor("POST", "/api/pages", { id: "n1", parentId: "p", title: "Note" }, ctx([page("p", null, { private: true })]));
    expect(op).toMatchObject({ kind: "createPage", page: { id: "n1", parentId: "p", title: "Note", private: true, createdAt: 100 } });
  });

  it("leaves template pages (with Markdown) to the server", () => {
    expect(opFor("POST", "/api/pages", { id: "n1", markdown: "# Hi" }, ctx([]))).toBeNull();
  });

  it("knows page edits, Trash, favorites and database values", () => {
    const pages = [page("db", null, { isDatabase: true }), page("row", "db")];
    expect(opFor("PATCH", "/api/pages/a", { title: "T", junk: 1 }, ctx(pages))).toEqual({
      kind: "updatePage",
      id: "a",
      patch: { title: "T" },
    });
    expect(opFor("DELETE", "/api/pages/a", undefined, ctx(pages))).toEqual({ kind: "trashPage", id: "a" });
    expect(opFor("PUT", "/api/favorites/a", undefined, ctx(pages))).toEqual({ kind: "favorite", id: "a", on: true });
    expect(opFor("PATCH", "/api/rows/row", { values: { p1: "x" } }, ctx(pages))).toEqual({
      kind: "setValues",
      databaseId: "db",
      rowId: "row",
      values: { p1: "x" },
    });
    const many = opFor("PATCH", "/api/databases/db/rows", { rows: [{ id: "row", values: { p1: "x" } }] }, ctx(pages))!;
    expect(many).toEqual({ kind: "setRows", databaseId: "db", rows: [{ id: "row", values: { p1: "x" } }] });
    const read = applyOps("/api/databases/db", { database: { values: { row: { p2: "y" } } } }, [many]) as { database: { values: unknown } };
    expect(read.database.values).toEqual({ row: { p1: "x", p2: "y" } });
  });

  it("refuses the rest (schema, comments, AI, restore…)", () => {
    for (const [m, u] of [
      ["POST", "/api/databases/db/properties"],
      ["POST", "/api/pages/a/comments"],
      ["POST", "/api/ai/chat"],
      ["POST", "/api/pages/a/restore"],
      ["DELETE", "/api/pages/a/permanent"],
    ] as const)
      expect(opFor(m, u, {}, ctx([]))).toBeNull();
  });
});

describe("queued writes show in what the app reads", () => {
  const base = { pages: [page("a"), page("b", "a"), page("c")], archived: [], favorites: ["c"] };

  it("adds, edits, trashes (with sub-pages) and favorites", () => {
    const made = opFor("POST", "/api/pages", { id: "n", title: "New" }, ctx(base.pages))!;
    const ops: Op[] = [
      made,
      { kind: "updatePage", id: "c", patch: { title: "Renamed" } },
      { kind: "trashPage", id: "a" },
      { kind: "favorite", id: "n", on: true },
      { kind: "favorite", id: "c", on: false },
    ];
    const got = applyOps("/api/pages", base, ops) as typeof base;
    expect(got.pages.map((p) => p.id)).toEqual(["c", "n"]);
    expect(got.pages[0]!.title).toBe("Renamed");
    expect(got.favorites).toEqual(["n"]);
  });

  it("moving a page under a private one makes its sub-pages private too", () => {
    const pages = [page("priv", null, { private: true }), page("a"), page("b", "a")];
    const got = applyOps("/api/pages", { pages, favorites: [] }, [{ kind: "updatePage", id: "a", patch: { parentId: "priv" } }]) as {
      pages: Page[];
    };
    expect(got.pages.filter((p) => p.private).map((p) => p.id).sort()).toEqual(["a", "b", "priv"]);
  });

  it("puts new rows and values into the database", () => {
    const database = { id: "db", values: { r1: { p: "old", q: "keep" } } } as unknown as Database;
    const row = opFor("POST", "/api/databases/db/rows", { id: "r2", values: { p: "new" } }, ctx([]))!;
    const ops: Op[] = [row, { kind: "setValues", databaseId: "db", rowId: "r1", values: { p: null } }];
    const got = applyOps("/api/databases/db", { database }, ops) as { database: Database };
    expect(got.database.values).toEqual({ r1: { q: "keep" }, r2: { p: "new" } });
    expect(applyOps("/api/databases/other", { database }, ops)).toEqual({ database });
  });

  it("puts a date's reminder on, and takes it off", () => {
    const database = { id: "db", values: { r1: { due: "2026-12-25" } }, reminders: {} } as unknown as Database;
    const ops: Op[] = [];
    const shown = () => (applyOps("/api/databases/db", { database }, ops) as { database: Database }).database.reminders;
    const set = (remind: string | null) => opFor("PATCH", "/api/rows/r1", { reminders: { due: remind } }, ctx([page("r1", "db")]))!;
    ops.push(set("1d"));
    expect(shown()).toEqual({ r1: { due: "1d" } });
    ops.push(set(null));
    expect(shown()).not.toHaveProperty("r1.due");
  });

  it("answers for a page the server doesn't have yet", () => {
    const made = opFor("POST", "/api/pages", { id: "n", title: "New" }, ctx([]))!;
    const ops: Op[] = [made, { kind: "updatePage", id: "n", patch: { icon: "🌱" } }];
    expect(queuedPageResponse("/api/pages/n", ops)).toMatchObject({ page: { id: "n", icon: "🌱" }, breadcrumbs: [] });
    expect(queuedPageResponse("/api/pages/other", ops)).toBeUndefined();
    expect(pendingPageIds(ops)).toEqual(new Set(["n"]));
    expect(queuedResponse(made, ctx([]))).toEqual({ page: (made as Extract<Op, { kind: "createPage" }>).page });
  });
});
