import { webAddress } from "./links.ts";
import { MAX_HTML, cleanName, declaredIn, htmlTitle, readDatabases, writeSites } from "./html.ts";
import { cleanSteps, writeSteps } from "./actions.ts";
import { OPTION_COLORS } from "./dbschema.ts";
import { mentionTarget, parseMentionTarget, type MentionAttrs } from "./mention.ts";

// ── Page Markdown ────────────────────────────────────────────────────────────
// Reads and writes the Markdown a page body is for agents, for exports and in
// AI answers: headings (levels 1–4, as in the editor; deeper ones become 4), paragraphs,
// bulleted / numbered / to-do lists (nested by indentation; a numbered list keeps a custom start), quotes, code
// fences, tables, dividers, images on their own line, $$ equations and [TOC], and blocks that hold other blocks
// as-flavored Markdown writes them (<toggle>, <callout>, <columns>, below), with bold, italic, strike, code, links,
// $equations$ and @-mentions (`@[Roadmap](/p/<id>)`, shared/mention.ts) inline.
// A single newline inside a paragraph or quote is a line break (a hard break in the editor);
// a blank line starts a new block. server/markdown.ts writes the blocks into a page's document,
// src/editor/pageMarkdown.ts turns them into editor blocks.

export type Styles = Record<string, Record<string, string>>;
export interface Span {
  text: string;
  styles: Styles;
  /** An @-mention (shared/mention.ts): `text` is its label, written back as `@[label](target)`. */
  mention?: MentionAttrs;
  /** An inline equation's TeX; `text` is empty. */
  equation?: string;
  /** A mention of an outside page: its address. `text` is its title, written back as `@[title](https://…)`. */
  address?: string;
}

export type BlockType =
  | "paragraph"
  | "heading"
  | "bulletListItem"
  | "numberedListItem"
  | "checkListItem"
  | "toggleListItem"
  | "callout"
  | "quote"
  | "codeBlock"
  | "table"
  | "divider"
  | "image"
  | "columnList"
  | "column"
  | "tabs"
  | "tab"
  | "equation"
  | "button"
  | "syncedBlock"
  | "tableOfContents"
  | "breadcrumb"
  | "bookmark"
  | "embed"
  | "html";

export type Attrs = Record<string, string | number | boolean>;

/** Blocks that are only a place for other blocks, which they hold themselves (no container or group around them). */
export const isLayout = (type: string): boolean => type === "columnList" || type === "column" || type === "tabs" || type === "tab";
/** The ones that hold any block, and always at least one: a column, a tab. */
export const isPane = (type: string): boolean => type === "column" || type === "tab";

export interface MdBlock {
  type: BlockType;
  props?: Attrs;
  /** Inline text of the block (raw for code blocks). */
  text?: string;
  /** Table cells, row by row. */
  rows?: string[][];
  children: MdBlock[];
}

