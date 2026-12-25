import {
  Heading1,
  Heading2,
  Heading3,
  Heading4,
  Lightbulb,
  List,
  ListCollapse,
  ListOrdered,
  Quote,
  SquareCheck,
  SquareCode,
  Type,
} from "lucide-react";
import { api } from "../api";
import { getDirectory } from "../directory";
import { embedOf, isVideo } from "../../shared/links.ts";
import { linkTitle } from "../linkPreviews";
import { addressOf, isLinkBlock } from "./linkForms";
import { openWhenAdded } from "./openWhenAdded";
import { EquationIcon, ToggleHeading1, ToggleHeading2, ToggleHeading3, ToggleHeading4, type BlockIcon } from "./blockIcons";
import type { Editor, EditorBlock } from "./schema";
import { settledBlocks } from "./settledBlocks";
import { mentionWords } from "./mentionWords";
import { syncedEditor } from "../synced";
import { plainTitle, type MentionAttrs } from "../../shared/mention.ts";

// What the block menu (BlockActionsMenu.tsx), its shortcuts and the phone
// toolbar do to blocks: turn into, color, duplicate, and reading a block's text.

export interface BlockKind {
  type: string;
  level?: number;
  /** A heading that folds what's under it. */
  toggle?: boolean;
}

/** "Turn into", in its order, with the shorter names the phone toolbar uses. */
export const TURN_INTO: { label: string; short?: string; kind: BlockKind; Icon: BlockIcon }[] = [
  { label: "Text", kind: { type: "paragraph" }, Icon: Type },
  { label: "Heading 1", kind: { type: "heading", level: 1 }, Icon: Heading1 },
  { label: "Heading 2", kind: { type: "heading", level: 2 }, Icon: Heading2 },
  { label: "Heading 3", kind: { type: "heading", level: 3 }, Icon: Heading3 },
  { label: "Heading 4", kind: { type: "heading", level: 4 }, Icon: Heading4 },
  { label: "Bulleted list", short: "Bulleted", kind: { type: "bulletListItem" }, Icon: List },
  { label: "Numbered list", short: "Numbered", kind: { type: "numberedListItem" }, Icon: ListOrdered },
  { label: "To-do list", short: "To-do", kind: { type: "checkListItem" }, Icon: SquareCheck },
  { label: "Toggle list", short: "Toggle", kind: { type: "toggleListItem" }, Icon: ListCollapse },
  { label: "Code", kind: { type: "codeBlock" }, Icon: SquareCode },
  { label: "Quote", kind: { type: "quote" }, Icon: Quote },
  { label: "Callout", kind: { type: "callout" }, Icon: Lightbulb },
  { label: "Block equation", short: "Equation", kind: { type: "equation" }, Icon: EquationIcon },
  { label: "Toggle heading 1", kind: { type: "heading", level: 1, toggle: true }, Icon: ToggleHeading1 },
  { label: "Toggle heading 2", kind: { type: "heading", level: 2, toggle: true }, Icon: ToggleHeading2 },
  { label: "Toggle heading 3", kind: { type: "heading", level: 3, toggle: true }, Icon: ToggleHeading3 },
  { label: "Toggle heading 4", kind: { type: "heading", level: 4, toggle: true }, Icon: ToggleHeading4 },
];

/** What a line can be turned into as a suggestion: list. */
export const SUGGESTABLE = TURN_INTO.slice(0, 8);

/** ten colors, as BlockNote stores them. */
export const BLOCK_COLORS = ["default", "gray", "brown", "orange", "yellow", "green", "blue", "purple", "pink", "red"];

const props = (b: EditorBlock) => b.props as Record<string, unknown>;

/** A block you type a line of text in. */
export const isTextBlock = (b: EditorBlock): boolean => Array.isArray(b.content);
/** What "Turn into" works on: a line of text, or an equation, whose text is its TeX. */
export const canTurn = (b: EditorBlock): boolean => isTextBlock(b) || b.type === "equation";

export function isKind(b: EditorBlock, k: BlockKind): boolean {
  return b.type === k.type && !!props(b).isToggleable === !!k.toggle && (k.level === undefined || props(b).level === k.level);
}

