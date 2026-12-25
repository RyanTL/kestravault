import { describe, expect, it } from "vitest";
import { withScheme } from "./linkHref";

describe("withScheme", () => {
  it("gives a bare address https", () => {
    expect(withScheme("google.com")).toBe("https://google.com");
    expect(withScheme(" www.example.org/a?b=1#c ")).toBe("https://www.example.org/a?b=1#c");
  });

  it("makes an email address a mailto link", () => {
    expect(withScheme("ryan@example.com")).toBe("mailto:ryan@example.com");
  });

  it("leaves links with a scheme, and paths on this server, alone", () => {
    expect(withScheme("http://example.com")).toBe("http://example.com");
    expect(withScheme("mailto:a@b.co")).toBe("mailto:a@b.co");
    expect(withScheme("/p/abc")).toBe("/p/abc");
    expect(withScheme("#heading")).toBe("#heading");
    expect(withScheme("notes")).toBe("notes");
  });
});
