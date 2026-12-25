import {
  isAtom,
  codeLanguage,
  blockColor,
  mapIcon,
  normalizeImportedBlocks,
  optionColor,
  plainText,
  propertyType,
  tidyInline,
  type ImportBlock,
  type Inline,
  type InlineText,
  type Styles,
  cellOf,
  columnBlocks,
  linkBlock,
} from "./blocks";
import type { ZipFiles } from "./zip";
import { parseCsv } from "../../shared/csv.ts";
import { fileText } from "../../shared/dbfiles.ts";
import { parseId, parseNumberText, type NumberFormat } from "../../shared/dbschema.ts";
import { dateSuggestions } from "../../shared/mention.ts";

// ── HTML / Markdown / CSV archive → a tree of pages ──────────────────────────
// Converts HTML, Markdown, and CSV archive exports into a tree of pages and
// databases ready for POST /api/import. Pages can link to sibling pages,
// sub-pages, and inline databases because IDs are generated up front.

export interface DraftPage {
  id: string;
  title: string;
  icon: string | null;
  cover: string | null;
  /** Optional description line under the title. */
  description?: string | null;
  blocks: ImportBlock[];
  children: DraftPage[];
  database?: DraftDatabase;
  values?: Record<string, unknown>;
}

export interface DraftDatabase {
  /** The id of the page that is this database. */
  dbId: string;
  /** The title column's header when it isn't "Name" (e.g. "Company"). */
  titleName?: string;
  properties: {
    name: string;
    type: string;
    options?: { name: string; color: string }[];
    hidden?: boolean;
    /** A number column's display format, read from how its cells were written ("€86,000" → euro). */
    numberFormat?: NumberFormat;
    /** An ID column: what goes before its numbers ("TASK"). */
    prefix?: string;
    /** A relation column: the imported database its rows link to. */
    relationTo?: string;
  }[];
  rows: DraftPage[];
  /** The view's sorts by property name ("" is the title column). */
  sorts?: { property: string; direction: "asc" | "desc" }[];
  /** Read from a CSV (column order alphabetical); only while converting. */
  fromCsv?: boolean;
}

/** A file from the export that a page uses (an image, a cover): uploaded to that page after the import. */
export interface DraftFile {
  id: string;
  pageId: string;
  name: string;
  data: Uint8Array;
}

export interface Options {
  hasIcon: (name: string) => boolean;
  newId?: () => string;
  /** The workspace's members, so mentioned people resolve to accounts here. */
  people?: { id: string; name: string }[];
  /** Markdown → blocks (the editor's parser), for Markdown & CSV archive exports. */
  parseMarkdown?: (markdown: string) => ImportBlock[];
}

const decoder = new TextDecoder();
const EXPORT_ID = /([0-9a-f]{32})(?=\.(html?|md|csv)$|$)/i;

const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const baseName = (path: string) => path.split("/").pop()!;
const stripId = (name: string) => name.replace(/\s+[0-9a-f]{32}$/i, "");
const stripExt = (path: string) => path.replace(/(_all)?\.(html?|md|csv)$/i, "");

