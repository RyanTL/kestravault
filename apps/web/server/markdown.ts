import { randomUUID } from "node:crypto";
import * as Y from "yjs";
import { isLayout, isPane, parseInline, parsePage, tableCells, type Attrs, type BlockType, type MdBlock, type Span } from "../shared/markdown.ts";

export * from "../shared/markdown.ts";

// ── Markdown → page body (server side) ───────────────────────────────────────
// Page bodies are BlockNote's Yjs tree (blockGroup > blockContainer > <block> +
// nested blockGroup). shared/markdown.ts reads what agents write; this writes
// it as that tree. The output matches what BlockNote stores (see markdown.test.ts).

// ── Yjs output ───────────────────────────────────────────────────────────────
// Attribute values keep their types (level 2, checked true), as BlockNote stores them.

const COLORS = { backgroundColor: "default", textColor: "default" };
export const BLOCK_ATTRS: Record<BlockType, Attrs> = {
  paragraph: { ...COLORS, textAlignment: "left" },
  heading: { ...COLORS, textAlignment: "left", isToggleable: false, level: 1 },
  bulletListItem: { ...COLORS, textAlignment: "left" },
  numberedListItem: { ...COLORS, textAlignment: "left" },
  checkListItem: { ...COLORS, textAlignment: "left", checked: false },
  toggleListItem: { ...COLORS, textAlignment: "left" },
  callout: { ...COLORS, emoji: "💡" },
  quote: { ...COLORS },
  codeBlock: { language: "text" },
  table: { textColor: "default" },
  divider: {},
  image: { textAlignment: "left", backgroundColor: "default", name: "", url: "", caption: "", showPreview: true },
  columnList: {},
  tabs: {},
  tab: { name: "", icon: "" },
  column: { width: 1 },
  equation: { ...COLORS, expression: "" },
  button: { label: "", icon: "", style: "outline", color: "default", effect: "", actions: "" },
  syncedBlock: { syncedId: "" },
  tableOfContents: { ...COLORS },
  breadcrumb: {},
  bookmark: { ...COLORS, url: "", caption: "" },
  embed: { url: "", caption: "", width: 0, height: 0 },
  html: { code: "", name: "", caption: "", network: "", reads: "", edits: "", width: 0, height: 0 },
};

function textNode(spans: Span[]): Y.XmlText {
  const t = new Y.XmlText();
  t.applyDelta(spans.filter((s) => s.text).map((s) => (Object.keys(s.styles).length ? { insert: s.text, attributes: s.styles } : { insert: s.text })));
  return t;
}

/**
 * Inline text with `\n` turned into hard-break elements. A newline character
 * left inside a text node collapses when the editor paints it; the hard break
 * is what shows as a line break. Marks stay on the text on either side.
 */
export function inlineNodes(text: string): (Y.XmlElement | Y.XmlText)[] {
  const nodes: (Y.XmlElement | Y.XmlText)[] = [];
  let buf: Span[] = [];
  const flush = () => {
    if (buf.some((s) => s.text)) nodes.push(textNode(buf));
    buf = [];
  };
  for (const span of parseInline(text)) {
    if (span.mention || span.equation !== undefined || span.address) {
      flush();
      nodes.push(
        span.mention
          ? element("mention", { ...span.mention }, [])
          : span.address
            ? element("linkMention", { url: span.address }, [])
            : element("inlineEquation", { expression: span.equation! }, []),
      );
      continue;
    }
    const parts = span.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) {
        flush();
        nodes.push(new Y.XmlElement("hardBreak"));
      }
      if (part) buf.push({ text: part, styles: span.styles });
    });
  }
  flush();
  return nodes;
}

function element(name: string, attrs: Attrs, children: (Y.XmlElement | Y.XmlText)[]): Y.XmlElement {
  const el = new Y.XmlElement(name);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v as string); // Yjs types attrs as strings; any JSON value works
  if (children.length) el.insert(0, children);
  return el;
}

function blockContent(b: MdBlock): Y.XmlElement {
  const attrs = { ...BLOCK_ATTRS[b.type], ...b.props };
  switch (b.type) {
    case "divider":
    case "image":
    case "equation":
    case "button":
    case "syncedBlock":
    case "tableOfContents":
    case "breadcrumb":
    case "bookmark":
    case "embed":
    case "html":
      return element(b.type, attrs, []);
    case "codeBlock":
      return element("codeBlock", attrs, b.text ? [textNode([{ text: b.text, styles: {} }])] : []);
    case "table":
      return element(
        "table",
        attrs,
        // A Markdown table's first row is its header, as BlockNote reads one.
        tableCells(b.rows ?? []).map((row, r) =>
          element(
            "tableRow",
            {},
            row.map((cell) =>
              element(r === 0 ? "tableHeader" : "tableCell", { ...COLORS, colspan: cell.cols, rowspan: cell.rows, textAlignment: "left" }, [
                element("tableParagraph", {}, inlineNodes(cell.text)),
              ]),
            ),
          ),
        ),
      );
    default:
      return element(b.type, attrs, inlineNodes(b.text ?? ""));
  }
}

