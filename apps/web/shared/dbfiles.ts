// ── Files & media values ─────────────────────────────────────────────────────
// A Files & media cell holds several files, each one of the workspace's own
// (/api/files/…) or a link. It's stored like every other property with several
// values, as a list of strings: the address, then a space, then the name.

export interface FileItem {
  url: string;
  name: string;
}

export const MAX_FILES = 100;
const MAX_FILE_NAME = 200;

const OWN = /^\/api\/files\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A file kept in this workspace, rather than a link to somewhere else. */
export const isOwnFile = (url: string): boolean => OWN.test(url);

/** A file as a cell stores it, or null when its address isn't one a file can have. */
export function fileText(item: { url: string; name?: string | null }): string | null {
  const raw = item.url.trim();
  let url = raw;
  if (!isOwnFile(raw)) {
    try {
      const u = new URL(raw);
      if (u.protocol !== "http:" && u.protocol !== "https:") return null;
      url = u.href;
    } catch {
      return null;
    }
  }
  if (url.length > 4000) return null;
  const name = (item.name ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_FILE_NAME);
  return name ? `${url} ${name}` : url;
}

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** What a link without a name is called: the file at the end of its path, or the address without the "https://". */
function nameOf(url: string): string {
  if (isOwnFile(url)) return "File";
  try {
    const u = new URL(url);
    const last = decode(u.pathname.split("/").filter(Boolean).pop() ?? "");
    return /\.[a-z0-9]{1,8}$/i.test(last) ? last : `${u.host.replace(/^www\./, "")}${u.pathname === "/" ? "" : decode(u.pathname)}`;
  } catch {
    return url;
  }
}

export function readFileText(text: string): FileItem {
  const at = text.indexOf(" ");
  const url = at < 0 ? text : text.slice(0, at);
  return { url, name: (at < 0 ? "" : text.slice(at + 1)) || nameOf(url) };
}

/** The files in a cell. */
export const filesOf = (value: unknown): FileItem[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string").map(readFileText) : []);

export type FileKind = "image" | "video" | "audio" | "pdf" | "file" | "link";

const KINDS: [FileKind, RegExp][] = [
  ["image", /^(png|jpe?g|gif|webp|svg|avif|heic|bmp|ico)$/],
  ["video", /^(mp4|mov|webm|m4v)$/],
  ["audio", /^(mp3|m4a|wav|ogg|aac|flac)$/],
  ["pdf", /^pdf$/],
];

/** What a file is, by the end of its name (or of its address). A link that names no file is a link. */
export function fileKind(item: FileItem): FileKind {
  const own = isOwnFile(item.url);
  let path = "";
  try {
    if (!own) path = new URL(item.url).pathname;
  } catch {
    /* no address to go by */
  }
  const exts = [path, item.name].map((s) => /\.([a-z0-9]{1,8})$/i.exec(s)?.[1]?.toLowerCase() ?? "");
  for (const [kind, re] of KINDS) if (exts.some((e) => re.test(e))) return kind;
  return own || exts[0] ? "file" : "link";
}

/** The files named in some text: addresses, or [name](address). For a text or URL column turned into files. */
export function filesInText(text: string): string[] {
  const out: string[] = [];
  const re = /\[([^\]]*)\]\((\S+?)\)|(https?:\/\/[^\s,<>"]+|\/api\/files\/[0-9a-f-]{36})/gi;
  for (const m of text.matchAll(re)) {
    const item = fileText({ url: m[2] ?? m[3]!, name: m[1] });
    if (item) out.push(item);
  }
  return out.slice(0, MAX_FILES);
}
