import * as Y from "yjs";
import type { Database, Page, PropertyValue } from "../api";
import { openPageCache, pageCacheName } from "../editor/pageCache";
import { writeZip, type ZipFiles } from "../importer/zip";
import type { Editor } from "../editor/schema";
import { idbEntries, idbGet } from "./db";
import { writeCsv } from "../../shared/csv.ts";
import { filesOf, isOwnFile } from "../../shared/dbfiles.ts";
import { placeLabel } from "../../shared/place.ts";
import { formatId, idPrefix } from "../../shared/dbschema.ts";
import { settled } from "../../shared/suggestions.ts";
import { FILES_CACHE } from "./net";
import { applyOps, type QueuedOp } from "./ops";

// ── Export from this device ──────────────────────────────────────────────────
// If the server is gone for good, the device's offline copy is all that's
// left. This turns that copy into a .zip with no server at all:
//
//   Page abc….md               each page as Markdown, sub-pages in a folder
//   Page abc…/image.png        named after it (standard "Markdown & CSV"
//   Tasks abc….csv             layout), a database as CSV with its rows'
//   Tasks abc…/Row abc….md     pages beside it, and the images and files the
//                              device has kept, next to the page using them
//   kestravault.json           everything again, exactly: page tree, icons,
//                              database columns and values, and each body as
//                              the editor's blocks
//
// The Markdown is for people and other apps. The manifest is what makes the
// import lossless: the importer (importer/deviceImport.ts) rebuilds every page
// from it on a new server. Writes still waiting in the outbox are applied, as
// they are to everything the app shows.

export const MANIFEST = "kestravault.json";
export const EXPORT_FORMAT = "kestravault-device-export";

/** A file the device holds: one the service worker kept, or one waiting to upload. */
export interface DeviceFile {
  id: string;
  /** Its name when known (a queued upload knows it; a cached file may say it). */
  name: string | null;
  type: string;
  data: Uint8Array;
}

export interface DeviceCopy {
  /** Every page and database row the device knows, archived ones included, queued writes applied. */
  pages: Page[];
  archived: Set<string>;
  databases: Map<string, Database>;
  /**
   * Each page's body as editor blocks. A page with no saved body has its text
   * instead: the server's Markdown of it (a page written as Markdown by AI or
   * an agent keeps only that until someone opens it), or nothing.
   */
  bodies: Map<string, { blocks: unknown[] } | { markdown: string }>;
  files: Map<string, DeviceFile>;
  members: { id: string; name: string }[];
}

export interface ManifestPage {
  id: string;
  parentId: string | null;
  title: string;
  icon: string | null;
  cover: string | null;
  description: string | null;
  position: number;
  private: boolean;
  archived: boolean;
  isDatabase: boolean;
  /** Where its Markdown (or a database's CSV) is in the zip. */
  path: string;
  blocks?: unknown[];
  /** Only when the device has no saved body: the page's text, as Markdown. */
  markdown?: string;
}

export interface Manifest {
  format: typeof EXPORT_FORMAT;
  version: 1;
  exportedAt: number;
  /** The server this device was signed in to. */
  source: string;
  pages: ManifestPage[];
  databases: Record<string, Database>;
  files: { id: string; name: string; type: string; path: string }[];
  members: { id: string; name: string }[];
}

const FILE_URL = /\/api\/files\/([0-9a-f-]{36})/g;

// ── Reading the device's copy ──

