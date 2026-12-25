import type { Database } from "../api";
import { idPrefix, isReadOnly, type PropertyType } from "../../shared/dbschema.ts";
import { EXPORT_FORMAT, MANIFEST, type Manifest, type ManifestPage } from "../offline/deviceExport";
import type { ImportBlock } from "./blocks";
import type { DraftDatabase, DraftFile, DraftPage } from "./archiveImport";
import type { ZipFiles } from "./zip";

// ── A device export → pages again ────────────────────────────────────────────
// The zip "Export notes from this device" writes (offline/deviceExport.ts)
// carries kestravault.json: the page tree, every body as editor blocks, and
// each database's columns and values. This turns it into the same draft tree
// the archive importer builds, so runImport.ts sends it the same way. Every
// page and file gets a new id (the export may go back into a server that
// still has the originals), and links, sub-page blocks, relations and file
// URLs follow.

/** The manifest's path in the zip, if this is a device export. */
export function findManifest(files: ZipFiles): string | null {
  for (const path of files.keys()) if (path === MANIFEST || path.endsWith(`/${MANIFEST}`)) return path;
  return null;
}

export interface DeviceDraft {
  /** Top-level pages, split by whether they were private (an import makes all its top pages one or the other). */
  groups: { private: boolean; pages: DraftPage[] }[];
  files: DraftFile[];
  count: number;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
// Computed columns can't be set on import; a person can't be matched to an account on a new server (kept as names).
const SKIPPED = (t: PropertyType) => isReadOnly(t) && t !== "unique_id";

export function convertDeviceExport(
  files: ZipFiles,
  manifestPath: string,
  opts: { newId?: () => string; parseMarkdown?: (markdown: string) => ImportBlock[] } = {},
): DeviceDraft {
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const lines = (md: string): ImportBlock[] =>
    md.split(/\n+/).filter((l) => l.trim()).map((l) => ({ type: "paragraph", content: [{ type: "text" as const, text: l, styles: {} }] }));
  const parse = opts.parseMarkdown ?? lines;
  let manifest: Manifest;
  try {
    manifest = JSON.parse(new TextDecoder().decode(files.get(manifestPath)!)) as Manifest;
  } catch {
    throw new Error("This export's kestravault.json is damaged.");
  }
  if (manifest.format !== EXPORT_FORMAT || !Array.isArray(manifest.pages)) throw new Error("This isn't a KestraVault device export.");
  const root = manifestPath.includes("/") ? manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1) : "";

  const ids = new Map<string, string>();
  for (const p of manifest.pages) ids.set(p.id, newId());
  for (const f of manifest.files ?? []) ids.set(f.id, newId());
  const remap = <T>(value: T): T =>
    value === undefined || value === null ? value : (JSON.parse(JSON.stringify(value).replace(UUID, (m) => ids.get(m) ?? m)) as T);
  const memberName = new Map((manifest.members ?? []).map((m) => [m.id, m.name]));

  const byId = new Map(manifest.pages.map((p) => [p.id, p]));
  const kids = new Map<string | null, ManifestPage[]>();
  for (const p of manifest.pages) {
    const parent = p.parentId && byId.has(p.parentId) ? p.parentId : null;
    kids.set(parent, [...(kids.get(parent) ?? []), p]);
  }
  for (const list of kids.values()) list.sort((a, b) => a.position - b.position);

  const draft = (p: ManifestPage): DraftPage => {
    const blocks = p.blocks
      ? (remap(p.blocks) as ImportBlock[])
      : p.markdown?.trim()
        ? (remap(parse(p.markdown)) as ImportBlock[])
        : [];
    const page: DraftPage = {
      id: ids.get(p.id)!,
      title: p.title,
      icon: remap(p.icon),
      cover: remap(p.cover),
      description: p.description,
      blocks,
      children: [],
    };
    const d = p.isDatabase ? manifest.databases?.[p.id] : undefined;
    if (d) page.database = database(d, page.id, kids.get(p.id) ?? []);
    else page.children = (kids.get(p.id) ?? []).map(draft);
    return page;
  };

