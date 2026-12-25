import * as Y from "yjs";
import { readDatabases } from "./html.ts";
import { readSteps, type Step } from "./actions.ts";
import {
  buttonMarkdown,
  htmlMarkdown,
  colorAttr,
  columnsMarkdown,
  containerMarkdown,
  equationMarkdown,
  tabsMarkdown,
  tableRows,
  tocMarkdown,
  BREADCRUMB,
  imageMarkdown,
  inlineToMarkdown,
  linkBlockMarkdown,
  literalTags,
  stylesFromAttributes,
  type Span,
} from "./markdown.ts";
import { settled } from "./suggestions.ts";
import { parseMentionTarget, type MentionAttrs } from "./mention.ts";

/** What a page's ids are called: the server says it by who may read it, the app from its page list. */
export interface PageWords {
  mention: (m: MentionAttrs) => string;
  page: (id: string) => string;
  /** A synced block, as the tag it's written as. */
  synced: (id: string) => string;
  /** What an outside address leads to. */
  link: (url: string) => string;
  /** A button's steps with their properties and options by name (else by id). */
  steps?: (steps: Step[]) => unknown[];
}

/** The person, page or date a mention in a page body names. */
export function mentionOf(el: Y.XmlElement): MentionAttrs | null {
  const kind = el.getAttribute("kind") as unknown;
  const id = String(el.getAttribute("id") ?? "");
  const date = String(el.getAttribute("date") ?? "");
  if (kind === "page" || kind === "user" || kind === "var") return id ? { kind, id, date: "" } : null;
  const remind = el.getAttribute("remind");
  if (kind === "date") return parseMentionTarget(`date:${date}${remind ? `?remind=${remind}` : ""}`);
  return null;
}