/** Everything this user's offline copy holds. `toBlocks` reads a page body (the editor's own reader). */
export async function readDeviceCopy(user: string, toBlocks: (doc: Y.Doc) => unknown[]): Promise<DeviceCopy> {
  const outbox = (await idbGet<QueuedOp[]>(`outbox:${user}`)) ?? [];
  const ops = outbox.map((q) => q.op);
  const saved = await idbGet<{ pages: Page[]; archived?: Page[]; favorites?: string[] }>(`r:${user}:/api/pages`);
  if (!saved?.pages) throw new Error("This device has no copy of the workspace yet. Open the app once while the server is reachable.");
  const list = applyOps("/api/pages", { favorites: [], ...saved }, ops) as { pages: Page[]; archived?: Page[] };
  const archived = list.archived ?? [];
  const pages = [...list.pages, ...archived.filter((a) => !list.pages.some((p) => p.id === a.id))];

  const databases = new Map<string, Database>();
  for (const p of pages) {
    if (!p.isDatabase) continue;
    const url = `/api/databases/${p.id}`;
    const data = await idbGet<{ database?: Database }>(`r:${user}:${url}`);
    const d = data ? (applyOps(url, data, ops) as { database?: Database }).database : undefined;
    if (d) databases.set(p.id, d);
  }

  const cached = await cacheNames();
  const bodies = new Map<string, { blocks: unknown[] } | { markdown: string }>();
  for (const p of pages) {
    let blocks: unknown[] = [];
    // Opening a cache that was never made would make an empty one: only open those that exist.
    if (!cached || cached.has(pageCacheName(user, p.id))) blocks = await readBody(user, p.id, toBlocks);
    if (blocks.length) bodies.set(p.id, { blocks });
    else {
      const text = await idbGet<string>(`t:${user}:${p.id}`);
      if (text?.trim()) bodies.set(p.id, { markdown: text });
    }
  }

  // A synced block's content is kept on its own, under an id that means nothing on another server: the
  // export holds what each page shows instead.
  const contents = new Map<string, Block[]>();
  const shown = async (id: string): Promise<Block[]> => {
    let blocks = contents.get(id);
    if (!blocks) {
      blocks = !cached || cached.has(pageCacheName(user, `synced:${id}`)) ? ((await readBody(user, `synced:${id}`, toBlocks)) as Block[]) : [];
      if (!blocks.length) {
        const text = (await idbGet<{ synced?: { text?: string } }>(`r:${user}:/api/synced/${id}`))?.synced?.text ?? "";
        blocks = text.split("\n").filter((l) => l.trim()).map((l) => ({ type: "paragraph", content: [{ type: "text", text: l, styles: {} }], children: [] }));
      }
      contents.set(id, blocks);
    }
    return blocks.map(fresh);
  };
  const inlined = async (blocks: Block[]): Promise<Block[]> => {
    const out: Block[] = [];
    for (const b of blocks) {
      if (b.type === "syncedBlock") out.push(...(await shown(String(b.props?.syncedId ?? ""))));
      else out.push(b.children?.length ? { ...b, children: await inlined(b.children) } : b);
    }
    return out;
  };
  for (const [id, body] of bodies) if ("blocks" in body) bodies.set(id, { blocks: await inlined(body.blocks as Block[]) });

  const files = new Map<string, DeviceFile>();
  for (const [key, u] of await idbEntries<{ name: string; type: string; blob: Blob }>(`u:${user}:`)) {
    const id = key.slice(key.lastIndexOf(":") + 1);
    files.set(id, { id, name: u.name, type: u.type, data: new Uint8Array(await u.blob.arrayBuffer()) });
  }
  for (const f of await cachedFiles()) if (!files.has(f.id)) files.set(f.id, f);

  const members = ((await idbGet<{ members?: { id: string; name: string; email?: string }[] }>(`r:${user}:/api/members`))?.members ?? []).map(
    (m) => ({ id: m.id, name: m.name || m.email || "" }),
  );
  return { pages, archived: new Set(archived.map((p) => p.id)), databases, bodies, files, members };
}

/** A copy with ids of its own. */
const fresh = (b: Block): Block => ({ ...b, id: crypto.randomUUID(), children: (b.children ?? []).map(fresh) });

async function readBody(user: string, pageId: string, toBlocks: (doc: Y.Doc) => unknown[]): Promise<unknown[]> {
  const doc = new Y.Doc();
  const cache = openPageCache(user, pageId, doc);
  if (!cache) return [];
  try {
    await cache.loaded;
    return doc.getXmlFragment("document-store").length ? toBlocks(doc) : [];
  } catch {
    return [];
  } finally {
    cache.destroy();
    doc.destroy();
  }
}

/** Names of the page caches in this browser, or null when it can't list them. */
async function cacheNames(): Promise<Set<string> | null> {
  try {
    if (typeof indexedDB === "undefined" || typeof indexedDB.databases !== "function") return null;
    return new Set((await indexedDB.databases()).map((d) => d.name ?? ""));
  } catch {
    return null;
  }
}

