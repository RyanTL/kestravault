import { db } from "./db.ts";
import type { User } from "./auth.ts";
import { isDatabase, listProperties, titleName } from "./databases.ts";
import { runTool, type McpContext } from "./mcp.ts";
import { canAccess, getPage, listVisible, type PageRow } from "./pages.ts";

// ── HTML blocks: what each person allowed ────────────────────────────────────
// A block (shared/html.ts) names the sites and databases it wants to use. It
// gets them only once the person looking at it has said yes, on any of their
// devices. What's asked for is kept as words: `net:cdn.example.com`.

const ITEM = /^(net:[a-z0-9.-]{4,253}|(read|edit):[0-9a-f-]{36})$/;

export function allowedBlocks(userId: string): Record<string, string[]> {
  const rows = db.prepare("SELECT block_id, item FROM html_access WHERE user_id = ? ORDER BY item").all(userId) as { block_id: string; item: string }[];
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.block_id] ??= []).push(r.item);
  return out;
}

export function allowForBlock(userId: string, blockId: string, items: unknown): string[] {
  const good = Array.isArray(items) ? items.filter((i): i is string => typeof i === "string" && ITEM.test(i)).slice(0, 60) : [];
  const add = db.prepare("INSERT OR IGNORE INTO html_access (user_id, block_id, item, created_at) VALUES (?, ?, ?, ?)");
  for (const item of good) add.run(userId, blockId, item, Date.now());
  return allowedBlocks(userId)[blockId] ?? [];
}

// ── Live data ────────────────────────────────────────────────────────────────
// `window.kestra` in a block's frame. The app asks here for the databases this
// person let the block use; what comes back, and what's changed, is what they
// may see and change themselves. Values go by name, as for agents.

type Json = Record<string, unknown>;
const NONE = new Set<string>();

export async function blockData(op: unknown, databaseId: string, args: Json, ctx: McpContext): Promise<unknown> {
  const page = getPage(databaseId);
  if (!canAccess(page, ctx.user.id) || page.deleted_at !== null || page.archived_at !== null || !isDatabase(page.id)) throw new Error("You can't open this database.");
  const run = async (tool: string, input: Json) => {
    const out = await runTool(tool, { database_id: page.id, ...input }, ctx, () => NONE);
    if (!out.ok) throw new Error(out.error);
    return out.result;
  };
  const title = titleName(page.id);
  type Row = { id: string; title: string; values?: Json };
  const row = ({ id, title: name, values }: Row) => ({ id, title: name, values: { [title]: name, ...values } });
  /** The title is a value like the others, by the name of its column. */
  const split = (values: unknown) => {
    const { [title]: name, ...rest } = (values && typeof values === "object" ? values : {}) as Json;
    return { ...(name === undefined ? {} : { title: String(name ?? "") }), values: rest };
  };
  const update = async (id: unknown, values: Json) => row((await run("update_database_row", { row_id: id, ...split(values) })) as unknown as Row);
  if (op === "info") return { id: page.id, title: page.title || "Untitled", titleProperty: title, properties: describe(page.id) };
  if (op === "rows") {
    const { filter, filters, sort, sorts, limit, view, match } = args;
    const list = (v: unknown) => (v === undefined ? undefined : Array.isArray(v) ? v : [v]);
    const out = (await run("query_database", clean({ filters: list(filters ?? filter), sorts: list(sorts ?? sort), filter_match: match, view, limit: limit ?? 500 }))) as { rows: Row[] };
    return out.rows.map(row);
  }
  if (op === "add") {
    const { rows } = (await run("add_database_rows", { rows: [split(args.values)] })) as { rows: Row[] };
    return update(rows[0]!.id, {}); // with what filled itself in
  }
  if (op === "update") {
    if (getPage(String(args.row))?.parent_id !== page.id) throw new Error("That row isn't in this database.");
    return update(args.row, args.values as Json);
  }
  throw new Error(`"${String(op)}" isn't something a block can do.`);
}
const clean = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

const describe = (databaseId: string) => [
  { name: titleName(databaseId), type: "title" },
  ...listProperties(databaseId).map((p) => ({ name: p.name, type: p.type, ...(p.options.length ? { options: p.options.map((o) => o.name) } : {}) })),
];

const count = (databaseId: string) => (db.prepare("SELECT COUNT(*) AS n FROM pages WHERE parent_id = ? AND deleted_at IS NULL AND archived_at IS NULL").get(databaseId) as { n: number }).n;

/** For the AI that writes a block: the databases on the page or named in what's asked, with their columns, and the names of the others. */
export function databasesFor(user: User, pageMarkdown: string, asked: string, locked: Set<string>): string {
  const all = listVisible(user.id).filter((p) => p.is_database && !locked.has(p.id) && p.archived_at === null && p.title.trim());
  const words = asked.toLowerCase();
  const near = (p: PageRow) => (words.includes(p.title.trim().toLowerCase()) ? 2 : 0) + (pageMarkdown.includes(p.id) ? 1 : 0);
  const known = all.filter(near).sort((a, b) => near(b) - near(a)).slice(0, 5);
  const others = all.filter((p) => !known.includes(p)).slice(0, 40);
  return [
    ...known.map((p) => `"${p.title}" (${p.id}), ${count(p.id)} rows: ${describe(p.id).map((c) => `${c.name} [${c.type}${"options" in c && c.options ? `: ${c.options.slice(0, 15).join(" | ")}` : ""}]`).join(", ")}`),
    ...(others.length ? [`Others, by name only: ${others.map((p) => `"${p.title}"`).join(", ")}`] : []),
  ].join("\n");
}
