import { isPane } from "./markdown.ts";
import * as Y from "yjs";
import { shortAddress } from "./links.ts";

// ── Suggested edits ──────────────────────────────────────────────────────────
// A suggestion is kept in the page's own document, next to the text it's
// about, so it moves with it and merges like everything else:
//
//   • text: the marks `suggestAdd` and `suggestDel` hold the suggestion's id;
//     `suggestFormat` holds the id and the formatting the text had before.
//   • a mention, an inline equation or a line break: its `suggest` attribute,
//     "+id" when it's added and "-id" when it's taken out.
//   • a block: `suggest` on its container (BlockFlags). An added or deleted
//     block is also a line break: a line split in two, or two lines joined.
//
// Who suggested it, and the replies, are a comment thread with the same id
// (server/comments.ts). Until it's accepted a suggestion isn't part of the
// page: Markdown, search and AI read the text without it (`settled`).

type Node = Y.XmlElement | Y.XmlText;
type Attrs = Record<string, unknown>;

export interface BlockFlags {
  /** Added by this suggestion. */
  add?: string;
  /** Deleted by this suggestion. */
  del?: string;
  /** Turned into another type (or checked), and what it was. */
  type?: { id: string; was: { type: string; props: Attrs } };
}

export interface FormatFlag {
  id: string;
  was: Attrs;
}

/** One line of what a suggestion does, as its card says it. */
export interface SuggestedChange {
  op: "add" | "delete" | "replace" | "format" | "type";
  /** The text it's about; the text it replaces. */
  text: string;
  /** "replace": the new text. "format": "Bold". "type": "Heading 2". */
  to?: string;
  /** No text: a line break. */
  lineBreak?: boolean;
  /** `text` names a whole block that isn't text: "table". */
  block?: boolean;
}

export interface Suggestion {
  id: string;
  /** The first block it touches. */
  blockId: string | null;
  changes: SuggestedChange[];
}

/** The marks suggestions put on text. */
export const SUGGEST_MARKS = ["suggestAdd", "suggestDel", "suggestFormat"] as const;
/** The marks a format suggestion covers. */
export const FORMAT_MARKS = ["bold", "italic", "underline", "strike", "code", "textColor", "backgroundColor"] as const;