  const database = (d: Database, dbId: string, rows: ManifestPage[]): DraftDatabase => {
    const props = d.properties.filter((x) => !SKIPPED(x.type));
    const view = d.views?.[0];
    const hidden = new Set(view?.config?.hidden ?? []);
    const nameOf = (propId: string) => (propId === "title" ? "" : d.properties.find((x) => x.id === propId)?.name);
    return {
      dbId,
      ...(d.titleName && d.titleName !== "Name" ? { titleName: d.titleName } : {}),
      properties: props.map((x) => {
        const config = (x.config ?? {}) as { databaseId?: string; format?: string };
        const type = x.type === "person" ? "text" : x.type;
        return {
          name: x.name,
          type,
          ...(x.options?.length && type !== "text" ? { options: x.options.map((o) => ({ name: o.name, color: o.color ?? "default" })) } : {}),
          ...(hidden.has(x.id) ? { hidden: true } : {}),
          ...(x.type === "number" && config.format ? { numberFormat: config.format as never } : {}),
          ...(x.type === "unique_id" ? { prefix: idPrefix(x) } : {}),
          ...(x.type === "relation" && config.databaseId ? { relationTo: ids.get(config.databaseId) ?? config.databaseId } : {}),
        };
      }),
      sorts: (view?.config?.sorts ?? [])
        .map((s) => ({ property: nameOf(s.propertyId), direction: s.direction }))
        .filter((s): s is { property: string; direction: "asc" | "desc" } => s.property !== undefined),
      rows: rows.map((r) => {
        const values: Record<string, unknown> = {};
        for (const x of props) {
          const v = d.values?.[r.id]?.[x.id];
          if (v === undefined || v === null || v === "") continue;
          const list = Array.isArray(v) ? v : [v];
          const option = (id: unknown) => x.options.find((o) => o.id === id)?.name;
          if (x.type === "select" || x.type === "status") values[x.name] = option(list[0]);
          else if (x.type === "multi_select") values[x.name] = list.map(option).filter(Boolean);
          else if (x.type === "relation") values[x.name] = list.map((id) => ids.get(String(id))).filter(Boolean);
          else if (x.type === "person") values[x.name] = list.map((id) => memberName.get(String(id)) ?? "").filter(Boolean).join(", ");
          else values[x.name] = x.type === "files" ? remap(v) : v;
        }
        return { ...draft(r), values };
      }),
    };
  };

  const tops = (kids.get(null) ?? []).map((p) => ({ p, page: draft(p) }));
  const groups = [false, true]
    .map((priv) => ({ private: priv, pages: tops.filter((t) => !!t.p.private === priv).map((t) => t.page) }))
    .filter((g) => g.pages.length);

  // Files the zip has, each uploaded to the first page that uses it.
  const used = new Map<string, string>();
  const scan = (list: DraftPage[]) => {
    for (const p of list) {
      for (const m of JSON.stringify([p.icon, p.cover, p.blocks, p.values]).matchAll(/\/api\/files\/([0-9a-f-]{36})/g)) if (!used.has(m[1]!)) used.set(m[1]!, p.id);
      scan(p.children);
      if (p.database) scan(p.database.rows);
    }
  };
  for (const g of groups) scan(g.pages);
  const uploads: DraftFile[] = [];
  for (const f of manifest.files ?? []) {
    const id = ids.get(f.id)!;
    const data = files.get(`${root}${f.path}`);
    const pageId = used.get(id);
    if (data && pageId) uploads.push({ id, pageId, name: f.name, data });
  }

  const count = (list: DraftPage[]): number => list.reduce((n, p) => n + 1 + count(p.children) + (p.database ? count(p.database.rows) : 0), 0);
  return { groups, files: uploads, count: groups.reduce((n, g) => n + count(g.pages), 0) };
}
