// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BlockNoteEditor } from "@blocknote/core";
import { blocksToYDoc, withCollaboration } from "@blocknote/core/yjs";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { resolveSuggestions, settled, suggestionWords, suggestionsIn } from "../../shared/suggestions.ts";
import { schema, type Editor, type EditorBlock } from "./schema";
import { SuggestAttribute } from "./suggestStyles";
import { suggesting } from "./suggesting";
import { linesOf } from "./suggestTrack";
import { blockText, turnInto } from "./blockActions";
import { blocksMarkdown } from "./pageMarkdown";
import { selectedText, settledBlocks, settledText } from "./settledBlocks";

type Fragment = Y.XmlFragment;
interface Open {
  editor: Editor;
  body: Fragment;
  tools: ReturnType<typeof suggesting>;
  refused: number;
  started: string[];
  on: boolean;
}
const open: Open[] = [];
afterEach(() => {
  open.splice(0).forEach((o) => o.editor.unmount());
  document.body.innerHTML = "";
});

const p = (id: string, text = id, children: unknown[] = []) => ({ id, type: "paragraph", content: text, children });
const li = (id: string, text = id, children: unknown[] = []) => ({ id, type: "bulletListItem", content: text, children });

function edit(blocks: unknown[], on = true): Open {
  const doc = blocksToYDoc(BlockNoteEditor.create({ schema }), blocks as never, "document-store");
  const o = { refused: 0, started: [] as string[], on } as unknown as Open;
  o.tools = suggesting({ on: () => o.on, mine: () => false, started: (id) => o.started.push(id), refused: () => o.refused++ });
  o.body = doc.getXmlFragment("document-store");
  o.editor = BlockNoteEditor.create(
    withCollaboration({ collaboration: { fragment: o.body, user: { name: "A", color: "#000" }, provider: {} }, schema, extensions: [SuggestAttribute(), o.tools.extension] }) as never,
  ) as unknown as Editor;
  o.editor.mount(document.body.appendChild(document.createElement("div")));
  open.push(o);
  return o;
}

const view = (o: Open) => o.editor.prosemirrorView;
const posOf = (o: Open, id: string, offset: number) => {
  const l = linesOf(view(o).state.doc).lines.find((x) => x.id === id)!;
  return l.pos + 2 + (offset < 0 ? l.content.content.size + 1 + offset : offset);
};
const select = (o: Open, a: [string, number], b = a) => view(o).dispatch(view(o).state.tr.setSelection(TextSelection.create(view(o).state.doc, posOf(o, ...a), posOf(o, ...b))));
/** Letters as the keyboard sends them: input rules see them. */
const type = (o: Open, text: string) => {
  for (const ch of text) {
    const v = view(o);
    const { from, to } = v.state.selection;
    const insert = () => v.state.tr.insertText(ch, from, to);
    if (!v.someProp("handleTextInput", (f) => f(v, from, to, ch, insert))) v.dispatch(insert());
  }
};
const press = (o: Open, key: string, init: KeyboardEventInit = {}) => {
  const v = view(o);
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  v.dom.dispatchEvent(e);
  if (e.defaultPrevented) return;
  // What the browser does by itself: one letter.
  const { selection, tr, doc } = v.state;
  if (!selection.empty) return;
  const { from, $from } = selection;
  if (key === "Backspace" && $from.parentOffset > 0) v.dispatch(tr.delete(from - 1, from));
  if (key === "Delete" && $from.parentOffset < $from.parent.content.size && from < doc.content.size) v.dispatch(tr.delete(from, from + 1));
};

/** The page's lines: how deep, the type, the text with its marks. */
function lines(body: Fragment): string[] {
  const out: string[] = [];
  const walk = (group: Y.XmlFragment | Y.XmlElement, depth: number) => {
    for (const c of group.toArray() as Y.XmlElement[]) {
      if (c.nodeName !== "blockContainer") {
        out.push(`${" ".repeat(depth)}<${c.nodeName}>`);
        walk(c, depth + 1);
        continue;
      }
      const [content, nested] = c.toArray() as Y.XmlElement[];
      const text = (content!.toArray() as (Y.XmlText | Y.XmlElement)[])
        .map((t) =>
          t instanceof Y.XmlText
            ? (t.toDelta() as { insert: string; attributes?: object }[]).map((d) => (d.attributes ? `{${Object.keys(d.attributes).sort().join()}:${d.insert}}` : d.insert)).join("")
            : `<${t.nodeName}>`,
        )
        .join("");
      const { level, checked } = content!.getAttributes() as { level?: number; checked?: boolean };
      out.push(`${" ".repeat(depth)}${content!.nodeName}${content!.nodeName === "heading" ? level : ""}${checked ? "✓" : ""}:${text}`);
      if (nested) walk(nested, depth + 1);
    }
  };
  walk(body.get(0) as Y.XmlElement, 0);
  return out;
}
const copy = (body: Fragment) => {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(body.doc!));
  return doc.getXmlFragment("document-store");
};
const accepted = (o: Open) => {
  const c = copy(o.body);
  resolveSuggestions(c, null, true);
  return lines(c);
};
const said = (o: Open) => suggestionsIn(o.body).map((s) => suggestionWords(s.changes));