const parse = <T>(value: unknown): T | null => {
  if (typeof value !== "string" || !value) return null;
  try {
    const v = JSON.parse(value) as T;
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
};
export const readFlags = (value: unknown): BlockFlags => parse<BlockFlags>(value) ?? {};
export const readFormat = (value: unknown): FormatFlag | null => parse<FormatFlag>(value);
export const writeFlags = (flags: BlockFlags): string | null => (flags.add || flags.del || flags.type ? JSON.stringify(flags) : null);

const markValue = (attributes: Attrs | undefined, name: string): string | null => {
  const v = attributes?.[name];
  const s = v && typeof v === "object" ? (v as { stringValue?: unknown }).stringValue : v;
  return typeof s === "string" && s ? s : null;
};

const isEl = (n: unknown): n is Y.XmlElement => n instanceof Y.XmlElement;
const elements = (n: Y.XmlFragment | Y.XmlElement): Y.XmlElement[] => (n.toArray() as unknown[]).filter(isEl);
const isBlockEl = (el: Y.XmlElement) => el.nodeName === "blockContainer";
/** The block's own content: a paragraph, a picture, a table. */
const contentOf = (container: Y.XmlElement): Y.XmlElement | undefined => elements(container).find((c) => c.nodeName !== "blockGroup");

/** Block types whose text can hold suggestions; the others are only added or deleted whole. */
export const TEXT_BLOCKS: ReadonlySet<string> = new Set([
  "paragraph", "heading", "bulletListItem", "numberedListItem", "checkListItem", "toggleListItem", "quote", "callout",
]);

/** Every block, in reading order. */
function containers(node: Y.XmlFragment | Y.XmlElement, out: Y.XmlElement[] = []): Y.XmlElement[] {
  for (const child of elements(node)) {
    if (isBlockEl(child)) out.push(child);
    containers(child, out);
  }
  return out;
}

const setAttr = (el: Y.XmlElement, name: string, value: string | null) => (value === null ? el.removeAttribute(name) : el.setAttribute(name, value));

// ── Is there any? ──

export function hasSuggestions(node: Y.XmlFragment | Y.XmlElement): boolean {
  for (const child of node.toArray() as Node[]) {
    if (child instanceof Y.XmlText) {
      if ((child.toDelta() as { attributes?: Attrs }[]).some((d) => d.attributes && SUGGEST_MARKS.some((m) => m in d.attributes!))) return true;
    } else if (isEl(child) && (child.getAttribute("suggest") || hasSuggestions(child))) return true;
  }
  return false;
}

/** The body as it is without what's only suggested; itself when nothing is. */
export function settled(fragment: Y.XmlFragment): Y.XmlFragment {
  if (!fragment.length || !hasSuggestions(fragment)) return fragment;
  const copy = new Y.Doc().getXmlFragment("body");
  copy.insert(0, (fragment.toArray() as Node[]).map((n) => n.clone() as Node));
  resolveSuggestions(copy, null, false);
  return copy;
}

// ── Accepting and rejecting ──

/**
 * Accept or reject suggestions (`ids`, or all of them) in a body. Accepting
 * keeps what they add and removes what they delete; rejecting the other way
 * round. Returns the ids it found.
 */
export function resolveSuggestions(fragment: Y.XmlFragment, ids: ReadonlySet<string> | null, accept: boolean): Set<string> {
  const found = new Set<string>();
  const ours = (id: string | null | undefined): id is string => !!id && (!ids || ids.has(id)) && !!found.add(id);
  const [gone, stays] = accept ? (["suggestDel", "suggestAdd"] as const) : (["suggestAdd", "suggestDel"] as const);

  const inline = (el: Y.XmlElement) => {
    for (let i = el.length - 1; i >= 0; i--) {
      const child = el.get(i) as Node;
      if (child instanceof Y.XmlText) {
        text(child);
        if (!child.length) el.delete(i, 1);
        continue;
      }
      const s = String(child.getAttribute("suggest") ?? "");
      if (s && ours(s.slice(1))) {
        if ((s[0] === "+") === accept) child.removeAttribute("suggest");
        else {
          el.delete(i, 1);
          continue;
        }
      }
      if (child.length) inline(child);
    }
  };
  const text = (t: Y.XmlText) => {
    let at = 0;
    for (const d of t.toDelta() as { insert: unknown; attributes?: Attrs }[]) {
      const length = typeof d.insert === "string" ? d.insert.length : 1;
      if (ours(markValue(d.attributes, gone))) {
        t.delete(at, length);
        continue;
      }
      const change: Attrs = {};
      if (ours(markValue(d.attributes, stays))) change[stays] = null;
      const format = readFormat(markValue(d.attributes, "suggestFormat"));
      if (format && ours(format.id)) {
        change.suggestFormat = null;
        if (!accept) for (const m of FORMAT_MARKS) if (m in format.was || (d.attributes && m in d.attributes)) change[m] = format.was[m] ?? null;
      }
      if (Object.keys(change).length) t.format(at, length, change);
      at += length;
    }
  };

  // From the last block up: a line that joins the one above finds it as it was.
  for (const block of containers(fragment).reverse()) {
    const content = contentOf(block);
    if (content) inline(content);
    const flags = readFlags(block.getAttribute("suggest"));
    if (flags.type && ours(flags.type.id)) {
      if (!accept && content) retype(block, content, flags.type.was);
      delete flags.type;
    }
    const adds = ours(flags.add);
    const dels = ours(flags.del);
    if ((dels && accept) || (adds && !accept)) {
      dissolve(fragment, block);
      continue;
    }
    if (adds) delete flags.add;
    if (dels) delete flags.del;
    setAttr(block, "suggest", writeFlags(flags));
  }
  return found;
}

/** Turn a block back into what it was; its text stays. */
function retype(block: Y.XmlElement, content: Y.XmlElement, was: { type: string; props: Attrs }): void {
  const el = new Y.XmlElement(was.type);
  for (const [k, v] of Object.entries(was.props)) if (v !== null && v !== undefined) el.setAttribute(k, v as string);
  const inside = (content.toArray() as Node[]).map((n) => n.clone() as Node);
  if (inside.length) el.insert(0, inside);
  const at = (block.toArray() as unknown[]).indexOf(content);
  block.delete(at, 1);
  block.insert(at, [el]);
}

/** Take a block away. Text left in it joins the line above; what's nested in it takes its place. */
function dissolve(fragment: Y.XmlFragment, block: Y.XmlElement): void {
  const content = contentOf(block);
  const rest = content && TEXT_BLOCKS.has(content.nodeName) ? (content.toArray() as Node[]) : [];
  if (rest.length) {
    const all = containers(fragment);
    const above = all.slice(0, all.indexOf(block)).reverse().map(contentOf).find((c) => c && TEXT_BLOCKS.has(c.nodeName));
    if (!above) return setAttr(block, "suggest", null); // the first line: nothing to join
    above.insert(above.length, rest.map((n) => n.clone() as Node));
  }
  const parent = block.parent as Y.XmlElement;
  const at = (parent.toArray() as unknown[]).indexOf(block);
  const nested = elements(block).find((c) => c.nodeName === "blockGroup");
  const children = nested ? (nested.toArray() as Node[]).map((n) => n.clone() as Node) : [];
  parent.delete(at, 1);
  if (children.length) parent.insert(at, children);
  tidy(fragment, parent);
}

/** The editor needs a block in the body and in each column and tab, and no empty nested group. */
function tidy(fragment: Y.XmlFragment, group: Y.XmlElement): void {
  if (group.length) return;
  if (group.parent === fragment || isPane(group.nodeName)) {
    const block = new Y.XmlElement("blockContainer");
    block.setAttribute("id", crypto.randomUUID());
    block.insert(0, [new Y.XmlElement("paragraph")]);
    group.insert(0, [block]);
  } else if (isEl(group.parent)) group.parent.delete((group.parent.toArray() as unknown[]).indexOf(group), 1);
}

// ── What they say ──

const FORMAT_NAMES: Record<string, string> = {
  bold: "Bold", italic: "Italic", underline: "Underline", strike: "Strikethrough", code: "Code", textColor: "Color", backgroundColor: "Background",
};
export function typeName(type: string, props: Attrs = {}): string {
  const names: Record<string, string> = {
    paragraph: "Text", bulletListItem: "Bulleted list", numberedListItem: "Numbered list", checkListItem: props.checked === true ? "Checked" : "To-do",
    toggleListItem: "Toggle list", quote: "Quote", callout: "Callout", codeBlock: "code block", table: "table", image: "image", divider: "divider", equation: "equation",
    database: "database", pageLink: "page", syncedBlock: "synced block", tableOfContents: "table of contents", breadcrumb: "breadcrumb", bookmark: "bookmark", embed: "embed", html: "HTML block", video: "video", audio: "audio", file: "file", columnList: "columns", tabs: "tabs", button: "button",
  };
  if (type === "heading") return `${props.isToggleable === true ? "Toggle heading" : "Heading"} ${props.level === undefined ? 1 : String(props.level)}`;
  return names[type] ?? type;
}

const atomWords = (el: Y.XmlElement): string =>
  el.nodeName === "hardBreak" ? "⏎" : el.nodeName === "inlineEquation" ? String(el.getAttribute("expression") ?? "") : el.nodeName === "mention" ? "@mention" : el.nodeName === "linkMention" ? shortAddress(String(el.getAttribute("url") ?? "")) : "";

/** Every suggestion in a body, in reading order, with what it changes. `words` spells out a mention. */
export function suggestionsIn(fragment: Y.XmlFragment, words: (el: Y.XmlElement) => string = atomWords): Suggestion[] {
  const all = new Map<string, Suggestion>();
  const note = (id: string, block: Y.XmlElement, change?: SuggestedChange) => {
    let s = all.get(id);
    if (!s) all.set(id, (s = { id, blockId: (block.getAttribute("id") as string | undefined) ?? null, changes: [] }));
    if (change) s.changes.push(change);
    return s;
  };
  for (const block of containers(fragment)) {
    const content = contentOf(block);
    const flags = readFlags(block.getAttribute("suggest"));
    const isText = !!content && TEXT_BLOCKS.has(content.nodeName);
    const props = content?.getAttributes() as Attrs | undefined;

    // The text, in runs: what's added next to what it replaces is one change.
    interface Run { text: string; add: string | null; del: string | null; format: FormatFlag | null; attributes: Attrs }
    const runs: Run[] = [];
    const push = (r: Run) => {
      const last = runs.at(-1);
      if (last && last.add === r.add && last.del === r.del && JSON.stringify(last.format) === JSON.stringify(r.format) && !r.format) last.text += r.text;
      else runs.push(r);
    };
    if (isText)
      for (const n of content.toArray() as Node[]) {
        if (n instanceof Y.XmlText)
          for (const d of n.toDelta() as { insert: unknown; attributes?: Attrs }[]) {
            if (typeof d.insert !== "string") continue;
            push({ text: d.insert, add: markValue(d.attributes, "suggestAdd"), del: markValue(d.attributes, "suggestDel"), format: readFormat(markValue(d.attributes, "suggestFormat")), attributes: d.attributes ?? {} });
          }
        else {
          const s = String(n.getAttribute("suggest") ?? "");
          push({ text: words(n) || atomWords(n), add: s[0] === "+" ? s.slice(1) : null, del: s[0] === "-" ? s.slice(1) : null, format: null, attributes: {} });
        }
      }
    const whole = (key: "add" | "del", id: string) => runs.length > 0 && runs.every((r) => r[key] === id);

    if (flags.add && !whole("add", flags.add)) {
      const empty = !runs.some((r) => !r.add);
      note(flags.add, block, isText ? { op: "add", text: "", lineBreak: true } : { op: "add", text: typeName(content?.nodeName ?? "", props), block: true });
      if (empty && isText && content.nodeName !== "paragraph") all.get(flags.add)!.changes.at(-1)!.to = typeName(content.nodeName, props);
    }
    if (flags.del && !whole("del", flags.del))
      note(flags.del, block, isText ? { op: "delete", text: "", lineBreak: true } : { op: "delete", text: typeName(content?.nodeName ?? "", props), block: true });
    if (flags.type) note(flags.type.id, block, { op: "type", text: runs.filter((r) => !r.del).map((r) => r.text).join(""), to: content ? typeName(content.nodeName, props) : "" });

    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]!;
      const next = runs[i + 1];
      if (r.add && !r.del && next?.del === r.add && !next.add) {
        note(r.add, block, { op: "replace", text: next.text, to: r.text });
        i++;
      } else if (r.del && !r.add && next?.add === r.del && !next.del) {
        note(r.del, block, { op: "replace", text: r.text, to: next.text });
        i++;
      } else {
        if (r.add) note(r.add, block, { op: "add", text: r.text });
        if (r.del) note(r.del, block, { op: "delete", text: r.text });
      }
      if (r.format) {
        const on = FORMAT_MARKS.filter((m) => m in r.attributes && JSON.stringify(r.attributes[m]) !== JSON.stringify(r.format!.was[m]));
        const off = FORMAT_MARKS.filter((m) => m in r.format!.was && !(m in r.attributes));
        note(r.format.id, block, { op: "format", text: r.text, to: [...on.map((m) => FORMAT_NAMES[m]!), ...off.map((m) => `No ${FORMAT_NAMES[m]!.toLowerCase()}`)].join(", ") || "Format" });
      }
    }
  }
  return [...all.values()];
}

/** A change in words: `Replace: “brown” with: “red”`. */
export function changeWords(c: SuggestedChange): string {
  const q = (s: string) => `“${s}”`;
  if (c.op === "replace") return `Replace: ${q(c.text)} with: ${q(c.to ?? "")}`;
  if (c.op === "format") return `${c.to}: ${q(c.text)}`;
  if (c.op === "type") return `Turn into ${c.to}${c.text ? `: ${q(c.text)}` : ""}`;
  return `${c.op === "add" ? "Add" : "Delete"}: ${c.lineBreak ? (c.to ?? "line break") : c.block ? c.text : q(c.text)}`;
}
export const suggestionWords = (changes: SuggestedChange[]): string => changes.map(changeWords).join("\n");
