import { randomUUID } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import * as Y from "yjs";
import { shortAddress, webAddress, type LinkPreview } from "../shared/links.ts";
import { db } from "./db.ts";
import { sniffImage } from "./files.ts";
import { FRAGMENT } from "./pages.ts";
import { fetchPublic, type FetchDeps } from "./publicFetch.ts";

// ── Link previews ────────────────────────────────────────────────────────────
// What an outside address leads to: its title, a few words, whose it is, a
// picture and an icon, from the tags sites write for this (OpenGraph, oEmbed).
// Each address is read once and kept, so a bookmark still shows when the site is gone.

const HTML = { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5", maxBytes: 1024 * 1024, cut: true };
const JSON_DOC = { accept: "application/json", maxBytes: 256 * 1024 };
const IMAGE = { accept: "image/webp,image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1", maxBytes: 5 * 1024 * 1024 };
const ICON = { accept: "image/png,image/svg+xml,image/x-icon,*/*;q=0.1", maxBytes: 256 * 1024 };
/** A site that couldn't be read is tried again after this long. */
const RETRY_AFTER = 60 * 60 * 1000;
/** Read at once, so a page of bookmarks doesn't tie the server up. */
const LANES = 6;

// ── Reading a page's head ────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", middot: "·", bull: "•", copy: "©", reg: "®", trade: "™", laquo: "«", raquo: "»" };
const decode = (text: string): string =>
  text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]+));/gi, (all, dec?: string, hex?: string, name?: string) => {
    if (name) return ENTITIES[name] ?? ENTITIES[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
const clean = (text: string | undefined, max: number): string => {
  const words = decode(text ?? "").replace(/\s+/g, " ").trim();
  return words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words;
};

export interface Head {
  title?: string;
  meta: Record<string, string>;
  links: Record<string, string>[];
}

/** The `<title>`, `<meta>` and `<link>` tags of a page's head. Walks it once, so a page made to be slow to read isn't. */
export function readHead(html: string): Head {
  const head: Head = { meta: {}, links: [] };
  const lower = html.toLowerCase();
  let at = 0;
  while ((at = html.indexOf("<", at)) >= 0) {
    if (html.startsWith("<!--", at)) {
      const end = html.indexOf("-->", at);
      if (end < 0) break;
      at = end + 3;
      continue;
    }
    const name = /^<(\/?[a-z]+)/.exec(lower.slice(at, at + 12))?.[1];
    if (name === "body" || name === "/head") break;
    if (!name) {
      at++;
      continue;
    }
    // The tag's end, past any > inside a quoted value.
    let end = at + 1;
    for (let quote = ""; end < html.length && (quote || html[end] !== ">"); end++) {
      const c = html[end]!;
      if (quote ? c === quote : (c === '"' || c === "'") && html[end - 1] === "=") quote = quote ? "" : c;
    }
    const tag = html.slice(at, Math.min(end, at + 8000));
    at = end + 1;
    if (name === "script" || name === "style" || name === "noscript" || name === "title" || name === "svg") {
      const close = lower.indexOf(`</${name}`, at);
      if (close < 0) break;
      if (name === "title") head.title ??= html.slice(at, Math.min(close, at + 2000));
      at = close + 2;
    } else if (name === "meta" || name === "link") {
      const attrs: Record<string, string> = {};
      for (const m of tag.matchAll(/([a-z][\w:-]*)=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) attrs[m[1]!.toLowerCase()] ??= m[2] ?? m[3] ?? m[4] ?? "";
      if (name === "link") head.links.push(attrs);
      else {
        const key = (attrs.property ?? attrs.name ?? "").toLowerCase();
        if (key && attrs.content) head.meta[key] ??= attrs.content;
      }
    }
  }
  return head;
}

function asText(body: Uint8Array, headers: IncomingHttpHeaders | undefined): string {
  const start = Buffer.from(body.subarray(0, 4096)).toString("latin1");
  const charset = /charset=["']?([\w-]+)/i.exec(String(headers?.["content-type"] ?? ""))?.[1] ?? /<meta[^>]{0,200}charset=["']?([\w-]+)/i.exec(start)?.[1] ?? "utf-8";
  try {
    return new TextDecoder(charset).decode(body);
  } catch {
    return new TextDecoder().decode(body);
  }
}

/** Whether a site lets others put it in a frame, from what it answered with. */
export function allowsFrame(url: URL, headers: IncomingHttpHeaders = {}): boolean {
  if (url.protocol !== "https:") return false; // a browser won't show it inside an https page
  const ancestors = /frame-ancestors([^;,]*)/i.exec(String(headers["content-security-policy"] ?? ""))?.[1]?.trim().split(/\s+/);
  if (ancestors) return ancestors.includes("*") || ancestors.includes("https:");
  return !headers["x-frame-options"];
}

function iconType(data: Uint8Array): string | null {
  if (data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0) return "image/x-icon";
  const start = Buffer.from(data.subarray(0, 1000)).toString("utf8").trimStart();
  return sniffImage(data) ?? (/^(<\?xml|<!--|<!doctype svg|<svg)/i.test(start) && /<svg[\s>]/i.test(start) ? "image/svg+xml" : null);
}

/** A page's icons, the ones that look best small first. */
function iconsOf(head: Head, base: URL): string[] {
  const size = (l: Record<string, string>) => (l.sizes === "any" || /\.svg($|\?)/.test(l.href ?? "") ? 64 : parseInt(l.sizes ?? "", 10) || (/apple/.test(l.rel ?? "") ? 180 : 16));
  const fit = (n: number) => (n >= 32 ? n : 10_000 - n);
  const found = head.links.filter((l) => l.href && /(^|\s)(icon|apple-touch-icon(-precomposed)?)(\s|$)/i.test(l.rel ?? "") && !/dark/.test(l.media ?? "")).sort((a, b) => fit(size(a)) - fit(size(b)));
  return [...found.slice(0, 3).map((l) => decode(l.href!)), "/favicon.ico"].flatMap((href) => (URL.canParse(href, base.href) ? [new URL(href, base).href] : []));
}

// ── Fetching one ─────────────────────────────────────────────────────────────

/** Sites that answer a plain visit with a sign-in page or an empty one, and what they answer instead. */
function oembedOf(url: URL): string | null {
  const to = encodeURIComponent(url.href);
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(url.hostname)) return `https://www.youtube.com/oembed?format=json&url=${to}`;
  if (/(^|\.)(twitter|x)\.com$/.test(url.hostname)) return `https://publish.x.com/oembed?omit_script=1&url=${to}`;
  return null;
}

interface OEmbed {
  title?: unknown;
  author_name?: unknown;
  provider_name?: unknown;
  thumbnail_url?: unknown;
  html?: unknown;
}

const said = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v : undefined);

interface Found {
  title: string;
  description: string;
  site: string;
  embed: boolean;
  image?: { mime: string; data: Uint8Array };
  icon?: { mime: string; data: Uint8Array };
}

async function read(address: string, deps: FetchDeps): Promise<Found> {
  const asked = new URL(address);
  const oembed = async (at: string): Promise<OEmbed> => {
    const { body } = await fetchPublic(at, JSON_DOC, deps);
    const data: unknown = JSON.parse(new TextDecoder().decode(body));
    return data && typeof data === "object" ? data : {};
  };
  const known = oembedOf(asked);
  const [page, first] = await Promise.all([fetchPublic(address, HTML, deps).catch(() => null), known ? oembed(known).catch(() => null) : null]);
  if (!page && !first) throw new Error("couldn't be read");

  const base = page?.url ?? asked;
  const type = String(page?.headers?.["content-type"] ?? "text/html");
  const head: Head = page && /html|xml/.test(type) ? readHead(asText(page.body, page.headers)) : { meta: {}, links: [] };
  // Sent to a sign-in page: what that one says isn't about this address.
  const gate = /(^|[./_-])(log-?in|sign-?in|signin|auth|sso|consent)([./?_-]|$)/i;
  if (gate.test(`${base.hostname}${base.pathname}`) && !gate.test(`${asked.hostname}${asked.pathname}`)) {
    head.meta = {};
    delete head.title;
  }
  const { meta } = head;
  const discovered = head.links.find((l) => /json\+oembed/.test(l.type ?? "") && l.href)?.href;
  const more = first ?? (discovered && URL.canParse(decode(discovered), base.href) ? await oembed(new URL(decode(discovered), base).href).catch(() => null) : null);

  // A post on X has no title, only its text.
  const author = said(more?.author_name);
  const post = known?.includes("publish.x.com") ? said(more?.html)?.match(/<p[^>]*>([\s\S]*?)<\/p>/)?.[1]?.replace(/<br\s*\/?>/g, " ").replace(/<[^>]*>/g, "") : undefined;
  const title = clean(post && author ? `${author} on X` : (said(first?.title) ?? meta["og:title"] ?? meta["twitter:title"] ?? head.title ?? said(more?.title)), 300);
  const description = clean(post ?? meta["og:description"] ?? meta["twitter:description"] ?? meta.description, 500);
  const site = clean(post ? "" : (author ?? meta["og:site_name"] ?? meta["application-name"]), 80);

  const picture = [meta["og:image:secure_url"], meta["og:image"], meta["og:image:url"], meta["twitter:image"], meta["twitter:image:src"], said(more?.thumbnail_url)].filter((v) => !!v).map((v) => decode(v!));
  const image = async () => {
    // The address is a picture itself.
    if (page && /^image\//.test(type)) picture.unshift(address);
    for (const at of new Set(picture)) {
      if (!URL.canParse(at, base.href)) continue;
      const data = await fetchPublic(new URL(at, base).href, IMAGE, deps).then((r) => r.body, () => null);
      const mime = data && sniffImage(data);
      if (mime) return { mime, data };
    }
    return undefined;
  };
  const icon = async () => {
    for (const at of iconsOf(head, base)) {
      const data = await fetchPublic(at, ICON, deps).then((r) => r.body, () => null);
      const mime = data && iconType(data);
      if (mime) return { mime, data };
    }
    return undefined;
  };
  const [gotImage, gotIcon] = await Promise.all([image(), icon()]);
  // A file ("report.pdf") goes by its name.
  const file = page && !/html|xml/.test(type) ? fileName(base) : "";
  return { title: title || file, description, site, embed: !!page && allowsFrame(base, page.headers), image: gotImage, icon: gotIcon };
}

function fileName(url: URL): string {
  const last = url.pathname.split("/").pop() ?? "";
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

// ── What's kept ──────────────────────────────────────────────────────────────

type Row = { id: string; ok: number; title: string; description: string; site: string; embed: number; image_mime: string | null; icon_mime: string | null; fetched_at: number };
const rowOf = (url: string) =>
  db.prepare("SELECT id, ok, title, description, site, embed, image_mime, icon_mime, fetched_at FROM link_previews WHERE url = ?").get(url) as Row | undefined;
const toPreview = (r: Row): LinkPreview => ({ id: r.id, title: r.title, description: r.description, site: r.site, image: !!r.image_mime, icon: !!r.icon_mime, embed: !!r.embed });

/** What's known about an address now, without asking the site. */
export function knownPreview(url: string): LinkPreview | null {
  const row = rowOf(url);
  return row && (row.ok || Date.now() - row.fetched_at < RETRY_AFTER) ? toPreview(row) : null;
}

/** What an address is called: its title, else the address itself. */
export const linkTitle = (url: string): string => rowOf(url)?.title || shortAddress(url);

export const previewPicture = (id: string, which: "image" | "icon"): { mime: string; data: Uint8Array } | null => {
  const row = db.prepare(`SELECT ${which} AS data, ${which}_mime AS mime FROM link_previews WHERE id = ?`).get(id) as { data: Uint8Array | null; mime: string | null } | undefined;
  return row?.data && row.mime ? { mime: row.mime, data: row.data } : null;
};

let named: (url: string) => void = () => {};
/** Told when an address gets its title: the pages showing it say that instead of the address. */
export const onLinkNamed = (fn: (url: string) => void): void => void (named = fn);

const reading = new Map<string, Promise<LinkPreview>>();
let busy = 0;
const waiting: (() => void)[] = [];
let reach: FetchDeps = {};
/** For tests: where addresses are read from. */
export const setPreviewFetch = (deps: FetchDeps): void => void (reach = deps);

/** What an address leads to, asking the site when it isn't known. A site that can't be read gives an empty one. */
export function preview(url: string): Promise<LinkPreview> {
  const known = knownPreview(url);
  if (known) return Promise.resolve(known);
  const same = reading.get(url);
  if (same) return same;
  const work = (async () => {
    if (busy >= LANES) await new Promise<void>((go) => waiting.push(go));
    else busy++;
    try {
      const found = await read(url, reach).catch(() => null);
      db.prepare(
        `INSERT INTO link_previews (url, id, ok, title, description, site, embed, image, image_mime, icon, icon_mime, fetched_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET id = excluded.id, ok = excluded.ok, title = excluded.title, description = excluded.description, site = excluded.site,
           embed = excluded.embed, image = excluded.image, image_mime = excluded.image_mime, icon = excluded.icon, icon_mime = excluded.icon_mime, fetched_at = excluded.fetched_at`,
      ).run(
        url,
        randomUUID(),
        found ? 1 : 0,
        found?.title ?? "",
        found?.description ?? "",
        found?.site ?? "",
        found?.embed ? 1 : 0,
        found?.image?.data ?? null,
        found?.image?.mime ?? null,
        found?.icon?.data ?? null,
        found?.icon?.mime ?? null,
        Date.now(),
      );
      if (found?.title) named(url);
      return toPreview(rowOf(url)!);
    } finally {
      // The next one takes this one's place.
      const next = waiting.shift();
      if (next) next();
      else busy--;
      reading.delete(url);
    }
  })();
  reading.set(url, work);
  return work;
}

/** The addresses a page body shows as a bookmark, an embed or a mention, for a device's offline copy. */
export function linksInDoc(state: Uint8Array): string[] {
  // Most pages have none, and a Yjs update spells its blocks' names out.
  const raw = Buffer.from(state.buffer, state.byteOffset, state.byteLength);
  if (!["bookmark", "embed", "linkMention"].some((name) => raw.includes(name))) return [];
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const found = new Set<string>();
  const walk = (node: Y.XmlFragment | Y.XmlElement) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const url = ["bookmark", "embed", "linkMention"].includes(child.nodeName) ? webAddress(String(child.getAttribute("url") ?? "")) : null;
      if (url) found.add(url);
      walk(child);
    }
  };
  walk(doc.getXmlFragment(FRAGMENT));
  doc.destroy();
  return [...found];
}

/** Read the links in Markdown an agent just wrote, so the page has them by the time it's opened. */
export function readLinksIn(markdown: string): void {
  const urls = [...markdown.matchAll(/<(?:bookmark|embed)\s[^<>]*?(?:url|source|src)="(https?:[^"]+)"|@\[(?:\\.|[^\]])*\]\((https?:[^)\s]+)\)/gi)].map((m) => webAddress((m[1] ?? m[2]!).replace(/&amp;/g, "&")));
  for (const url of new Set(urls)) if (url) void preview(url);
}

