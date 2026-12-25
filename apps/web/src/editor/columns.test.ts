// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { BlockNoteEditor, BlockNoteSchema, defaultBlockSpecs } from "@blocknote/core";
import { NodeSelection } from "prosemirror-state";
import { canColumn, columnBlocks, columnDrops, columnOf, dropInColumn, edgeAt, insertColumns, resized, turnIntoColumns } from "./columns";
import type { Editor, EditorBlock } from "./schema";

const schema = BlockNoteSchema.create({ blockSpecs: { ...defaultBlockSpecs, ...columnBlocks } });
let editor: Editor;
const start = (...blocks: unknown[]) => {
  editor = BlockNoteEditor.create({ schema, initialContent: blocks as never, extensions: [columnDrops().extension] }) as unknown as Editor;
  editor.mount(document.body.appendChild(document.createElement("div")));
};
const p = (id: string) => ({ id, type: "paragraph", content: id });
const cols = (...columns: unknown[][]) => ({ type: "columnList", children: columns.map((children) => ({ type: "column", children })) });
const get = (id: string) => editor.getBlock(id) as EditorBlock;
type Shape = string | Shape[];
const shape = (blocks = editor.document as EditorBlock[]): Shape[] =>
  blocks.map((b) =>
    (b.type as string).startsWith("column")
      ? shape(b.children as EditorBlock[])
      : (b.content as { text?: string }[]).map((c) => c.text).join("") + (b.children.length ? `>${JSON.stringify(shape(b.children as EditorBlock[]))}` : ""),
  );

afterEach(() => {
  editor?.unmount();
  document.body.innerHTML = "";
});

describe("making columns", () => {
  it("puts empty ones in place of an empty line, the cursor in the first", () => {
    start(p("a"), { id: "e", type: "paragraph" }, p("b"));
    insertColumns(editor, "e", 3);
    expect(shape()).toEqual(["a", [[""], [""], [""]], "b"]);
    expect(columnOf(editor, editor.getTextCursorPosition().block.id)?.id).toBe(editor.document[1]!.children[0]!.id);
    insertColumns(editor, "a", 2);
    expect(shape().slice(0, 2)).toEqual(["a", [[""], [""]]]);
  });

  it("turns one block into the first column, several into one each, and undoes in one step", () => {
    start(p("a"), p("b"), p("c"), p("d"));
    turnIntoColumns(editor, [get("a")], 3);
    turnIntoColumns(editor, [get("b"), get("c")]);
    expect(shape()).toEqual([[["a"], [""], [""]], [["b"], ["c"]], "d"]);
    editor.undo();
    editor.undo();
    expect(shape()).toEqual(["a", "b", "c", "d"]);
  });

  it("doesn't nest columns", () => {
    start(cols([p("a")], [p("b")]), p("c"));
    expect(canColumn(editor, [get("a")])).toBe(false);
    expect(canColumn(editor, [editor.document[0] as EditorBlock])).toBe(false);
    expect(canColumn(editor, [get("c")])).toBe(true);
    insertColumns(editor, "a", 2);
    expect(shape()).toEqual([[["a"], ["b"]], "c"]);
  });
});

