// @vitest-environment happy-dom
import { BlockNoteEditor, BlockNoteSchema, createBlockSpec, defaultBlockSpecs } from "@blocknote/core";
import { afterEach, describe, expect, it } from "vitest";
import { TabsExtension, deleteTab, insertTabs, moveTab, tabBlocks, tabsConfig } from "./Tabs";
import { openTab, shownTab } from "./openTabs";
import type { Editor, EditorBlock } from "./schema";

// The row of names is React's; what it does to the page isn't.
const tabs = createBlockSpec(tabsConfig, {
  renderFrame: () => {
    const dom = document.createElement("div");
    return { dom, slot: dom };
  },
})();
const schema = BlockNoteSchema.create({ blockSpecs: { ...defaultBlockSpecs, tab: tabBlocks.tab, tabs } });
let editor: Editor;
const p = (id: string, content = id) => ({ id, type: "paragraph", content });
const start = (...tabs: [string, ...unknown[]][]) => {
  const blocks = [p("above"), { id: "t", type: "tabs", children: tabs.map(([name, ...children]) => ({ id: name, type: "tab", props: { name }, children })) }, p("below")];
  editor = BlockNoteEditor.create({ schema, initialContent: blocks as never, extensions: [TabsExtension()] }) as unknown as Editor;
  editor.mount(document.body.appendChild(document.createElement("div")));
};
const words = (b: EditorBlock): string => (b.content as { text?: string }[]).map((c) => c.text).join("");
const shape = () =>
  (editor.document as EditorBlock[]).map((b) =>
    (b.type as string) === "tabs" ? b.children.map((t) => [(t.props as unknown as { name: string }).name, ...t.children.map((c) => words(c as EditorBlock))]) : words(b),
  );
const press = (key: string) => editor.prosemirrorView.someProp("handleKeyDown", (f) => f(editor.prosemirrorView, new KeyboardEvent("keydown", { key })));

afterEach(() => {
  editor?.unmount();
  document.body.innerHTML = "";
});

describe("tabs", () => {
  it("start as three, in place of an empty line, the cursor in the first", () => {
    start(["A", p("a")]);
    editor.updateBlock("below", { content: [] } as never);
    insertTabs(editor, "below");
    expect(shape().at(2)).toEqual([["Tab 1", ""], ["Tab 2", ""], ["Tab 3", ""]]);
    const { id } = editor.getTextCursorPosition().block;
    expect((editor.getParentBlock(id)!.props as unknown as { name: string }).name).toBe("Tab 1");
  });

  it("move with what's in them", () => {
    start(["A", p("a")], ["B", p("b1"), p("b2")], ["C", p("c")]);
    moveTab(editor, "t", "C", 0);
    expect(shape()[1]).toEqual([["C", "c"], ["A", "a"], ["B", "b1", "b2"]]);
    moveTab(editor, "t", "C", 2);
    expect(shape()[1]).toEqual([["A", "a"], ["B", "b1", "b2"], ["C", "c"]]);
    editor.undo(); // two quick edits are one step
    expect(shape()[1]).toEqual([["A", "a"], ["B", "b1", "b2"], ["C", "c"]]);
  });

  it("show the next one when the open one is deleted; the last takes the block with it", () => {
    start(["A", p("a")], ["B", p("b")], ["C", p("c")]);
    openTab("t", "B");
    deleteTab(editor, "t", "B");
    expect(shownTab("t", ["A", "C"])).toBe("C");
    deleteTab(editor, "t", "C");
    expect(shownTab("t", ["A"])).toBe("A");
    deleteTab(editor, "t", "A");
    expect(shape()).toEqual(["above", "below"]);
  });

  it("stay when their last block goes", () => {
    start(["A", p("a")], ["B", p("b")]);
    editor.removeBlocks(["a"]);
    expect(shape()[1]).toEqual([["A", ""], ["B", "b"]]);
    editor.removeBlocks(["b"]);
    expect(shape()[1]).toEqual([["A", ""], ["B", ""]]);
  });

  it("keep Backspace and Delete at their edges inside", () => {
    start(["A", p("a")], ["B", p("b")]);
    const before = shape();
    editor.setTextCursorPosition("b", "start");
    press("Backspace");
    editor.setTextCursorPosition("a", "end");
    press("Delete");
    expect(shape()).toEqual(before);
  });
});
