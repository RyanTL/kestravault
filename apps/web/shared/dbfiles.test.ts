import { describe, expect, it } from "vitest";
import { fileKind, fileText, filesInText, filesOf, readFileText } from "./dbfiles.ts";

const OWN = "/api/files/00000000-0000-4000-8000-000000000001";

describe("files in a cell", () => {
  it("are an address and a name, and read back the same", () => {
    expect(readFileText(fileText({ url: OWN, name: "My  plan.pdf " })!)).toEqual({ url: OWN, name: "My plan.pdf" });
    expect(readFileText(fileText({ url: "https://example.com/a%20b.png" })!)).toEqual({ url: "https://example.com/a%20b.png", name: "a b.png" });
    expect(readFileText("https://www.example.com/docs")).toEqual({ url: "https://www.example.com/docs", name: "example.com/docs" });
    expect(filesOf("nothing")).toEqual([]);
  });
  it("can only be one of ours or a web address", () => {
    for (const url of ["javascript:alert(1)", "data:text/html,x", "/api/files/../auth", "/p/x", "", "file:///etc/passwd"]) expect(fileText({ url })).toBeNull();
  });
  it("show as what they are", () => {
    const kind = (url: string, name = "") => fileKind(readFileText(`${url} ${name}`.trim()));
    expect(kind(OWN, "photo.JPG")).toBe("image");
    expect(kind(OWN, "notes.pdf")).toBe("pdf");
    expect(kind(OWN, "data")).toBe("file");
    expect(kind("https://example.com/clip.mp4?x=1")).toBe("video");
    expect(kind("https://example.com/about")).toBe("link");
    expect(kind("https://example.com/a.zip")).toBe("file");
  });
  it("are found in text", () => {
    expect(filesInText(`[Plan](${OWN}), https://example.com/a.png`)).toEqual([`${OWN} Plan`, "https://example.com/a.png"]);
  });
});
