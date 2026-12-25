// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BlockNoteEditor } from "@blocknote/core";
import { yDocToBlocks } from "@blocknote/core/yjs";
import { appendMarkdown } from "./markdown.ts";
import { FRAGMENT } from "./pages.ts";

// What the page editor actually mounts: heading elements and the data-index
// the numbered-list decoration paints as 1. 2. 3.
const editors: { unmount: () => void }[] = [];

afterEach(() => {
  while (editors.length) editors.pop()!.unmount();
});

// The server tsconfig has no DOM lib. The test still runs in happy-dom.
type El = {
  tagName: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(sel: string): El | null;
  querySelectorAll(sel: string): El[];
  innerHTML: string;
};

function mounted() {
  const editor = BlockNoteEditor.create();
  const g = globalThis as unknown as { document: { createElement(tag: string): El; body: { append(node: El): void } } };
  const host = g.document.createElement("div");
  g.document.body.append(host);
  editor.mount(host as never);
  editors.push(editor);
  return { editor, host };
}

describe("editor display", () => {
  it("renders heading level 4 (deeper Markdown headings as 4) and numbered indexes, including a custom start", () => {
    const md = ["#### Four", "##### Five", "###### Six", "1. one", "2. two", "3. three", "Gap", "8. eight", "9. nine"].join("\n");
    const doc = new Y.Doc();
    appendMarkdown(doc.getXmlFragment(FRAGMENT), md);
    const { editor, host } = mounted();
    const blocks = yDocToBlocks(editor, doc, FRAGMENT);
    editor.replaceBlocks(editor.document, blocks);

    // The block wrapper carries data-level (what the heading size CSS reads).
    // The element inside it is the real h4.
    const headings = [...host.querySelectorAll('[data-content-type="heading"]')].map((el) => ({
      tag: el.querySelector("h1, h2, h3, h4, h5, h6")?.tagName,
      level: el.getAttribute("data-level"),
      text: el.textContent,
    }));
    expect(headings).toEqual([
      { tag: "H4", level: "4", text: "Four" },
      { tag: "H4", level: "4", text: "Five" },
      { tag: "H4", level: "4", text: "Six" },
    ]);

    const numbers = [...host.querySelectorAll('[data-content-type="numberedListItem"]')].map((el) => el.getAttribute("data-index"));
    expect(numbers).toEqual(["1", "2", "3", "8", "9"]);

    const exported = editor.blocksToMarkdownLossy(editor.document).trim();
    expect(exported).toContain("#### Four");
    expect(exported).toContain("#### Five");
    expect(exported).toContain("#### Six");
    expect(exported).toContain("1. one");
    expect(exported).toContain("2. two");
    expect(exported).toContain("3. three");
    expect(exported).toContain("8. eight");
    expect(exported).toContain("9. nine");
  });

  it("renders an image block with its address and alt text", () => {
    const url = "/api/files/aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    const doc = new Y.Doc();
    appendMarkdown(doc.getXmlFragment(FRAGMENT), `Before\n![System diagram](${url})`);
    const { editor, host } = mounted();
    const blocks = yDocToBlocks(editor, doc, FRAGMENT);
    editor.replaceBlocks(editor.document, blocks);
    const img = host.querySelector('[data-content-type="image"] img');
    expect(img?.getAttribute("src")).toBe(url);
    expect(img?.getAttribute("alt")).toBe("System diagram");
    expect(img?.tagName).toBe("IMG");
  });

  it("shows a single newline as a line break and a blank line as two paragraphs", () => {
    const doc = new Y.Doc();
    appendMarkdown(doc.getXmlFragment(FRAGMENT), "A sentence\nLong-term: keep it\n\nAfter a gap");
    const { editor, host } = mounted();
    const blocks = yDocToBlocks(editor, doc, FRAGMENT);
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "paragraph"]);
    const text = (blocks[0]!.content as { text?: string }[]).map((c) => c.text ?? "").join("");
    expect(text).toBe("A sentence\nLong-term: keep it");
    editor.replaceBlocks(editor.document, blocks);
    const paras = [...host.querySelectorAll('[data-content-type="paragraph"]')];
    expect(paras).toHaveLength(2);
    expect(paras[0]!.innerHTML).toMatch(/A sentence<br[^>]*>Long-term: keep it/);
    expect(paras[1]!.textContent).toBe("After a gap");
  });
});