/** Resolve an href found in `fromFile` to a path in the zip. */
function resolve(fromFile: string, href: string): string {
  let rel: string;
  try {
    rel = decodeURIComponent(href.split("#")[0]!.split("?")[0]!);
  } catch {
    rel = href;
  }
  const parts = dirOf(fromFile) ? dirOf(fromFile).split("/") : [];
  for (const seg of rel.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg && seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/** One page file of the export, read once: an HTML document, or Markdown text. */
type Source = { kind: "html"; doc: Document } | { kind: "md"; text: string; title: string };

export function convertExport(
  files: ZipFiles,
  opts: Options,
): { pages: DraftPage[]; files: DraftFile[]; count: number; templates: number } {
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const keys = [...files.keys()];
  const htmlKeys = keys.filter((p) => /\.html?$/i.test(p) && !/(^|\/)index\.html$/i.test(p));
  const mdKeys = keys.filter((p) => /\.md$/i.test(p));
  // An export is one format; if both appear (a zip of zips), HTML wins.
  const pagePaths = (htmlKeys.length ? htmlKeys : mdKeys).sort();
  const csvPaths = keys.filter((p) => /\.csv$/i.test(p)).sort();
  if (!pagePaths.length && !csvPaths.length) throw new Error("No importable pages found in this archive. Pick HTML, Markdown, CSV, or .zip files.");
  if (!htmlKeys.length && mdKeys.length && !opts.parseMarkdown) throw new Error('This archive contains Markdown files without a Markdown parser; provide an HTML archive or a Markdown parser.');

  // Every page gets its new id first, so links between pages resolve.
  const idByPath = new Map(pagePaths.map((p) => [p, newId()]));
  const pathByExportId = new Map<string, string>();
  for (const p of pagePaths) {
    const m = EXPORT_ID.exec(stripExt(p));
    if (m) pathByExportId.set(m[1]!.toLowerCase(), p);
  }
  const sources = new Map<string, Source>(
    pagePaths.map((p) => {
      const text = decoder.decode(files.get(p)!);
      if (/\.md$/i.test(p)) {
        const title = /^\s*#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? stripId(stripExt(baseName(p)));
        return [p, { kind: "md", text, title }];
      }
      return [p, { kind: "html", doc: new DOMParser().parseFromString(text, "text/html") }];
    }),
  );

  const uploads: DraftFile[] = [];
  const pages = new Map<string, DraftPage>();
  const rowPaths = new Set<string>(); // pages that are database rows, not sub-pages
  const usedCsv = new Set<string>();
  const databases: DraftDatabase[] = [];
  const mdProps = new Map<string, string[]>(); // a Markdown page's "Key: value" lines, in case it isn't a row

  // A page's folder: "Dir/Name abc….html" keeps sub-pages in "Dir/Name" (or "Dir/Name abc…").
  const parentByFolder = new Map<string, string>();
  const addFolder = (key: string) => {
    const base = stripExt(key);
    parentByFolder.set(base, key);
    parentByFolder.set(`${dirOf(base) ? `${dirOf(base)}/` : ""}${stripId(baseName(base))}`, key);
  };
  pagePaths.forEach(addFolder);

  const targetOf = (from: string, href: string): string | null => {
    if (/^[a-z]+:/i.test(href)) return null;
    const local = resolve(from, href);
    if (idByPath.has(local)) return local;
    const m = /([0-9a-f]{32})/i.exec(href.replace(/-/g, ""));
    return m ? (pathByExportId.get(m[1]!.toLowerCase()) ?? null) : null;
  };

  const pageCtx = (path: string, pageId: string): Ctx => ({
    path,
    pageId,
    files,
    uploads,
    newId,
    hasIcon: opts.hasIcon,
    personOf: (name) => opts.people?.find((p) => p.name.trim().toLowerCase() === name.trim().toLowerCase())?.id,
    targetOf: (href) => targetOf(path, href),
    idOf: (p) => idByPath.get(p)!,
    onRows: (rows) => rows.forEach((r) => rowPaths.add(r)),
    onCsv: (csv) => usedCsv.add(csv),
    databases: [],
    pagesIn: (folder) => pagePaths.filter((p) => dirOf(p) === folder),
    titleOf: (p) => {
      const src = sources.get(p)!;
      if (src.kind === "md") return { title: src.title, href: null };
      return { title: pageTitle(src.doc, p), href: src.doc.querySelector("header .page-title a")?.getAttribute("href") ?? null };
    },
  });

  const register = (path: string, page: DraftPage, ctx: Ctx) => {
    pages.set(path, page);
    for (const d of ctx.databases) {
      databases.push(d.database);
      if (d.database.dbId === page.id) continue; // the page itself
      page.children.push({ id: d.database.dbId, title: d.title, icon: null, cover: null, blocks: [], children: [], database: d.database });
    }
  };

  for (const path of pagePaths) {
    const id = idByPath.get(path)!;
    const ctx = pageCtx(path, id);
    const src = sources.get(path)!;
    const parsed = src.kind === "html" ? htmlPage(src.doc, path, ctx) : markdownPage(src, ctx, opts.parseMarkdown!);
    if (parsed.propLines) mdProps.set(path, parsed.propLines);

    // A page that is nothing but one database (with the page's own name) is a full-page database.
    const only = ctx.databases.length === 1 && parsed.blocks.length === 1 && parsed.blocks[0]!.type === "database" ? ctx.databases[0]! : null;
    const fullPage = !!only && (only.title === parsed.title || !only.title);
    const page: DraftPage = {
      id,
      title: parsed.title,
      icon: parsed.icon,
      cover: parsed.cover,
      description: parsed.description,
      blocks: fullPage ? [] : parsed.blocks,
      children: [],
      values: parsed.values,
    };
    if (fullPage) {
      page.database = only!.database;
      only!.database.dbId = id;
    }
    register(path, page, ctx);
  }

  // CSVs no page linked (a "Markdown & CSV" export writes a full-page database as only its CSV): a database page each.
  const standalone: string[] = [];
  for (const csv of csvPaths) {
    const plain = csv.replace(/_all\.csv$/i, ".csv");
    if (usedCsv.has(csv) || usedCsv.has(plain) || (plain !== csv && csvPaths.includes(plain))) continue;
    if (pagePaths.some((p) => stripExt(p) === stripExt(csv))) continue; // its page exists and drew the database another way
    const key = plain;
    const ctx = pageCtx(key, newId());
    const block = csvDatabase(baseName(csv), stripId(stripExt(baseName(csv))), null, ctx)[0];
    const d = ctx.databases[0];
    if (!block || !d) continue;
    const page: DraftPage = { id: d.database.dbId, title: d.title, icon: null, cover: null, blocks: [], children: [], database: d.database };
    databases.push(d.database);
    pages.set(key, page);
    addFolder(key);
    standalone.push(key);
  }

  // Rows: swap each placeholder for the parsed row page; then type every column.
  const dbOfRow = new Map<string, string>();
  for (const database of databases) {
    database.rows = database.rows.map((row) => {
      const path = (row as DraftPage & { path?: string }).path;
      const parsed = path ? pages.get(path) : undefined;
      if (!parsed) return row;
      return Object.assign({ ...parsed, values: { ...(row.values ?? {}), ...(parsed.values ?? {}) } }, { order: Object.keys(parsed.values ?? {}) });
    });
    for (const row of database.rows) dbOfRow.set(row.id, database.dbId);
  }
  const linkTarget = (base: string, href: string) => {
    const path = targetOf(base, href);
    return path ? idByPath.get(path)! : null;
  };
  const isFile = (base: string, href: string) => !/^[a-z][a-z\d+.-]*:/i.test(href) && files.has(resolve(base, href)) && !targetOf(base, href);
  const fileOf = (base: string, href: string, rowId: string) => {
    if (/^https?:\/\//i.test(href)) return href;
    if (!isFile(base, href)) return null;
    const path = resolve(base, href);
    const id = newId();
    uploads.push({ id, pageId: rowId, name: path.split("/").pop() || "file", data: files.get(path)! });
    return `/api/files/${id}`;
  };
  for (const database of databases) finishDatabase(database, { linkTarget, dbOfRow, titleOf: (id) => [...pages.values()].find((p) => p.id === id)?.title, isFile, fileOf });

  // Sub-pages: by folder, in the order the parent's body links them. A page
  // in a database's folder that isn't one of its rows is a database template
  // (a database holds only rows): left out.
  const rowFolders = new Set([...rowPaths].map(dirOf));
  const roots: DraftPage[] = [];
  const spaces = new Map<string, DraftPage>();
  let templates = 0;
  for (const path of [...pagePaths, ...standalone]) {
    if (rowPaths.has(path)) continue;
    if (rowFolders.has(dirOf(path)) && !standalone.includes(path)) {
      templates++;
      continue;
    }
    const page = pages.get(path)!;
    delete page.values;
    // A Markdown page that turned out not to be a row keeps its "Key: value" lines as text.
    const lines = mdProps.get(path);
    if (lines) page.blocks.unshift(...lines.map((l) => ({ type: "paragraph", content: [{ type: "text" as const, text: l, styles: {} }] })));
    const parentPath = parentByFolder.get(dirOf(path));
    const parent = parentPath && parentPath !== path ? pages.get(parentPath) : undefined;
    if (parent) parent.children.push(page);
    else {
      // A workspace export files each teamspace's pages under its name ("Team HQ/…");
      // Group top-level folder sections under a parent page of that name.
      const space = teamspaceOf(path);
      if (space) {
        let group = spaces.get(space);
        if (!group) {
          group = { id: newId(), title: space, icon: null, cover: null, blocks: [], children: [] };
          spaces.set(space, group);
          roots.push(group);
        }
        group.children.push(page);
      } else roots.push(page);
    }
  }
  // Siblings in the order their blocks (sub-page links, inline databases) appear in the parent.
  for (const page of pages.values()) {
    const order: string[] = [];
    const scan = (blocks: ImportBlock[]) =>
      blocks.forEach((b) => {
        if (typeof b.props?.pageId === "string") order.push(b.props.pageId);
        scan(b.children ?? []);
      });
    scan(page.blocks);
    const rank = (p: DraftPage) => (order.includes(p.id) ? order.indexOf(p.id) : order.length);
    page.children.sort((a, b) => rank(a) - rank(b));
  }
  const count = (list: DraftPage[]): number =>
    list.reduce((n, p) => n + 1 + count(p.children) + (p.database ? count(p.database.rows) : 0), 0);
  return { pages: roots, files: uploads, count: count(roots), templates };
}

/** The teamspace folder a top-level page sits in, after the "Export-…" folder; "Private & Shared" is no teamspace. */
function teamspaceOf(path: string): string | null {
  const parts = path.split("/").slice(0, -1);
  if (/^Export-/.test(parts[0] ?? "")) parts.shift();
  const space = parts[0];
  return space && space !== "Private & Shared" && !/^[0-9a-f]{32}$/i.test(space) ? space : null;
}

const pageTitle = (doc: Document, path: string) =>
  doc.querySelector("header .page-title")?.textContent?.trim() || stripId(stripExt(baseName(path)));

const placeholder = (path: string, id: string): DraftPage =>
  Object.assign({ id, title: "", icon: null, cover: null, blocks: [], children: [] } satisfies DraftPage, { path });

interface ParsedPage {
  title: string;
  icon: string | null;
  cover: string | null;
  description: string | null;
  blocks: ImportBlock[];
  values?: Record<string, unknown>;
  /** Markdown only: the "Key: value" lines read as properties. */
  propLines?: string[];
}

/** Resolve an icon or cover image: standard SVG icons map to Lucide, local files upload, external URLs stay. */
function iconFrom(src: string | null | undefined, ctx: Ctx): string | null {
  if (!src) return null;
  const mapped = mapIcon(src, ctx.hasIcon);
  if (mapped) return mapped;
  if (/\/icons\/[\w-]+\.svg/.test(src)) return null; // unmapped SVG icon path
  if (/^https?:\/\//i.test(src) || /\.(png|jpe?g|gif|svg|webp|avif)$/i.test(src)) return fileUrl(src, ctx, "icon");
  return null;
}

function htmlPage(doc: Document, path: string, ctx: Ctx): ParsedPage {
  const header = doc.querySelector("article > header, header");
  const title = pageTitle(doc, path);
  const iconEl = header?.querySelector(".page-header-icon");
  const iconSrc =
    doc.querySelector("article")?.getAttribute("data-page-icon") ??
    iconEl?.querySelector("img")?.getAttribute("src") ??
    iconEl?.textContent?.trim() ??
    null;
  const coverSrc = header?.querySelector("img.page-cover-image")?.getAttribute("src");
  const body = doc.querySelector(".page-body");
  const blocks = body ? convertChildren(body, ctx) : [];
  // A title that was a link (a row named by its URL) keeps the link as the body's first line.
  const titleLink = header?.querySelector(".page-title a")?.getAttribute("href");
  if (titleLink && /^https?:/i.test(titleLink))
    blocks.unshift({ type: "paragraph", content: [{ type: "link", href: titleLink, content: [{ type: "text", text: titleLink, styles: {} }] }] });
  return {
    title,
    icon: iconFrom(iconSrc, ctx),
    cover: coverSrc ? fileUrl(coverSrc, ctx, "cover") : null,
    description: header?.querySelector(".page-description")?.textContent?.trim() || null,
    blocks,
    values: header ? readProperties(header, path) : undefined,
  };
}

// ── Markdown pages ("Markdown & CSV" exports) ──
// "# Title", then for a database row its properties as "Key: value" lines,
// then the body. Sub-pages are links to their .md file, databases links to
// their .csv, callouts are written as HTML <aside>, images as ![](path).

const PROP_LINE = /^([^:\n]{1,100}):\s(.*)$/;

function markdownPage(src: { text: string; title: string }, ctx: Ctx, parse: (md: string) => ImportBlock[]): ParsedPage {
  const lines = src.text.replace(/\r\n?/g, "\n").split("\n");
  let i = lines.findIndex((l) => /^\s*#\s+/.test(l));
  i = i < 0 ? 0 : i + 1;
  while (i < lines.length && !lines[i]!.trim()) i++;
  // A block of "Key: value" lines right under the title is the page's properties.
  let j = i;
  while (j < lines.length && PROP_LINE.test(lines[j]!)) j++;
  const isProps = j > i && (j === lines.length || !lines[j]!.trim());
  const propLines = isProps ? lines.slice(i, j) : [];
  const values: Record<string, unknown> = {};
  for (const l of propLines) {
    const m = PROP_LINE.exec(l)!;
    values[m[1]!.trim()] = textCell(m[2]!.trim(), ctx.path);
  }
  const blocks = fixMarkdownBlocks(parseExportMarkdown(lines.slice(isProps ? j : i).join("\n"), parse), ctx);
  return { title: src.title, icon: null, cover: null, description: null, blocks, values: isProps ? values : undefined, propLines: isProps ? propLines : undefined };
}

const ASIDE = /^<aside>[ \t]*\n([\s\S]*?)\n<\/aside>[ \t]*$/gm;
const EMOJI_LEAD = /^\s*(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)\s*/u;

/**
 * Extract raw HTML `<aside>\n💡 Text\n</aside>` callout blocks before running
 * the Markdown parser (which would otherwise drop the wrapper tags).
 */
function parseExportMarkdown(text: string, parse: (md: string) => ImportBlock[]): ImportBlock[] {
  const out: ImportBlock[] = [];
  let at = 0;
  for (const m of text.matchAll(ASIDE)) {
    if (m.index! > at) out.push(...parse(text.slice(at, m.index)));
    const lead = EMOJI_LEAD.exec(m[1]!);
    const inner = parse(lead ? m[1]!.slice(lead[0].length) : m[1]!);
    const first = inner[0]?.type === "paragraph" && Array.isArray(inner[0].content) ? inner.shift()!.content : [];
    out.push({ type: "callout", props: { emoji: lead?.[1] ?? "💡", backgroundColor: "gray" }, content: first, children: inner });
    at = m.index! + m[0].length;
  }
  if (at < text.length) out.push(...parse(text.slice(at)));
  return out;
}

/** A Markdown parser may resolve a relative image path against the page's address; undo that. */
function localPath(url: string): string {
  const origin = typeof location !== "undefined" ? location.origin : "";
  return origin && url.startsWith(`${origin}/`) ? url.slice(origin.length + 1) : url;
}

/** Point Markdown links and images at what they became here: sub-pages, databases, uploaded files. */
function fixMarkdownBlocks(blocks: ImportBlock[], ctx: Ctx): ImportBlock[] {
  const out: ImportBlock[] = [];
  for (const raw of normalizeImportedBlocks(blocks)) {
    const b: ImportBlock = { ...raw, children: fixMarkdownBlocks(raw.children ?? [], ctx) };
    const content = Array.isArray(b.content) ? (b.content as Inline[]) : null;
    const onlyLink = content && content.length === 1 && content[0]!.type === "link" ? content[0] : null;
    if (b.type === "paragraph" && onlyLink) {
      if (/\.csv$/i.test(onlyLink.href.split("?")[0]!)) {
        out.push(...csvDatabase(onlyLink.href, plainText(onlyLink.content), null, ctx));
        continue;
      }
      const target = ctx.targetOf(onlyLink.href);
      if (target) {
        out.push({ type: "pageLink", props: { pageId: ctx.idOf(target) } });
        continue;
      }
    }
    if ((b.type === "image" || b.type === "file" || b.type === "video" || b.type === "audio") && typeof b.props?.url === "string") {
      const url = fileUrl(localPath(b.props.url), ctx, "file");
      if (!url) continue;
      b.props = { ...b.props, url };
    }
    if (content) b.content = content.map((c) => (c.type === "link" ? (pageMention(c, ctx) ?? { ...c, href: linkHref(c.href, ctx) }) : c));
    out.push(b);
  }
  return out;
}

/** Treat an internal link whose label matches the target page's title as a page mention. */
const pageMention = (link: { href: string; content: InlineText[] }, ctx: Ctx): Inline | null => {
  const target = ctx.targetOf(link.href);
  const title = target && ctx.titleOf(target).title.trim();
  return title && plainText(link.content).trim() === title ? { type: "mention", props: { kind: "page", id: ctx.idOf(target), date: "" } } : null;
};

const decoded = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const linkHref = (href: string, ctx: Ctx): string => {
  const target = ctx.targetOf(href);
  return target ? `/p/${ctx.idOf(target)}` : href;
};

// ── Page bodies ──

interface Ctx {
  path: string;
  pageId: string;
  files: ZipFiles;
  uploads: DraftFile[];
  newId: () => string;
  hasIcon: (name: string) => boolean;
  /** The member with this name. */
  personOf: (name: string) => string | undefined;
  /** The zip path of the imported page an href points at, or null. */
  targetOf: (href: string) => string | null;
  idOf: (path: string) => string;
  onRows: (paths: string[]) => void;
  /** A CSV this page drew as a database (so it isn't imported twice). */
  onCsv: (path: string) => void;
  databases: { title: string; database: DraftDatabase }[];
  /** The .html pages directly in a folder of the export. */
  pagesIn: (folder: string) => string[];
  /** A page's title as its file shows it, and the link its title carries (a CSV writes that instead). */
  titleOf: (path: string) => { title: string; href: string | null };
}

/** A URL for an image or file: a file in the export is uploaded to the page; outside URLs stay. */
function fileUrl(src: string, ctx: Ctx, fallbackName: string): string | null {
  if (/^https?:\/\//i.test(src)) return src;
  if (/^data:|^javascript:/i.test(src)) return null;
  const path = resolve(ctx.path, src);
  const data = ctx.files.get(path);
  if (!data) return null;
  const id = ctx.newId();
  ctx.uploads.push({ id, pageId: ctx.pageId, name: path.split("/").pop() || fallbackName, data });
  return `/api/files/${id}`;
}

const blockColors = (el: Element): Record<string, string> => {
  const m = /block-color-([\w]+)/.exec(el.getAttribute("class") ?? "");
  return blockColor(m?.[1]);
};

const BLOCK_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "UL", "OL", "DIV", "FIGURE", "ASIDE", "BLOCKQUOTE", "PRE", "TABLE", "HR", "DETAILS", "NAV"]);

function convertChildren(parent: Element, ctx: Ctx): ImportBlock[] {
  const out: ImportBlock[] = [];
  for (const el of Array.from(parent.children)) {
    // "indented" holds the children of the block above it.
    if (el.tagName === "DIV" && el.classList.contains("indented")) {
      const prev = out[out.length - 1];
      const kids = convertChildren(el, ctx);
      if (prev) prev.children = [...(prev.children ?? []), ...kids];
      else out.push(...kids);
      continue;
    }
    // A full-page database in a workspace export: its body is a link to the CSV of its rows.
    if (el.tagName === "A" && /\.csv$/i.test(el.getAttribute("href") ?? "")) {
      out.push(...csvDatabase(el.getAttribute("href")!, "", parent, ctx));
      continue;
    }
    if (isViewMetadata(el)) continue; // read by csvDatabase
    out.push(...convertBlock(el, ctx));
  }
  return out;
}

function convertBlock(el: Element, ctx: Ctx): ImportBlock[] {
  const cls = el.classList;
  const colors = blockColors(el);
  switch (el.tagName) {
    case "P":
      return [{ type: "paragraph", props: colors, content: inline(el, ctx) }];
    case "H1":
    case "H2":
    case "H3":
    case "H4":
    case "H5":
    case "H6":
      return [{ type: "heading", props: { level: Math.min(4, Number(el.tagName[1])), ...colors }, content: inline(el, ctx) }];
    case "HR":
      return [{ type: "divider" }];
    case "BLOCKQUOTE":
      return [{ type: "quote", props: colors, content: inline(el, ctx) }];
    case "PRE": {
      const code = el.querySelector("code") ?? el;
      const lang = /language-([\w+#.-]+)/i.exec(code.getAttribute("class") ?? "")?.[1];
      return [{ type: "codeBlock", props: { language: codeLanguage(lang?.replace(/_/g, " ")) }, content: code.textContent ?? "" }];
    }
    case "UL":
    case "OL":
      return listItems(el, ctx);
    case "DETAILS":
      return [toggle(el, ctx, colors)];
    case "TABLE":
      if (cls.contains("collection-content")) return [];
      return [table(el, ctx)];
    case "NAV":
      if (cls.contains("table_of_contents")) return [{ type: "tableOfContents", props: colors }];
      return cls.contains("breadcrumb") ? [{ type: "breadcrumb" }] : [];
    case "ASIDE":
      if (cls.contains("callout")) return [callout(el, ctx, colors)];
      return convertChildren(el, ctx);
    case "FIGURE":
      return figure(el, ctx, colors);
    case "DIV":
      if (cls.contains("collection-content")) {
        const csv = el.querySelector(":scope > a[href$='.csv']");
        if (!el.querySelector("table.collection-content") && csv)
          return csvDatabase(csv.getAttribute("href")!, el.querySelector(".collection-title")?.textContent?.trim() ?? "", el, ctx);
        return database(el, ctx);
      }
      if (cls.contains("column-list"))
        return columnBlocks(
          Array.from(el.children).map((c) => ({ ratio: parseFloat(/width:\s*([\d.]+)%/.exec(c.getAttribute("style") ?? "")?.[1] ?? ""), blocks: convertChildren(c, ctx) })),
        );
      if (cls.contains("column")) return convertChildren(el, ctx);
      return BLOCK_TAGS.has(el.firstElementChild?.tagName ?? "") ? convertChildren(el, ctx) : textBlock(el, ctx, colors);
    default: {
      return textBlock(el, ctx, colors);
    }
  }
}

const textBlock = (el: Element, ctx: Ctx, colors: Record<string, string>): ImportBlock[] => {
  const content = inline(el, ctx);
  return plainText(content).trim() ? [{ type: "paragraph", props: colors, content }] : [];
};

function listItems(list: Element, ctx: Ctx): ImportBlock[] {
  const cls = list.classList;
  const out: ImportBlock[] = [];
  for (const li of Array.from(list.children).filter((c) => c.tagName === "LI")) {
    const colors = { ...blockColors(list), ...blockColors(li) };
    if (cls.contains("toggle")) {
      const details = li.querySelector(":scope > details");
      out.push(details ? toggle(details, ctx, colors) : { type: "toggleListItem", props: colors, content: inline(li, ctx) });
      continue;
    }
    if (cls.contains("to-do-list")) {
      const checked = !!li.querySelector(":scope > .checkbox-on, :scope > div.checkbox.checkbox-on");
      const text = li.querySelector(":scope > span[class^='to-do-children']") ?? li;
      const kids = li.querySelector(":scope > .indented");
      out.push({
        type: "checkListItem",
        props: { checked, ...colors },
        content: inline(text, ctx, { skipBlocks: true }),
        children: kids ? convertChildren(kids, ctx) : [],
      });
      continue;
    }
    const type = list.tagName === "OL" ? "numberedListItem" : "bulletListItem";
    const nested = Array.from(li.children).filter((c) => BLOCK_TAGS.has(c.tagName) && c.tagName !== "DIV" ? true : c.classList.contains("indented"));
    const children = nested.flatMap((c) => (c.classList.contains("indented") ? convertChildren(c, ctx) : convertBlock(c, ctx)));
    out.push({ type, props: colors, content: inline(li, ctx, { skipBlocks: true }), children });
  }
  return out;
}

function toggle(details: Element, ctx: Ctx, colors: Record<string, string>): ImportBlock {
  const summary = details.querySelector(":scope > summary");
  const kids: ImportBlock[] = [];
  for (const c of Array.from(details.children)) if (c !== summary) kids.push(...(c.classList.contains("indented") ? convertChildren(c, ctx) : convertBlock(c, ctx)));
  // A toggle heading's summary is styled like the heading it is ("font-size:1.5em").
  const size = /font-size:\s*([\d.]+)em/.exec(summary?.getAttribute("style") ?? "")?.[1];
  const heading = summary?.querySelector("h1, h2, h3, h4");
  if (size || heading) {
    const level = heading ? Math.min(4, Number(heading.tagName[1])) : Number(size) >= 1.8 ? 1 : Number(size) >= 1.4 ? 2 : 3;
    return { type: "heading", props: { level, isToggleable: true, ...colors }, content: inline(heading ?? summary!, ctx), children: kids };
  }
  return { type: "toggleListItem", props: colors, content: summary ? inline(summary, ctx) : [], children: kids };
}

function callout(el: Element, ctx: Ctx, colors: Record<string, string>): ImportBlock {
  const iconAttr = el.getAttribute("data-callout-icon");
  const iconBox = el.firstElementChild;
  const iconText = iconAttr ?? iconBox?.querySelector("img")?.getAttribute("src") ?? iconBox?.textContent?.trim();
  const emoji = iconFrom(iconText, ctx) ?? (iconText && !/[/.]/.test(iconText) ? iconText : "💡");
  const bodyEl = el.children.length > 1 ? el.children[el.children.length - 1]! : el;
  const kids = bodyEl === el ? [] : convertChildren(bodyEl, ctx);
  // The callout's first line of text is its own content; anything after nests inside it.
  const first = kids[0];
  let content: Inline[] = [];
  if (first && (first.type === "paragraph" || first.type === "heading") && Array.isArray(first.content) && !first.children?.length) {
    kids.shift();
    content = first.type === "heading" ? (first.content as Inline[]).map((i) => withStyle(i, { bold: true })) : (first.content as Inline[]);
  } else if (bodyEl === el) content = inline(el, ctx);
  const bg = colors.backgroundColor ?? (colors.textColor ? undefined : "gray");
  return { type: "callout", props: { emoji, ...(bg ? { backgroundColor: bg } : {}), ...(colors.textColor ? { textColor: colors.textColor } : {}) }, content, children: kids };
}

const withStyle = (i: Inline, s: Styles): Inline =>
  i.type === "text"
    ? { ...i, styles: { ...i.styles, ...s } }
    : isAtom(i)
      ? i
      : { ...i, content: i.content.map((c) => ({ ...c, styles: { ...c.styles, ...s } })) };

function figure(el: Element, ctx: Ctx, colors: Record<string, string>): ImportBlock[] {
  const cls = el.classList;
  if (cls.contains("callout")) return [callout(el, ctx, colors)];
  if (cls.contains("link-to-page")) {
    const a = el.querySelector("a");
    const target = a ? ctx.targetOf(a.getAttribute("href") ?? "") : null;
    if (target) {
      return [{ type: "pageLink", props: { pageId: ctx.idOf(target) } }];
    }
    return a ? [{ type: "paragraph", content: inline(a.parentElement ?? a, ctx) }] : [];
  }
  const caption = el.querySelector("figcaption");
  const captionText = caption?.textContent?.trim() ?? "";
  const img = el.querySelector("img:not(.icon)");
  if (cls.contains("image") || (img && !el.querySelector(".bookmark"))) {
    const src = el.querySelector("a")?.getAttribute("href") ?? img?.getAttribute("src") ?? "";
    const url = fileUrl(src, ctx, "image") ?? (img ? fileUrl(img.getAttribute("src") ?? "", ctx, "image") : null);
    // Preserve an explicit width style on exported images ("width:192px").
    const width = Number(/width:\s*([\d.]+)px/.exec(img?.getAttribute("style") ?? "")?.[1]);
    const name = decodeURIComponent(src.split("/").pop() ?? "");
    return url ? [{ type: "image", props: { url, caption: captionText, name, ...(width > 0 ? { previewWidth: Math.round(width) } : {}) } }] : [];
  }
  if (cls.contains("equation")) {
    const tex = el.querySelector("annotation")?.textContent ?? el.textContent ?? "";
    return [{ type: "equation", props: { ...colors, expression: tex.trim() } }];
  }
  const bookmark = el.querySelector("a.bookmark, a");
  if (bookmark) {
    const href = bookmark.getAttribute("href") ?? "";
    const local = /^https?:/i.test(href) ? null : fileUrl(href, ctx, "file");
    if (local) {
      const name = decodeURIComponent(href.split("/").pop() ?? "file");
      const kind = /\.(mp4|mov|webm)$/i.test(name) ? "video" : /\.(mp3|m4a|wav|ogg)$/i.test(name) ? "audio" : "file";
      return [{ type: kind, props: { url: local, name, caption: captionText } }];
    }
    if (/^https?:/i.test(href)) return [linkBlock(bookmark.classList.contains("bookmark") ? "bookmark" : "embed", href, captionText, colors)];
  }
  return textBlock(el, ctx, colors);
}

function table(el: Element, ctx: Ctx): ImportBlock {
  const rows = Array.from(el.querySelectorAll("tr")).map((tr) => ({
    cells: Array.from(tr.children).map((td) => cellOf(inline(td, ctx), { rowspan: Number(td.getAttribute("rowspan")) || 1, colspan: Number(td.getAttribute("colspan")) || 1 })),
  }));
  // Short rows are filled up, unless merged cells are why they're short.
  if (!el.querySelector('[rowspan]:not([rowspan="1"]), [colspan]:not([colspan="1"])')) {
    const width = Math.max(1, ...rows.map((r) => r.cells.length));
    for (const r of rows) while (r.cells.length < width) r.cells.push([]);
  }
  const headerRows = el.querySelector("thead") || (el.querySelector("tr:first-child > th") && !el.querySelector("tr:first-child > td")) ? 1 : undefined;
  const headerCols = rows.length > 1 && Array.from(el.querySelectorAll("tr")).every((tr) => tr.children[0]?.tagName === "TH") ? 1 : undefined;
  return { type: "table", content: { type: "tableContent", ...(headerRows ? { headerRows } : {}), ...(headerCols ? { headerCols } : {}), rows } };
}

// ── Inline text ──

function inline(el: Element, ctx: Ctx, opts: { skipBlocks?: boolean } = {}): Inline[] {
  const out: Inline[] = [];
  const walk = (node: Node, styles: Styles, link: string | null) => {
    if (node.nodeType === 3) {
      const text = (node.textContent ?? "").replace(/\r/g, "");
      if (!text) return;
      const t: InlineText = { type: "text", text, styles };
      const last = out[out.length - 1];
      if (link) {
        if (last?.type === "link" && last.href === link) last.content.push(t);
        else out.push({ type: "link", href: link, content: [t] });
      } else out.push(t);
      return;
    }
    if (node.nodeType !== 1) return;
    const e = node as Element;
    const tag = e.tagName;
    if (opts.skipBlocks && e !== el && (BLOCK_TAGS.has(tag) || e.classList.contains("indented"))) return;
    if (tag === "BR") return walk(document.createTextNode("\n"), styles, link);
    if (tag === "IMG" || tag === "STYLE" || tag === "SCRIPT" || e.classList.contains("checkbox")) return;
    // Convert <time> elements ("@December 1, 2026") to inline date mentions.
    if (tag === "TIME" && !link) {
      const date = timeValue(e);
      if (date) {
        out.push({ type: "mention", props: { kind: "date", id: "", date } });
        return;
      }
    }
    if (tag === "SPAN" && e.classList.contains("user") && !link) {
      const id = ctx.personOf((e.textContent ?? "").trim().replace(/^@/, ""));
      if (id) return void out.push({ type: "mention", props: { kind: "user", id, date: "" } });
    }
    const equation = e.getAttribute("data-inline-equation");
    if (equation) return void out.push({ type: "inlineEquation", props: { expression: equation.trim() } });
    if (e.classList.contains("katex")) {
      const tex = e.querySelector("annotation")?.textContent;
      if (tex) return void out.push({ type: "inlineEquation", props: { expression: tex.trim() } });
    }
    const s: Styles = { ...styles };
    if (tag === "STRONG" || tag === "B") s.bold = true;
    if (tag === "EM" || tag === "I") s.italic = true;
    if (tag === "DEL" || tag === "S" || tag === "STRIKE") s.strike = true;
    if (tag === "U" || /border-bottom/.test(e.getAttribute("style") ?? "")) s.underline = true;
    if (tag === "CODE") s.code = true;
    const mark = /highlight-([\w]+)/.exec(e.getAttribute("class") ?? "");
    if (mark) Object.assign(s, blockColor(mark[1]));
    let href = link;
    if (tag === "A") {
      const raw = e.getAttribute("href") ?? "";
      const target = ctx.targetOf(raw);
      const mention = pageMention({ href: raw, content: [{ type: "text", text: e.textContent ?? "", styles: {} }] }, ctx);
      if (mention) return void out.push(mention);
      href = target ? `/p/${ctx.idOf(target)}` : /^(https?:|mailto:|tel:)/i.test(raw) ? raw : link;
    }
    for (const c of Array.from(e.childNodes)) walk(c, s, href);
  };
  for (const c of Array.from(el.childNodes)) walk(c, {}, null);
  // Trim leading/trailing newlines introduced between HTML tags.
  const items = tidyInline(out);
  const first = items[0];
  if (first?.type === "text") first.text = first.text.replace(/^\n+/, "");
  const last = items[items.length - 1];
  if (last?.type === "text") last.text = last.text.replace(/\n+$/, "");
  return tidyInline(items);
}

// ── Databases ──

const PROPERTY_ROW = /property-row-([\w-]+)/;

interface Cell {
  type?: string;
  el: Element;
  /** The file the cell was read from, which its links are relative to. */
  base?: string;
  /** Plain text from a CSV: no markup tells its type, color or checkbox state. */
  fromCsv?: boolean;
}

/** A row page's own property table ("property-row-select" …), by property name. */
function readProperties(header: Element, base: string): Record<string, unknown> | undefined {
  const rows = Array.from(header.querySelectorAll("table.properties tr"));
  if (!rows.length) return undefined;
  const cells: Record<string, unknown> = {};
  for (const tr of rows) {
    const name = tr.querySelector("th")?.textContent?.trim();
    const td = tr.querySelector("td");
    if (!name || !td) continue;
    cells[name] = { type: PROPERTY_ROW.exec(tr.getAttribute("class") ?? "")?.[1], el: td, base } satisfies Cell;
  }
  return cells;
}

function database(el: Element, ctx: Ctx): ImportBlock[] {
  const id = ctx.newId();
  const title = el.querySelector(".collection-title")?.textContent?.trim() ?? "";
  const table = el.querySelector("table.collection-content");
  const names = table ? Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent?.trim() ?? "") : [];
  const rowPaths: string[] = [];
  const rows: DraftPage[] = [];
  for (const tr of table ? Array.from(table.querySelectorAll("tbody tr")) : []) {
    const tds = Array.from(tr.children);
    const titleIndex = Math.max(0, tds.findIndex((td) => td.classList.contains("cell-title")));
    const a = tds[titleIndex]?.querySelector("a");
    const target = a ? ctx.targetOf(a.getAttribute("href") ?? "") : null;
    const values: Record<string, unknown> = {};
    tds.forEach((td, i) => {
      if (i !== titleIndex && names[i]) values[names[i]!] = { el: td, base: ctx.path } satisfies Cell;
    });
    if (target) {
      rowPaths.push(target);
      // Values from the table, in case the row page lacks some; the row page's typed ones win later.
      rows.push(Object.assign(placeholder(target, ctx.idOf(target)), { values }));
    } else {
      rows.push({ id: ctx.newId(), title: tds[titleIndex]?.textContent?.trim() ?? "", icon: null, cover: null, blocks: [], children: [], values });
    }
  }
  ctx.onRows(rowPaths);
  // The title column ("Name", or whatever it's called) is the row's page title, not a property.
  const firstRow = table?.querySelector("tbody tr");
  const titleCol = Math.max(0, firstRow ? Array.from(firstRow.children).findIndex((td) => td.classList.contains("cell-title")) : 0);
  const titleName = names[titleCol];
  const draft: DraftDatabase = {
    dbId: id,
    ...(titleName && titleName !== "Name" ? { titleName } : {}),
    properties: names.map((name) => ({ name, type: "" })).filter((_p, i) => i !== titleCol),
    rows,
  };
  ctx.databases.push({ title, database: draft });
  return [{ type: "database", props: { pageId: id } }];
}

// ── Databases written as CSV ──
// A workspace export (and a page export with "All views") doesn't draw a
// database as a table: it links "Name <id>.csv" and lists the view's filters
// and sorts. The CSV has every row's values as text, in the view's order;
// the row pages sit in a folder named after the database, each with its
// typed property table. Rows are matched to their pages by title, in order.

const isViewMetadata = (el: Element) => el.tagName === "DIV" && /^Metadata: Filters/.test(el.querySelector(":scope > b")?.textContent ?? "");

/** A cell for text read from the CSV, so it goes through the same typing as table cells. */
function textCell(value: string, base: string): Cell {
  const el = document.createElement("span");
  el.textContent = value;
  return { el, base, fromCsv: true };
}

function csvDatabase(href: string, title: string, container: Element | null, ctx: Ctx): ImportBlock[] {
  const path = resolve(ctx.path, href).replace(/_all\.csv$/i, ".csv");
  const all = path.replace(/\.csv$/i, "_all.csv");
  const source = ctx.files.get(all) ?? ctx.files.get(path);
  if (!source) return [];
  ctx.onCsv(path);
  const [header = [], ...lines] = parseCsv(decoder.decode(source));
  const titleName = header[0]?.trim() ?? "";
  const names = header.slice(1).map((h) => h.trim());

  // The view's sorts and filters, as the export lists them.
  const meta = container ? Array.from(container.children).find(isViewMetadata) : undefined;
  const metaRows = meta ? Array.from(meta.querySelectorAll("tr")).slice(1).map((tr) => Array.from(tr.children).map((td) => td.textContent?.trim() ?? "")) : [];
  const sorts = metaRows
    .filter((r) => r[1] === "Sort" && (r[0] === titleName || names.includes(r[0]!)))
    .map((r) => ({ property: r[0] === titleName ? "" : r[0]!, direction: /desc/i.test(r[2] ?? "") ? ("desc" as const) : ("asc" as const) }));
  const filtered = metaRows.some((r) => r[1] === "Filter");

  const folder = `${dirOf(path) ? `${dirOf(path)}/` : ""}${stripId(stripExt(baseName(path)))}`;
  const unused = ctx.pagesIn(folder).map((p) => ({ path: p, ...ctx.titleOf(p) }));
  const rows: DraftPage[] = [];
  const rowPaths: string[] = [];
  for (const line of lines) {
    const rowTitle = (line[0] ?? "").trim();
    const values: Record<string, unknown> = {};
    names.forEach((name, i) => {
      if (name) values[name] = textCell(line[i + 1] ?? "", path);
    });
    const match = unused.findIndex((u) => u.title === rowTitle || (!!u.href && u.href === rowTitle));
    if (match >= 0) {
      const [page] = unused.splice(match, 1);
      rowPaths.push(page!.path);
      rows.push(Object.assign(placeholder(page!.path, ctx.idOf(page!.path)), { values }));
    } else rows.push({ id: ctx.newId(), title: rowTitle, icon: null, cover: null, blocks: [], children: [], values });
  }
  // Pages in the folder no CSV row named. When every CSV row found its page,
  // they're database templates (left out), unless a filter hid them from the
  // view. Otherwise titles didn't line up, so they're rows: the CSV rows that
  // matched nothing are taken to be these pages (their own property tables
  // hold the values), and only CSV rows beyond that count are kept without one.
  const unmatched = rows.filter((r) => !rowPaths.some((p) => ctx.idOf(p) === r.id));
  if (unused.length && (unmatched.length || (filtered && !ctx.files.has(all)))) {
    for (const u of unused) {
      rowPaths.push(u.path);
      rows.push(placeholder(u.path, ctx.idOf(u.path)));
    }
    const extra = unmatched.slice(unused.length);
    for (const r of unmatched) if (!extra.includes(r)) rows.splice(rows.indexOf(r), 1);
  }
  ctx.onRows(rowPaths);

  const id = ctx.newId();
  const draft: DraftDatabase = {
    dbId: id,
    ...(titleName && titleName !== "Name" ? { titleName } : {}),
    properties: names.filter(Boolean).map((name) => ({ name, type: "" })),
    rows,
    ...(sorts.length ? { sorts } : {}),
    fromCsv: true,
  };
  ctx.databases.push({ title, database: draft });
  return [{ type: "database", props: { pageId: id } }];
}

interface FinishEnv {
  /** The imported page an href in `base` points at. */
  linkTarget: (base: string, href: string) => string | null;
  /** Which imported database a row belongs to. */
  dbOfRow: Map<string, string>;
  titleOf: (pageId: string) => string | undefined;
  /** A file a cell holds, to go on its row's page: its URL, or null when the export doesn't have it. */
  fileOf: (base: string, href: string, rowId: string) => string | null;
  isFile: (base: string, href: string) => boolean;
}

/** The files in a cell: links and pictures, or in a CSV their paths ("Tasks/plan.pdf, https://…"). */
function cellFiles(cell: Cell): { href: string; name: string }[] {
  if (cell.fromCsv)
    return (cell.el.textContent ?? "")
      .split(/,\s+/)
      .map((s) => s.trim())
      .filter(Boolean)
      .map((href) => ({ href, name: "" }));
  return Array.from(cell.el.querySelectorAll("a[href], img[src]"))
    .filter((el) => el.tagName === "A" || !el.closest("a[href]"))
    .map((el) => ({ href: el.getAttribute("href") ?? el.getAttribute("src")!, name: el.tagName === "A" ? (el.textContent ?? "").trim() : "" }));
}

/** Settle each column's type and options from its cells, then turn cells into import values. */
function finishDatabase(d: DraftDatabase, env: FinishEnv): void {
  // Row pages may list properties the table doesn't: in a drawn table that
  // means the view hid them; a CSV just leaves some types out (relations).
  for (const row of d.rows)
    for (const name of Object.keys(row.values ?? {}))
      if (!d.properties.some((p) => p.name === name)) d.properties.push({ name, type: "", ...(d.fromCsv ? {} : { hidden: true }) });

  for (const prop of d.properties) {
    const cells = d.rows.map((r) => r.values?.[prop.name] as Cell | undefined).filter((c): c is Cell => !!c);
    const declared = cells.find((c) => c.type)?.type;
    let type = declared ? propertyType(declared) : "";
    if (!type) type = guessType(cells, env);
    if (type === "unique_id") {
      prop.prefix = cells.map((c) => parseId(c.el.textContent ?? "")?.prefix).find(Boolean) ?? "";
      // One database has one ID.
      if (d.properties.some((p) => p !== prop && p.type === "unique_id")) type = "text";
    }
    if (type === "relation") {
      // Links to rows of one imported database become a real relation to it; otherwise the titles stay as text.
      const targets = new Map<string, number>();
      for (const c of cells)
        for (const a of Array.from(c.el.querySelectorAll("a[href]"))) {
          const id = env.linkTarget(c.base ?? "", a.getAttribute("href")!);
          const db = id ? env.dbOfRow.get(id) : undefined;
          if (db) targets.set(db, (targets.get(db) ?? 0) + 1);
        }
      const target = [...targets].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (target) prop.relationTo = target;
      else type = "text";
    }
    const options: { name: string; color: string }[] = [];
    if (type === "select" || type === "multi_select" || type === "status") {
      for (const c of cells)
        for (const span of Array.from(c.el.querySelectorAll(".selected-value, .status-value"))) {
          const name = span.textContent?.trim() ?? "";
          const color = /(?:select|status)-value-color-([\w]+)/.exec(span.getAttribute("class") ?? "")?.[1];
          if (name && !options.some((o) => o.name.toLowerCase() === name.toLowerCase())) options.push({ name, color: optionColor(color) });
        }
      // Rows known only from the CSV name their options in plain text ("A, B" for several).
      for (const c of cells) {
        if (!c.fromCsv) continue;
        const text = c.el.textContent?.trim() ?? "";
        for (const name of type === "multi_select" ? text.split(/,\s*/) : [text])
          if (name && !options.some((o) => o.name.toLowerCase() === name.toLowerCase())) options.push({ name, color: "default" });
      }
      // A "select" with several values in one cell is really a multi-select.
      if (type === "select" && cells.some((c) => c.el.querySelectorAll(".selected-value").length > 1)) type = "multi_select";
    }
    prop.type = type;
    if (options.length) prop.options = options;
    if (type === "number") {
      const format = numberFormat(cells);
      if (format) prop.numberFormat = format;
    }
  }

  for (const row of d.rows) {
    const out: Record<string, unknown> = {};
    for (const prop of d.properties) {
      const cell = row.values?.[prop.name] as Cell | undefined;
      if (!cell) continue;
      const v =
        prop.type === "relation"
          ? Array.from(cell.el.querySelectorAll("a[href]"))
              .map((a) => env.linkTarget(cell.base ?? "", a.getAttribute("href")!))
              .filter((id): id is string => !!id && env.dbOfRow.get(id) === prop.relationTo)
          : prop.type === "files"
            ? cellFiles(cell).flatMap(({ href, name }) => {
                const url = env.fileOf(cell.base ?? "", href, row.id);
                const last = decoded(href.split(/[?#]/)[0]!.split("/").pop() ?? "");
                const text = url && fileText({ url, name: name.startsWith("http") ? "" : name || (url === href ? "" : last) });
                return text ? [text] : [];
              })
            : cellValue(prop.type, cell.el);
      if (v !== null && v !== "" && !(Array.isArray(v) && !v.length)) out[prop.name] = v;
    }
    row.values = out;
  }

  // A CSV lists columns alphabetically: put them in the row pages' order, columns no row fills last.
  if (d.fromCsv) {
    const rank = new Map<string, number>();
    for (const row of d.rows) ((row as { order?: string[] }).order ?? []).forEach((name, i) => rank.set(name, Math.min(rank.get(name) ?? i, i)));
    const filled = (name: string) => d.rows.some((r) => r.values?.[name] !== undefined);
    const order = (name: string) => (filled(name) ? 0 : 1e6) + (rank.get(name) ?? 1e3);
    d.properties = d.properties
      .map((p, i) => ({ p, k: order(p.name) + i / 1e4 }))
      .sort((a, b) => a.k - b.k)
      .map((x) => x.p);
  }
  delete d.fromCsv;
  for (const row of d.rows) delete (row as { order?: string[] }).order;
}

/** Common written date formats in CSV exports: "July 31, 2026", "August 9, 2026 10:51 PM", or ISO. */
const DATE_TEXT = /^([A-Z][a-z]+ \d{1,2}, \d{4}|\d{4}-\d{2}-\d{2})/;

function guessType(cells: Cell[], env: FinishEnv): string {
  const filled = cells.filter((c) => c.el.textContent?.trim() || c.el.querySelector(".checkbox, img"));
  if (!filled.length) return "text";
  if (filled.every((c) => cellFiles(c).some((f) => env.isFile(c.base ?? "", f.href)))) return "files";
  const text = (c: Cell) => c.el.textContent!.trim();
  if (filled.every((c) => c.el.querySelector("time") || (c.fromCsv && DATE_TEXT.test(text(c))))) return "date";
  if (filled.every((c) => c.el.querySelector(".checkbox"))) return "checkbox";
  if (filled.every((c) => c.fromCsv && /^(yes|no)$/i.test(text(c))) && filled.some((c) => /^yes$/i.test(text(c)))) return "checkbox";
  if (filled.every((c) => c.el.querySelector(".status-value"))) return "status";
  if (filled.every((c) => c.el.querySelector(".selected-value")))
    return filled.some((c) => c.el.querySelectorAll(".selected-value").length > 1) ? "multi_select" : "select";
  if (filled.every((c) => /^[^\d-]{0,3}-?[\d,.]+\s*%?[^\d]{0,3}$/.test(c.el.textContent!.trim()) && !c.el.querySelector("a")))
    return "number";
  if (filled.every((c) => /^mailto:/.test(c.el.querySelector("a")?.getAttribute("href") ?? ""))) return "email";
  if (filled.every((c) => /^https?:/.test(c.el.querySelector("a")?.getAttribute("href") ?? "") && c.el.textContent!.trim().startsWith("http")))
    return "url";
  return "text";
}

/**
 * Recover a number column's display format from its formatted cells: the first
 * currency or percent seen ("€86,000", "25%"), else commas if any cell uses them.
 */
function numberFormat(cells: Cell[]): NumberFormat | undefined {
  const formats = cells.map((c) => parseNumberText(c.el.textContent ?? "")?.format).filter((f): f is NumberFormat => !!f);
  const marked = formats.find((f) => f !== "number" && f !== "number_with_commas");
  if (marked) return marked;
  return formats.includes("number_with_commas") ? "number_with_commas" : undefined;
}

function cellValue(type: string, el: Element): unknown {
  // Several people, tags or files in one cell are separate elements with no
  // text between them; read them as a list rather than run together.
  const items = el.querySelectorAll(":scope > .user, :scope > .selected-value, :scope > span > a, :scope > a");
  const text = items.length > 1 ? Array.from(items, (i) => i.textContent?.trim()).filter(Boolean).join(", ") : (el.textContent ?? "").trim();
  switch (type) {
    case "select":
    case "status":
      return el.querySelector(".selected-value, .status-value")?.textContent?.trim() ?? text;
    case "multi_select": {
      const spans = Array.from(el.querySelectorAll(".selected-value"));
      return (spans.length ? spans.map((s) => s.textContent?.trim() ?? "") : text.split(/,\s*/)).filter(Boolean);
    }
    case "checkbox":
      return !!el.querySelector(".checkbox-on") || /^(yes|true)$/i.test(text);
    case "number": {
      if (!text) return null;
      const parsed = parseNumberText(text);
      if (parsed) return parsed.value;
      const n = Number(text.replace(/[^\d.-]/g, ""));
      return Number.isFinite(n) ? (text.includes("%") ? n / 100 : n) : null;
    }
    case "date": {
      const time = el.querySelector("time");
      const raw = time?.getAttribute("datetime") ?? (time?.textContent ?? text).replace(/^@/, "").split("→")[0]!.trim();
      return toDate(raw);
    }
    case "unique_id": {
      const n = parseId(text)?.number ?? Number(text);
      return text && Number.isInteger(n) && n > 0 ? n : null;
    }
    default:
      return text;
  }
}

/** "2026-07-31", "2026-07-31T09:30…", or "July 31, 2026 9:30 AM" → this app's date form. */
export function toDate(raw: string): string | null {
  if (!raw) return null;
  const iso = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(raw);
  if (iso) return iso[2] && iso[2] !== "00:00" ? `${iso[1]}T${iso[2]}` : iso[1]!;
  const t = Date.parse(raw.replace(/\(.*\)/, "").trim());
  if (Number.isNaN(t)) return null;
  const d = new Date(t);
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  return /\d:\d\d/.test(raw) ? `${day}T${pad(d.getHours())}:${pad(d.getMinutes())}` : day;
}

/** Parse a <time> element from its datetime attribute or text ("@December 1, 2026", "@Dec 1, 2026 3:00 PM"). */
function timeValue(el: Element): string | null {
  const attr = el.getAttribute("datetime");
  if (attr && /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?/.test(attr)) return attr.slice(0, attr.includes("T") ? 16 : 10);
  const text = (el.textContent ?? "").replace(/^@/, "").trim();
  const [first, second] = text.split(/\s*→\s*/);
  const one = (t: string | undefined) => (t ? dateSuggestions(t.replace(/(\d{4})\s+(\d{1,2}:\d{2})/, "$1 at $2"))[0] ?? null : null);
  const start = one(first);
  if (!start) return null;
  const end = one(second);
  return end ? `${start}/${end}` : start;
}