/** Do it for real and as a suggestion: rejected it was never there, accepted it's as if done for real. */
function both(blocks: unknown[], act: (o: Open) => void, opts: { like?: boolean } = {}): Open {
  const real = edit(blocks, false);
  act(real);
  const o = edit(blocks);
  const was = lines(o.body);
  act(o);
  expect(o.refused).toBe(0);
  expect(lines(settled(o.body))).toEqual(was);
  const no = copy(o.body);
  resolveSuggestions(no, null, false);
  expect(lines(no)).toEqual(was);
  if (opts.like !== false) expect(accepted(o)).toEqual(lines(real.body));
  // The editor shows what's in the document, nothing lost on the way.
  const again = blocksToYDoc(BlockNoteEditor.create({ schema }), o.editor.document as never, "document-store").getXmlFragment("document-store");
  expect(lines(again)).toEqual(lines(o.body));
  return o;
}

describe("in a line", () => {
  it("typing adds, and it stays yours to change", async () => {
    const o = both([p("a", "Hello world")], (x) => (select(x, ["a", 5]), type(x, " big"), press(x, "Backspace"), type(x, "g!")));
    expect(said(o)).toEqual(["Add: “ big!”"]);
    expect(lines(o.body)).toEqual(["paragraph:Hello{suggestAdd: big!} world"]);
  });

  it("typing over a word puts the new one before it", () => {
    const o = both([p("a", "The quick brown fox")], (x) => (select(x, ["a", 10], ["a", 15]), type(x, "bored")));
    expect(lines(o.body)).toEqual(["paragraph:The quick {suggestAdd:bored}{suggestDel:brown} fox"]);
    expect(said(o)).toEqual(["Replace: “brown” with: “bored”"]);
    // The cursor is after the new word.
    expect(view(o).state.selection.from).toBe(posOf(o, "a", 15));
  });

  it("Backspace strikes one letter after another; Delete goes the other way", () => {
    const o = both([p("a", "banana")], (x) => (select(x, ["a", 4]), press(x, "Backspace"), press(x, "Backspace"), press(x, "Backspace")));
    expect(lines(o.body)).toEqual(["paragraph:b{suggestDel:ana}na"]);
    expect(view(o).state.selection.from).toBe(posOf(o, "a", 1));
    type(o, "o");
    expect(said(o)).toEqual(["Replace: “ana” with: “o”"]);
    const f = both([p("a", "aabbcc")], (x) => (select(x, ["a", 2]), press(x, "Delete"), press(x, "Delete")));
    expect(lines(f.body)).toEqual(["paragraph:aa{suggestDel:bb}cc"]);
    expect(view(f).state.selection.from).toBe(posOf(f, "a", 4));
  });

  it("another place is another suggestion", async () => {
    const o = both([p("a", "one two three")], (x) => (select(x, ["a", 0]), type(x, "x"), select(x, ["a", -1]), type(x, "y"), type(x, "z")));
    expect(said(o)).toEqual(["Add: “x”", "Add: “yz”"]);
    await Promise.resolve();
    expect(new Set(o.started).size).toBe(2);
  });

  it("formatting, taken back again too", () => {
    const o = both([p("a", "make this bold")], (x) => (select(x, ["a", 5], ["a", 9]), x.editor.toggleStyles({ bold: true } as never)));
    expect(lines(o.body)).toEqual(["paragraph:make {bold,suggestFormat:this} bold"]);
    expect(said(o)).toEqual(["Bold: “this”"]);
    o.editor.toggleStyles({ bold: true } as never);
    expect(lines(o.body)).toEqual(["paragraph:make this bold"]);
    const code = both([p("a", "run code")], (x) => (select(x, ["a", 4], ["a", 8]), x.editor.toggleStyles({ code: true } as never)));
    expect(said(code)).toEqual(["Code: “code”"]);
  });

  it("**bold** as you type it", () => {
    const o = both([p("a", "so ")], (x) => (select(x, ["a", -1]), type(x, "**very**"), type(x, " good")));
    expect(lines(o.body)).toEqual(["paragraph:so {bold,suggestAdd:very}{suggestAdd: good}"]);
  });

  it("a link replaces the words", () => {
    const o = both([p("a", "see the site now")], (x) => (select(x, ["a", 8], ["a", 12]), x.editor.createLink("https://a.com")));
    expect(said(o)).toEqual(["Replace: “site” with: “site”"]);
  });

  it("emoji stay whole", () => {
    both([p("a", "😀 ok 😁")], (x) => (select(x, ["a", 0], ["a", 2]), type(x, "a"), select(x, ["a", -1]), x.editor.insertInlineContent("😂" as never)));
  });
});