/** Files the service worker kept (images and files pages showed). */
async function cachedFiles(): Promise<DeviceFile[]> {
  if (typeof caches === "undefined") return [];
  const out: DeviceFile[] = [];
  try {
    const cache = await caches.open(FILES_CACHE);
    for (const req of await cache.keys()) {
      const id = /\/api\/files\/([0-9a-f-]{36})$/.exec(new URL(req.url).pathname)?.[1];
      const res = id ? await cache.match(req) : undefined;
      if (!id || !res) continue;
      const disposition = res.headers.get("content-disposition") ?? "";
      const named = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? /filename="?([^";]+)"?/i.exec(disposition)?.[1];
      let name: string | null = null;
      try {
        name = named ? decodeURIComponent(named) : null;
      } catch {
        name = named ?? null;
      }
      out.push({ id, name, type: res.headers.get("content-type") ?? "", data: new Uint8Array(await res.arrayBuffer()) });
    }
  } catch {
    /* no Cache API here */
  }
  return out;
}

// ── Building the zip ──

const hex = (id: string) => id.replace(/-/g, "");
const cleanName = (s: string, max = 60) =>
  s
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim()
    .replace(/^\.+/, "") || "Untitled";
const dirOf = (path: string) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");

/** `to` relative to the folder of `from`, encoded for a Markdown link. */
function relative(from: string, to: string): string {
  const a = dirOf(from) ? dirOf(from).split("/") : [];
  const b = to.split("/");
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  const rel = [...a.slice(i).map(() => ".."), ...b.slice(i)];
  return rel.map((s) => encodeURIComponent(s).replace(/\(/g, "%28").replace(/\)/g, "%29")).join("/");
}

const EXT: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "application/pdf": ".pdf",
  "video/mp4": ".mp4",
  "audio/mpeg": ".mp3",
};

type Block = { id?: string; type?: string; props?: Record<string, unknown>; content?: unknown; children?: Block[] };
type InlineItem = { type?: string; href?: string; text?: string; content?: InlineItem[] };

/**
 * The zip's files (path → bytes) for a device's copy. `toMarkdown` writes a
 * page's blocks as Markdown (the editor's own writer).
 */
