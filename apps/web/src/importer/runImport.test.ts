// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { bodyFor } from "./runImport";
import type { ImportBlock } from "./blocks";

// Every block type the importers produce must pass the editor schema, or it
// would be dropped from the page.
describe("bodyFor", () => {
  it("builds the editor's document for every block type the importers make", () => {
    const t = (text: string) => [{ type: "text" as const, text, styles: {} }];
    const blocks: ImportBlock[] = [
      { type: "heading", props: { level: 2, isToggleable: true, textColor: "blue" }, content: t("Heading"), children: [{ type: "paragraph", content: t("in") }] },
      { type: "paragraph", props: { backgroundColor: "yellow" }, content: [{ type: "text", text: "x", styles: { bold: true, textColor: "red" } }, { type: "link", href: "https://e.com", content: t("l") }] },
      { type: "bulletListItem", content: t("b"), children: [{ type: "numberedListItem", content: t("n") }] },
      { type: "checkListItem", props: { checked: true }, content: t("c") },
      { type: "toggleListItem", content: t("tg"), children: [{ type: "paragraph", content: t("hidden") }] },
      { type: "quote", content: t("q") },
      { type: "callout", props: { emoji: "lucide:Users:gray", backgroundColor: "blue" }, content: t("call"), children: [{ type: "paragraph", content: t("child") }] },
      { type: "codeBlock", props: { language: "python" }, content: "print(1)" },
      { type: "divider" },
      { type: "image", props: { url: "/api/files/x", caption: "cap" } },
      { type: "file", props: { url: "/api/files/y", name: "a.pdf" } },
      { type: "table", content: { type: "tableContent", headerRows: 1, rows: [{ cells: [t("A"), t("B")] }] } },
      { type: "pageLink", props: { pageId: "p1" } },
      { type: "database", props: { pageId: "d1" } },
    ];
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Uint8Array.from(atob(bodyFor(blocks)!), (c) => c.charCodeAt(0)));
    const xml = doc.getXmlFragment("document-store").toString();
    for (const name of ["heading", "callout", "checkListItem", "toggleListItem", "codeBlock", "table", "pageLink", "database", "image", "file"])
      expect(xml).toContain(`<${name.toLowerCase()}`);
    expect(xml).toContain('emoji="lucide:Users:gray"');
    expect(xml).toContain("print(1)");
  });
});

describe("Markdown archive import with the editor's own parser", () => {
  it("keeps callouts, to-dos, links and images from Markdown exports", async () => {
    const { convertExport } = await import("./archiveImport");
    const { markdownToBlocks } = await import("./runImport");
    const enc = (s: string) => new TextEncoder().encode(s);
    const files = new Map([
      ["Home 33333333333333333333333333333333.md", enc("# Home\n\nIntro\n\n<aside>\n💡 Remember this\n\n</aside>\n\n- [x] Done\n\n![shot](Home/shot%20one.png)\n")],
      ["Home/shot one.png", new Uint8Array([1])],
    ]);
    const home = convertExport(files, { hasIcon: () => false, parseMarkdown: markdownToBlocks }).pages[0]!;
    expect(home.blocks.map((b) => b.type)).toEqual(["paragraph", "callout", "checkListItem", "image"]);
    expect(home.blocks[1]).toMatchObject({ props: { emoji: "💡" }, content: [{ text: "Remember this" }] });
    expect(home.blocks[3]!.props!.url).toMatch(/^\/api\/files\//);
  });
});
