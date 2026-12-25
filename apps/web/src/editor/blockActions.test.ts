// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlockNoteEditor, BlockNoteSchema, createInlineContentSpec, defaultInlineContentSpecs } from "@blocknote/core";
import {
  blockLabel,
  blockText,
  colorBlocks,
  countLabel,
  duplicateBlocks,
  lastColor,
  shortcutAction,
  shortcutHint,
  targetBlocks,
  turnInto,
} from "./blockActions";
import { searchRows, type MenuSection } from "./BlockActionsMenu";
import type { Editor, EditorBlock } from "./schema";

// The app's mention without React; the blocks are BlockNote's own.
const mention = createInlineContentSpec(
  { type: "mention", propSchema: { kind: { default: "page" }, id: { default: "" }, date: { default: "" } }, content: "none" },
  { render: () => ({ dom: document.createElement("span") }) },
);
const schema = BlockNoteSchema.create({ inlineContentSpecs: { ...defaultInlineContentSpecs, mention } });
let editor: Editor;
const start = (blocks: unknown[]) => {
  editor = BlockNoteEditor.create({ schema, initialContent: blocks as never }) as unknown as Editor;
  editor.mount(document.body.appendChild(document.createElement("div")));
};
const block = (i: number) => editor.document[i] as EditorBlock;
const shape = (blocks = editor.document as EditorBlock[]): unknown[] =>
  blocks.map((b) => [blockLabel(b), blockText(b), ...(b.children.length ? [shape(b.children as EditorBlock[])] : [])]);

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) });
});
afterEach(() => {
  editor?.unmount();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("turnInto", () => {
  it("changes the type and keeps the text and what's nested", () => {
    start([{ type: "paragraph", content: "Plan", children: [{ type: "paragraph", content: "inner" }] }, { type: "divider" }]);
    turnInto(editor, [block(0), block(1)], { type: "heading", level: 2 });
    expect(shape().slice(0, 2)).toEqual([["Heading 2", "Plan", [["Text", "inner"]]], ["Divider", ""]]);
    turnInto(editor, [block(0)], { type: "checkListItem" });
    expect(blockLabel(block(0))).toBe("To-do list");
  });

  it("folds a heading's section into it, up to the next heading of its size, and back", () => {
    const h = (level: number, content: string) => ({ type: "heading", props: { level }, content });
    start([h(1, "A"), { type: "paragraph", content: "a" }, h(2, "Sub"), { type: "paragraph", content: "b" }, h(1, "B"), { type: "paragraph", content: "c" }]);
    turnInto(editor, [block(0)], { type: "heading", level: 1, toggle: true });
    const folded = ["Toggle heading 1", "A", [["Text", "a"], ["Heading 2", "Sub"], ["Text", "b"]]];
    expect(shape().slice(0, 3)).toEqual([folded, ["Heading 1", "B"], ["Text", "c"]]);
    // The last one leaves the page's empty last line alone.
    turnInto(editor, [block(1)], { type: "heading", level: 2, toggle: true });
    expect(shape()[1]).toEqual(["Toggle heading 2", "B", [["Text", "c"]]]);
    expect(localStorage.getItem(`toggle-${block(0).id}`)).toBe("true");
    turnInto(editor, [block(0)], { type: "heading", level: 1 });
    expect(shape().slice(0, 4)).toEqual([["Heading 1", "A"], ["Text", "a"], ["Heading 2", "Sub"], ["Text", "b"]]);
  });

  it("makes a toggle heading a plain one, and is one step to undo", () => {
    start([{ type: "heading", props: { level: 1, isToggleable: true }, content: "a" }, { type: "paragraph", content: "b" }]);
    expect(blockLabel(block(0))).toBe("Toggle heading 1");
    turnInto(editor, [block(0), block(1)], { type: "heading", level: 1 });
    expect(shape().slice(0, 2)).toEqual([["Heading 1", "a"], ["Heading 1", "b"]]);
    editor.undo();
    expect(shape().slice(0, 2)).toEqual([["Toggle heading 1", "a"], ["Text", "b"]]);
  });

  it("turns styled text with a mention into code and back without losing words", () => {
    start([
      {
        type: "paragraph",
        content: [{ type: "text", text: "Bold", styles: { bold: true } }, { type: "mention", props: { kind: "date", date: "2026-12-01" } }, " end"],
      },
    ]);
    turnInto(editor, [block(0)], { type: "codeBlock" });
    expect(blockLabel(block(0))).toBe("Code");
    expect(blockText(block(0))).toContain("Bold");
    expect(blockText(block(0))).toContain("end");
  });
});

it("duplicates blocks below them, with new ids", async () => {
  start([{ type: "bulletListItem", content: "one", children: [{ type: "paragraph", content: "in" }] }, { type: "paragraph", content: "two" }, { type: "paragraph", content: "three" }]);
  await duplicateBlocks(editor, [block(0), block(1)], "page");
  expect(shape().slice(0, 5)).toEqual([
    ["Bulleted list", "one", [["Text", "in"]]],
    ["Text", "two"],
    ["Bulleted list", "one", [["Text", "in"]]],
    ["Text", "two"],
    ["Text", "three"],
  ]);
  expect(new Set(editor.document.map((b) => b.id)).size).toBe(editor.document.length);
});

it("colors blocks and remembers the last color, but not going back to default", () => {
  start([{ type: "paragraph", content: "x" }, { type: "divider" }]);
  expect(lastColor()).toEqual({ on: "backgroundColor", color: "yellow" });
  colorBlocks(editor, [block(0), block(1)], { on: "textColor", color: "blue" });
  expect(block(0).props).toMatchObject({ textColor: "blue" });
  colorBlocks(editor, [block(0)], { on: "textColor", color: "default" });
  expect(lastColor()).toEqual({ on: "textColor", color: "blue" });
});

it("acts on every selected block when the handle's block is one of them", () => {
  start([{ type: "paragraph", content: "a" }, { type: "paragraph", content: "b" }, { type: "paragraph", content: "c" }]);
  const [a, b, c] = [0, 1, 2].map((i) => block(i).id) as [string, string, string];
  editor.setSelection(a, b);
  const ids = (id?: string) => targetBlocks(editor, id).map((t) => t.id);
  expect(ids()).toEqual([a, b]);
  expect(ids(b)).toEqual([a, b]);
  expect(ids(c)).toEqual([c]);
  editor.setTextCursorPosition(c);
  expect(ids()).toEqual([c]);
});

it("counts words and characters", () => {
  expect(countLabel("3 words here\nand two")).toBe("5 words, 19 characters");
  expect(countLabel("a")).toBe("1 word, 1 character");
});

describe("shortcuts", () => {
  const press = (keys: string, mac: boolean) => {
    const parts = keys.split("+");
    const key = parts.pop()!;
    return shortcutAction(
      { key, code: `Key${key.toUpperCase()}`, metaKey: parts.includes("cmd"), ctrlKey: parts.includes("ctrl"), shiftKey: parts.includes("shift"), altKey: parts.includes("alt") },
      mac,
    );
  };
  it("uses standard Mac keyboard shortcuts", () => {
    expect(["cmd+/", "cmd+d", "cmd+ctrl+l", "cmd+shift+P", "cmd+shift+M", "cmd+shift+H", "cmd+j", "cmd+shift+G"].map((k) => press(k, true))).toEqual([
      "menu", "duplicate", "link", "move", "comment", "color", "ai", "unsync",
    ]);
    expect(press("cmd+shift+alt+X", true)).toBe("suggest");
    expect(shortcutAction({ key: "˛", code: "KeyX", metaKey: true, ctrlKey: false, shiftKey: true, altKey: true }, true)).toBe("suggest");
    // ⌘P stays the app's, and control keys the text's.
    expect(["cmd+p", "ctrl+d", "ctrl+j", "d", "cmd+alt+d", "cmd+shift+d"].map((k) => press(k, true))).toEqual(Array(6).fill(null));
    expect([shortcutHint("link", true), shortcutHint("ai", true)]).toEqual(["⌘⌃L", "⌘J"]);
  });
  it("use Ctrl elsewhere", () => {
    expect(["ctrl+/", "ctrl+d", "ctrl+alt+l", "ctrl+shift+P"].map((k) => press(k, false))).toEqual(["menu", "duplicate", "link", "move"]);
    expect(press("cmd+d", false)).toBeNull();
    expect(press("ctrl+shift+alt+X", false)).toBe("suggest");
    expect(shortcutHint("link", false)).toBe("Ctrl+Alt+L");
  });
});

it("searches every action, the nested ones under their menu's name", () => {
  const row = (label: string) => ({ id: label, label });
  const menu: MenuSection[] = [
    {
      rows: [
        { ...row("Turn into"), sections: [{ rows: [row("Heading 1"), row("Heading 2")] }] },
        { ...row("Color"), sections: [{ label: "Last used", repeats: true, rows: [row("Blue text")] }, { label: "Text color", rows: [row("Blue text"), row("Red text")] }] },
      ],
    },
    { rows: [row("Duplicate"), row("Delete")] },
  ];
  const found = (q: string) => searchRows(menu, q).map((s) => [s.label, s.rows.map((r) => r.label)]);
  expect(found("head")).toEqual([["Turn into", ["Heading 1", "Heading 2"]]]);
  expect(found("d")).toEqual([[undefined, ["Duplicate", "Delete"]], ["Turn into", ["Heading 1", "Heading 2"]], ["Text color", ["Red text"]]]);
  expect(found("blue")).toEqual([["Text color", ["Blue text"]]]);
  expect(found("zzz")).toEqual([]);
});