export function buildDeviceExport(
  copy: DeviceCopy,
  opts: { toMarkdown: (blocks: unknown[]) => string; source: string; now: number },
): ZipFiles {
  const enc = new TextEncoder();
  const out: ZipFiles = new Map();
  const byId = new Map(copy.pages.map((p) => [p.id, p]));
  const kids = new Map<string | null, Page[]>();
  for (const p of copy.pages) {
    const parent = p.parentId && byId.has(p.parentId) ? p.parentId : null;
    kids.set(parent, [...(kids.get(parent) ?? []), p]);
  }
  for (const list of kids.values()) list.sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);

  // Where each page goes: its own file, and the folder its sub-pages (and its files) go in.
  const fileOf = new Map<string, string>();
  const folderOf = new Map<string, string>();
  const place = (parentFolder: string, list: Page[], depth: number) => {
    for (const p of list) {
      // Deep trees keep paths short: past a few levels, names shrink.
      const base = `${cleanName(p.title, depth > 6 ? 20 : 60)} ${hex(p.id)}`;
      const at = parentFolder ? `${parentFolder}/${base}` : base;
      fileOf.set(p.id, `${at}.${p.isDatabase ? "csv" : "md"}`);
      folderOf.set(p.id, at);
      place(at, kids.get(p.id) ?? [], depth + 1);
    }
  };
  place("", kids.get(null) ?? [], 0);

  // Files: each sits beside the first page that uses it; ones no page uses go in their own folder.
  const filePath = new Map<string, string>();
  const takenNames = new Set<string>();
  const nameHint = new Map<string, string>();
  const claim = (folder: string, name: string) => {
    const dot = name.lastIndexOf(".");
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
    let path = `${folder}/${name}`;
    for (let n = 2; takenNames.has(path.toLowerCase()); n++) path = `${folder}/${stem} (${n})${ext}`;
    takenNames.add(path.toLowerCase());
    return path;
  };
  const fileName = (f: DeviceFile) => {
    const name = cleanName(f.name ?? nameHint.get(f.id) ?? "", 80);
    if (name !== "Untitled") return name;
    return `${f.id.slice(0, 8)}${EXT[f.type.split(";")[0]!.trim()] ?? ""}`;
  };
  const usesOf = (p: Page): string[] => {
    const body = copy.bodies.get(p.id);
    // A row's Files & media cells too.
    const values = p.parentId ? Object.values(copy.databases.get(p.parentId)?.values[p.id] ?? {}).flat().filter((v): v is string => typeof v === "string") : [];
    for (const f of filesOf(values.filter((v) => isOwnFile(v.split(" ", 1)[0]!)))) nameHint.set(f.url.slice("/api/files/".length), f.name);
    const json = JSON.stringify([p.icon, p.cover, body && "blocks" in body ? body.blocks : null, values]);
    // Names the blocks give their files ("report.pdf"), to name them in the zip.
    if (body && "blocks" in body) {
      const walk = (bs: Block[]) =>
        bs.forEach((b) => {
          const url = typeof b.props?.url === "string" ? b.props.url : "";
          const id = /\/api\/files\/([0-9a-f-]{36})/.exec(url)?.[1];
          if (id && typeof b.props?.name === "string" && b.props.name) nameHint.set(id, b.props.name);
          walk(b.children ?? []);
        });
      walk(body.blocks as Block[]);
    }
    return [...json.matchAll(FILE_URL)].map((m) => m[1]!);
  };
  for (const p of copy.pages)
    for (const id of usesOf(p)) {
      const f = copy.files.get(id);
      if (f && !filePath.has(id)) filePath.set(id, claim(folderOf.get(p.id)!, fileName(f)));
    }
  for (const f of copy.files.values()) if (!filePath.has(f.id)) filePath.set(f.id, claim("Files not on any page", fileName(f)));

  // Database cells as text: option names, linked rows' titles, people's names.
  const memberName = new Map(copy.members.map((m) => [m.id, m.name]));
  const cellText = (d: Database, propId: string, v: PropertyValue | undefined): string => {
    if (v === undefined || v === null) return "";
    const prop = d.properties.find((p) => p.id === propId);
    const list = Array.isArray(v) ? v : [v];
    switch (prop?.type) {
      case "select":
      case "status":
      case "multi_select":
        return list.map((x) => prop.options.find((o) => o.id === x)?.name ?? String(x)).join(", ");
      case "relation":
        return list.map((x) => byId.get(String(x))?.title || "Untitled").join(", ");
      case "person":
      case "created_by":
      case "last_edited_by":
        return list.map((x) => memberName.get(String(x)) ?? String(x)).join(", ");
      case "files":
        return filesOf(v).map((f) => f.name).join(", ");
      case "place":
        return placeLabel(v);
      case "unique_id":
        return formatId(String(v), idPrefix(prop));
      case "checkbox":
        return v ? "Yes" : "No";
      default:
        return list.map(String).join(", ");
    }
  };

  // Markdown links to what's in the zip: pages, databases, files.
  const linkFor = (from: string, href: string): string => {
    const page = /^\/p\/([0-9a-f-]{36})/.exec(href)?.[1];
    if (page && fileOf.has(page)) return relative(from, fileOf.get(page)!);
    const file = /^\/api\/files\/([0-9a-f-]{36})/.exec(href)?.[1];
    if (file && filePath.has(file)) return relative(from, filePath.get(file)!);
    return href;
  };
  const fixInline = (from: string, items: unknown): unknown =>
    Array.isArray(items)
      ? (items as InlineItem[]).map((i) =>
          i.type === "link" && typeof i.href === "string" ? { ...i, href: linkFor(from, i.href) } : i,
        )
      : items;
  const forMarkdown = (from: string, blocks: Block[]): Block[] =>
    blocks.map((b) => {
      const target = typeof b.props?.pageId === "string" ? b.props.pageId : null;
      if ((b.type === "pageLink" || b.type === "database") && target) {
        const title = byId.get(target)?.title || "Untitled";
        const href = fileOf.has(target) ? relative(from, fileOf.get(target)!) : `/p/${target}`;
        return { type: "paragraph", content: [{ type: "link", href, content: [{ type: "text", text: title, styles: {} }] }], children: [] };
      }
      const props = typeof b.props?.url === "string" ? { ...b.props, url: linkFor(from, b.props.url) } : b.props;
      let content = b.content;
      if (Array.isArray(content)) content = fixInline(from, content);
      else if (content && typeof content === "object" && Array.isArray((content as { rows?: unknown }).rows)) {
        const table = content as { rows: { cells: unknown[] }[] };
        content = {
          ...table,
          rows: table.rows.map((r) => ({
            ...r,
            cells: r.cells.map((c) =>
              Array.isArray(c) ? fixInline(from, c) : c && typeof c === "object" ? { ...c, content: fixInline(from, (c as { content?: unknown }).content) } : c,
            ),
          })),
        };
      }
      return { ...b, props, content, children: forMarkdown(from, b.children ?? []) };
    });
  const markdownOf = (from: string, body: { blocks: unknown[] } | { markdown: string } | undefined): string => {
    if (!body) return "";
    if ("markdown" in body) return body.markdown;
    try {
      return opts.toMarkdown(forMarkdown(from, body.blocks as Block[]));
    } catch {
      return plainText(body.blocks as Block[]);
    }
  };

  const manifestPages: ManifestPage[] = [];
  const visit = (list: Page[]) => {
    for (const p of list) {
      const path = fileOf.get(p.id)!;
      const body = copy.bodies.get(p.id);
      const parent = p.parentId ? byId.get(p.parentId) : undefined;
      const database = parent?.isDatabase ? copy.databases.get(parent.id) : undefined;
      if (p.isDatabase) {
        const d = copy.databases.get(p.id);
        const props = d?.properties ?? [];
        const rows = kids.get(p.id) ?? [];
        const lines = [[d?.titleName || "Name", ...props.map((x) => x.name)]];
        for (const r of rows) lines.push([r.title, ...props.map((x) => (d ? cellText(d, x.id, d.values[r.id]?.[x.id]) : ""))]);
        out.set(path, enc.encode(writeCsv(lines)));
      } else {
        // A row lists its values under its title in Key: value format.
        const values = database
          ? database.properties
              .map((x) => [x.name, cellText(database, x.id, database.values[p.id]?.[x.id])] as const)
              .filter(([, v]) => v)
              .map(([k, v]) => `${k}: ${v.replace(/\n/g, " ")}`)
          : [];
        const md = markdownOf(path, body);
        const text = [`# ${p.title || "Untitled"}`, values.join("\n"), md].filter(Boolean).join("\n\n");
        out.set(path, enc.encode(`${text}\n`));
      }
      manifestPages.push({
        id: p.id,
        parentId: p.parentId && byId.has(p.parentId) ? p.parentId : null,
        title: p.title,
        icon: p.icon,
        cover: p.cover,
        description: p.description,
        position: p.position,
        private: p.private,
        archived: copy.archived.has(p.id),
        isDatabase: p.isDatabase,
        path,
        ...(body ? ("blocks" in body ? { blocks: body.blocks } : { markdown: body.markdown }) : {}),
      });
      visit(kids.get(p.id) ?? []);
    }
  };
  visit(kids.get(null) ?? []);

  for (const [id, path] of filePath) out.set(path, copy.files.get(id)!.data);

  const manifest: Manifest = {
    format: EXPORT_FORMAT,
    version: 1,
    exportedAt: opts.now,
    source: opts.source,
    pages: manifestPages,
    databases: Object.fromEntries([...copy.databases].filter(([id]) => byId.has(id))),
    files: [...filePath].map(([id, path]) => ({ id, name: path.split("/").pop()!, type: copy.files.get(id)!.type, path })),
    members: copy.members,
  };
  out.set(MANIFEST, enc.encode(JSON.stringify(manifest)));
  return out;
}

