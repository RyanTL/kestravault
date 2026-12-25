import { db } from "./db.ts";
import { UUID_RE } from "./pages.ts";

// ── Chat attachments ─────────────────────────────────────────────────────────
// Files someone adds to a Kestra AI message: images, PDFs and text files.
// Unlike page files they belong to a person, not a page, so only the uploader
// can read them back, and the model sees them only when that person's own
// thread is answered. The id is chosen by the client (a UUID) at upload; the
// message then lists the ids it carries (ai_messages.attachments).

export type AttachmentKind = "image" | "pdf" | "text";

export interface AttachmentMeta {
  id: string;
  name: string;
  mime: string;
  size: number;
  kind: AttachmentKind;
}

/** An attachment with its bytes, as the model is handed it. */
export interface AttachmentData extends AttachmentMeta {
  data: Uint8Array;
}

/** Claude rejects base64 images over 5 MB; the client downsizes before upload. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/** Text past this is cut, so one log file can't fill the whole context. */
export const MAX_TEXT_CHARS = 200_000;
export const MAX_PER_MESSAGE = 10;

const IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

const TEXT_EXT = new Set(
  (
    "txt md markdown csv tsv json jsonl xml html htm yaml yml toml ini cfg conf log env " +
    "js mjs cjs jsx ts tsx py rb go rs java kt swift c h cc cpp hpp cs php sh bash zsh sql css scss vue svelte tex rtf ics vcf srt"
  ).split(" "),
);

/** What the model can do with a file, from its name (the browser's claim only breaks a tie for images). */
export function attachmentKind(name: string, claimed?: string | null): { kind: AttachmentKind; mime: string } | null {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase() ?? "";
  if (IMAGE_MIME[ext]) return { kind: "image", mime: IMAGE_MIME[ext] };
  if (ext === "pdf") return { kind: "pdf", mime: "application/pdf" };
  if (TEXT_EXT.has(ext)) return { kind: "text", mime: "text/plain; charset=utf-8" };
  if (!ext && claimed && Object.values(IMAGE_MIME).includes(claimed)) return { kind: "image", mime: claimed };
  if (!ext && claimed?.startsWith("text/")) return { kind: "text", mime: "text/plain; charset=utf-8" };
  return null;
}

export const UNSUPPORTED = "Kestra AI can read images (PNG, JPEG, GIF, WebP), PDFs and text files.";

export function saveAttachment(input: {
  id: string;
  userId: string;
  name: string;
  mime?: string | null;
  data: Uint8Array;
}): AttachmentMeta {
  if (!UUID_RE.test(input.id)) throw new Error("invalid attachment id");
  const name = (input.name || "file").replace(/[\r\n"]/g, "").slice(0, 200);
  const type = attachmentKind(name, input.mime);
  if (!type) throw new Error(UNSUPPORTED);
  const size = input.data.byteLength;
  if (!size) throw new Error("That file is empty.");
  if (type.kind === "image" && size > MAX_IMAGE_BYTES) throw new Error("Images can be at most 5 MB.");
  if (size > MAX_ATTACHMENT_BYTES) throw new Error("Attachments can be at most 25 MB.");
  if (db.prepare("SELECT 1 FROM ai_attachments WHERE id = ?").get(input.id)) throw new Error("attachment already exists");
  db.prepare(
    "INSERT INTO ai_attachments (id, user_id, name, mime, size, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(input.id, input.userId, name, type.mime, size, input.data, Date.now());
  return { id: input.id, name, mime: type.mime, size, kind: type.kind };
}

interface Row {
  id: string;
  name: string;
  mime: string;
  size: number;
  data: Uint8Array;
}

const kindOf = (r: { name: string; mime: string }): AttachmentKind => attachmentKind(r.name, r.mime)?.kind ?? "text";

/** The uploader's attachments with these ids, in the order given. Unknown or someone else's ids are dropped. */
export function attachmentsMeta(userId: string, ids: string[]): AttachmentMeta[] {
  const out: AttachmentMeta[] = [];
  const stmt = db.prepare("SELECT id, name, mime, size FROM ai_attachments WHERE id = ? AND user_id = ?");
  for (const id of [...new Set(ids)]) {
    const r = stmt.get(id, userId) as Omit<Row, "data"> | undefined;
    if (r) out.push({ ...r, kind: kindOf(r) });
  }
  return out;
}

export function readAttachment(id: string, userId: string): AttachmentData | null {
  const r = db.prepare("SELECT id, name, mime, size, data FROM ai_attachments WHERE id = ? AND user_id = ?").get(id, userId) as
    | Row
    | undefined;
  return r ? { ...r, kind: kindOf(r), data: new Uint8Array(r.data) } : null;
}

export function deleteAttachments(userId: string, ids: string[]): void {
  const stmt = db.prepare("DELETE FROM ai_attachments WHERE id = ? AND user_id = ?");
  for (const id of ids) stmt.run(id, userId);
}

/** A text attachment's contents, cut to MAX_TEXT_CHARS. */
export function attachmentText(a: AttachmentData): string {
  const text = new TextDecoder().decode(a.data);
  return text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n…(cut: the file is longer)` : text;
}

/** A text file as the model reads it: inline, fenced by its name. */
export const textFileBlock = (a: AttachmentData) => `<file name="${a.name}">\n${attachmentText(a)}\n</file>`;

export const base64 = (data: Uint8Array) => Buffer.from(data).toString("base64");