// ▸ is how toggles were written before <toggle>.
const LIST_RE = /^(\s*)([-*+▸]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/;
const FENCE_RE = /^\s*(`{3,}|~{3,})\s*([\w+-]*)\s*$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const IMAGE_LINE_RE = /^\s*!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)\s*$/;

/** An image that occupies the whole line (`![alt](url)`), which is the form this parser stores as an image block. */
export function imageLine(line: string): { alt: string; url: string } | null {
  const m = IMAGE_LINE_RE.exec(line);
  return m ? { alt: m[1]!, url: m[2]! } : null;
}

/** `![alt](url)` with the characters that would break the line written safely. */
export function imageMarkdown(alt: string, url: string): string {
  const safeAlt = alt.replace(/[[\]\r\n]/g, "").replace(/\s+/g, " ").trim();
  const safeUrl = url.replace(/[\r\n]/g, "").replace(/ /g, "%20").replace(/\)/g, "%29");
  return `![${safeAlt}](${safeUrl})`;
}

const indentOf = (s: string) => s.replace(/\t/g, "  ").length;

/**
 * A line break at the end of a Markdown line: a backslash, or two or more
 * trailing spaces. An even run of backslashes is a literal `\`, not a break.
 * The marker is removed; the caller joins the lines with a newline.
 */
function linePiece(line: string): { text: string; broke: boolean } {
  const spaces = / {2,}$/.exec(line);
  if (spaces) return { text: line.slice(0, spaces.index).trim(), broke: true };
  let end = line.length;
  let slashes = 0;
  while (end > 0 && line[end - 1] === "\\") {
    slashes++;
    end--;
  }
  if (slashes % 2 === 1) return { text: (line.slice(0, end) + "\\".repeat(slashes - 1)).trim(), broke: true };
  return { text: line.trim(), broke: false };
}

/** A line that starts its own block, so a paragraph stops before it unless the previous line was a hard break. */
function isBlockStart(line: string): boolean {
  if (!line.trim()) return true;
  // An image on its own line is its own block. Swallowing it into the paragraph above dropped the picture.
  if (FENCE_RE.test(line) || LIST_RE.test(line) || imageLine(line)) return true;
  if (/^\s*(#{1,6}\s|>|\|)/.test(line) || OPEN_RE.test(line) || MATH_RE.test(line) || TOC_RE.test(line) || BREADCRUMB_RE.test(line) || LINK_BLOCK_RE.test(line)) return true;
  return /^\s*([-*_])(\s*\1){2,}\s*$/.test(line);
}

const splitRow = (line: string) =>
  line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

// ── Merged table cells ───────────────────────────────────────────────────────
// Markdown has none, so the places a merged cell covers say where they belong:
// `<<` is part of the cell on its left, `^^` of the one above.
//
//     | Quarter | Sales | <<    |
//     | ------- | ----- | ----- |
//     | Q1      | North | South |
//     | ^^      | 10    | 12    |

const LEFT = "<<";
const UP = "^^";
const MERGED_RE = /^\s*\|(?:.*(?<!\\)\|)?\s*(?:<<|\^\^)\s*(?:\||$)/;

export interface TableCell {
  /** Where it starts. */
  row: number;
  col: number;
  rows: number;
  cols: number;
  text: string;
}

/** A table's cells, by the row they start in. Marks that don't make a rectangle leave their places empty. */
export function tableCells(rows: string[][]): TableCell[][] {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const own: TableCell[][] = [];
  rows.forEach((r, row) => {
    own.push([]);
    for (let col = 0; col < width; col++) {
      const text = r[col] ?? "";
      const over = text === LEFT ? own[row]![col - 1] : text === UP ? own[row - 1]?.[col] : undefined;
      own[row]!.push(over ?? { row, col, rows: 1, cols: 1, text });
    }
  });
  const places = new Map<TableCell, [number, number][]>();
  own.forEach((r, row) => r.forEach((c, col) => places.set(c, [...(places.get(c) ?? []), [row, col]])));
  const cells: TableCell[] = [];
  for (const [c, at] of places) {
    const rowsTo = Math.max(...at.map(([row]) => row)) - c.row + 1;
    const colsTo = Math.max(...at.map(([, col]) => col)) - c.col + 1;
    if (rowsTo * colsTo === at.length && at.every(([, col]) => col >= c.col)) cells.push({ ...c, rows: rowsTo, cols: colsTo });
    else for (const [row, col] of at) cells.push({ row, col, rows: 1, cols: 1, text: row === c.row && col === c.col ? c.text : "" });
  }
  // A row that is all part of the ones above has no cell of its own to be written with.
  const out: TableCell[][] = [];
  for (let row = rows.length - 1; row >= 0; row--) {
    const starts = cells.filter((c) => c.row === row).sort((a, b) => a.col - b.col);
    if (starts.length) out.unshift(starts);
    else for (const c of cells) if (c.row < row && c.row + c.rows > row) c.rows--;
  }
  return out;
}

/** The other way: every place of the table, from the cells of each row and how many places each takes. */
export function tableRows(rows: { text: string; rows: number; cols: number }[][]): string[][] {
  const out: string[][] = rows.map(() => []);
  rows.forEach((cells, row) => {
    let col = 0;
    for (const c of cells) {
      while (out[row]![col] !== undefined) col++;
      for (let r = 0; r < c.rows && out[row + r]; r++)
        for (let k = 0; k < c.cols; k++) out[row + r]![col + k] = r ? UP : k ? LEFT : c.text === LEFT || c.text === UP ? `\\${c.text}` : c.text;
      col += c.cols;
    }
  });
  const width = Math.max(0, ...out.map((r) => r.length));
  return out.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
}

// ── Blocks that hold other blocks ────────────────────────────────────────────
//-flavored Markdown (developers.workspace.com/guides/data-apis/workspace-flavored-markdown):
//
//     <toggle heading="h2">
//     The title
//
//     What's inside, as Markdown.
//     </toggle>
//
// The title is the text right after the opening tag, and a blank line ends it.
// <details><summary>, which agents write by habit, reads as a toggle too.

//     <columns>
//     <column ratio="40">
//     Blocks, as Markdown.
//     </column>
//     <column ratio="60">
//     …
//     </column>
//     </columns>
//
// A column has no title. `ratio` is its share of the width in percent, left out when they're even.

//     <tabs>
//     <tab icon="📋">
//     The tab's name
//
//     Blocks, as Markdown.
//     </tab>
//     </tabs>

type Tag = "toggle" | "callout" | "tab" | "button";
// <synced-block id="…">
// Content that shows on several pages at once.
// </synced-block>
//
// On the other pages it's a <synced-block-reference>. Neither has a title.

// <bookmark url="https://…" title="…">Caption</bookmark>, <embed url="https://…"/>
//
// An address as a card, or in a frame. `title` is what the address is called: written, never read.

// <button icon="📋" style="tint" effect="confetti">
// The button's name
//
// ```json
// [{"do": "open", "page": "…"}]
// ```
// </button>
//
// What it does is a list of steps (shared/actions.ts).

// <html-block name="Loan calculator" network="cdn.jsdelivr.net">
// ```html
// <!doctype html>…
// ```
// </html-block>
//
// A page of HTML that runs in the page (shared/html.ts).

const TAGS = "html-block|toggle|callout|columns|column|tabs|tab|button|equation|synced-block-reference|synced-block|bookmark|embed";
const OPEN_RE = new RegExp(`^(\\s*)<(${TAGS}|details)(\\s[^<>]*)?>(.*)$`, "i");
const TAG_LINE_RE = new RegExp(`^\\s*</?(?:${TAGS})(?:\\s[^<>]*)?>\\s*$`, "i");
/** The line above and below a display equation. */
const MATH_RE = /^(\s*)\$\$\s*$/;
/** The page's headings listed: `[TOC]`, as many Markdown tools write it, or tag, which can have a color. */
const TOC_RE = /^(\s*)(?:\[TOC\]|\[\[_?TOC_?\]\]|<table_of_contents(\s[^<>]*?)?\s*\/?>(?:\s*<\/table_of_contents>)?)\s*$/i;
/** The path to the page, in tag. */
const BREADCRUMB_RE = /^(\s*)<breadcrumb\s*\/?>(?:\s*<\/breadcrumb>)?\s*$/i;
/** A bookmark or an embed on one line. */
const LINK_BLOCK_RE = /^(\s*)<(bookmark|embed)(\s[^<>]*?)\s*(?:\/>|>(.*)<\/\2>)\s*$/i;
/** A line of plain text that would read as one of the tags, or start an equation. */
const LITERAL_TAG_RE = new RegExp(`^(\\s*)(</?(?:${TAGS}|details|table_of_contents|breadcrumb)\\b|\\$\\$\\s*$|\\[TOC\\]\\s*$|\\[\\[_?TOC_?\\]\\]\\s*$)`, "gim");
/** The body has blocks that are written as tags, or display equations. */
export const hasContainers = (markdown: string): boolean => markdown.split("\n").some((l) => OPEN_RE.test(l) || MATH_RE.test(l) || TOC_RE.test(l) || BREADCRUMB_RE.test(l) || LINK_BLOCK_RE.test(l));
/** The body has something only this parser reads: BlockNote's own drops tags, mentions and equations. */
export const needsPageParser = (markdown: string): boolean =>
  hasContainers(markdown) || markdown.split("\n").some((l) => MERGED_RE.test(l)) || !!findMention(markdown) || !!firstUnescaped(markdown, EQUATION_RE);

/** `<callout icon="💡">`, its title and what's inside, as Markdown. */
export function containerMarkdown(tag: Tag, attrs: Record<string, string | undefined>, title: string, inside: string): string {
  const written = Object.entries(attrs)
    .filter(([, v]) => v)
    .map(([k, v]) => ` ${k}="${v!.replace(/"/g, "&quot;")}"`)
    .join("");
  return `<${tag}${written}>\n${title.trim() || "<p />"}${inside ? `\n\n${inside}` : ""}\n</${tag}>`;
}

/** The body of each column, and its `width` (the editor's share, 1 being an even one). */
export function columnsMarkdown(columns: { width: unknown; inside: string }[]): string {
  const widths = columns.map((c) => Number(c.width) || 1);
  const even = widths.every((w) => Math.abs(w - widths[0]!) < 0.01);
  const total = widths.reduce((a, b) => a + b, 0);
  const each = columns.map(
    ({ inside }, i) => `<column${even ? "" : ` ratio="${Math.round((widths[i]! / total) * 100)}"`}>\n${inside ? `${inside}\n` : ""}</column>`,
  );
  return `<columns>\n${each.join("\n")}\n</columns>`;
}

/** Each tab's name (plain text), icon and body. */
export const tabsMarkdown = (tabs: { name: string; icon: string; inside: string }[]): string =>
  `<tabs>\n${tabs.map((t) => containerMarkdown("tab", { icon: t.icon }, inlineToMarkdown([{ text: t.name.replace(/\s+/g, " "), styles: {} }]), t.inside)).join("\n")}\n</tabs>`;

export interface ButtonLook {
  label: string;
  icon?: string;
  style?: string;
  color?: string;
  effect?: string;
}

/** A button: its name, how it looks and its steps, one to a line. */
export function buttonMarkdown({ label, icon, style, color, effect }: ButtonLook, steps: unknown[]): string {
  const set = (v: string | undefined, plain: string) => (v && v !== plain ? v : undefined);
  const json = steps.length ? `\`\`\`json\n[\n${steps.map((s) => `  ${JSON.stringify(s)}`).join(",\n")}\n]\n\`\`\`` : "";
  return containerMarkdown(
    "button",
    { icon, style: set(style, "outline"), color: set(color, "default"), effect: set(effect, "none") },
    inlineToMarkdown([{ text: label.replace(/\s+/g, " "), styles: {} }]),
    json,
  );
}

const oneOf = (v: string | undefined, allowed: string[]) => (v && allowed.includes(v.toLowerCase()) ? v.toLowerCase() : undefined);
export const BUTTON_STYLES = ["outline", "primary", "tint"];

/** A button tag's name, look and what's written as its steps. */
function readButton(attrs: Record<string, string>, inner: string[]): ButtonLook & { json: string } {
  const at = inner.findIndex((l) => FENCE_RE.test(l) || /^\s*\[\s*(\{|$|\])/.test(l));
  const words = (at < 0 ? inner : inner.slice(0, at)).map((l) => l.trim()).filter((l) => l && l !== "<p />");
  const body = at < 0 ? [] : inner.slice(at).filter((l) => !FENCE_RE.test(l));
  return {
    label: (attrs.label ?? attrs.name ?? attrs.title)?.trim() || parseInline(words.join(" ")).map((s) => s.text).join(""),
    icon: attrs.icon,
    style: oneOf(attrs.style, BUTTON_STYLES),
    color: oneOf(attrs.color?.replace(/_bg$/, ""), [...OPTION_COLORS]),
    effect: oneOf(attrs.effect, ["confetti"]),
    json: body.join("\n").trim(),
  };
}

/** Rewrite the steps of each button in a page's Markdown: `edit` gets what's written there and the button's name. Null leaves only its name. */
export function mapButtons(markdown: string, edit: (json: string, label: string) => unknown[] | null): string {
  return mapTag(markdown, "button", ({ attrs, inner }) => {
    const { json, ...look } = readButton(attrs, inner);
    const steps = edit(json, look.label);
    return steps ? buttonMarkdown(look, steps) : look.label;
  });
}

export interface HtmlBlock {
  code: string;
  name?: string;
  caption?: string;
  /** The sites it may load from, apart by spaces. */
  network?: string;
  /** The databases it may read, and those it may also change: ids (or titles) apart by commas. */
  reads?: string;
  edits?: string;
  /** In pixels; 0 is as wide as the page, and as tall as what's in it. */
  width?: number;
  height?: number;
}

/** An HTML block: its code in a fence longer than any in it. */
export function htmlMarkdown({ code, name, caption, network, reads, edits, width, height }: HtmlBlock): string {
  const ticks = Math.max(2, ...[...code.matchAll(/^\s*(`{3,})/gm)].map((m) => m[1]!.length));
  const fence = "`".repeat(ticks + 1);
  const size = (n: number | undefined) => (n ? String(n) : undefined);
  const plain = (v: string | undefined) => v?.replace(/[<>\s]+/g, " ").trim();
  const own = declaredIn(code);
  const attrs = Object.entries({ name: plain(name), caption: plain(caption), network, reads: plain(reads), edits: plain(edits), width: size(width), height: size(height) })
    // What the code names but was taken away is written too, or it would be back when this is read.
    .filter(([k, v]) => v || (k in own && own[k as keyof typeof own].length))
    .map(([k, v]) => ` ${k}="${(v ?? "").replace(/"/g, "&quot;")}"`)
    .join("");
  return `<html-block${attrs}>\n${code ? `${fence}html\n${code}\n${fence}\n` : ""}</html-block>`;
}

function readHtml(attrs: Record<string, string>, inner: string[]): Required<HtmlBlock> {
  const at = inner.findIndex((l) => FENCE_RE.test(l));
  let lines = inner;
  if (at >= 0) {
    const fence = FENCE_RE.exec(inner[at]!)![1]!;
    const rest = inner.slice(at + 1);
    const end = rest.findIndex((l) => l.trim().startsWith(fence));
    lines = end < 0 ? rest : rest.slice(0, end);
  }
  const code = lines.join("\n").trim().slice(0, MAX_HTML);
  const own = declaredIn(code);
  const size = (v: string | undefined) => Math.min(4000, Math.max(0, Math.round(parseFloat(v ?? "") || 0)));
  return {
    code,
    name: cleanName(attrs.name ?? attrs.title ?? "") || htmlTitle(code),
    caption: (attrs.caption ?? "").trim(),
    network: writeSites(attrs.network === undefined ? own.network : [attrs.network]),
    reads: (attrs.reads === undefined ? own.reads : readDatabases(attrs.reads)).join(", "),
    edits: (attrs.edits === undefined ? own.edits : readDatabases(attrs.edits)).join(", "),
    width: size(attrs.width),
    height: size(attrs.height),
  };
}

/** Rewrite each HTML block in a page's Markdown. */
export const mapHtml = (markdown: string, edit: (block: HtmlBlock) => string): string => mapTag(markdown, "html-block", ({ attrs, inner }) => edit(readHtml(attrs, inner)));
/** A page as an AI is told about it: a block's code would leave no room for the words. */
export const withoutHtml = (markdown: string): string => mapHtml(markdown, (b) => htmlMarkdown({ ...b, code: b.code.length > 400 ? "<!-- its code is left out here -->" : b.code }));

/** color attribute: "red" is the text's, "red_bg" the background's. */
export function colorAttr(el: { textColor?: unknown; backgroundColor?: unknown }): string | undefined {
  const set = (v: unknown) => (typeof v === "string" && v && v !== "default" ? v : undefined);
  const background = set(el.backgroundColor);
  return background ? `${background}_bg` : set(el.textColor);
}
const colorProps = (color: string | undefined): Attrs =>
  !color ? {} : color.endsWith("_bg") ? { backgroundColor: color.slice(0, -3) } : { textColor: color };

/** A display equation: its TeX between two `$$` lines, or in tag when it has a color. */
export function equationMarkdown(expression: string, color?: string): string {
  const tex = expression.replace(/\$\$/g, "").trim();
  if (!tex) return "";
  return color ? `<equation color="${color}">\n${tex}\n</equation>` : `$$\n${tex}\n$$`;
}

/** The path to the page. */
export const BREADCRUMB = "<breadcrumb/>";

/** A table of contents. */
export const tocMarkdown = (color?: string): string => (color ? `<table_of_contents color="${color}"/>` : "[TOC]");

/** A bookmark's or embed's address, on one line. */
export function linkBlockMarkdown(tag: string, url: string, title: string, caption: string, color?: string): string {
  const attr = (name: string, value: string | undefined) => (value ? ` ${name}="${value.replace(/[<>\s]+/g, " ").replace(/"/g, "&quot;")}"` : "");
  const words = caption.replace(/\s+/g, " ").trim().replace(/</g, "\\<");
  return `<${tag}${attr("url", url.replace(/[\s"<>]/g, encodeURIComponent))}${attr("title", title.length > 150 ? `${title.slice(0, 149).trimEnd()}…` : title)}${attr("color", color)}>${words}</${tag}>`;
}

/** What a bookmark or embed tag stands for. calls the address `source`. Without one, it's its caption. */
function linkBlock(tag: string, attrs: Record<string, string>, caption: string): MdBlock[] {
  const url = webAddress((attrs.url ?? attrs.source ?? attrs.src ?? attrs.href ?? "").replace(/&amp;/g, "&"));
  const words = unescape(caption.trim());
  if (!url) return words ? [{ type: "paragraph", text: caption.trim(), children: [] }] : [];
  return [{ type: tag as "bookmark" | "embed", props: { url, ...(words ? { caption: words } : {}), ...(tag === "bookmark" ? colorProps(attrs.color) : {}) }, children: [] }];
}

const readAttrs = (written: string): Record<string, string> => {
  const attrs: Record<string, string> = {};
  for (const a of written.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!.toLowerCase()] = (a[2] ?? a[3] ?? "").replace(/&quot;/g, '"');
  return attrs;
};

export const literalTags = (text: string): string => text.replace(LITERAL_TAG_RE, "$1\\$2");

/** Page Markdown for people to read a line of: a toggle's title as the line it is, without the tags. */
export function withoutTags(markdown: string): string {
  if (!hasContainers(markdown)) return markdown;
  const out: string[] = [];
  let heading = 0;
  for (const line of mapHtml(mapButtons(markdown, () => null), (b) => literalTags([b.name, b.caption].filter(Boolean).join("\n"))).split("\n")) {
    if (MATH_RE.test(line) || TOC_RE.test(line) || BREADCRUMB_RE.test(line)) continue;
    const link = LINK_BLOCK_RE.exec(line);
    if (link) {
      const words = link[4]?.trim() || readAttrs(link[3]!).title;
      if (words) out.push(words);
      continue;
    }
    if (TAG_LINE_RE.test(line)) {
      heading = Number(/heading="?h([1-4])/i.exec(line)?.[1] ?? 0);
      continue;
    }
    if (line.trim() !== "<p />") out.push(heading && line.trim() ? `${"#".repeat(heading)} ${line.trim()}` : line);
    heading = 0;
  }
  return out.join("\n");
}

/** The tag a line opens, what's inside it and the line it ends on; null when it never closes (then it's text). */
function readContainer(lines: string[], start: number) {
  const m = OPEN_RE.exec(lines[start] ?? "");
  if (!m) return null;
  const tag = m[2]!.toLowerCase();
  const attrs = readAttrs(m[3] ?? "");
  const pad = indentOf(m[1]!);
  const dedent = (l: string) => {
    let cut = 0;
    for (let wide = 0; wide < pad && (l[cut] === " " || l[cut] === "\t"); cut++) wide += l[cut] === "\t" ? 2 : 1;
    return l.slice(cut);
  };
  const open = new RegExp(`^\\s*<${tag}(\\s[^<>]*)?>`, "i");
  const close = new RegExp(`</${tag}>\\s*$`, "i");
  const inner: string[] = [];
  let depth = 1;
  let fence = "";
  for (let i = start; i < lines.length; i++) {
    const raw = i === start ? m[4]! : lines[i]!;
    const mark = FENCE_RE.exec(raw);
    if (fence ? raw.trim().startsWith(fence) : mark) fence = fence ? "" : mark![1]!;
    else if (!fence) {
      if (i > start && open.test(raw)) depth++;
      if (close.test(raw) && --depth === 0) {
        const last = raw.replace(close, "");
        if (last.trim()) inner.push(dedent(last));
        return { tag, attrs, pad, inner, end: i };
      }
    }
    if (i > start || raw.trim()) inner.push(dedent(raw));
  }
  return null;
}

const equationBlock = (expression: string): MdBlock => ({ type: "equation", props: { expression }, children: [] });

/** `\[…\]` and `\(…\)`, which AI models often write in chat, as `$$` and `` $`…`$ ``. Not for pages: there `\[` is an escaped bracket. */
export const texDelimiters = (text: string): string =>
  text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(/^[ \t]*\\\[([\s\S]+?)\\\][ \t]*$/gm, (_, tex: string) => `$$\n${tex.trim()}\n$$`).replace(/\\\((.+?)\\\)/g, (_, tex: string) => `$\`${tex.trim()}\`$`),
    )
    .join("");

/** A display equation: `$$` lines around it, or `$$…$$` as a whole line. Null when it never closes (then it's text). */
export function readEquation(lines: string[], start: number) {
  const line = lines[start]!;
  const pad = indentOf(/^\s*/.exec(line)![0]);
  const one = /^\s*\$\$(?!\$)([^$]+)\$\$\s*$/.exec(line);
  if (one?.[1]!.trim()) return { expression: one[1]!.trim(), pad, end: start };
  // Agents also start or end it on the `$$` line itself.
  const open = /^\s*\$\$([^$]*)$/.exec(line);
  if (!open) return null;
  const body = [open[1]!];
  for (let i = start + 1; i < lines.length; i++) {
    const close = /^([^$]*)\$\$\s*$/.exec(lines[i]!);
    body.push(close ? close[1]! : lines[i]!);
    if (close) {
      const lead = Math.min(...body.slice(1).filter((l) => l.trim()).map((l) => indentOf(/^\s*/.exec(l)![0])), pad);
      return { expression: body.map((l) => l.replace(/\t/g, "  ").slice(lead > 0 && !l.slice(0, lead).trim() ? lead : 0)).join("\n").trim(), pad, end: i };
    }
  }
  return null;
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?!.*[0-9a-f]{8}-)/i;

/** A synced block: the original (or a page with none yet) or a copy of one, and what's in it. */
export function syncedMarkdown(id: string, inside: string, original: boolean): string {
  const tag = original ? "synced-block" : "synced-block-reference";
  return `<${tag} id="${id}">\n${inside ? `${inside}\n` : ""}</${tag}>`;
}

/** Rewrite every `<tag…>` in a page's Markdown, outside code: `edit` returns the lines to put there. */
function mapTag(markdown: string, tag: string, edit: (container: NonNullable<ReturnType<typeof readContainer>>) => string): string {
  const starts = new RegExp(`^\\s*<${tag}`, "i");
  if (!new RegExp(`<${tag}`, "i").test(markdown)) return markdown;
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  let fence = "";
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const mark = FENCE_RE.exec(line);
    if (fence ? line.trim().startsWith(fence) : mark) fence = fence ? "" : mark![1]!;
    const found = !fence && starts.test(line) ? readContainer(lines, i) : null;
    if (!found) {
      out.push(line);
      continue;
    }
    const next = edit(found);
    if (next) out.push(...next.split("\n").map((l) => (l ? " ".repeat(found.pad) + l : l)));
    i = found.end;
  }
  return out.join("\n");
}

/**
 * Rewrite each synced block in a page's Markdown: `edit` gets its id (empty
 * for one an agent just made up), what's inside, and whether it's a copy, and
 * returns the lines to put there.
 */
export const mapSynced = (markdown: string, edit: (id: string, inside: string, copy: boolean) => string): string =>
  mapTag(markdown, "synced-block", ({ tag, attrs, inner }) => edit(syncedIdOf(attrs), inner.join("\n").trim(), tag !== "synced-block"));
// tags name it by url, whose last id is the block's.
const syncedIdOf = (attrs: Record<string, string>): string => (UUID_RE.exec(attrs.id ?? attrs.url ?? "")?.[0] ?? "").toLowerCase();

/** Blocks for a body: a synced block with an id is only its handle; one without is just what's in it. */
const bodyBlocks = (blocks: MdBlock[]): MdBlock[] =>
  blocks.flatMap((b) => {
    if (b.type === "syncedBlock") return b.props?.syncedId ? [{ ...b, children: [] }] : bodyBlocks(b.children);
    return [b.children.length ? { ...b, children: bodyBlocks(b.children) } : b];
  });

/** What a tag stands for: one block, or for columns that aren't side by side with others, the blocks in them. */
function containerBlocks(container: NonNullable<ReturnType<typeof readContainer>>): MdBlock[] {
  const { tag, attrs, inner } = container;
  if (tag === "equation") return [{ type: "equation", props: { ...colorProps(attrs.color), expression: inner.join("\n").trim() }, children: [] }];
  if (tag === "bookmark" || tag === "embed") return linkBlock(tag, attrs, inner.join(" "));
  if (tag === "button") return [buttonBlock(attrs, inner)];
  if (tag === "html-block") return [{ type: "html", props: { ...readHtml(attrs, inner) }, children: [] }];
  if (tag.startsWith("synced-block")) return [{ type: "syncedBlock", props: { syncedId: syncedIdOf(attrs) }, children: parsePage(inner.join("\n")) }];
  if (tag === "tab") return [tabBlock(attrs, inner)];
  if (tag === "tabs") {
    const tabs: MdBlock[] = [];
    for (const b of parseMarkdown(inner.join("\n"))) {
      if (b.type === "tab") tabs.push(b);
      else if (tabs.length) tabs.at(-1)!.children.push(b);
      else tabs.push({ type: "tab", props: { name: "Tab 1" }, children: [b] });
    }
    return tabs.length ? [{ type: "tabs", children: tabs }] : [];
  }
  if (tag !== "columns" && tag !== "column") return [containerBlock(container)];
  // Columns don't nest: ones written inside a column give it their blocks.
  const flat = (blocks: MdBlock[]): MdBlock[] => blocks.flatMap((b) => (b.type === "columnList" || b.type === "column" ? flat(b.children) : [b]));
  const blocks = parseMarkdown(inner.join("\n"));
  if (tag === "column") {
    const ratio = parseFloat(attrs.ratio ?? "");
    return [{ type: "column", props: ratio > 0 ? { width: ratio } : {}, children: flat(blocks) }];
  }
  const columns: MdBlock[] = [];
  for (const b of blocks) {
    if (b.type === "column") columns.push(b);
    else if (columns.length) columns.at(-1)!.children.push(...flat([b]));
    else columns.push({ type: "column", props: {}, children: flat([b]) });
  }
  if (columns.length < 2) return flat(columns);
  // Percent to shares around 1; a column without a ratio gets an even part.
  const even = 100 / columns.length;
  for (const c of columns) c.props = { width: Math.round((Number(c.props?.width ?? even) / even) * 1000) / 1000 };
  return [{ type: "columnList", children: columns }];
}

function buttonBlock(attrs: Record<string, string>, inner: string[]): MdBlock {
  const { label, icon, style, color, effect, json } = readButton(attrs, inner);
  let actions = "";
  try {
    actions = writeSteps(cleanSteps(JSON.parse(json || "[]")));
  } catch {
    /* a button without steps: the server says so to an agent before it gets here */
  }
  return { type: "button", props: { label, ...(icon ? { icon } : {}), ...(style ? { style } : {}), ...(color ? { color } : {}), ...(effect ? { effect } : {}), actions }, children: [] };
}

/** A tab: its first line is its name, unless an agent wrote that as an attribute. */
function tabBlock(attrs: Record<string, string>, inner: string[]): MdBlock {
  const given = (attrs.name ?? attrs.title ?? attrs.label ?? "").trim();
  const first = given ? -1 : inner.findIndex((l) => l.trim());
  const line = first < 0 ? "" : inner[first]!.trim();
  // A tab whose first line is a block of its own has no name.
  const named = !!line && line !== "<p />" && !isBlockStart(line);
  const name = given || (named ? parseInline(line).map((s) => s.text).join("") : "");
  const rest = inner.slice(named || line === "<p />" ? first + 1 : 0);
  return { type: "tab", props: { name, ...(attrs.icon ? { icon: attrs.icon } : {}) }, children: parseMarkdown(rest.join("\n")) };
}

function containerBlock({ tag, attrs, inner }: NonNullable<ReturnType<typeof readContainer>>): MdBlock {
  let lines = inner;
  let heading = Number(/^h([1-4])$/i.exec(attrs.heading ?? "")?.[1] ?? 0);
  let title: string[] = [];
  if (tag === "details") {
    const all = inner.join("\n");
    const summary = /^\s*<summary[^>]*>([\s\S]*?)<\/summary>/i.exec(all);
    let text = (summary?.[1] ?? "").trim();
    const h = /^(?:<h([1-4])>([\s\S]*)<\/h\1>|(#{1,4})\s+([\s\S]*))$/i.exec(text);
    if (h) {
      heading = Number(h[1] ?? h[3]!.length);
      text = (h[2] ?? h[4] ?? "").trim();
    }
    title = text ? [text.replace(/\s*\n\s*/g, " ")] : [];
    lines = all.slice(summary?.[0].length ?? 0).split("\n");
  } else {
    const blank = lines.findIndex((l) => !l.trim());
    title = blank < 0 ? lines : lines.slice(0, blank);
    lines = blank < 0 ? [] : lines.slice(blank + 1);
    if (title.length === 1 && title[0]!.trim() === "<p />") title = [];
  }
  const text = title.map((l) => linePiece(l).text).join("\n");
  const children = parsePage(lines.join("\n"));
  const colors = colorProps(attrs.color);
  if (tag === "callout") return { type: "callout", props: { ...colors, ...(attrs.icon ? { emoji: attrs.icon } : {}) }, text, children };
  if (heading) return { type: "heading", props: { ...colors, level: heading, isToggleable: true }, text, children };
  return { type: "toggleListItem", props: colors, text, children };
}

/** A page's blocks. A <column> outside <columns> is just what's in it. */
export const parsePage = (markdown: string): MdBlock[] => bodyBlocks(parseMarkdown(markdown).flatMap((b) => (b.type === "column" ? b.children : b.type === "tab" ? [{ type: "tabs", children: [b] } as MdBlock] : [b])));

export function parseMarkdown(markdown: string): MdBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const at = (n: number): string => lines[n] ?? "";
  const out: MdBlock[] = [];
  // Open list items by indentation, so deeper items nest as children.
  // `broke` means that item ended with a hard-break marker, so the next
  // indented line stays inside it even when it looks like its own block.
  let stack: { indent: number; block: MdBlock; broke: boolean }[] = [];
  const push = (block: MdBlock) => {
    stack = [];
    out.push(block);
  };
  const continueItem = (open: (typeof stack)[number], raw: string) => {
    const piece = linePiece(raw);
    open.block.text = open.broke ? `${open.block.text}\n${piece.text}` : `${open.block.text} ${piece.text}`;
    open.broke = piece.broke;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = at(i);
    if (!line.trim()) {
      stack = [];
      continue;
    }

    // A hard break keeps the next indented line in the list item. Checking it
    // before fences and lists means `item\` + an indented "- looks like a list"
    // stays one item, which is how that line is written back out.
    const openBreak = stack[stack.length - 1];
    if (openBreak?.broke && indentOf(/^\s*/.exec(line)![0]) > openBreak.indent) {
      continueItem(openBreak, line);
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const body: string[] = [];
      while (++i < lines.length && !at(i).trim().startsWith(fence[1]!)) body.push(at(i));
      push({ type: "codeBlock", props: { language: fence[2] || "text" }, text: body.join("\n"), children: [] });
      continue;
    }

    // Before the other tags: only these close themselves.
    const link = LINK_BLOCK_RE.exec(line);
    if (link) {
      while (stack.length && stack[stack.length - 1]!.indent >= indentOf(link[1]!)) stack.pop();
      (stack.at(-1)?.block.children ?? out).push(...linkBlock(link[2]!.toLowerCase(), readAttrs(link[3]!), link[4] ?? ""));
      continue;
    }

    const container = readContainer(lines, i) ?? readEquation(lines, i);
    if (container) {
      const blocks = "expression" in container ? [equationBlock(container.expression)] : containerBlocks(container);
      while (stack.length && stack[stack.length - 1]!.indent >= container.pad) stack.pop();
      const parent = stack[stack.length - 1];
      (parent ? parent.block.children : out).push(...blocks);
      i = container.end;
      continue;
    }

    const toc = TOC_RE.exec(line);
    if (toc) {
      while (stack.length && stack[stack.length - 1]!.indent >= indentOf(toc[1]!)) stack.pop();
      const color = /color\s*=\s*["']([\w-]+)["']/i.exec(toc[2] ?? "")?.[1];
      (stack.at(-1)?.block.children ?? out).push({ type: "tableOfContents", props: colorProps(color), children: [] });
      continue;
    }

    const path = BREADCRUMB_RE.exec(line);
    if (path) {
      while (stack.length && stack[stack.length - 1]!.indent >= indentOf(path[1]!)) stack.pop();
      (stack.at(-1)?.block.children ?? out).push({ type: "breadcrumb", children: [] });
      continue;
    }

    const heading = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      // BlockNote's heading block is h1–h6. Clamping to 3 made #### the same
      // size as its parent ###, and get_page wrote it back as ###.
      const parts: string[] = [];
      let broke = false;
      const take = (raw: string) => {
        const piece = linePiece(raw);
        parts.push(piece.text);
        broke = piece.broke;
      };
      take(heading[2]!);
      while (broke && i + 1 < lines.length && at(i + 1).trim()) take(at(++i));
      push({ type: "heading", props: { level: Math.min(4, heading[1]!.length) }, text: parts.join("\n"), children: [] });
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      push({ type: "divider", children: [] });
      continue;
    }

    const image = imageLine(line);
    if (image) {
      push({ type: "image", props: { url: image.url, name: image.alt }, children: [] });
      continue;
    }

    if (line.trim().startsWith("|") && i + 1 < lines.length && TABLE_SEP_RE.test(at(i + 1))) {
      const rows = [splitRow(line)];
      i++;
      while (i + 1 < lines.length && at(i + 1).trim().startsWith("|")) rows.push(splitRow(at(++i)));
      const width = Math.max(...rows.map((r) => r.length));
      push({ type: "table", rows: rows.map((r) => [...r, ...Array(width - r.length).fill("")]), children: [] });
      continue;
    }

    const list = LIST_RE.exec(line);
    if (list) {
      const indent = indentOf(list[1]!);
      const marker = list[2]!;
      const numbered = /^\d/.test(marker);
      const piece = linePiece(list[4] ?? "");
      const block: MdBlock = list[3]
        ? { type: "checkListItem", props: { checked: /x/i.test(list[3]) }, text: piece.text, children: [] }
        : { type: numbered ? "numberedListItem" : marker === "▸" ? "toggleListItem" : "bulletListItem", text: piece.text, children: [] };
      while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
      const parent = stack[stack.length - 1];
      const siblings = parent ? parent.block.children : out;
      // The editor numbers a run itself (1, 2, 3…) and only stores `start` on
      // the first item, when that list doesn't begin at 1. A later marker
      // ("2.", "6.") is the sequence, not a new start.
      if (numbered && block.type === "numberedListItem") {
        const n = parseInt(marker, 10);
        const prev = siblings[siblings.length - 1];
        if (prev?.type !== "numberedListItem" && Number.isFinite(n) && n !== 1) block.props = { start: n };
      }
      if (parent) parent.block.children.push(block);
      else out.push(block);
      stack.push({ indent, block, broke: piece.broke });
      continue;
    }

    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote) {
      // Consecutive quote lines are one quote with a line break per line.
      // A blank line starts a second quote. A hard break also keeps a following
      // line that isn't quoted, so the exported `\` form reads back.
      const parts: string[] = [];
      let broke = false;
      const take = (raw: string) => {
        const piece = linePiece(raw);
        parts.push(piece.text);
        broke = piece.broke;
      };
      take(quote[1]!);
      while (i + 1 < lines.length) {
        const next = at(i + 1);
        if (!next.trim()) break;
        const more = /^\s*>\s?(.*)$/.exec(next);
        if (more) {
          take(more[1]!);
          i++;
          continue;
        }
        if (!broke) break;
        take(next);
        i++;
      }
      push({ type: "quote", text: parts.join("\n"), children: [] });
      continue;
    }

    // A line under an open list item, indented past it, continues that item.
    // Without a hard-break marker the words join with a space, so a wrapped
    // item stays one item. With one, they stay separate lines.
    const open = stack[stack.length - 1];
    if (open && indentOf(/^\s*/.exec(line)![0]) > open.indent) {
      continueItem(open, line);
      continue;
    }

    // A paragraph runs until a blank line or the start of another block.
    // A single newline is a line break, not a space: "A sentence" then
    // "Long-term: …" stays two lines. A hard-break marker keeps the next line
    // even when it looks like a list or a heading, so the exported form
    // (`sentence\` + newline + `- item`) reads back as one paragraph.
    const parts: string[] = [];
    let broke = false;
    const take = (raw: string) => {
      const piece = linePiece(raw);
      parts.push(piece.text);
      broke = piece.broke;
    };
    take(line);
    while (i + 1 < lines.length) {
      const next = at(i + 1);
      if (!next.trim()) break;
      if (!broke && isBlockStart(next)) break;
      take(next);
      i++;
    }
    push({ type: "paragraph", text: parts.join("\n"), children: [] });
  }
  return out;
}

// ── Inline formatting ────────────────────────────────────────────────────────
// Code spans are matched by hand so a backtick run closes only an opener of the
// same length (`look` + a backtick stays one span) and a backslash can hide a
// backtick. The other marks stay regexes; a `\` before their opener is ignored.

const INLINE: {
  re: RegExp;
  style: (m: RegExpExecArray) => Styles;
  inner: (m: RegExpExecArray) => string;
}[] = [
  {
    // An address can have parentheses of its own: "…/wiki/Mercury_(planet)".
    re: /\[((?:\\.|[^\]])+)\]\(((?:\([^()\s]*\)|[^)\s])+)(?:\s+"[^"]*")?\)/,
    style: (m) => ({ link: { href: m[2]! } }),
    inner: (m) => m[1]!,
  },
  { re: /\*\*(.+?)\*\*|__(.+?)__/, style: () => ({ bold: {} }), inner: (m) => (m[1] ?? m[2])! },
  { re: /~~(.+?)~~/, style: () => ({ strike: {} }), inner: (m) => m[1]! },
  {
    re: /(?<![\w*])\*(?!\s)(.+?)(?<!\s)\*(?!\*)|(?<!\w)_(?!\s)(.+?)(?<!\s)_(?!\w)/,
    style: () => ({ italic: {} }),
    inner: (m) => (m[1] ?? m[2])!,
  },
];

/** Odd number of backslashes immediately before `index`: that character is escaped. */
const isEscaped = (text: string, index: number): boolean => {
  let slashes = 0;
  for (let i = index - 1; i >= 0 && text[i] === "\\"; i--) slashes++;
  return slashes % 2 === 1;
};

const unescape = (s: string) => s.replace(/\\([\\`*_{}[\]()#+\-.!|~<>@$^])/g, "$1");

interface Found {
  index: number;
  length: number;
  inner: string;
  style: Styles;
  /** Code span: the inner text is literal, not parsed again. */
  raw?: boolean;
  mention?: MentionAttrs;
  /** An inline equation: its TeX. */
  equation?: string;
  /** A mention of an outside page: its address. */
  address?: string;
}

/** The first unescaped match of `re`, or null. A fresh RegExp so lastIndex never leaks. */
function firstUnescaped(text: string, re: RegExp): RegExpExecArray | null {
  const flags = re.flags.includes("g") ? re.flags : `${re.flags}g`;
  const r = new RegExp(re.source, flags);
  let m: RegExpExecArray | null;
  while ((m = r.exec(text))) {
    if (!isEscaped(text, m.index)) return m;
    r.lastIndex = m.index + 1;
  }
  return null;
}

/**
 * Earliest code span. A longer backtick fence wraps text that itself contains
 * a backtick. A space stuffed against a fence (so the body's own backtick
 * doesn't merge with it) is removed again.
 */
function findCode(text: string): Found | null {
  for (let i = 0; i < text.length; i++) {
    if (text[i] !== "`" || isEscaped(text, i)) continue;
    let n = 1;
    while (text[i + n] === "`") n++;
    for (let j = i + n; j < text.length; j++) {
      if (text[j] !== "`") continue;
      let m = 1;
      while (text[j + m] === "`") m++;
      if (m === n) {
        let inner = text.slice(i + n, j);
        // Only the padding added on export: a space that sits against a backtick.
        if (n > 1 && inner.startsWith(" `")) inner = inner.slice(1);
        if (n > 1 && inner.endsWith("` ")) inner = inner.slice(0, -1);
        return { index: i, length: j + n - i, inner, style: { code: {} }, raw: true };
      }
      j += m - 1;
    }
    i += n - 1;
  }
  return null;
}

/** Earliest @-mention: `@[label](/p/<id>)`, `@[label](user:<id>)`, `@[label](date:<value>)`, or `@[title](https://…)` of a page elsewhere. */
const MENTION_RE = /@\[((?:\\.|[^\]])*)\]\(((?:\/p\/|user:|date:|https?:\/\/)(?:\([^()\s]*\)|[^)\s])+)\)/;
function findMention(text: string): Found | null {
  const flags = "g";
  const r = new RegExp(MENTION_RE.source, flags);
  let m: RegExpExecArray | null;
  while ((m = r.exec(text))) {
    const escaped = isEscaped(text, m.index);
    const mention = escaped ? null : parseMentionTarget(m[2]!);
    const address = escaped || mention ? null : webAddress(m[2]!);
    if (mention || address) return { index: m.index, length: m[0].length, inner: unescape(m[1]!), style: {}, raw: true, ...(mention ? { mention } : { address: address! }) };
    r.lastIndex = m.index + 1;
  }
  return null;
}

/**
 * An inline equation: `$x^2$` or `` $`x^2`$ `` (and `$$x^2$$`, as it's typed in the editor).
 * A bare `$` counts only against the TeX and away from words, so "$5 and $10" or "$HOME/$USER" stay text.
 */
export const EQUATION_RE = /\$`([^`\n]+)`\$|\$\$(?!\$)([^$\n]*[^$\s])\$\$|(?<![\w$])\$(?![\s$`])((?:\\.|[^$\\\n])*(?:\\.|[^$\\\s]))\$(?![\w$])/;
function findEquation(text: string): Found | null {
  const m = firstUnescaped(text, EQUATION_RE);
  const tex = m && (m[1] ?? m[2] ?? m[3])!.trim();
  return tex ? { index: m!.index, length: m![0].length, inner: "", style: {}, raw: true, equation: tex } : null;
}

