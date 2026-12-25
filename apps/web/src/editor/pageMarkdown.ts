import { blocksToYDoc } from "@blocknote/core/yjs";
import { fragmentToMarkdown } from "../../shared/docmarkdown.ts";
import { isPane, needsPageParser, parseInline, parsePage, syncedMarkdown, tableCells, type MdBlock } from "../../shared/markdown.ts";
import { dateText } from "../../shared/mention.ts";
import { getDirectory } from "../directory";
import { cellOf } from "../importer/blocks";
import { linkTitle } from "../linkPreviews";
import { pageTitle } from "../store";
import { syncedEditor, syncedInfo } from "../synced";
import { mentionWords } from "./mentionWords";
import type { Editor, EditorBlock } from "./schema";
import { settledBlocks } from "./settledBlocks";

// ── Page Markdown in the app ─────────────────────────────────────────────────
// BlockNote's own Markdown knows nothing of toggles that hold blocks, callouts,
// columns, @-mentions or equations: it would drop them from what AI is given
// and from what it writes back. These read and write them as the server does
// (shared/markdown.ts), and leave the rest to BlockNote.

const SPECIAL_BLOCKS = new Set(["callout", "columnList", "tabs", "equation", "button", "toggleListItem", "pageLink", "database", "syncedBlock", "tableOfContents", "breadcrumb", "bookmark", "embed", "html"]);

const hasSpecial = (content: unknown): boolean =>
  Array.isArray(content)
    ? content.some((i: { type?: string; content?: unknown }) => i.type === "mention" || i.type === "inlineEquation" || i.type === "linkMention" || hasSpecial(i.content))
    : !!content && typeof content === "object" && ((content as { rows?: { cells: unknown[] }[] }).rows ?? []).some((r) => r.cells.some((c) => hasSpecial((c as { content?: unknown }).content ?? c)));

const hasMerged = (content: unknown): boolean =>
  ((content as { rows?: { cells: { props?: { rowspan?: number; colspan?: number } }[] }[] } | undefined)?.rows ?? []).some((r) => r.cells.some((c) => (c.props?.rowspan ?? 1) > 1 || (c.props?.colspan ?? 1) > 1));

const isSpecial = (b: EditorBlock): boolean =>
  hasMerged(b.content) ||
  SPECIAL_BLOCKS.has(b.type) || !!(b.props as { isToggleable?: boolean }).isToggleable || hasSpecial(b.content) || (b.children as EditorBlock[]).some(isSpecial);

/** Blocks of the page as Markdown, without suggested edits that aren't accepted. */
export const blocksMarkdown = (editor: Editor, blocks: EditorBlock[]): string => toMarkdown(editor, settledBlocks(editor, blocks));

/** Blocks as Markdown, with nothing in them left out. */
export function toMarkdown(editor: Editor, blocks: EditorBlock[]): string {
  if (!blocks.some(isSpecial)) return editor.blocksToMarkdownLossy(blocks);
  const { ws, pages } = getDirectory();
  const doc = blocksToYDoc(editor, blocks as never, "document-store");
  return fragmentToMarkdown(doc.getXmlFragment("document-store"), {
    mention: (m) => (m.kind === "date" ? dateText(m.date) : ws ? mentionWords(ws, m) : ""),
    page: (id) => pageTitle(pages.get(id)),
    synced: (id) => syncedMarkdown(id, syncedText(id), false),
    link: linkTitle,
  });
}

/** What's in a synced block: from its open editor, else as the server last said. */
export function syncedText(id: string): string {
  const open = syncedEditor(id)?.editor;
  return (open ? blocksMarkdown(open, open.document) : (syncedInfo(id)?.text ?? "")).trim();
}

/** Markdown an AI wrote (or an import holds) as blocks for the editor. */
export function markdownBlocks(editor: Editor, markdown: string): EditorBlock[] {
  if (!needsPageParser(markdown)) return editor.tryParseMarkdownToBlocks(markdown) as EditorBlock[];
  return parsePage(markdown).map(toBlock) as unknown as EditorBlock[];
}

const toInline = (text: string): unknown[] =>
  parseInline(text).flatMap((span): unknown[] => {
    if (span.mention) return [{ type: "mention", props: span.mention }];
    if (span.address) return [{ type: "linkMention", props: { url: span.address } }];
    if (span.equation !== undefined) return [{ type: "inlineEquation", props: { expression: span.equation } }];
    if (!span.text) return [];
    const { link, ...marks } = span.styles;
    const run = { type: "text", text: span.text, styles: Object.fromEntries(Object.keys(marks).map((m) => [m, true])) };
    return [link?.href ? { type: "link", href: link.href, content: [run] } : run];
  });

function toBlock(b: MdBlock): object {
  const children = b.children.map(toBlock);
  const base = { type: b.type, props: b.props ?? {}, children };
  if (isPane(b.type) && !children.length) return { ...base, children: [{ type: "paragraph" }] };
  if (b.type === "codeBlock") return { ...base, content: b.text ?? "" };
  if (b.type === "table")
    return { ...base, content: { type: "tableContent", headerRows: 1, rows: tableCells(b.rows ?? []).map((cells) => ({ cells: cells.map((c) => cellOf(toInline(c.text), { rowspan: c.rows, colspan: c.cols })) })) } };
  return b.text === undefined ? base : { ...base, content: toInline(b.text) };
}
