import type { BlockNoteEditor } from "@blocknote/core";
import type { Editor } from "../editor/schema";
import { syncedIdInHtml } from "../editor/SyncedBlock";
import { pasteLink } from "../editor/PasteMenu";
import type { ImportBlock } from "./blocks";

// ── Custom editor paste handling ─────────────────────────────────────────────
// Handles synced-block references ("Copy and sync") and smart link pasting
// (mention / bookmark / embed / URL), falling back to BlockNote's default paste.

/** Put blocks where the cursor is: replacing an empty line, or after the current block. One line of text goes inline. */
function insert(editor: Editor, blocks: ImportBlock[]): void {
  const cur = editor.getTextCursorPosition().block;
  const only = blocks.length === 1 ? blocks[0]! : null;
  const isEmpty = Array.isArray(cur.content) && cur.content.length === 0;
  if (only && only.type === "paragraph" && Array.isArray(only.content) && !only.children?.length && !isEmpty) {
    editor.insertInlineContent(only.content as never);
    return;
  }
  if (isEmpty && cur.type === "paragraph" && !cur.children.length) editor.replaceBlocks([cur], blocks as never);
  else editor.insertBlocks(blocks as never, cur, "after");
}

export function pasteHandler({
  event,
  editor,
  defaultPasteHandler,
}: {
  event: ClipboardEvent;
  editor: BlockNoteEditor<any, any, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  defaultPasteHandler: (opts?: { prioritizeMarkdownOverHTML?: boolean }) => boolean | undefined;
}): boolean | undefined {
  const data = event.clipboardData;
  if (!data) return defaultPasteHandler();
  const ed = editor as unknown as Editor;
  // "Copy and sync": insert the synced block reference. Among other blocks, its text must not be parsed as Markdown.
  const html = data.getData("text/html");
  const synced = syncedIdInHtml(html);
  if (synced) {
    insert(ed, [{ type: "syncedBlock", props: { syncedId: synced } }]);
    return true;
  }
  if (pasteLink(ed, data.getData("text/plain"), defaultPasteHandler)) return true;
  return defaultPasteHandler(html.includes("data-kv-synced") ? { prioritizeMarkdownOverHTML: false } : undefined);
}