describe("across lines", () => {
  it("Enter splits; undone by Backspace it's as it was", () => {
    const o = both([p("a", "Hello world"), p("b")], (x) => (select(x, ["a", 5]), press(x, "Enter")));
    expect(said(o)).toEqual(["Add: line break"]);
    press(o, "Backspace");
    expect(lines(o.body)).toEqual(["paragraph:Hello world", "paragraph:b"]);
  });

  it("a new line of your own", () => {
    const o = both([p("a"), p("b")], (x) => (select(x, ["a", -1]), press(x, "Enter"), type(x, "New"), press(x, "Enter"), type(x, "More")));
    expect(lines(o.body)).toEqual(["paragraph:a", "paragraph:{suggestAdd:New}", "paragraph:{suggestAdd:More}", "paragraph:b"]);
    expect(said(o)).toEqual(["Add: “New”\nAdd: “More”"]);
    // And none of it is marked once suggesting is off.
    o.on = false;
    o.tools.stop();
    type(o, "!");
    expect(lines(o.body)[2]).toBe("paragraph:{suggestAdd:More}!");
  });

  it("a list typed out, its bullets and all", () => {
    const o = both([p("a"), p("b")], (x) => (select(x, ["a", -1]), press(x, "Enter"), type(x, "- one"), press(x, "Enter"), type(x, "two"), press(x, "Enter"), press(x, "Enter"), type(x, "## Next")));
    expect(accepted(o)).toEqual(["paragraph:a", "bulletListItem:one", "bulletListItem:two", "heading2:Next", "paragraph:b"]);
  });

  it("Backspace at a line's start deletes the line break", () => {
    const o = both([p("a", "one"), p("b", "two")], (x) => (select(x, ["b", 0]), press(x, "Backspace")));
    expect(said(o)).toEqual(["Delete: line break"]);
    expect(lines(o.body)).toEqual(["paragraph:one", "paragraph:two"]);
    expect(view(o).state.selection.from).toBe(posOf(o, "a", 3));
    // And again: on into the line above.
    press(o, "Backspace");
    expect(accepted(o)).toEqual(["paragraph:ontwo"]);
  });

  it("Delete at a line's end too", () => {
    const o = both([p("a", "one"), p("b", "two")], (x) => (select(x, ["a", 3]), press(x, "Delete")));
    expect(said(o)).toEqual(["Delete: line break"]);
  });

  it("deleting and typing over several lines", () => {
    const three = [p("a", "first line"), li("b", "second"), p("c", "third line")];
    const o = both(three, (x) => (select(x, ["a", 6], ["c", 6]), press(x, "Backspace")));
    expect(accepted(o)).toEqual(["paragraph:first line"]);
    both(three, (x) => (select(x, ["a", 6], ["c", 6]), type(x, "new ")));
    both(three, (x) => (select(x, ["a", 6], ["c", 6]), press(x, "Enter")));
    both(three, (x) => (select(x, ["a", 0], ["c", -1]), press(x, "Backspace")));
  });

  it("with nested lines", () => {
    const tree = [li("a", "a", [li("a1", "a1", [li("a2")]), li("a3")]), li("b"), li("c", "c", [li("c1")])];
    both(tree, (x) => (select(x, ["b", 0], ["c", 0]), press(x, "Backspace")), { like: false });
    both(tree, (x) => (select(x, ["a3", -1]), press(x, "Enter"), type(x, "new")));
    both(tree, (x) => (select(x, ["a", -1]), press(x, "Enter"), type(x, "new")), { like: false });
    both(tree, (x) => (select(x, ["a1", 1], ["c1", 1]), type(x, "z")), { like: false });
    both(tree, (x) => (select(x, ["b", 1]), press(x, "Enter"), type(x, "new")));
  });

  it("whole blocks: deleted, added, a picture", () => {
    const blocks = [p("a"), { id: "i", type: "image", props: { url: "/x.png" } }, p("b"), p("c")];
    const o = both(blocks, (x) => x.editor.removeBlocks(["i", "b"]));
    expect(said(o)).toEqual(["Delete: image\nDelete: “b”"]);
    both(blocks, (x) => x.editor.insertBlocks([p("n1", "one"), li("n2", "two", [li("n3")])] as never, "b", "before"));
    both(blocks, (x) => x.editor.insertBlocks([p("n1", "one"), { id: "n4", type: "image", props: { url: "/y.png" } }] as never, "c", "after"));
    both(blocks, (x) => x.editor.replaceBlocks(["b"], [p("n1", "one"), p("n2", "two")] as never));
    const s = both(blocks, (x) => {
      const l = linesOf(view(x).state.doc).lines[1]!;
      view(x).dispatch(view(x).state.tr.setSelection(NodeSelection.create(view(x).state.doc, l.pos + 1)));
      press(x, "Backspace");
    });
    expect(said(s)).toEqual(["Delete: image"]);
  });

  it("pasted lines", () => {
    const html = "<p>one</p><ul><li>two</li><li>three</li></ul>";
    both([p("a", "Hello world"), p("b")], (x) => (select(x, ["a", 5]), x.editor.pasteHTML(html)), { like: false });
    both([p("a", "Hello world"), p("e", ""), p("b")], (x) => (select(x, ["e", 0]), x.editor.pasteHTML(html)), { like: false });
  });
});

