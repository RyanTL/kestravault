// @vitest-environment happy-dom
import { BlockNoteEditor } from "@blocknote/core";
import { afterEach, describe, expect, it } from "vitest";
import type { Editor, EditorBlock } from "../editor/schema";
import { inserter } from "./insert";

let editor: Editor;
const start = (...lines: string[]) => {
  editor = BlockNoteEditor.create({ initialContent: lines.map((content, i) => ({ id: content || `blank${i}`, type: "paragraph", content })) as never }) as unknown as Editor;
  editor.mount(document.body.appendChild(document.createElement("div")));
};
const lines = () => (editor.document as EditorBlock[]).map((b) => (b.content as { text?: string }[]).map((c) => c.text).join(""));

afterEach(() => {
  editor.unmount();
  document.body.innerHTML = "";
});

describe("what a button inserts", () => {
  it("reads in the order of its steps, wherever it goes", () => {
    start("first", "button", "last");
    const insert = inserter(editor, "button");
    for (const where of ["above", "below", "top", "bottom"] as const) for (const n of [1, 2]) insert(`${where} ${n}`, where);
    expect(lines()).toEqual(["top 1", "top 2", "first", "above 1", "above 2", "button", "below 1", "below 2", "last", "bottom 1", "bottom 2"]);
  });

  it("comes right below the button again at the next click", () => {
    start("button");
    inserter(editor, "button")("one", "below");
    inserter(editor, "button")("two", "below");
    expect(lines()).toEqual(["button", "two", "one"]);
  });

  it("leaves the empty line a page ends with at its end", () => {
    start("button", "");
    const insert = inserter(editor, "button");
    insert("one", "bottom");
    insert("two", "bottom");
    expect(lines()).toEqual(["button", "one", "two", ""]);
  });

  it("says so when the button is gone", () => {
    start("a", "b");
    const insert = inserter(editor, "b");
    editor.removeBlocks(["b"]);
    expect(() => insert("x", "below")).toThrow("The button isn't on this page anymore.");
  });
});