function earliest(text: string): Found | null {
  let best = findCode(text);
  for (const found of [findMention(text), findEquation(text)]) if (found && (!best || found.index < best.index)) best = found;
  for (const rule of INLINE) {
    const m = firstUnescaped(text, rule.re);
    if (m && (!best || m.index < best.index)) {
      best = { index: m.index, length: m[0].length, inner: rule.inner(m), style: rule.style(m) };
    }
  }
  return best;
}

export function parseInline(text: string, styles: Styles = {}): Span[] {
  if (!text) return [];
  const best = earliest(text);
  if (!best) return [{ text: unescape(text), styles }];
  const inner = { ...styles, ...best.style };
  return [
    ...(best.index ? [{ text: unescape(text.slice(0, best.index)), styles }] : []),
    ...(best.mention
      ? [{ text: best.inner, styles: {}, mention: best.mention }]
      : best.address
        ? [{ text: best.inner, styles: {}, address: best.address }]
      : best.equation !== undefined
        ? [{ text: "", styles: {}, equation: best.equation }]
      : best.raw
        ? [{ text: best.inner, styles: inner }]
        : parseInline(best.inner, inner)),
    ...parseInline(text.slice(best.index + best.length), styles),
  ];
}

// ── Inline formatting back to Markdown ───────────────────────────────────────
// The reverse of parseInline. Marks wrap in a fixed order (bold outside, code
// inside) so combined marks come back as **_both_** and **[text](url)**.
// Spaces at the edge of a mark are written outside it: a stored bold " text"
// is " **text**", never "** text**", which is not bold. Characters that would
// start a mark on their own (\*, \`, ~~, a link) are escaped; snake_case and
// "2 * 3" are not, because parseInline already leaves them alone.