describe("the kind of line", () => {
  it("turned into another, and back", async () => {
    const o = both([p("a"), p("b")], (x) => turnInto(x.editor, [x.editor.getBlock("a") as EditorBlock], { type: "heading", level: 2 }));
    expect(said(o)).toEqual(["Turn into Heading 2: “a”"]);
    turnInto(o.editor, [o.editor.getBlock("a") as EditorBlock], { type: "bulletListItem" });
    expect(said(o)).toEqual(["Turn into Bulleted list: “a”"]);
    turnInto(o.editor, [o.editor.getBlock("a") as EditorBlock], { type: "paragraph" });
    expect(said(o)).toEqual([]);
    const many = both([p("a"), p("b"), p("c")], (x) => turnInto(x.editor, x.editor.document as EditorBlock[], { type: "bulletListItem" }));
    await Promise.resolve();
    expect(new Set(many.started).size).toBe(1);
  });

  it("checking a to-do is done right away", () => {
    const o = edit([{ id: "a", type: "checkListItem", content: "ship" }]);
    o.editor.updateBlock("a", { props: { checked: true } } as never);
    expect(lines(o.body)).toEqual(["checkListItem✓:ship"]);
    expect(said(o)).toEqual([]);
  });

  it("what can't be suggested is undone, and says so", async () => {
    const o = edit([p("a"), p("b"), { id: "k", type: "codeBlock", content: "x = 1" }]);
    const was = lines(o.body);
    select(o, ["b", 0]);
    o.editor.nestBlock();
    o.editor.moveBlocksUp();
    o.editor.updateBlock("k", { content: "x = 2" } as never);
    o.editor.updateBlock("a", { props: { backgroundColor: "red" } } as never);
    turnInto(o.editor, [o.editor.getBlock("a") as EditorBlock], { type: "codeBlock" });
    await Promise.resolve();
    expect(lines(o.body)).toEqual(was);
    expect(o.refused).toBe(5);
  });
});