/** What the menu calls a block, as labels it ("Text", "Heading 2", "To-do list"). */
export function blockLabel(b: EditorBlock): string {
  if (b.type === "heading") return `${props(b).isToggleable ? "Toggle heading" : "Heading"} ${Math.min(4, Number(props(b).level) || 1)}`;
  const known = TURN_INTO.find((t) => t.kind.type === b.type);
  if (known) return known.label;
  if (b.type === "pageLink") return "Page";
  if (b.type === "syncedBlock") return "Synced block";
  if (b.type === "html") return "HTML";
  if (b.type === "tableOfContents") return "Table of contents";
  if (b.type === "embed" && isVideo(embedOf(addressOf(b)))) return "Video";
  return b.type.charAt(0).toUpperCase() + b.type.slice(1);
}

export function turnInto(editor: Editor, blocks: EditorBlock[], kind: BlockKind): void {
  editor.transact(() => {
    for (const { id } of blocks) {
      const b = editor.getBlock(id) as EditorBlock | undefined; // one before it may have nested it
      if (!b || !canTurn(b) || (b.type === kind.type && kind.type === "equation")) continue;
      if (kind.type === "equation") {
        const expression = blockText(b).trim();
        if (!expression && blocks.length === 1) openWhenAdded(id);
        editor.updateBlock(id, { type: "equation", props: { expression } } as never);
        continue;
      }
      const props = kind.type === "heading" ? { level: kind.level, isToggleable: !!kind.toggle } : {};
      if (kind.toggle) setToggleOpen(id);
      editor.updateBlock(id, { type: kind.type, props, ...(b.type === "equation" ? { content: blockText(b) } : {}) } as never);
      if (kind.toggle && b.type === "heading") nestSection(editor, id);
      // A plain heading holds nothing: what the toggle had follows it.
      else if (kind.type === "heading" && !kind.toggle && isKind(b, { ...kind, level: undefined, toggle: true })) unnest(editor, id);
    }
  });
}

/** Toggles are open or closed per browser, as BlockNote keeps them. */
export function setToggleOpen(id: string): void {
  try {
    localStorage.setItem(`toggle-${id}`, "true");
  } catch {
    /* storage unavailable: it starts closed */
  }
}

/**
 * Put a heading's section inside it: the blocks after it up to the next
 * heading of its size or bigger when a heading becomes a toggle.
 */
export function nestSection(editor: Editor, id: string): void {
  const heading = editor.getBlock(id) as EditorBlock | undefined;
  if (!heading) return;
  const siblings = (editor.getParentBlock(id)?.children ?? editor.document) as EditorBlock[];
  const after = siblings.slice(siblings.findIndex((b) => b.id === id) + 1);
  const end = after.findIndex((b) => b.type === "heading" && Number(props(b).level) <= Number(props(heading).level));
  const section = end < 0 ? after : after.slice(0, end);
  // The empty line the editor keeps at the end of a page stays there.
  while (section.length && section.at(-1)!.type === "paragraph" && !blockText(section.at(-1)!) && !section.at(-1)!.children.length) section.pop();
  if (!section.length) return;
  setToggleOpen(id);
  editor.transact(() => {
    editor.removeBlocks(section.map((b) => b.id));
    editor.updateBlock(id, { children: [...heading.children, ...section] } as never);
  });
}

function unnest(editor: Editor, id: string): void {
  const children = editor.getBlock(id)?.children ?? [];
  if (!children.length) return;
  editor.removeBlocks(children.map((c) => c.id));
  editor.insertBlocks(children as never, id, "after");
}

// ── Color ────────────────────────────────────────────────────────────────────

export interface BlockColor {
  on: "textColor" | "backgroundColor";
  color: string;
}

export const colorLabel = ({ on, color }: BlockColor) =>
  `${color.charAt(0).toUpperCase()}${color.slice(1)} ${on === "textColor" ? "text" : "background"}`;

export const canColor = (b: EditorBlock, on: BlockColor["on"]): boolean => on in b.props;

const LAST_COLOR = "kv-last-block-color";

/** The color picked last, which ⌘⇧H applies again; yellow background before one is. */
export function lastColor(): BlockColor {
  try {
    const c = JSON.parse(localStorage.getItem(LAST_COLOR) ?? "null") as BlockColor | null;
    if (c && (c.on === "textColor" || c.on === "backgroundColor") && BLOCK_COLORS.includes(c.color)) return c;
  } catch {
    /* unreadable: the default */
  }
  return { on: "backgroundColor", color: "yellow" };
}