const MARK_ORDER = ["bold", "italic", "strike", "link", "code"] as const;
type MarkKind = (typeof MARK_ORDER)[number];

interface OpenMark {
  kind: MarkKind;
  href?: string;
  /** Index in the output just after this mark's opener. */
  at: number;
  close: string;
}

/** An address between a link's parentheses, where a space, or a ")" with no "(" before it, would end it. */
export const encodeHref = (href: string): string => href.replace(/\([^()\s]*\)|[\s)]/g, (c) => (c.length > 1 ? c : c === ")" ? "%29" : encodeURIComponent(c)));

/** Fence long enough that a backtick inside `body` is content, not a closer. */
function codeFence(body: string): { open: string; close: string } {
  let n = 1;
  while (body.includes("`".repeat(n))) n++;
  const fence = "`".repeat(n);
  const padStart = n > 1 && body.startsWith("`");
  const padEnd = n > 1 && body.endsWith("`");
  return { open: fence + (padStart ? " " : ""), close: (padEnd ? " " : "") + fence };
}

function tokens(
  kind: MarkKind,
  href: string | undefined,
  body: string,
): { open: string; close: string } {
  switch (kind) {
    case "bold":
      return { open: "**", close: "**" };
    case "italic":
      return { open: "_", close: "_" };
    case "strike":
      return { open: "~~", close: "~~" };
    case "link":
      return { open: "[", close: `](${encodeHref(href ?? "")})` };
    case "code":
      return codeFence(body);
  }
}