describe("dropping beside", () => {
  it("puts two blocks side by side, on either side, with what's nested in them", () => {
    start({ ...p("a"), children: [p("a1")] }, p("b"), p("c"));
    dropInColumn(editor, [get("c")], { id: "a", side: "right" });
    expect(shape()).toEqual([[['a>["a1"]'], ["c"]], "b"]);
    editor.undo();
    expect(shape()).toEqual(['a>["a1"]', "b", "c"]);
    dropInColumn(editor, [get("b"), get("c")], { id: "a", side: "left" });
    expect(shape()).toEqual([[["b", "c"], ['a>["a1"]']]]);
  });

  it("adds a column of an average width to the ones there", () => {
    start({ type: "columnList", children: [{ type: "column", props: { width: 0.5 }, children: [p("a")] }, { type: "column", props: { width: 1.5 }, children: [p("b")] }] }, p("c"));
    dropInColumn(editor, [get("c")], { id: columnOf(editor, "a")!.id, side: "right" });
    expect(shape()).toEqual([[["a"], ["c"], ["b"]]]);
    expect(editor.document[0]!.children.map((c) => (c.props as { width: number }).width)).toEqual([0.5, 1, 1.5]);
  });

  it("removes a column it empties, even when only two were there", () => {
    start(cols([p("a")], [p("b")]));
    dropInColumn(editor, [get("b")], { id: columnOf(editor, "a")!.id, side: "left" });
    expect(shape()).toEqual([[["b"], ["a"]]]);
    editor.removeBlocks(["b"]);
    expect(shape()[0]).toBe("a");
  });
});

describe("emptying a column", () => {
  it("keeps the ones left blank on purpose", () => {
    start(cols([p("a")], [{ id: "e", type: "paragraph" }], [p("b"), p("c")]));
    editor.removeBlocks(["b"]);
    expect(shape()).toEqual([[["a"], [""], ["c"]]]);
    editor.removeBlocks(["c"]);
    expect(shape()).toEqual([[["a"], [""]]]);
    editor.undo(); // two quick edits are one step
    expect(shape()).toEqual([[["a"], [""], ["b", "c"]]]);
    editor.removeBlocks(["a", "e", "b", "c"]);
    expect(shape()[0]).toBe("");
  });

  it("removes it when a drag takes its last block above or below another", () => {
    start(cols([p("a")], [{ id: "e", type: "paragraph" }], [p("b")]));
    const { view, doc } = { view: editor.prosemirrorView, doc: editor.prosemirrorState.doc };
    let at = 0;
    doc.descendants((n, pos) => void (n.attrs.id === "b" && (at = pos)));
    // What ProseMirror does on a drop: take the block out, put it back elsewhere.
    const block = NodeSelection.create(doc, at);
    const tr = view.state.tr.setSelection(block);
    const slice = block.content();
    block.replace(tr);
    view.dispatch(tr.replaceRange(3, 3, slice));
    expect(shape()).toEqual([[["b", "a"], [""]]]);
  });

  it("goes with Backspace on its only empty line", () => {
    start(cols([p("a")], [{ id: "e", type: "paragraph" }], [p("b")]));
    editor.setTextCursorPosition("e", "start");
    editor.prosemirrorView.someProp("handleKeyDown", (f) => f(editor.prosemirrorView, new KeyboardEvent("keydown", { key: "Backspace" })));
    expect(shape()).toEqual([[["a"], ["b"]]]);
    expect(editor.getTextCursorPosition().block.id).toBe("a");
  });
});

describe("geometry", () => {
  const one = [{ id: "x", left: 100, right: 800 }];
  const two = [{ id: "l", left: 100, right: 400 }, { id: "r", left: 446, right: 800 }];
  it("means beside only past the edges, not over the text or the handles", () => {
    expect(edgeAt(60, one, false)).toEqual({ id: "x", side: "left" });
    for (const x of [72, 100, 450, 790]) expect(edgeAt(x, one, false)).toBeNull();
    expect(edgeAt(799, one, false)).toEqual({ id: "x", side: "right" });
    expect(edgeAt(405, two, true)).toEqual({ id: "l", side: "right" });
    expect(edgeAt(430, two, true)).toBeNull();
    expect(edgeAt(850, two, true)).toEqual({ id: "r", side: "right" });
  });
  it("resizes two columns against each other, neither below its least width", () => {
    expect(resized([1, 1], [300, 300], 60)).toEqual([1.2, 0.8]);
    expect(resized([1, 1], [300, 300], 900)).toEqual([1.76, 0.24]);
    expect(resized([0.5, 1.5], [100, 300], -500)).toEqual([0.24, 1.76]);
  });
});
