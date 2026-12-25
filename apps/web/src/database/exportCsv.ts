import { api, type Database, type Page } from "../api";
import { writeZip, type ZipFiles } from "../importer/zip";
import { csvValue, writeCsv } from "../../shared/csv.ts";
import { isOwnFile } from "../../shared/dbfiles.ts";
import { formatId, idPrefix } from "../../shared/dbschema.ts";
import { computeFormulas } from "../../shared/dbformula.ts";
import { viewRows } from "../../shared/dbtree.ts";
import type { Row } from "./query";

// A database as a CSV file: a view as it's showing (its columns, filters and
// sorts), or everything there is.

export interface ExportFrom {
  id: string;
  database: Database;
  pages: Page[];
  members: { id: string; name: string }[];
  /** The view to follow; null for every row and property. */
  viewId: string | null;
  /** The app's address, for links to its files. */
  origin: string;
}

/** The rows an export has, in order, and the file's text. */
export function databaseCsv({ id, database, pages, members, viewId, origin }: ExportFrom): { csv: string; rows: Row[] } {
  const person = (pid: string) => members.find((m) => m.id === pid)?.name ?? "";
  const byId = new Map(pages.map((p) => [p.id, p]));
  const page = (pid: string) => (byId.has(pid) ? byId.get(pid)!.title || "Untitled" : "");
  const all: Row[] = pages
    .filter((p) => p.parentId === id)
    .map((p) => ({ id: p.id, title: p.title, icon: p.icon, cover: p.cover, position: p.position, createdAt: p.createdAt, values: { ...database.values[p.id] } }));
  computeFormulas(database.properties, all, { titleName: database.titleName, names: (x) => person(x) || page(x) });

  const view = database.views.find((v) => v.id === viewId);
  let rows = [...all].sort((a, b) => a.position - b.position || a.createdAt - b.createdAt);
  if (view) {
    // Sub-items folded under their parents come right after them.
    const shown = viewRows(all, database.properties, view.config, database.subItems, view.type === "table" || view.type === "list", (x) => person(x) || page(x));
    const under = (r: Row): Row[] => [r, ...(shown.kids.get(r.id) ?? []).flatMap(under)];
    rows = shown.rows.flatMap(under);
  }
  const props = database.properties.filter((p) => p.type !== "button" && !view?.config.hidden.includes(p.id));
  const names = {
    person,
    page,
    file: (url: string) => (isOwnFile(url) ? origin + url : url),
  };
  const lines = rows.map((r) => [
    r.title,
    ...props.map((p) => csvValue({ ...p, idText: (n) => formatId(n, idPrefix(p)) }, r.values[p.id], names)),
  ]);
  return { csv: writeCsv([[database.titleName || "Name", ...props.map((p) => p.name)], ...lines]), rows };
}

/** A name a file can have on any system. */
export const fileName = (title: string, max = 80): string =>
  title
    .replace(/[/\\:*?"<>|\p{Cc}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim()
    .replace(/^\.+/, "") || "Untitled";

/** The CSV and its rows' pages as Markdown: "Tasks.csv", "Tasks/Call the hotel.md". */
export async function zipOf(name: string, csv: string, rows: Row[], onProgress: (n: number) => void): Promise<{ zip: Uint8Array<ArrayBuffer>; failed: number }> {
  const enc = new TextEncoder();
  const files: ZipFiles = new Map([[`${name}.csv`, enc.encode(csv)]]);
  const taken = new Set<string>();
  const paths = rows.map((r) => {
    const base = fileName(r.title, 60);
    let at = base;
    for (let n = 2; taken.has(at.toLowerCase()); n++) at = `${base} (${n})`;
    taken.add(at.toLowerCase());
    return `${name}/${at}.md`;
  });
  const texts: string[] = [];
  let failed = 0;
  let next = 0;
  let count = 0;
  const work = async () => {
    for (let i = next++; i < rows.length; i = next++) {
      const text = await api.get<{ markdown: string }>(`/api/pages/${rows[i]!.id}/markdown`).then(
        (r) => r.markdown,
        () => {
          failed++;
          return "";
        },
      );
      texts[i] = `# ${rows[i]!.title || "Untitled"}\n${text ? `\n${text.trimEnd()}\n` : ""}`;
      onProgress(++count);
    }
  };
  await Promise.all(Array.from({ length: 6 }, work));
  // In the rows' order, whichever came first.
  paths.forEach((path, i) => files.set(path, enc.encode(texts[i])));
  return { zip: writeZip(files), failed };
}
