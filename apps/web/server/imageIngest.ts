import { randomUUID } from "node:crypto";
import { MAX_FILE_BYTES, fileIdFrom, readFile, saveFile, sniffImage } from "./files.ts";
import { imageLine, imageMarkdown } from "./markdown.ts";
import { fetchPublic, type FetchDeps } from "./publicFetch.ts";

// Remote pictures an agent writes as `![alt](https://…)` are copied into the
// page's own files, so the page still shows them if the other site goes away
// and so a private page never depends on a URL anyone can open. A picture
// that can't be fetched becomes a text line; the rest of the write stands.

const IMAGE = { accept: "image/png,image/jpeg,image/gif,image/webp,*/*;q=0.1", maxBytes: MAX_FILE_BYTES };

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

type Outcome = { kind: "keep" } | { kind: "placeholder" } | { kind: "url"; url: string };

function dataImage(url: string): { mime: string; data: Uint8Array } | null {
  if (!/^data:/i.test(url)) return null;
  const comma = url.indexOf(",");
  if (comma < 0) return null;
  const meta = url.slice(5, comma).toLowerCase();
  if (!meta.includes("base64")) return null;
  const declared = meta.split(";")[0] ?? "";
  if (declared === "image/svg+xml") return null;
  const bytes = Buffer.from(url.slice(comma + 1), "base64");
  if (!bytes.byteLength || bytes.byteLength > MAX_FILE_BYTES) return null;
  const mime = sniffImage(bytes);
  if (!mime) return null;
  return { mime, data: new Uint8Array(bytes) };
}

function fileName(alt: string, source: string, mime: string): string {
  const ext = EXT[mime] ?? "img";
  let base = "";
  try {
    const last = decodeURIComponent(new URL(source).pathname.split("/").filter(Boolean).pop() ?? "");
    base = last.replace(/\.[a-z0-9]+$/i, "");
  } catch {
    base = "";
  }
  base = base.replace(/[^\w.-]+/g, " ").trim().slice(0, 60);
  if (!base) base = alt.replace(/[^\w.-]+/g, " ").trim().slice(0, 60) || "image";
  return `${base}.${ext}`;
}

function placeholder(alt: string, url: string): string {
  const label = alt.replace(/[[\]\r\n]/g, "").replace(/\s+/g, " ").trim().slice(0, 200);
  const where = url.replace(/[\r\n]/g, "").slice(0, 300);
  return label ? `Image not loaded: ${label} (${where})` : `Image not loaded: ${where}`;
}

function store(pageId: string, userId: string, name: string, mime: string, data: Uint8Array): string {
  return saveFile({ id: randomUUID(), pageId, userId, name, mime, data }).url;
}

/** A file the page already points at, copied onto this page when it lives on another one. */
function adoptFile(url: string, pageId: string, userId: string): Outcome | null {
  const id = fileIdFrom(url);
  if (!id) return null;
  const file = readFile(id, userId);
  if (!file) return { kind: "placeholder" };
  if (file.pageId === pageId) return { kind: "url", url: `/api/files/${id}` };
  try {
    return { kind: "url", url: store(pageId, userId, file.name || "image", file.mime, file.data) };
  } catch {
    return { kind: "placeholder" };
  }
}

async function oneImage(
  alt: string,
  url: string,
  pageId: string,
  userId: string,
  deps: FetchDeps,
  cache: Map<string, Outcome>,
): Promise<Outcome> {
  const cached = cache.get(url);
  if (cached) return cached;
  const remember = (outcome: Outcome): Outcome => {
    if (outcome.kind !== "keep") cache.set(url, outcome);
    return outcome;
  };
  const adopted = adoptFile(url, pageId, userId);
  if (adopted) return remember(adopted);
  if (/^data:/i.test(url)) {
    const image = dataImage(url);
    if (!image) return remember({ kind: "placeholder" });
    try {
      return remember({ kind: "url", url: store(pageId, userId, fileName(alt, "image", image.mime), image.mime, image.data) });
    } catch {
      return remember({ kind: "placeholder" });
    }
  }
  if (!/^https?:\/\//i.test(url)) {
    // A relative path (an exported images/foo.png) stays as written.
    // Any other scheme (javascript:, file:) is not loaded.
    return remember(/^[a-z][a-z0-9+.-]*:/i.test(url) ? { kind: "placeholder" } : { kind: "keep" });
  }
  try {
    const bytes = (await fetchPublic(url, IMAGE, deps)).body;
    const mime = sniffImage(bytes);
    if (!mime) throw new Error("not an image");
    return remember({ kind: "url", url: store(pageId, userId, fileName(alt, url, mime), mime, bytes) });
  } catch {
    return remember({ kind: "placeholder" });
  }
}

/**
 * Copy http(s) and data images in Markdown onto `pageId`. A picture that
 * can't be fetched is replaced with "Image not loaded: …" and the rest of
 * the Markdown is unchanged. Images inside a code fence are left alone.
 */
export async function ingestMarkdownImages(
  markdown: string,
  pageId: string,
  userId: string,
  deps: FetchDeps = {},
): Promise<string> {
  if (!markdown.includes("![")) return markdown;
  const lines = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const cache = new Map<string, Outcome>();
  let fence: string | null = null;
  const out: string[] = [];
  for (const line of lines) {
    const open = /^\s*(```|~~~)/.exec(line);
    if (!fence && open) {
      fence = open[1]!;
      out.push(line);
      continue;
    }
    if (fence) {
      if (line.trim().startsWith(fence)) fence = null;
      out.push(line);
      continue;
    }
    const image = imageLine(line);
    if (!image) {
      out.push(line);
      continue;
    }
    try {
      const outcome = await oneImage(image.alt, image.url, pageId, userId, deps, cache);
      if (outcome.kind === "keep") out.push(line);
      else if (outcome.kind === "placeholder") out.push(placeholder(image.alt, image.url));
      else out.push(imageMarkdown(image.alt, outcome.url));
    } catch {
      out.push(placeholder(image.alt, image.url));
    }
  }
  return out.join("\n");
}
