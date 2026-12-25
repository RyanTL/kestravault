import { yXmlFragmentToBlocks } from "@blocknote/core/yjs";
import type { Node as PmNode } from "prosemirror-model";
import { prosemirrorToYXmlFragment } from "y-prosemirror";
import * as Y from "yjs";
import { SUGGEST_MARKS, readFormat, resolveSuggestions } from "../../shared/suggestions.ts";
import type { Editor, EditorBlock } from "./schema";
import { hasSuggested } from "./suggesting";

// A suggested edit isn't in the page until it's accepted, so a copy, an export
// and what AI is given are made without it: blocks as they'd be with every
// suggestion rejected.

const isSuggest = (name: string) => (SUGGEST_MARKS as readonly string[]).includes(name);

/** These blocks of the page, without what's only suggested. */
export function settledBlocks(editor: Editor, blocks: EditorBlock[]): EditorBlock[] {
  const { doc } = editor.prosemirrorState;
  if (!blocks.length || !hasSuggested(doc)) return blocks;
  const ids = new Set(blocks.map((b) => b.id));
  const nodes = new Map<string, PmNode>();
  doc.descendants((n) => {
    const id = String(n.attrs.id ?? "");
    if (!ids.has(id) || nodes.has(id)) return !n.isTextblock;
    nodes.set(id, n);
    return false;
  });
  const found = blocks.map((b) => nodes.get(b.id));
  if (!found.some((n) => n && hasSuggested(n)) || found.includes(undefined)) return blocks;
  const { doc: root, blockGroup } = doc.type.schema.nodes;
  const fragment = new Y.Doc().getXmlFragment("blocks");
  prosemirrorToYXmlFragment(root!.create(null, blockGroup!.create(null, found as PmNode[])), fragment);
  resolveSuggestions(fragment, null, false);
  return yXmlFragmentToBlocks(editor, fragment) as EditorBlock[];
}

type Inline = { type: string; styles?: Record<string, unknown>; content?: unknown };
const inline = (content: unknown): unknown =>
  !Array.isArray(content)
    ? content
    : (content as Inline[]).flatMap((i) => {
        if (i.type === "link") return [{ ...i, content: inline(i.content) }];
        if (!i.styles || i.styles.suggestAdd) return i.styles ? [] : [i];
        const was = readFormat(i.styles.suggestFormat)?.was;
        const kept = was ? Object.fromEntries(Object.entries(was).map(([k, v]) => [k, (v as { stringValue?: unknown } | null)?.stringValue ?? true])) : i.styles;
        return [{ ...i, styles: Object.fromEntries(Object.entries(kept).filter(([k]) => !isSuggest(k))) }];
      });
/** The same for part of a block, as a selection cuts it. */
export const settledText = (blocks: EditorBlock[]): EditorBlock[] =>
  blocks.map((b) => ({ ...b, content: inline(b.content), children: settledText(b.children as EditorBlock[]) }) as EditorBlock);

/** The selected words without what's only suggested. */
export function selectedText(editor: Editor): string {
  const { doc, selection } = editor.prosemirrorState;
  if (selection.empty || !hasSuggested(doc)) return editor.getSelectedText();
  let out = "";
  doc.nodesBetween(selection.from, selection.to, (n, pos) => {
    if (n.isTextblock && out && !out.endsWith("\n")) out += "\n";
    if (n.isText && !n.marks.some((m) => m.type.name === "suggestAdd")) out += n.text!.slice(Math.max(0, selection.from - pos), selection.to - pos);
  });
  return out;
}
