import type { Node as PmNode } from "prosemirror-model";
import type { Editor, EditorBlock } from "./schema";

// An outside address is one of four things on a page: a mention (its icon and
// title), a bookmark (a card), an embed (the site itself) or the plain address.
// What turns one into another, for "Paste as", the hover card and the block menu.

export type LinkForm = "mention" | "bookmark" | "embed" | "url";

export const isLinkBlock = (b: EditorBlock): boolean => b.type === "bookmark" || b.type === "embed";
export const addressOf = (b: EditorBlock): string => (isLinkBlock(b) ? String((b.props as { url?: string }).url ?? "") : "");

const inline = (url: string, form: LinkForm): unknown => (form === "mention" ? { type: "linkMention", props: { url } } : { type: "link", href: url, content: url });

/** The cursor goes to the line below a block that was just put in, made if there's none. */
function below(editor: Editor, id: string): void {
  const next = editor.getNextBlock(id) ?? editor.insertBlocks([{ type: "paragraph" }], id, "after")[0];
  if (next) editor.setTextCursorPosition(next.id, "start");
}

/** The block a position's text is in; null inside a table's cell, where only text goes. */
function blockAt(doc: PmNode, pos: number): string | null {
  const $pos = doc.resolve(pos);
  const container = $pos.depth > 0 ? $pos.node($pos.depth - 1) : null;
  return container?.type.name === "blockContainer" ? String(container.attrs.id) : null;
}
export const canHoldBlock = (editor: Editor, pos: number): boolean => blockAt(editor.prosemirrorState.doc, pos) !== null;

/**
 * Turn an address in a line of text (what's between `from` and `to`) into
 * another form. A bookmark or embed takes the place of a line that holds
 * nothing else; otherwise it goes under it, and `keep` leaves the line as it reads.
 */
export function turnInline(editor: Editor, { from, to, url }: { from: number; to: number; url: string }, form: LinkForm, keep = false): void {
  editor.transact((tr) => {
    if (form === "mention" || form === "url") {
      const { schema } = tr.doc.type;
      tr.replaceWith(from, to, form === "mention" ? schema.nodes.linkMention!.create({ url }) : schema.text(url, [schema.marks.link!.create({ href: url })]));
      return;
    }
    const id = blockAt(tr.doc, from);
    if (!id) return;
    const $from = tr.doc.resolve(from);
    const line = $from.parent;
    const rest = line.textBetween(0, from - $from.start(), "", "￼") + line.textBetween(to - $from.start(), line.content.size, "", "￼");
    const block = editor.getBlock(id);
    const added = { type: form, props: { url } } as never;
    if (block?.type === "paragraph" && !rest.trim() && !block.children.length) {
      below(editor, editor.replaceBlocks([id], [added]).insertedBlocks[0]!.id);
      return;
    }
    if (!keep) tr.delete(from, to);
    below(editor, editor.insertBlocks([added], id, "after")[0]!.id);
  });
}

/** Turn a bookmark or an embed into another form. Its caption stays, as text in a line. */
export function turnLinkBlock(editor: Editor, block: EditorBlock, form: LinkForm): void {
  const { url, caption } = block.props as unknown as { url: string; caption: string };
  if (form === "bookmark" || form === "embed") return void editor.updateBlock(block.id, { type: form, props: { url, caption } } as never);
  editor.updateBlock(block.id, { type: "paragraph", content: [inline(url, form), ...(caption ? [` ${caption}`] : [])] } as never);
}
