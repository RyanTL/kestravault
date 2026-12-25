import { describe, expect, it } from "vitest";
import { pagePath } from "./openLink";

const base = "https://kv.example.com:8443/p/here";

describe("pagePath", () => {
  it("finds the workspace's own pages, typed as a path or a full address", () => {
    expect(pagePath("/p/abc-1", base)).toBe("/p/abc-1");
    expect(pagePath("https://kv.example.com:8443/p/abc-1/", base)).toBe("/p/abc-1");
    expect(pagePath("/p/abc?v=board#block-1", base)).toBe("/p/abc?v=board#block-1");
    expect(pagePath("#block-1", base)).toBe("/p/here#block-1");
  });

  it("leaves everything else to open outside", () => {
    expect(pagePath("https://example.com/p/abc", base)).toBeNull();
    expect(pagePath("example.com/p/abc", base)).toBeNull();
    expect(pagePath("https://kv.example.com/p/abc", base)).toBeNull(); // another port is another app
    expect(pagePath("/api/files/abc", base)).toBeNull();
    expect(pagePath("mailto:a@b.co", base)).toBeNull();
    expect(pagePath("javascript:alert(1)", base)).toBeNull();
  });
});