export function blockContainer(b: MdBlock): Y.XmlElement {
  // Columns and tabs hold their blocks themselves, with no container or group around them.
  if (isLayout(b.type)) {
    const children = b.children.length ? b.children : [{ type: "paragraph", children: [] } as MdBlock];
    return element(b.type, { id: randomUUID(), ...BLOCK_ATTRS[b.type], ...b.props }, children.map(blockContainer));
  }
  const parts = [blockContent(b)];
  if (b.children.length) parts.push(element("blockGroup", {}, b.children.map(blockContainer)));
  return element("blockContainer", { id: randomUUID() }, parts);
}

/**
 * Append Markdown to the end of a page body (an XmlFragment BlockNote owns).
 * Call inside a transaction on a live document so editors see it immediately.
 * Returns how many top-level blocks were added.
 */
export function appendMarkdown(fragment: Y.XmlFragment, markdown: string): number {
  const blocks = parsePage(markdown);
  if (!blocks.length) return 0;
  const group = bodyGroup(fragment);
  // BlockNote always keeps a trailing empty paragraph; replace it rather than
  // leaving a gap above what we add.
  const last = group.length ? (group.get(group.length - 1) as Y.XmlElement) : undefined;
  if (last && isEmptyParagraph(last)) group.delete(group.length - 1, 1);
  group.insert(group.length, blocks.map(blockContainer));
  return blocks.length;
}

/** Append one block with no text (e.g. an inline `database` block and its attributes) to the end of a page body. */
export function appendBlock(fragment: Y.XmlFragment, type: string, attrs: Attrs): void {
  const group = bodyGroup(fragment);
  const last = group.length ? (group.get(group.length - 1) as Y.XmlElement) : undefined;
  if (last && isEmptyParagraph(last)) group.delete(group.length - 1, 1);
  group.insert(group.length, [element("blockContainer", { id: randomUUID() }, [element(type, attrs, [])])]);
}

/**
 * Add a page block for `pageId` at the end of a body, above BlockNote's
 * trailing empty paragraph: that line is where an open editor's cursor
 * usually sits, and it stays there. With `after`, it goes right below that
 * page's block instead when the body has one (a duplicate under its original).
 */
export function appendPageBlock(fragment: Y.XmlFragment, pageId: string, after?: string): void {
  const block = () => element("blockContainer", { id: randomUUID() }, [element("pageLink", { pageId }, [])]);
  const original = after ? pageBlocks(fragment, after, ["pageLink"])[0] : undefined;
  if (original?.parent instanceof Y.XmlElement) {
    const parent = original.parent;
    parent.insert(parent.toArray().indexOf(original) + 1, [block()]);
    return;
  }
  const group = bodyGroup(fragment);
  const last = group.length ? (group.get(group.length - 1) as Y.XmlElement) : undefined;
  const at = last && isEmptyParagraph(last) ? group.length - 1 : group.length;
  group.insert(at, [block()]);
}

/**
 * Blocks of one of `types` (e.g. pageLink) whose pageId is `pageId`, anywhere in a page body.
 * A linked view of a database (a database block with a linkId) shows a database
 * that lives elsewhere, so it isn't that database's block.
 */
function pageBlocks(fragment: Y.XmlFragment, pageId: string, types: string[]): Y.XmlElement[] {
  const found: Y.XmlElement[] = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const content = child.nodeName === "blockContainer" ? child.get(0) : undefined;
      if (
        content instanceof Y.XmlElement &&
        types.includes(content.nodeName) &&
        content.getAttribute("pageId") === pageId &&
        !content.getAttribute("linkId")
      )
        found.push(child);
      else walk(child);
    }
  };
  walk(fragment);
  return found;
}

export function hasPageBlock(fragment: Y.XmlFragment, pageId: string, types: string[]): boolean {
  return pageBlocks(fragment, pageId, types).length > 0;
}

/** Remove the blocks pointing at `pageId` (and what's nested under them); returns how many. */
export function removePageBlocks(fragment: Y.XmlFragment, pageId: string, types: string[]): number {
  const found = pageBlocks(fragment, pageId, types);
  removeContainers(fragment, found);
  return found.length;
}

