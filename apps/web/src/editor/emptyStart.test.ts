// @vitest-environment happy-dom
import { expect, it } from "vitest";
import * as Y from "yjs";
import { Awareness } from "y-protocols/awareness";
import { BlockNoteEditor } from "@blocknote/core";
import { blocksToYDoc, withCollaboration } from "@blocknote/core/yjs";
import { schema } from "./schema";

// An editor opens empty and its page's body arrives a moment later. If anything touches the editor in between
// (someone's cursor, a click), it must not save the empty page: that would be merged over the real one.

it("saves nothing before the page's body arrives", () => {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("document-store");
  const editor = BlockNoteEditor.create(
    withCollaboration({ schema, collaboration: { fragment, user: { name: "A", color: "#000" }, provider: { awareness: new Awareness(doc) } } }),
  );
  const el = document.createElement("div");
  document.body.append(el);
  editor.mount(el);
  const view = editor.prosemirrorView;
  view.dispatch(view.state.tr.setMeta("anything", true));
  editor.setTextCursorPosition(editor.document[0]!, "end");
  expect(fragment.length).toBe(0);

  const body = blocksToYDoc(BlockNoteEditor.create({ schema }), [{ type: "paragraph", content: "The body" }] as never, "document-store");
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(body));
  expect(fragment.toString()).toContain("The body");
  expect(JSON.stringify(editor.document)).toContain("The body");
  editor.unmount();
});
