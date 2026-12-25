import { describe, expect, it } from "vitest";
import type { Page } from "./api";
import { aiLockSource } from "./aiLock";

const page = (id: string, parentId: string | null, aiLocked = false): Page => ({
  id,
  parentId,
  title: id,
  icon: null,
  position: 0,
  private: false,
  createdBy: null,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: null,
  deletedAt: null,
  archivedAt: null,
  isDatabase: false,
  aiLocked,
  cover: null,
  description: null,
});

describe("aiLockSource", () => {
  const pages = [page("root", null, true), page("child", "root"), page("grandchild", "child"), page("open", null)];
  const byId = new Map(pages.map((p) => [p.id, p]));

  it("is the page itself when it is locked", () => {
    expect(aiLockSource(byId, byId.get("root"))?.id).toBe("root");
  });

  it("is inherited from the nearest locked ancestor", () => {
    expect(aiLockSource(byId, byId.get("grandchild"))?.id).toBe("root");
  });

  it("is undefined for pages with no lock above them", () => {
    expect(aiLockSource(byId, byId.get("open"))).toBeUndefined();
    expect(aiLockSource(byId, undefined)).toBeUndefined();
  });

  it("stops on a parent cycle", () => {
    const a = page("a", "b");
    const b = page("b", "a");
    expect(aiLockSource(new Map([["a", a], ["b", b]]), a)).toBeUndefined();
  });
});
