// Importing files the user picked: Markdown and text files become pages,
// CSV files become databases, and HTML/ZIP archives (including KestraVault
// device backups) preserve layout, databases, and images.

import type { Page } from "../api";
import type { Workspace } from "../store";
import { openCsvDialog } from "../database/csvDialogs";

export type ImportStatus = { message: string; busy: boolean };

/** The file types the Import picker accepts. */
export const IMPORT_ACCEPT = ".md,.markdown,.txt,.csv,.tsv,.zip,.html,text/markdown,text/csv,text/tab-separated-values,text/plain,application/zip,text/html";

/** Imports `files`, reporting progress; resolves to the last page made, to open. */
export async function importFiles(
  ws: Workspace,
  files: File[],
  onStatus: (status: ImportStatus) => void,
): Promise<Page | undefined> {
  // A CSV asks what its columns become, one file at a time.
  const csv = files.filter((f) => /\.(csv|tsv)$/i.test(f.name));
  if (csv.length) {
    openCsvDialog({ kind: "import", file: csv[0] });
    if (csv.length > 1) onStatus({ message: "CSV files import one at a time: this is the first.", busy: false });
    files = files.filter((f) => !csv.includes(f));
    if (!files.length) return undefined;
  }
  // The archive importer is loaded on demand.
  const { importArchive, isArchiveImport } = await import("./runImport");
  let last: Page | undefined;
  // Every archive file picked together is imported as one batch (supports multi-part zips).
  const archives = files.filter(isArchiveImport);
  if (archives.length) {
    onStatus({ message: "Importing…", busy: true });
    try {
      const result = await importArchive(archives, { onProgress: (message) => onStatus({ message, busy: true }) });
      await ws.refresh();
      last = result.pages[0] ?? last;
      const extra = [
        result.failedFiles ? `${result.failedFiles} image${result.failedFiles === 1 ? "" : "s"} couldn't be uploaded` : "",
        result.templates ? `${result.templates} database template${result.templates === 1 ? "" : "s"} left out` : "",
      ].filter(Boolean);
      onStatus({
        message: `Imported ${result.count} page${result.count === 1 ? "" : "s"}${extra.length ? ` (${extra.join("; ")})` : ""}.`,
        busy: false,
      });
    } catch (err) {
      onStatus({ message: `Import failed: ${(err as Error).message}`, busy: false });
    }
  }
  for (const file of files.filter((f) => !isArchiveImport(f))) {
    const text = await file.text();
    const heading = /^#\s+(.+)$/m.exec(text);
    const title = heading?.[1]?.trim() ?? file.name.replace(/\.(md|markdown|txt)$/i, "");
    const markdown = heading ? text.replace(heading[0], "").trimStart() : text;
    last = await ws.createPage({ title, markdown });
  }
  return last;
}
