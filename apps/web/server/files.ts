import * as Y from "yjs";
import { db } from "./db.ts";
import { imageLine } from "./markdown.ts";
import { syncedDocName, syncedOn } from "./synced.ts";
import { FRAGMENT, UUID_RE, canAccess, docName, getPage, loadDoc } from "./pages.ts";

// ── Files ────────────────────────────────────────────────────────────────────
// Images and attachments in page bodies and covers. Each file belongs to one
// page and is served only to people who can open that page. The id is chosen
// by the client (a UUID), so an import can write a page body that points at
// its images before uploading them.

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
  heic: "image/heic",
  bmp: "image/bmp",
  ico: "image/x-icon",
  pdf: "application/pdf",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  txt: "text/plain",
  csv: "text/csv",
  json: "application/json",
  zip: "application/zip",
};

/** The type to store: the extension wins over what the browser claimed, so HTML can never be stored as an image. */
export function fileMime(name: string, claimed?: string | null): string {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (ext && MIME_BY_EXT[ext]) return MIME_BY_EXT[ext]!;
  if (claimed && /^(image|video|audio)\/[\w.+-]+$/.test(claimed) && claimed !== "image/svg+xml") return claimed;
  return "application/octet-stream";
}

export function saveFile(input: { id: string; pageId: string; userId: string; name: string; mime?: string | null; data: Uint8Array }): {
  id: string;
  url: string;
} {
  if (!UUID_RE.test(input.id)) throw new Error("invalid file id");
  if (!canAccess(getPage(input.pageId), input.userId)) throw new Error("page not found");
  if (!input.data.byteLength) throw new Error("empty file");
  if (input.data.byteLength > MAX_FILE_BYTES) throw new Error("file is larger than 25 MB");
  if (db.prepare("SELECT 1 FROM files WHERE id = ?").get(input.id)) throw new Error("file already exists");
  const name = (input.name || "file").replace(/[\r\n"]/g, "").slice(0, 200);
  db.prepare("INSERT INTO files (id, page_id, name, mime, size, data, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(
    input.id,
    input.pageId,
    name,
    fileMime(name, input.mime),
    input.data.byteLength,
    input.data,
    input.userId,
    Date.now(),
  );
  return { id: input.id, url: `/api/files/${input.id}` };
}

/** Give another page its own copy of a file. Only `fromPage`'s own files: one that belongs to some other page stays there. */
export function copyFile(id: string, copyId: string, fromPage: string, toPage: string): boolean {
  return (
    db
      .prepare(
        `INSERT INTO files (id, page_id, name, mime, size, data, created_by, created_at)
         SELECT ?, ?, name, mime, size, data, created_by, ? FROM files WHERE id = ? AND page_id = ?`,
      )
      .run(copyId, toPage, Date.now(), id, fromPage).changes > 0
  );
}

export function readFile(id: string, userId: string): { pageId: string; name: string; mime: string; data: Uint8Array } | null {
  const row = db.prepare("SELECT page_id, name, mime, data FROM files WHERE id = ?").get(id) as
    | { page_id: string; name: string; mime: string; data: Uint8Array }
    | undefined;
  if (!row || !canAccess(getPage(row.page_id), userId)) return null;
  return { pageId: row.page_id, name: row.name, mime: row.mime, data: new Uint8Array(row.data) };
}

/**
 * Every file on a page this user can open (Trash left out), for a device that
 * keeps the whole workspace offline: it downloads the ones it doesn't have.
 */
export function filesForSync(userId: string): { id: string; size: number }[] {
  return db
    .prepare(
      `SELECT f.id, f.size FROM files f JOIN pages p ON p.id = f.page_id
       WHERE p.deleted_at IS NULL AND (p.private_owner IS NULL OR p.private_owner = ?)
       ORDER BY f.created_at DESC`,
    )
    .all(userId) as { id: string; size: number }[];
}

const FILE_URL_RE = /\/api\/files\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-f])/i;

/** The file id in a bare id or a URL pointing at /api/files/:id (relative or absolute), else null. */
export function fileIdFrom(ref: string): string | null {
  const s = ref.trim();
  if (UUID_RE.test(s.toLowerCase())) return s.toLowerCase();
  return FILE_URL_RE.exec(s)?.[1]?.toLowerCase() ?? null;
}

/** The image types Claude can look at, told apart by their first bytes rather than the stored name. */
export function sniffImage(data: Uint8Array): "image/png" | "image/jpeg" | "image/gif" | "image/webp" | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((b, k) => data[i + k] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (at(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "image/gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}

const plainText = (el: Y.XmlElement): string =>
  el
    .toArray()
    .map((c) =>
      c instanceof Y.XmlText
        ? (c.toDelta() as { insert?: unknown }[]).map((d) => (typeof d.insert === "string" ? d.insert : "")).join("")
        : c instanceof Y.XmlElement
          ? plainText(c)
          : "",
    )
    .join("");

export interface PageImage {
  fileId: string;
  caption: string;
  /** The last heading above the image, to tell several images apart. */
  section?: string;
}

/**
 * The workspace images in a page's body, in order, read from its saved Yjs
 * document. External image URLs are skipped: only a file stored for a page
 * the caller can open is listed. The Markdown snapshot carries the same
 * pictures as `![caption](url)`.
 */
export function pageImages(pageId: string): PageImage[] {
  const state = loadDoc(docName(pageId));
  if (!state) return [];
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const out: PageImage[] = [];
  let section: string | undefined;
  const walk = (node: Y.XmlElement | Y.XmlFragment) => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "heading") section = plainText(child).trim() || undefined;
      if (child.nodeName === "syncedBlock") {
        // Synced content whose original is here: its pictures are this page's files.
        const id = String(child.getAttribute("syncedId") ?? "");
        const state = syncedOn(pageId).includes(id) ? loadDoc(syncedDocName(id)) : null;
        const synced = new Y.Doc();
        if (state) Y.applyUpdate(synced, state);
        walk(synced.getXmlFragment(FRAGMENT));
        synced.destroy();
      }
      if (child.nodeName === "image") {
        const fileId = fileIdFrom(String(child.getAttribute("url") ?? ""));
        if (fileId) {
          const caption = String(child.getAttribute("caption") ?? "") || String(child.getAttribute("name") ?? "");
          out.push({ fileId, caption, ...(section ? { section } : {}) });
        }
      }
      walk(child);
    }
  };
  walk(doc.getXmlFragment(FRAGMENT));
  doc.destroy();
  return out;
}

/**
 * Images in Markdown that hasn't been opened in the editor yet (no Yjs
 * document). Same shape as pageImages, so get_page can list them. Only
 * `/api/files/<id>` pictures are included.
 */
export function markdownImages(markdown: string): PageImage[] {
  const out: PageImage[] = [];
  let section: string | undefined;
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const open = /^\s*(```|~~~)/.exec(line);
    if (!fence && open) {
      fence = open[1]!;
      continue;
    }
    if (fence) {
      if (line.trim().startsWith(fence)) fence = null;
      continue;
    }
    const heading = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      section = heading[1]!.trim() || undefined;
      continue;
    }
    const image = imageLine(line);
    if (!image) continue;
    const fileId = fileIdFrom(image.url);
    if (!fileId) continue;
    out.push({ fileId, caption: image.alt.trim(), ...(section ? { section } : {}) });
  }
  return out;
}