export function rememberColor(c: BlockColor) {
  if (c.color === "default") return;
  try {
    localStorage.setItem(LAST_COLOR, JSON.stringify(c));
  } catch {
    /* storage unavailable: ⌘⇧H keeps the default */
  }
}

export function colorBlocks(editor: Editor, blocks: EditorBlock[], c: BlockColor): void {
  rememberColor(c);
  editor.transact(() => {
    for (const b of blocks) if (canColor(b, c.on)) editor.updateBlock(b.id, { props: { [c.on]: c.color } } as never);
  });
}

// ── Which blocks, and what they say ──────────────────────────────────────────

/** The blocks an action is for: every selected one when `blockId` (or the cursor) is among them, else that one. */
export function targetBlocks(editor: Editor, blockId?: string): EditorBlock[] {
  const selected = (editor.getSelection()?.blocks ?? []) as EditorBlock[];
  if (!blockId) return selected.length ? selected : [editor.getTextCursorPosition().block as EditorBlock];
  const inside = (blocks: EditorBlock[]): boolean => blocks.some((b) => b.id === blockId || inside(b.children as EditorBlock[]));
  if (selected.length > 1 && inside(selected)) return selected;
  const block = editor.getBlock(blockId) as EditorBlock | undefined;
  return block ? [block] : [];
}

export const syncedIdOf = (b: EditorBlock): string => (b.type === "syncedBlock" ? String(props(b).syncedId ?? "") : "");

/** Every block here and nested in here. */
export const withNested = (blocks: EditorBlock[]): EditorBlock[] =>
  blocks.flatMap((b) => [b, ...withNested(b.children as EditorBlock[])]);

type Inline = { type: string; text?: string; content?: unknown };
const inlineText = (content: unknown, mention: (props: Record<string, string>) => string): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? (content as (Inline & { props?: Record<string, string> })[])
          .map((i) =>
            i.type === "mention"
              ? mention(i.props ?? {})
              : i.type === "inlineEquation"
                ? (i.props?.expression ?? "")
                : i.type === "linkMention"
                  ? linkTitle(i.props?.url ?? "")
                : (i.text ?? inlineText(i.content, mention)),
          )
          .join("")
      : "";

/** A block's own words (a table's cells one per line, an equation's TeX), without what's nested in it. */
export function blockText(b: EditorBlock, mention: (props: Record<string, string>) => string = () => ""): string {
  const table = b.content as { type?: string; rows?: { cells: unknown[] }[] } | undefined;
  if (table?.type === "tableContent")
    return (table.rows ?? [])
      .flatMap((r) => r.cells.map((c) => inlineText((c as { content?: unknown }).content ?? c, mention)))
      .join("\n");
  if (b.type === "equation") return String(props(b).expression ?? "");
  if (isLinkBlock(b)) return String(props(b).caption ?? "");
  return inlineText(b.content, mention);
}

/** The same with its mentions as they read now. */
export function wordsOf(b: EditorBlock): string {
  const { ws } = getDirectory();
  const label = (m: MentionAttrs) => (ws ? mentionWords(ws, m) : "");
  return blockText(b, (p) => plainTitle([p as unknown as MentionAttrs], label));
}

const wordsIn = (text: string): number => text.split(/\s+/).filter(Boolean).length;
const wordCount = (n: number): string => `${n.toLocaleString()} ${n === 1 ? "word" : "words"}`;
/** "1,204 words" for the whole page, as at the bottom of page menu. */
export function wordsLabel(editor: Editor): string {
  const read = (from: Editor): string[] =>
    withNested(from.document as EditorBlock[]).flatMap((b) => {
      const inside = b.type === "syncedBlock" ? syncedEditor(String(props(b).syncedId))?.editor : undefined;
      return inside ? read(inside) : [wordsOf(b)];
    });
  return wordCount(wordsIn(read(editor).join("\n")));
}

/** "3 words, 19 characters", as at the bottom of menu. */
export function countLabel(text: string): string {
  const characters = [...text.replace(/\n/g, "")].length;
  return `${wordCount(wordsIn(text))}, ${characters.toLocaleString()} ${characters === 1 ? "character" : "characters"}`;
}

