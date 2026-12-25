// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { openViewParam } from "./store";

describe("openViewParam", () => {
  it("picks the database's view and drops ?v= from the path", () => {
    expect(openViewParam("/p/db-1?v=view-2")).toBe("/p/db-1");
    expect(JSON.parse(localStorage.getItem("kv-dbview-db-1")!)).toBe("view-2");
  });

  it("leaves other paths and queries alone", () => {
    expect(openViewParam("/p/page-1")).toBe("/p/page-1");
    expect(openViewParam("/chat?q=hello")).toBe("/chat?q=hello");
    expect(openViewParam("/p/page-1?x=1")).toBe("/p/page-1?x=1");
  });
});