function plainText(blocks: Block[]): string {
  const text = (c: unknown): string =>
    Array.isArray(c) ? (c as InlineItem[]).map((i) => i.text ?? text(i.content)).join("") : typeof c === "string" ? c : "";
  return blocks.map((b) => [text(b.content), plainText(b.children ?? [])].filter(Boolean).join("\n")).join("\n\n");
}

// ── In the app ──

/** The whole export for this user, as a .zip, from what this device holds. Needs no server. */
export async function exportFromDevice(user: string): Promise<Blob> {
  const [{ BlockNoteEditor }, { yXmlFragmentToBlocks }, { schema }, { toMarkdown }] = await Promise.all([
    import("@blocknote/core"),
    import("@blocknote/core/yjs"),
    import("../editor/schema"),
    import("../editor/pageMarkdown"),
  ]);
  const editor = BlockNoteEditor.create({ schema });
  const copy = await readDeviceCopy(user, (doc) => yXmlFragmentToBlocks(editor, settled(doc.getXmlFragment("document-store"))));
  const files = buildDeviceExport(copy, {
    toMarkdown: (blocks) => toMarkdown(editor as unknown as Editor, blocks as never),
    source: location.origin,
    now: Date.now(),
  });
  return new Blob([writeZip(files)], { type: "application/zip" });
}