/** Take blocks (and what's nested under them) out of a body. */
export function removeContainers(fragment: Y.XmlFragment, found: Y.XmlElement[]): void {
  for (const container of found) {
    const group = container.parent as Y.XmlElement;
    group.delete(indexIn(group, container), 1);
    if (group.length > 0) continue;
    if (group.nodeName === "column") {
      removeColumn(group);
      continue;
    }
    // An emptied tab stays; a tabs block without tabs goes.
    if (group.nodeName === "tabs") {
      removeContainers(fragment, [group]);
      continue;
    }
    // The editor needs at least one block in the body, and no empty nested groups.
    if (group.parent === fragment || group.nodeName === "tab")
      group.insert(0, [element("blockContainer", { id: randomUUID() }, [element("paragraph", {}, [])])]);
    else if (group.parent instanceof Y.XmlElement) group.parent.delete(indexIn(group.parent, group), 1);
  }
}

/** Take an emptied column out; one column left alone turns back into its blocks, as in the editor. */
function removeColumn(column: Y.XmlElement): void {
  const list = column.parent as Y.XmlElement;
  list.delete(indexIn(list, column), 1);
  if (list.length > 1) return;
  const rest = list.length ? (list.get(0) as Y.XmlElement).toArray().map((b) => (b as Y.XmlElement).clone() as Y.XmlElement) : [];
  const parent = list.parent as Y.XmlElement;
  const at = indexIn(parent, list);
  parent.delete(at, 1);
  parent.insert(at, rest);
}

/** Elements that are blocks, each with an id: BlockNote's containers, columns and tabs. */
export const isBlock = (el: Y.XmlElement): boolean => el.nodeName === "blockContainer" || isLayout(el.nodeName);

/** The block with this id, wherever it's nested. */
export function containerIn(node: Y.XmlFragment | Y.XmlElement, id: string): Y.XmlElement | undefined {
  for (const child of node.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (isBlock(child) && child.getAttribute("id") === id) return child;
    const inside = containerIn(child, id);
    if (inside) return inside;
  }
  return undefined;
}

/**
 * Put whole blocks into a body: below, above or nested in the block `place`
 * names, or at the end, above BlockNote's trailing empty paragraph.
 */
export function appendContainers(
  fragment: Y.XmlFragment,
  blocks: Y.XmlElement[],
  place: { after?: string; before?: string; under?: string } = {},
): void {
  const beside = place.after ?? place.before;
  const sibling = beside ? containerIn(fragment, beside) : undefined;
  if (sibling?.parent instanceof Y.XmlElement) {
    sibling.parent.insert(indexIn(sibling.parent, sibling) + (place.after ? 1 : 0), blocks);
    return;
  }
  const parent = place.under ? containerIn(fragment, place.under) : undefined;
  if (parent && isPane(parent.nodeName)) return parent.insert(parent.length, blocks);
  if (parent) {
    const nested = parent.toArray().find((n): n is Y.XmlElement => n instanceof Y.XmlElement && n.nodeName === "blockGroup");
    if (nested) nested.insert(nested.length, blocks);
    else parent.insert(parent.length, [element("blockGroup", {}, blocks)]);
    return;
  }
  const group = bodyGroup(fragment);
  const last = group.length ? (group.get(group.length - 1) as Y.XmlElement) : undefined;
  group.insert(last && isEmptyParagraph(last) ? group.length - 1 : group.length, blocks);
}

function indexIn(parent: Y.XmlElement, child: Y.XmlElement): number {
  return parent.toArray().indexOf(child);
}

/** The body's top-level block group, made if the body is empty. */
function bodyGroup(fragment: Y.XmlFragment): Y.XmlElement {
  let group = fragment.toArray().find((n): n is Y.XmlElement => n instanceof Y.XmlElement && n.nodeName === "blockGroup");
  if (!group) {
    group = new Y.XmlElement("blockGroup");
    fragment.insert(fragment.length, [group]);
  }
  return group;
}

/** Replace a page body with Markdown. */
export function replaceWithMarkdown(fragment: Y.XmlFragment, markdown: string): number {
  if (fragment.length) fragment.delete(0, fragment.length);
  return appendMarkdown(fragment, markdown);
}

function isEmptyParagraph(container: Y.XmlElement): boolean {
  if (container.nodeName !== "blockContainer" || container.length !== 1) return false;
  const content = container.get(0);
  return content instanceof Y.XmlElement && content.nodeName === "paragraph" && content.toString().replace(/<[^>]+>/g, "") === "";
}
