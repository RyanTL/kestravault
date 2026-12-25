import { describe, expect, it } from "vitest";
import type { Comment } from "./api";
import { isPageThread, threadsOf, withLive, withReaction, withoutComment } from "./comments";

const c = (id: string, parentId: string | null = null, more: Partial<Comment> = {}): Comment => ({
  id, parentId, blockId: null, quote: null, anchor: null, userId: "u", via: null, body: id, bodyMd: null, createdAt: 1, editedAt: null, resolvedAt: null, reactions: [], ...more,
});

describe("threads", () => {
  it("puts replies under their first comment", () => {
    const threads = threadsOf([c("a", null, { quote: "x" }), c("b"), c("a1", "a"), c("b1", "b"), c("a2", "a"), c("lost", "gone")]);
    expect(threads.map((t) => [t.id, t.replies.map((r) => r.id), isPageThread(t)])).toEqual([
      ["a", ["a1", "a2"], false],
      ["b", ["b1"], true],
    ]);
  });

  it("gives a deleted first comment's place to its oldest reply", () => {
    const list = [c("a", null, { blockId: "b1", quote: "x", anchor: "[]" }), c("a1", "a"), c("a2", "a")];
    expect(withoutComment(list, "a").map((x) => [x.id, x.parentId, x.quote, x.blockId])).toEqual([
      ["a1", null, "x", "b1"],
      ["a2", "a1", null, null],
    ]);
    expect(withoutComment(list, "a1").map((x) => x.id)).toEqual(["a", "a2"]);
  });

  it("adds and takes back reactions", () => {
    const one = withReaction([], "👍", "u", true);
    const two = withReaction(one, "👍", "v", true);
    expect(two).toEqual([{ emoji: "👍", userIds: ["u", "v"] }]);
    expect(withReaction(two, "👍", "u", true)[0]!.userIds).toEqual(["v", "u"]);
    expect(withReaction(one, "👍", "u", false)).toEqual([]);
  });
});

describe("suggested edits", () => {
  const s = (id: string, outcome: "accepted" | null = null) => c(id, null, { suggestion: { changes: [], outcome }, resolvedAt: outcome ? 5 : null });
  const live = (id: string) => ({ id, blockId: "b", changes: [{ op: "add" as const, text: "red" }] });
  const shown = (list: Comment[]) => list.map((x) => [x.id, x.suggestion?.outcome ?? null, x.suggestion?.changes.length ?? 0]);

  it("show while they're in the page's text, saying what it says", () => {
    expect(shown(withLive([c("a"), s("s1"), s("s2")], [live("s1")], new Map()))).toEqual([["a", null, 0], ["s1", null, 1]]);
    expect(shown(withLive([s("s1")], null, new Map()))).toEqual([["s1", null, 0]]); // the page isn't here yet
  });
  it("stay in the list once settled, and open again when undo puts them back", () => {
    expect(shown(withLive([s("s1", "accepted")], [], new Map()))).toEqual([["s1", "accepted", 0]]);
    expect(withLive([s("s1", "accepted")], [live("s1")], new Map())[0]).toMatchObject({ resolvedAt: null, blockId: "b", suggestion: { outcome: null } });
  });
  it("come back at once from what was seen before", () => {
    expect(shown(withLive([], [live("s1"), live("unknown")], new Map([["s1", s("s1")]])))).toEqual([["s1", null, 1]]);
  });
  it("aren't about the page as a whole, wherever they are", () => {
    expect(threadsOf([s("s1")]).map(isPageThread)).toEqual([false]);
  });
});