/** Escape `\` and any opener parseInline would treat as a mark. `]` too, inside a link. */
function escapePlain(text: string, inLink: boolean): string {
  let out = "";
  for (const c of text) {
    if (c === "\\") out += "\\\\";
    else if (c === "]" && inLink) out += "\\]";
    else out += c;
  }
  // Each pass hides one opener. The backslash makes the next search skip it.
  for (let guard = 0; guard < out.length; guard++) {
    const mark = earliest(out);
    if (!mark) break;
    out = `${out.slice(0, mark.index)}\\${out.slice(mark.index)}`;
  }
  return out;
}

function sameStyle(a: Styles, b: Styles): boolean {
  if (
    !!a.bold !== !!b.bold ||
    !!a.italic !== !!b.italic ||
    !!a.strike !== !!b.strike ||
    !!a.code !== !!b.code
  )
    return false;
  return (a.link?.href ?? "") === (b.link?.href ?? "");
}

/**
 * Styled runs (as BlockNote stores them on a Y.XmlText delta) to Markdown.
 * Adjacent runs with the same marks are one span, so bold "hel"+"lo" is **hello**.
 */
export function inlineToMarkdown(runs: Span[]): string {
  const merged: Span[] = [];
  const isText = (run: Span) => !run.mention && !run.address && run.equation === undefined;
  for (const run of runs) {
    if (!run.text && !run.mention && !run.address && !run.equation?.trim()) continue;
    const prev = merged[merged.length - 1];
    if (prev && isText(prev) && isText(run) && sameStyle(prev.styles, run.styles)) prev.text += run.text;
    else merged.push({ ...run, styles: { ...run.styles } });
  }

  let out = "";
  const opened: OpenMark[] = [];
  const closeDown = (keep: number) => {
    while (opened.length > keep) {
      const mark = opened.pop()!;
      const trail = mark.kind === "code" ? "" : (/\s+$/.exec(out)?.[0] ?? "");
      // Only whitespace written inside this mark moves past the closer.
      if (trail && out.length - trail.length >= mark.at)
        out = out.slice(0, out.length - trail.length) + mark.close + trail;
      else out += mark.close;
    }
  };

  for (const [i, run] of merged.entries()) {
    if (run.equation !== undefined) {
      closeDown(0);
      const tex = run.equation.replace(/\s*\n\s*/g, " ").trim();
      const alone = !/[\w$\\]$/.test(out) && !/^[\w$]/.test(merged[i + 1]?.text ?? "") && !/(?<!\\)\$/.test(tex);
      out += alone || tex.includes("`") ? `$${tex}$` : `$\`${tex}\`$`;
      continue;
    }
    // A mention carries no marks: whatever is open closes before it.
    const target = run.mention ? mentionTarget(run.mention) : run.address;
    if (target) {
      closeDown(0);
      out += `@[${run.text.replace(/[\\\]]/g, (c) => `\\${c}`)}](${encodeHref(target)})`;
      continue;
    }
    const next: { kind: MarkKind; href?: string }[] = [];
    for (const kind of MARK_ORDER) {
      if (kind === "link") {
        if (run.styles.link?.href) next.push({ kind, href: run.styles.link.href });
      } else if (run.styles[kind]) next.push({ kind });
    }
    let keep = 0;
    while (
      keep < opened.length &&
      keep < next.length &&
      opened[keep]!.kind === next[keep]!.kind &&
      opened[keep]!.href === next[keep]!.href
    )
      keep++;
    closeDown(keep);

    const opening = next.slice(keep);
    const inCode = opening.some((m) => m.kind === "code") || opened.some((m) => m.kind === "code");
    const inLink = opening.some((m) => m.kind === "link") || opened.some((m) => m.kind === "link");
    let text = inCode ? run.text : escapePlain(run.text, inLink);
    if (opening.length && opening[0]!.kind !== "code") {
      const lead = /^\s*/.exec(text)![0];
      const rest = text.slice(lead.length);
      if (!rest.replace(/\s+$/, "")) {
        out += text;
        continue;
      }
      out += lead;
      text = rest;
    }
    for (const mark of opening) {
      const tok = tokens(mark.kind, mark.href, text);
      out += tok.open;
      opened.push({ kind: mark.kind, href: mark.href, at: out.length, close: tok.close });
    }
    out += text;
  }
  closeDown(0);
  return out;
}

