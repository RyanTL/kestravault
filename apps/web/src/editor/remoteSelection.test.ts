// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  BlockNoteEditor,
  BlockNoteSchema,
  createBlockSpec,
  defaultBlockSpecs,
} from "@blocknote/core";
import { CollaborationExtension } from "@blocknote/core/yjs";

// A block selected as a whole (a page block after a paste, or any block picked
// with Backspace or its handle) that a collaborator or the server then removes
// used to freeze the open editor: y-prosemirror 1.3.7 restored the selection
// with NodeSelection.create on a node that was gone, threw ("Cannot read
// properties of null (reading 'nodeSize')") and never showed the change, nor
// any later one. patches/y-prosemirror@1.3.7.patch selects near it instead.

// Like the app's pageLink (schema.tsx), without React.
const pageLink = createBlockSpec(
  { type: "pageLink", propSchema: { pageId: { default: "" } }, content: "none" },
  {
    render: (block) => {
      const dom = document.createElement("div");
      dom.textContent = String(block.props.pageId);
      return { dom };
    },
  },
);
const schema = BlockNoteSchema.create({
  blockSpecs: { ...defaultBlockSpecs, pageLink: pageLink() },
});

/** Two Y.Docs kept in sync, the way Hocuspocus keeps two tabs in sync. */
function pair() {
  const local = new Y.Doc();
  const remote = new Y.Doc();
  local.on(
    "update",
    (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(remote, u, "remote"),
  );
  remote.on(
    "update",
    (u: Uint8Array, origin: unknown) => origin !== "remote" && Y.applyUpdate(local, u, "remote"),
  );
  return { local, remote };
}

const editors: BlockNoteEditor<typeof schema.blockSchema>[] = [];
afterEach(() => {
  editors.splice(0).forEach((e) => e.unmount());
  vi.restoreAllMocks();
});

function openEditor(doc: Y.Doc) {
  const editor = BlockNoteEditor.create({
    schema,
    extensions: [
      CollaborationExtension({
        fragment: doc.getXmlFragment("document-store"),
        user: { name: "A", color: "#000" },
      }),
    ],
  });
  const el = document.createElement("div");
  document.body.append(el);
  editor.mount(el);
  editors.push(editor);
  return editor;
}

/** The text of the remote side's block at `index`. */
function remoteText(doc: Y.Doc, index: number): Y.XmlText {
  const group = doc.getXmlFragment("document-store").get(0) as Y.XmlElement;
  return ((group.get(index) as Y.XmlElement).get(0) as Y.XmlElement).get(0) as Y.XmlText;
}

/** What the remote side holds: each block's type and its text or page id. */
function remoteBlocks(doc: Y.Doc): string[] {
  const group = doc.getXmlFragment("document-store").get(0) as Y.XmlElement;
  return group.toArray().map((c) => {
    const content = (c as Y.XmlElement).get(0) as Y.XmlElement;
    return `${content.nodeName}:${
      content.getAttribute("pageId") ??
      content
        .toArray()
        .map((t) => t.toString())
        .join("")
    }`;
  });
}

function localBlocks(editor: BlockNoteEditor<typeof schema.blockSchema>): string[] {
  return editor.document.map((b) =>
    b.type === "pageLink"
      ? `pageLink:${b.props.pageId}`
      : `${b.type}:${(b.content as { text?: string }[]).map((c) => c.text ?? "").join("")}`,
  );
}

/** Pastes a page block on the last line, as ⌘V does; it ends up selected as a block. */
function pastePageBlock(editor: BlockNoteEditor<typeof schema.blockSchema>, pageId: string) {
  const last = editor.document.at(-1);
  if (last) editor.setTextCursorPosition(last.id, "end");
  editor.pasteHTML(
    `<div class="bn-block-outer" data-node-type="blockOuter" data-id="x"><div class="bn-block" data-node-type="blockContainer" data-id="x">` +
      `<div data-page-id="${pageId}" class="bn-block-content" data-content-type="pageLink"><div></div></div></div></div>`,
    true,
  );
}

function setup() {
  const { local, remote } = pair();
  const editor = openEditor(local);
  editor.replaceBlocks(editor.document, [
    { type: "paragraph", content: "First" },
    { type: "pageLink", props: { pageId: "child" } },
    { type: "paragraph", content: "" },
  ]);
  pastePageBlock(editor, "child");
  expect(editor.prosemirrorState.selection.toJSON()).toMatchObject({ type: "node" });
  expect(remoteBlocks(remote)).toEqual(["paragraph:First", "pageLink:child", "pageLink:child"]);
  return { editor, remote, errors: vi.spyOn(console, "error") };
}

describe("a block selected as a whole, changed from elsewhere", () => {
  it("shows the block's removal (the server taking a trashed page's block out)", () => {
    const { editor, remote, errors } = setup();
    const group = remote.getXmlFragment("document-store").get(0) as Y.XmlElement;
    group.delete(1, 2); // both page blocks, as unplacePage does
    expect(errors).not.toHaveBeenCalled();
    expect(localBlocks(editor)).toEqual(["paragraph:First"]);
    // And the editor keeps following later changes.
    remoteText(remote, 0).insert(5, " line");
    expect(localBlocks(editor)).toEqual(["paragraph:First line"]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("keeps the block selected when a collaborator types elsewhere", () => {
    const { editor, remote, errors } = setup();
    remoteText(remote, 0).insert(0, "X");
    expect(errors).not.toHaveBeenCalled();
    expect(localBlocks(editor)).toEqual(["paragraph:XFirst", "pageLink:child", "pageLink:child"]);
    // Still the pasted block, the last one.
    const { doc, selection } = editor.prosemirrorState;
    let lastPageLink = -1;
    doc.descendants((node, pos) => void (node.type.name === "pageLink" && (lastPageLink = pos)));
    expect(selection.toJSON()).toEqual({ type: "node", anchor: lastPageLink });
  });
});
