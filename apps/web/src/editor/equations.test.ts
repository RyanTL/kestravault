// @vitest-environment happy-dom
import { BlockNoteEditor } from "@blocknote/core";
import { TextSelection } from "prosemirror-state";
import { beforeEach, describe, expect, it } from "vitest";
import { turnInto } from "./blockActions";
import { EquationShortcut, addInlineEquation } from "./Equation";
import { blocksMarkdown, markdownBlocks } from "./pageMarkdown";
import { schema, type Editor, type EditorBlock } from "./schema";

let editor: Editor;
beforeEach(() => {
  editor = BlockNoteEditor.create({ schema, extensions: [EquationShortcut()] }) as unknown as Editor;
  editor.mount(document.createElement("div"));
});
const load = (md: string) => editor.replaceBlocks(editor.document, markdownBlocks(editor, md));
const written = () => blocksMarkdown(editor, editor.document as EditorBlock[]).trim();
const type = (text: string) => {
  for (const c of text) {
    const view = editor.prosemirrorView;
    const { from, to } = view.state.selection;
    if (!view.someProp("handleTextInput", (f) => f(view, from, to, c, () => view.state.tr.insertText(c, from, to)))) view.dispatch(view.state.tr.insertText(c, from, to));
  }
};
const select = (word: string) => {
  editor.prosemirrorView.state.doc.descendants((n, pos) => {
    const at = n.isText ? n.text!.indexOf(word) : -1;
    if (at >= 0) editor.prosemirrorView.dispatch(editor.prosemirrorView.state.tr.setSelection(TextSelection.create(editor.prosemirrorView.state.doc, pos + at, pos + at + word.length)));
  });
};

describe("Markdown in the app", () => {
  it("keeps what BlockNote's own would drop", () => {
    const md = [
      "so $E = mc^2$ and **bold**",
      "$$\n\\frac{a}{b}\n$$",
      '<callout icon="💡">\nNote\n\n- in it\n</callout>',
      "<columns>\n<column>\nLeft\n</column>\n<column>\n@[December 1, 2026](date:2026-12-01)\n</column>\n</columns>",
      "| a | $x$ |\n| --- | --- |\n| [b](https://e.com) | c |",
    ].join("\n\n");
    load(md);
    expect(editor.document.map((b) => b.type)).toEqual(["paragraph", "equation", "callout", "columnList", "table"]);
    expect(written()).toBe(md);
  });
});

describe("equations", () => {
  it("are made by typing $$…$$, and not around nothing", () => {
    load("$$x$$ hold");
    editor.replaceBlocks(editor.document, [{ type: "paragraph" }]);
    editor.setTextCursorPosition(editor.document[0]!.id);
    type("mass $$E = mc^2$$ and $$$$ or $5");
    expect(editor.document[0]!.content).toMatchObject([
      { type: "text", text: "mass " },
      { type: "inlineEquation", props: { expression: "E = mc^2" } },
      { type: "text", text: " and $$$$ or $5" },
    ]);
  });

  it("take the place of selected text", () => {
    load("half of x^2 here");
    select("x^2");
    expect(addInlineEquation(editor)).toBe(true);
    expect(written()).toBe("half of $x^2$ here");
  });

  it("turn into text and back", () => {
    load("x^2 + $y$");
    const only = () => editor.document[0] as EditorBlock;
    turnInto(editor, [only()], { type: "equation" });
    expect(only()).toMatchObject({ type: "equation", props: { expression: "x^2 + y" } });
    turnInto(editor, [only()], { type: "heading", level: 2 });
    expect(only()).toMatchObject({ type: "heading", props: { level: 2 }, content: [{ text: "x^2 + y" }] });
  });
});