// Turn BlockNote's Yjs tree (blockGroup > blockContainer > <blockType> + nested
// blockGroup) into lightweight markdown. Used for search, AI context and
// "page mentions" — never as the source of truth, which stays the Yjs doc.
export function fragmentToMarkdown(given: Y.XmlFragment, words: PageWords): string {
  const fragment = settled(given); // a suggested edit isn't in the page until it's accepted
  type Chunk = { text: string; tight: boolean };

  // Marks on each text run (bold, italic, code, strike, link) become Markdown.
  // A code block is literal, so a `*` inside one is not escaped into a mark.
  // A hard break is its own run of `\n`, so a mark closes before the line break.
  const runsFrom = (node: Y.XmlElement | Y.XmlText | Y.XmlHook): Span[] => {
    if (node instanceof Y.XmlText) {
      const runs: Span[] = [];
      for (const d of node.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]) {
        if (typeof d.insert !== "string" || !d.insert) continue;
        const styles = stylesFromAttributes(d.attributes);
        const parts = d.insert.split("\n");
        parts.forEach((part, i) => {
          if (i > 0) runs.push({ text: "\n", styles: {} });
          if (part) runs.push({ text: part, styles });
        });
      }
      return runs;
    }
    if (node instanceof Y.XmlElement) {
      if (node.nodeName === "hardBreak") return [{ text: "\n", styles: {} }];
      if (node.nodeName === "mention") {
        const mention = mentionOf(node);
        return mention ? [{ text: words.mention(mention), styles: {}, mention }] : [];
      }
      if (node.nodeName === "linkMention") {
        const address = String(node.getAttribute("url") ?? "");
        return address ? [{ text: words.link(address), styles: {}, address }] : [];
      }
      if (node.nodeName === "inlineEquation") return [{ text: "", styles: {}, equation: String(node.getAttribute("expression") ?? "") }];
      return node.toArray().flatMap((c) => runsFrom(c as Y.XmlElement));
    }
    return [];
  };
  // `flat` is a table cell: a line break there is a space, so the row stays one line.
  const inline = (el: Y.XmlElement | Y.XmlText | Y.XmlHook, flat = false): string => {
    const md = inlineToMarkdown(runsFrom(el));
    return flat ? md.replace(/\s+/g, " ").trim() : md.replace(/\n/g, "\\\n");
  };
  const rawText = (node: Y.XmlElement | Y.XmlText | Y.XmlHook): string => runsFrom(node).map((r) => r.text).join("");

  // A table as a Markdown table, its first row as the header.
  const table = (el: Y.XmlElement): string => {
    const cell = (c: Y.XmlElement) => inline(c, true).replace(/\|/g, "\\|").trim();
    const rows = el
      .toArray()
      .filter((r): r is Y.XmlElement => r instanceof Y.XmlElement)
      .map((r) =>
        r
          .toArray()
          .filter((c): c is Y.XmlElement => c instanceof Y.XmlElement)
          .map((c) => ({ text: cell(c), rows: Number(c.getAttribute("rowspan")) || 1, cols: Number(c.getAttribute("colspan")) || 1 })),
      );
    if (!rows.length) return "";
    const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
    const [head, ...rest] = tableRows(rows);
    return [line(head!), line(head!.map(() => "---")), ...rest.map(line)].join("\n");
  };

  // List items sit on consecutive lines. Everything else is separated by a blank line.
  const tightBlock = (name: string) =>
    name === "bulletListItem" || name === "numberedListItem" || name === "checkListItem" || name === "toggleListItem";

  const emit = (chunks: Chunk[], nodeName: string, rendered: string, depth: number) => {
    if (!rendered.trim()) return;
    const indent = "  ".repeat(Math.max(0, depth - 1));
    let text = rendered;
    if (indent && nodeName !== "table") {
      // A code fence's body is the stored text. Indenting every line would add those spaces to the code.
      if (nodeName === "codeBlock") {
        const nl = rendered.indexOf("\n");
        text = nl === -1 ? indent + rendered : indent + rendered.slice(0, nl) + rendered.slice(nl);
      } else text = rendered.split("\n").map((line) => (line ? indent + line : line)).join("\n");
    }
    // Nested in a list item, a toggle, callout, equation or table of contents stays right under it: that's what puts it inside on the way back.
    chunks.push({ text, tight: tightBlock(nodeName) || (depth > 1 && /^(<|\$\$|\[TOC\]$)/.test(rendered)) });
  };

  const walk = (chunks: Chunk[], node: Y.XmlElement | Y.XmlFragment, depth: number): void => {
    // Consecutive numbered items in this group count 1, 2, 3… (or from the
    // first item's `start`). A nested group has its own count.
    let numbered = 0;
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "blockGroup") {
        walk(chunks, child, depth + 1);
        numbered = 0;
        continue;
      }
      if (child.nodeName === "columnList") {
        numbered = 0;
        const columns = child.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
        const insides = columns.map((column) => {
          const inside: Chunk[] = [];
          walk(inside, column, 1);
          return { width: column.getAttribute("width"), inside: join(inside) };
        });
        emit(chunks, "columnList", columnsMarkdown(insides), depth);
        continue;
      }
      if (child.nodeName === "tabs") {
        numbered = 0;
        const tabs = child.toArray().filter((c): c is Y.XmlElement => c instanceof Y.XmlElement);
        const each = tabs.map((tab) => {
          const inside: Chunk[] = [];
          walk(inside, tab, 1);
          return { name: String(tab.getAttribute("name") ?? ""), icon: String(tab.getAttribute("icon") ?? ""), inside: join(inside) };
        });
        emit(chunks, "tabs", tabsMarkdown(each), depth);
        continue;
      }
      if (child.nodeName === "blockContainer") {
        // A toggle or a callout holds what's nested in it between its tags.
        const own = child.get(0);
        const nested = child.get(1);
        if (own instanceof Y.XmlElement && isContainer(own)) {
          numbered = 0;
          const inside: Chunk[] = [];
          if (nested instanceof Y.XmlElement) walk(inside, nested, 1);
          emit(chunks, own.nodeName, renderContainer(own, inline(own), join(inside)), depth);
          continue;
        }
        for (const part of child.toArray()) {
          if (!(part instanceof Y.XmlElement)) continue;
          if (part.nodeName === "blockGroup") {
            walk(chunks, part, depth + 1);
            continue;
          }
          if (part.nodeName === "table") {
            numbered = 0;
            emit(chunks, "table", table(part), depth);
            continue;
          }
          const text = part.nodeName === "codeBlock" ? rawText(part) : inline(part);
          if (part.nodeName === "numberedListItem") {
            const start = numberedStart(part);
            const n = numbered === 0 && start !== undefined ? start : numbered + 1;
            numbered = n;
            emit(chunks, part.nodeName, renderBlock(part, text, words, n), depth);
          } else {
            numbered = 0;
            emit(chunks, part.nodeName, renderBlock(part, text, words), depth);
          }
        }
        continue;
      }
      numbered = 0;
      walk(chunks, child, depth);
    }
  };

  const join = (chunks: Chunk[]): string =>
    chunks.map((c, i) => (i === 0 ? "" : c.tight && chunks[i - 1]!.tight ? "\n" : "\n\n") + c.text).join("");

  const chunks: Chunk[] = [];
  walk(chunks, fragment, 0);
  const out = join(chunks);
  return out.replace(/\n{3,}/g, "\n\n").trim();
}

