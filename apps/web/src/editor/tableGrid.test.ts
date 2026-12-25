// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import { BlockNoteEditor } from "@blocknote/core";
import type { Node as PmNode } from "prosemirror-model";
import { markdownBlocks, toMarkdown } from "./pageMarkdown";
import { schema, type Editor, type EditorBlock } from "./schema";
import { duplicateAt, insertAt, mergeIn, readGrid, removeAt, unmergeIn, writeGrid, type Grid } from "./tableGrid";

let editor: Editor;
beforeEach(() => {
  editor = BlockNoteEditor.create({ schema } as never) as unknown as Editor;
});

const TABLE = "| a | b | c |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |";
const put = (md: string) => {
  editor.replaceBlocks(editor.document, markdownBlocks(editor, md));
  let table: PmNode | undefined;
  editor.prosemirrorState.doc.descendants((n) => void (n.type.name === "table" && (table ??= n)));
  return table!;
};
/** The table after a change, a line per row: each cell's words, with its size when it's merged and ! when it's a header. */
const after = (md: string, change: (g: Grid) => Grid) => {
  const next = writeGrid(put(md), change(readGrid(put(md))));
  next.check();
  const said = (c: PmNode) => `${c.type.name === "tableHeader" ? "!" : ""}${c.textContent}${c.attrs.colspan * c.attrs.rowspan > 1 ? `(${c.attrs.colspan}x${c.attrs.rowspan})` : ""}`;
  return next.children.map((r) => r.children.map(said).join(","));
};
const MERGED = "| a | << | c |\n| --- | --- | --- |\n| ^^ | ^^ | 3 |\n| 4 | 5 | 6 |";

it("merges cells into the first, and takes them apart again", () => {
  const rect = { left: 0, top: 0, right: 2, bottom: 2 };
  expect(after(TABLE, (g) => mergeIn(g, rect))).toEqual(["!a(2x2),!c", "3", "4,5,6"]);
  expect(after(MERGED, (g) => unmergeIn(g, { left: 0, top: 0, right: 1, bottom: 1 }))).toEqual(["!a,!,!c", ",,3", "4,5,6"]);
  // Reaching into a merged cell takes the whole of it.
  expect(after(MERGED, (g) => mergeIn(g, { left: 1, top: 1, right: 3, bottom: 2 }))).toEqual(["!a(3x1)", "4,5,6"]);
  expect(after(TABLE, (g) => mergeIn(g, { left: 0, top: 0, right: 3, bottom: 3 }))).toEqual(["!a(3x1)"]);
});

it("adds, copies and removes rows and columns, around merged cells too", () => {
  expect(after(TABLE, (g) => insertAt(g, "row", 0))).toEqual(["!,!,!", "a,b,c", "1,2,3", "4,5,6"]);
  expect(after(TABLE, (g) => insertAt(g, "column", 1))).toEqual(["!a,!,!b,!c", "1,,2,3", "4,,5,6"]);
  expect(after(TABLE, (g) => duplicateAt(g, "row", 1))).toEqual(["!a,!b,!c", "1,2,3", "1,2,3", "4,5,6"]);
  expect(after(TABLE, (g) => duplicateAt(g, "column", 2))).toEqual(["!a,!b,!c,!c", "1,2,3,3", "4,5,6,6"]);
  expect(after(TABLE, (g) => removeAt(g, "column", 0)!)).toEqual(["!b,!c", "2,3", "5,6"]);
  expect(after(MERGED, (g) => insertAt(g, "row", 1))).toEqual(["!a(2x3),!c", "", "3", "4,5,6"]);
  expect(after(MERGED, (g) => insertAt(g, "column", 1))).toEqual(["!a(3x2),!c", "3", "4,,5,6"]);
  expect(after(MERGED, (g) => duplicateAt(g, "row", 0))).toEqual(["!a(2x3),!c", "c", "3", "4,5,6"]);
  expect(after(MERGED, (g) => removeAt(g, "row", 0)!)).toEqual(["!a(2x1),!3", "4,5,6"]);
  expect(after(MERGED, (g) => removeAt(g, "column", 0)!)).toEqual(["!a(1x2),!c", "3", "5,6"]);
  expect(removeAt(readGrid(put("| a |\n| --- |")), "row", 0)).toBeNull();
});

it("keeps a header column, and each column's width", () => {
  const widths = (md: string, change: (g: Grid) => Grid) => {
    const table = put(md);
    return readGrid(writeGrid(table, change({ ...readGrid(table), widths: [100, 0, 50], headCols: 1 })));
  };
  expect(widths(TABLE, (g) => insertAt(g, "column", 0))).toMatchObject({ widths: [0, 100, 0, 50], headCols: 1, headRows: 1 });
  expect(widths(TABLE, (g) => mergeIn(g, { left: 0, top: 0, right: 3, bottom: 1 }))).toMatchObject({ widths: [100, 0, 50], headCols: 1 });
});

it("writes and reads merged cells in Markdown", () => {
  for (const md of [MERGED, "| a | b |\n| --- | --- |\n| ^^ | 2 |\n| 3 | << |", "| a | \\<< |\n| --- | --- |\n| \\^^ | << |"]) {
    put(md);
    expect(toMarkdown(editor, [editor.document[0]] as EditorBlock[]).trim()).toBe(md);
  }
});
