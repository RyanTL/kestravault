// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { BlockNoteEditor } from "@blocknote/core";
import type { Node as PmNode } from "prosemirror-model";
import { setDirectory } from "../directory";
import { blockLabel } from "./blockActions";
import { readHeadings } from "./headings";
import { markdownBlocks, toMarkdown } from "./pageMarkdown";
import { schema, type Editor, type EditorBlock } from "./schema";

let editor: Editor;
const start = (...blocks: unknown[]) => {
  editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as Editor;
  return editor;
};
const h = (level: number, content: unknown, extra = {}) => ({ type: "heading", props: { level }, content, ...extra });
const list = (syncedDoc?: (id: string) => PmNode | undefined) => readHeadings(editor.prosemirrorState.doc, syncedDoc).headings.map((x) => `${"  ".repeat(x.depth)}${x.text}`);

afterEach(() => editor?.unmount());

describe("a page's headings", () => {
  it("go in under the bigger one before them, whatever level the page starts at", () => {
    start(h(1, "Trip"), h(2, "Before"), h(4, "Papers"), h(2, "After"), h(1, "Costs"));
    expect(list()).toEqual(["Trip", "  Before", "    Papers", "  After", "Costs"]);
    start(h(3, "One"), h(2, "Two"), h(3, "Three"));
    expect(list()).toEqual(["One", "Two", "  Three"]);
  });

  it("counts the ones in columns and callouts, but not nested ones or empty ones", () => {
    start(
      { type: "columnList", children: [{ type: "column", children: [h(1, "Left")] }, { type: "column", children: [h(1, "Right")] }] },
      { type: "callout", content: "Note", children: [h(2, "In a callout")] },
      { type: "toggleListItem", content: "More", children: [h(2, "Folded")] },
      h(1, "Toggle", { props: { level: 1, isToggleable: true }, children: [h(2, "Under it")] }),
      h(1, ""),
    );
    expect(list()).toEqual(["Left", "Right", "  In a callout", "Toggle"]);
  });

  it("reads mentions, equations and suggested edits as the words they are", () => {
    setDirectory({ ws: { members: [{ id: "u1", name: "Ana" }], tree: { byId: new Map() } } as never });
    start(
      h(1, [
        { type: "text", text: "Ask ", styles: {} },
        { type: "mention", props: { kind: "user", id: "u1", date: "" } },
        { type: "text", text: " about ", styles: {} },
        { type: "inlineEquation", props: { expression: "x^2" } },
        { type: "text", text: " today", styles: { suggestDel: "s1" } },
      ]),
    );
    expect(list()).toEqual(["Ask Ana about x^2"]);
  });

  it("includes those of a synced block once", () => {
    start(h(1, "Inside"));
    const inside = editor.prosemirrorState.doc;
    start(h(1, "Page"), { type: "syncedBlock", props: { syncedId: "s" } }, { type: "syncedBlock", props: { syncedId: "s" } });
    expect(list((id) => (id === "s" ? inside : undefined))).toEqual(["Page", "Inside"]);
  });
});

it("a table of contents is [TOC] in Markdown, with its color in a tag", () => {
  start({ type: "paragraph", content: "Start" }, { type: "tableOfContents" }, { type: "tableOfContents", props: { backgroundColor: "blue" } });
  const md = toMarkdown(editor, editor.document as EditorBlock[]);
  expect(md).toBe('Start\n\n[TOC]\n\n<table_of_contents color="blue_bg"/>');
  expect(markdownBlocks(editor, md)).toMatchObject([{ type: "paragraph" }, { type: "tableOfContents" }, { type: "tableOfContents", props: { backgroundColor: "blue" } }]);
  expect(blockLabel(editor.document[1] as EditorBlock)).toBe("Table of contents");
});