/** `start` on the first item of a numbered list; later items ignore it and keep counting. */
function numberedStart(el: Y.XmlElement): number | undefined {
  const raw = el.getAttribute("start");
  if (raw == null || raw === "") return undefined;
  const n = typeof raw === "number" ? raw : Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

/** The first line carries `marker`; a line break continues indented so it isn't a new block. */
function continued(marker: string, text: string): string {
  const pad = " ".repeat(marker.length);
  return text.split("\n").map((line, i) => (i === 0 ? marker + line : pad + line)).join("\n");
}

const isContainer = (el: Y.XmlElement): boolean =>
  el.nodeName === "toggleListItem" || el.nodeName === "callout" || (el.nodeName === "heading" && String(el.getAttribute("isToggleable")) === "true");

function renderContainer(el: Y.XmlElement, title: string, inside: string): string {
  const color = colorAttr({ textColor: el.getAttribute("textColor"), backgroundColor: el.getAttribute("backgroundColor") });
  if (el.nodeName === "callout") return containerMarkdown("callout", { icon: String(el.getAttribute("emoji") || "💡"), color }, title, inside);
  const heading = el.nodeName === "heading" ? `h${Math.min(4, Number(el.getAttribute("level") ?? 1))}` : undefined;
  return containerMarkdown("toggle", { heading, color }, title, inside);
}

function renderBlock(el: Y.XmlElement, text: string, words: PageWords, number?: number): string {
  const attr = (k: string): unknown => el.getAttribute(k);
  switch (el.nodeName) {
    case "heading":
      // The editor has four heading levels; a 5 or 6 saved before shows as a 4.
      return continued(`${"#".repeat(Math.min(4, Number(attr("level") ?? 1)))} `, text);
    case "bulletListItem":
      return continued("- ", text);
    case "numberedListItem":
      return continued(`${number ?? numberedStart(el) ?? 1}. `, text);
    case "checkListItem":
      return continued(`- [${String(attr("checked")) === "true" ? "x" : " "}] `, text);
    case "quote":
      return text.split("\n").map((line) => `> ${line}`).join("\n");
    case "codeBlock":
      return "```\n" + text + "\n```";
    case "divider":
      return "---";
    case "image": {
      const url = String(attr("url") ?? "");
      if (!url) return text;
      // The caption is what the editor shows under the picture; the name is
      // the alt text an agent wrote, or the file name from an upload.
      const alt = String(attr("caption") ?? "").trim() || String(attr("name") ?? "").trim();
      return imageMarkdown(alt, url);
    }
    case "equation":
      return equationMarkdown(String(attr("expression") ?? ""), colorAttr({ textColor: attr("textColor"), backgroundColor: attr("backgroundColor") }));
    case "button": {
      const steps = readSteps(attr("actions"));
      const look = (k: string) => String(attr(k) ?? "");
      return buttonMarkdown({ label: look("label"), icon: look("icon"), style: look("style"), color: look("color"), effect: look("effect") }, words.steps?.(steps) ?? steps);
    }
    case "html": {
      const say = (k: string) => String(attr(k) ?? "");
      const databases = (k: string) => readDatabases(say(k)).map((id) => (/^[0-9a-f-]{36}$/.test(id) ? `${words.page(id).replace(/,/g, "")} (${id})` : id)).join(", ");
      return htmlMarkdown({ code: say("code"), name: say("name"), caption: say("caption"), network: say("network"), reads: databases("reads"), edits: databases("edits"), width: Number(attr("width")) || 0, height: Number(attr("height")) || 0 });
    }
    case "breadcrumb":
      return BREADCRUMB;
    case "tableOfContents":
      return tocMarkdown(colorAttr({ textColor: attr("textColor"), backgroundColor: attr("backgroundColor") }));
    case "bookmark":
    case "embed": {
      const url = String(attr("url") ?? "");
      return url ? linkBlockMarkdown(el.nodeName, url, words.link(url), String(attr("caption") ?? ""), colorAttr({ textColor: attr("textColor"), backgroundColor: attr("backgroundColor") })) : "";
    }
    case "syncedBlock":
      return words.synced(String(attr("syncedId") ?? ""));
    case "pageLink": {
      const id = String(attr("pageId") ?? "");
      return `[${words.page(id)}](/p/${id})`;
    }
    case "database": {
      // An inline database: its rows live on the database page, read with get_database.
      // With a linkId, a linked view of a database that lives elsewhere.
      const id = String(attr("pageId") ?? "");
      const label = attr("linkId") ? "Linked view of database" : "Database";
      return `[${label}: ${words.page(id)}](/p/${id})`;
    }
    default:
      return literalTags(text);
  }
}