describe("with others", () => {
  it("their suggestions are theirs: deleting in one strikes it", () => {
    const o = edit([p("a", "Hello world")]);
    o.body.doc!.transact(() => {
      const t = (((o.body.get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
      t.insert(5, " big", { suggestAdd: { stringValue: "max" } });
    });
    select(o, ["a", 9]);
    press(o, "Backspace");
    expect(lines(o.body)).toEqual(["paragraph:Hello{suggestAdd: bi}{suggestAdd,suggestDel:g} world"]);
  });

  it("edits for real go around them", () => {
    const o = edit([p("a", "one two three"), p("b")]);
    select(o, ["a", 4], ["a", 7]);
    press(o, "Backspace");
    o.on = false;
    select(o, ["a", 5]);
    type(o, "X");
    expect(lines(o.body)[0]).toBe("paragraph:one {suggestDel:t}X{suggestDel:wo} three");
    select(o, ["b", 0]);
    o.on = true;
    press(o, "Backspace");
    o.on = false;
    select(o, ["b", 1]);
    press(o, "Enter");
    type(o, "c");
    expect(accepted(o)).toEqual(["paragraph:one X threeb", "paragraph:c"]);
  });

  it("accepting, rejecting and ⌘Z", () => {
    const o = edit([p("a", "The brown fox")]);
    select(o, ["a", 4], ["a", 9]);
    type(o, "red");
    const id = suggestionsIn(o.body)[0]!.id;
    expect(o.tools.resolve(o.body, new Set([id]), true)).toEqual([id]);
    expect(o.editor.document.map((b) => JSON.stringify(b.content))).toEqual([JSON.stringify([{ type: "text", text: "The red fox", styles: {} }])]);
    o.editor.undo();
    expect(said(o)).toEqual(["Replace: “brown” with: “red”"]);
    o.tools.resolve(o.body, null, false);
    expect(lines(o.body)).toEqual(["paragraph:The brown fox"]);
  });

  it("⌘Z takes a suggestion back whole", () => {
    const o = edit([p("a", "The brown fox")]);
    select(o, ["a", 4], ["a", 9]);
    press(o, "Backspace");
    o.editor.undo();
    expect(lines(o.body)).toEqual(["paragraph:The brown fox"]);
  });
});

// ── Anything at all ──

describe("copies and Markdown", () => {
  it("leave out what's only suggested", () => {
    const o = edit([p("a", "one two"), p("b", "gone")]);
    select(o, ["a", 0], ["a", 3]);
    type(o, "red");
    select(o, ["a", -1]);
    press(o, "Enter");
    type(o, "new");
    o.editor.removeBlocks(["b"]);
    const text = (blocks: EditorBlock[]) => blocks.map((b) => [b.id, blockText(b)]);
    const all = o.editor.document as EditorBlock[];
    expect(text(settledBlocks(o.editor, all)).slice(0, 2)).toEqual([["a", "one two"], ["b", "gone"]]);
    expect(text(settledBlocks(o.editor, [all[0]!]))).toEqual([["a", "one two"]]);
    expect(blocksMarkdown(o.editor, all).trim()).toBe("one two\n\ngone");
    expect(text(settledText([all[0]!]))).toEqual([["a", "one two"]]);
    select(o, ["a", 0], ["a", -1]);
    expect(selectedText(o.editor)).toBe("one two");
  });
});

describe("any edits, in any order", () => {
  const random = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  it("rejected they were never there", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const r = random(seed);
      const at = (n: number) => Math.floor(r() * n);
      const o = edit([p("a", "alpha beta"), li("b", "gamma", [li("b1", "delta"), li("b2", "")]), { id: "i", type: "image", props: { url: "/x.png" } }, { id: "h", type: "heading", content: "epsilon" }, p("c", "zeta eta"), p("d", "")]);
      const was = lines(o.body);
      const done: string[] = [];
      for (let k = 0; k < 14; k++) {
        const all = linesOf(view(o).state.doc).lines.filter((l) => l.text);
        const x = all[at(all.length)]!;
        const y = r() < 0.4 ? all[at(all.length)]! : x;
        const a = x.pos + 2 + at(x.content.content.size + 1);
        const b = r() < 0.5 && x === y ? a : y.pos + 2 + at(y.content.content.size + 1);
        view(o).dispatch(view(o).state.tr.setSelection(TextSelection.create(view(o).state.doc, Math.min(a, b), Math.max(a, b))));
        const act = ["type", "Backspace", "Delete", "Enter", "bold", "undo", "remove", "paste"][at(8)]!;
        done.push(`${act}@${x.id}:${a - x.pos - 2}-${y.id}`);
        if (act === "type") type(o, ["x", "yz ", "- "][at(3)]!);
        else if (act === "bold") o.editor.toggleStyles({ bold: true } as never);
        else if (act === "undo") o.editor.undo();
        else if (act === "remove") o.editor.removeBlocks([x.id]);
        else if (act === "paste") o.editor.pasteHTML("<p>P1</p><p>P2</p>");
        else press(o, act);
        expect({ seed, done, lines: lines(settled(o.body)) }).toEqual({ seed, done, lines: was });
        view(o).state.doc.check();
      }
    }
    // Hundreds of edits: on a busy computer that's more than the usual 5 seconds.
  }, 30_000);
});
