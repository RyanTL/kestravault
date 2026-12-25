import { describe, expect, it } from "vitest";
import { LINK_PAGE_LIMIT, linkPageCandidates, pageTrail, type LinkPage } from "./linkPages";

const page = (patch: Partial<LinkPage> & Pick<LinkPage, "id">): LinkPage => ({
  parentId: null,
  title: patch.id,
  updatedAt: 0,
  deletedAt: null,
  archivedAt: null,
  ...patch,
});

describe("linkPageCandidates", () => {
  const pages = [
    page({ id: "old", title: "Meeting notes", updatedAt: 1 }),
    page({ id: "new", title: "Meeting agenda", updatedAt: 5 }),
    page({ id: "other", title: "Recipes", updatedAt: 9 }),
    page({ id: "gone", title: "Old meeting", updatedAt: 8, deletedAt: 1 }),
    page({ id: "arch", title: "Archived meeting", updatedAt: 7, archivedAt: 1 }),
    page({ id: "blank", title: "", updatedAt: 3 }),
  ];

  it("hides trashed and archived pages and lists the rest by recent edit", () => {
    expect(linkPageCandidates(pages, "").map((p) => p.id)).toEqual(["other", "new", "blank", "old"]);
  });

  it("matches the title you see, including an empty one shown as New page", () => {
    expect(linkPageCandidates(pages, "MEET").map((p) => p.id)).toEqual(["new", "old"]);
    expect(linkPageCandidates(pages, "new page").map((p) => p.id)).toEqual(["blank"]);
  });

  it("puts titles that start with the query ahead of later matches", () => {
    const list = [
      page({ id: "mid", title: "Team notes", updatedAt: 10 }),
      page({ id: "start", title: "Notes", updatedAt: 1 }),
    ];
    expect(linkPageCandidates(list, "notes").map((p) => p.id)).toEqual(["start", "mid"]);
  });

  it("stops after the menu's limit", () => {
    const many = Array.from({ length: LINK_PAGE_LIMIT + 5 }, (_, i) => page({ id: String(i), updatedAt: i }));
    expect(linkPageCandidates(many, "")).toHaveLength(LINK_PAGE_LIMIT);
  });
});

describe("pageTrail", () => {
  const byId = new Map([
    ["root", page({ id: "root", title: "Home" })],
    ["mid", page({ id: "mid", title: "Work", parentId: "root" })],
    ["leaf", page({ id: "leaf", title: "Notes", parentId: "mid" })],
    ["loop", page({ id: "loop", title: "A", parentId: "loop2" })],
    ["loop2", page({ id: "loop2", title: "B", parentId: "loop" })],
  ]);

  it("walks parents from the workspace root", () => {
    expect(pageTrail(byId, byId.get("leaf")!)).toBe("Home / Work");
    expect(pageTrail(byId, byId.get("root")!)).toBe("");
  });

  it("stops when a parent is missing or the chain loops", () => {
    expect(pageTrail(byId, page({ id: "x", parentId: "missing" }))).toBe("");
    expect(pageTrail(byId, byId.get("loop")!)).toBe("B");
  });
});