/** Marks BlockNote stores on a Y.XmlText delta (`bold: {}` or `bold: true`, `link: { href }`). */
export function stylesFromAttributes(attrs: Record<string, unknown> | undefined): Styles {
  const styles: Styles = {};
  if (!attrs) return styles;
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false) continue;
    const base = name.split("--")[0]!;
    if (base === "link") {
      const href =
        typeof value === "string"
          ? value
          : value && typeof value === "object"
            ? (value as { href?: unknown }).href
            : undefined;
      if (typeof href === "string" && href) styles.link = { href };
    } else if (base === "bold" || base === "italic" || base === "strike" || base === "code")
      styles[base] = {};
  }
  return styles;
}

const OPENED_RE = new RegExp(`^(\\s*)<(${TAGS}|details)(?:\\s[^<>]*)?>`, "i");
/** Markdown cut short: what the cut left open (tabs, columns, a toggle, code) is closed. */
export function closeTags(lines: string[]): string {
  const open: { at: number; close: string }[] = [];
  lines.forEach((line, at) => {
    const last = open.at(-1);
    if (last && line.trim() === last.close.trim()) return void open.pop();
    if (last && /^\s*[`$]/.test(last.close)) return; // in code or an equation, a tag is only text
    const fence = /^\s*(?:`{3,}|\$\$$)/.exec(line);
    const tag = OPENED_RE.exec(line);
    if (fence) open.push({ at, close: fence[0] });
    else if (tag && !tag[0].endsWith("/>") && !line.includes(`</${tag[2]}>`)) open.push({ at, close: `${tag[1]}</${tag[2]}>` });
  });
  // One opened last has nothing in it.
  const kept = [...lines];
  while (open.length && kept.slice(open.at(-1)!.at + 1).every((l) => !l.trim())) kept.length = open.pop()!.at;
  return [kept.join("\n").trimEnd(), ...open.reverse().map((o) => o.close)].join("\n").trim();
}
