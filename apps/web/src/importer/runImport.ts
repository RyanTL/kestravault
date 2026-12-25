import { BlockNoteEditor } from "@blocknote/core";
import { blocksToYDoc } from "@blocknote/core/yjs";
import * as Y from "yjs";
import { api, type Page } from "../api";
import { loadIcons } from "../components/PageIcon";
import { getDirectory } from "../directory";
import { schema, type Editor } from "../editor/schema";
import { markdownBlocks } from "../editor/pageMarkdown";
import type { ImportBlock } from "./blocks";
import { convertDeviceExport, findManifest } from "./deviceImport";
import { convertExport, type DraftFile, type DraftPage } from "./archiveImport";
import { readZip, type ZipFiles } from "./zip";

// ── Running an import ────────────────────────────────────────────────────────
// File → pages: unzip, convert HTML/Markdown/CSV archives to blocks
// (archiveImport.ts), turn each body into the Yjs document the editor would
// have saved, send the whole tree in one request, then upload the images it
// uses. A zip this app wrote ("Export notes from this device") is read from
// its manifest instead (deviceImport.ts), which keeps everything lossless.

export interface ImportResult {
  pages: Page[];
  count: number;
  /** Loose template pages skipped during archive import. */
  templates: number;
  /** Images or files that didn't upload (too large, unreadable). */
  failedFiles: number;
}

/** True for archive/HTML files this importer handles (vs. single Markdown files). */
export const isArchiveImport = (file: File) => /\.(zip|html?)$/i.test(file.name);

let headless: Editor | null = null;
/** An editor that's never shown: it only knows the schema, to build documents. */
function editor(): Editor {
  headless ??= BlockNoteEditor.create({ schema }) as unknown as Editor;
  return headless;
}

/** Markdown → blocks with the editor's own parser (for "Markdown & CSV" exports). */
export const markdownToBlocks = (md: string): ImportBlock[] => markdownBlocks(editor(), md) as unknown as ImportBlock[];

/** A page body as base64 of the Yjs update an editor would store. */
export function bodyFor(blocks: ImportBlock[]): string | undefined {
  if (!blocks.length) return undefined;
  const doc = blocksToYDoc(editor(), blocks as never, "document-store");
  const update = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  let s = "";
  for (let i = 0; i < update.length; i += 0x8000) s += String.fromCharCode(...update.subarray(i, i + 0x8000));
  return btoa(s);
}

function toImport(p: DraftPage): Record<string, unknown> {
  let body: string | undefined;
  try {
    body = bodyFor(p.blocks);
  } catch {
    // A block the schema rejects: keep the page and as much of its text as converts one block at a time.
    body = bodyFor(p.blocks.filter((b) => {
      try {
        bodyFor([b]);
        return true;
      } catch {
        return false;
      }
    }));
  }
  return {
    id: p.id,
    title: p.title,
    icon: p.icon,
    cover: p.cover,
    description: p.description ?? null,
    body,
    children: p.children.map(toImport),
    ...(p.database
      ? {
          database: {
            ...(p.database.titleName ? { titleName: p.database.titleName } : {}),
            ...(p.database.sorts ? { sorts: p.database.sorts } : {}),
            properties: p.database.properties,
            rows: p.database.rows.map((r) => ({ ...toImport(r), values: r.values ?? {} })),
          },
        }
      : {}),
  };
}

function ids(list: DraftPage[], into = new Set<string>()): Set<string> {
  for (const p of list) {
    into.add(p.id);
    ids(p.children, into);
    if (p.database) ids(p.database.rows, into);
  }
  return into;
}

/**
 * Import one archive export (HTML, Markdown & CSV, or a KestraVault backup).
 * Pass multiple .zip parts together if a large archive was split across files.
 */
export async function importArchive(
  input: File | File[],
  opts: { parentId?: string | null; private?: boolean; onProgress?: (message: string) => void } = {},
): Promise<ImportResult> {
  const say = opts.onProgress ?? (() => {});
  say("Reading the export…");
  const files: ZipFiles = new Map();
  for (const file of Array.isArray(input) ? input : [input]) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (/\.zip$/i.test(file.name)) for (const [path, data] of await readZip(bytes)) files.set(path, data);
    else files.set(file.name, bytes);
  }
  const manifest = findManifest(files);
  if (manifest) {
    say("Converting pages…");
    const draft = convertDeviceExport(files, manifest, { parseMarkdown: markdownToBlocks });
    say(`Creating ${draft.count} page${draft.count === 1 ? "" : "s"}…`);
    // Private and shared top-level pages go back to their own side: one request each.
    const pages: Page[] = [];
    let count = 0;
    for (const group of draft.groups) {
      const result = await api.post<{ pages: Page[]; count: number }>("/api/import", {
        parentId: opts.parentId ?? null,
        private: opts.parentId ? (opts.private ?? false) : group.private,
        pages: group.pages.map(toImport),
      });
      pages.push(...result.pages);
      count += result.count;
    }
    const failedFiles = await uploadFiles(draft.files, say);
    return { pages, count, templates: 0, failedFiles };
  }
  const icons = await loadIcons();
  say("Converting pages…");
  const draft = convertExport(files, {
    hasIcon: (name) => name in icons,
    people: getDirectory().ws?.members,
    parseMarkdown: markdownToBlocks,
  });
  const tree = draft.pages.map(toImport);
  say(`Creating ${draft.count} page${draft.count === 1 ? "" : "s"}…`);
  const result = await api.post<{ pages: Page[]; count: number }>("/api/import", {
    parentId: opts.parentId ?? null,
    private: opts.private ?? false,
    pages: tree,
  });

  const created = ids(draft.pages);
  const failedFiles = await uploadFiles(draft.files.filter((f) => created.has(f.pageId)), say);
  return { pages: result.pages, count: result.count, templates: draft.templates, failedFiles };
}

/** Upload the files an import uses, four at a time. Resolves with how many failed. */
async function uploadFiles(files: DraftFile[], say: (message: string) => void): Promise<number> {
  const uploads = [...files];
  let failedFiles = 0;
  let done = 0;
  const total = uploads.length;
  const next = async (): Promise<void> => {
    const f = uploads.shift();
    if (!f) return;
    say(`Uploading images… ${++done} of ${total}`);
    const res = await fetch(`/api/files/${f.id}?page=${f.pageId}&name=${encodeURIComponent(f.name)}`, {
      method: "PUT",
      body: f.data as Uint8Array<ArrayBuffer>,
      credentials: "same-origin",
    }).catch(() => null);
    if (!res?.ok) failedFiles++;
    return next();
  };
  await Promise.all([next(), next(), next(), next()]);
  return failedFiles;
}