export const blockLink = (pageId: string, blockId: string) => `${location.origin}/p/${pageId}#${blockId}`;

// ── Duplicate ────────────────────────────────────────────────────────────────

/** A sub-page's own block here, or an inline database's: the block *is* the page. A link to a page elsewhere isn't. */
export function ownedPage(b: EditorBlock, pageId: string): string | null {
  const id = String(props(b).pageId ?? "");
  if (b.type !== "pageLink" && !(b.type === "database" && !props(b).linkId)) return null;
  return id && getDirectory().pages.get(id)?.parentId === pageId ? id : null;
}

/**
 * Put a copy of the blocks right below them (Duplicate does). A
 * sub-page or inline database in them is duplicated too (the copy's block must
 * not stand for the original's page), and a linked view of a database gets
 * views of its own; those two need the server, plain blocks don't.
 */
export async function duplicateBlocks(editor: Editor, blocks: EditorBlock[], pageId: string): Promise<void> {
  const last = blocks.at(-1);
  if (!last) return;
  const copy = async (b: EditorBlock): Promise<unknown> => {
    const next = { ...props(b) };
    const owned = ownedPage(b, pageId);
    if (owned) {
      const page = await getDirectory().ws?.duplicatePage(owned, { placed: true });
      if (!page) throw new Error("the page inside couldn't be copied");
      next.pageId = page.id;
    } else if (b.type === "database" && next.linkId) {
      next.linkId = (await api.post<{ linkId: string }>(`/api/databases/${String(next.pageId)}/links`, { copyOf: next.linkId })).linkId;
    }
    const children: unknown[] = [];
    for (const child of b.children as EditorBlock[]) children.push(await copy(child));
    return { type: b.type, props: next, content: b.content, children };
  };
  const copies: unknown[] = [];
  for (const b of settledBlocks(editor, blocks)) copies.push(await copy(b));
  if (!editor.getBlock(last.id)) return; // removed meanwhile
  const inserted = editor.insertBlocks(copies as never, last.id, "after") as EditorBlock[];
  const first = inserted[0];
  if (first && isTextBlock(first)) editor.setTextCursorPosition(first.id, "end");
}

// ── Shortcuts ────────────────────────────────────────────────────────────────

export type BlockAction = "menu" | "link" | "duplicate" | "move" | "comment" | "color" | "ai" | "unsync" | "suggest";

export const isMac = () => /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent);

/** shortcut for each action, as its menu shows it. */
export function shortcutHint(action: Exclude<BlockAction, "menu">, mac = isMac()): string {
  const key = { link: "L", duplicate: "D", move: "P", comment: "M", color: "H", ai: "J", unsync: "G", suggest: "X" }[action];
  if (action === "suggest") return mac ? "⌘⇧⌥X" : "Ctrl+Shift+Alt+X";
  if (action === "duplicate" || action === "ai") return mac ? `⌘${key}` : `Ctrl+${key}`;
  if (action === "link") return mac ? "⌘⌃L" : "Ctrl+Alt+L";
  return mac ? `⌘⇧${key}` : `Ctrl+Shift+${key}`;
}

type Keys = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">;

/** The action a key press asks for: ⌘/ opens the menu, the rest act straight away. */
export function shortcutAction(e: Keys, mac = isMac()): BlockAction | null {
  const key = e.key.toLowerCase();
  if (!(mac ? e.metaKey : e.ctrlKey && !e.metaKey)) return null;
  if (e.shiftKey && e.altKey && !(mac && e.ctrlKey)) return key === "x" || e.code === "KeyX" ? "suggest" : null; // Alt types another letter
  // Copy link is ⌘⌃L on a Mac, Ctrl+Alt+L elsewhere (where Alt can turn the L into another letter).
  if (mac ? e.ctrlKey && !e.altKey : e.altKey) return !e.shiftKey && (key === "l" || e.code === "KeyL") ? "link" : null;
  if (e.altKey) return null;
  if (key === "/") return "menu"; // Shift too: some keyboards need it to type a "/"
  if (!e.shiftKey) return key === "d" ? "duplicate" : key === "j" ? "ai" : null;
  return key === "p" ? "move" : key === "m" ? "comment" : key === "h" ? "color" : key === "g" ? "unsync" : null;
}
