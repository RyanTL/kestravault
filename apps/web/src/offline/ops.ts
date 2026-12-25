import type { Database, Page, PropertyValue } from "../api";
import { withReminder } from "../../shared/reminder.ts";

// The writes the app can make with no server, and how a queued one shows in
// what the app reads back. Pure functions: `net.ts` does the storing and
// sending, and tests run these directly.
//
// Every other write (database schema and views, comments, AI, settings,
// import…) needs the server and fails with "You're offline" instead.

export type Op =
  | { kind: "createPage"; page: Page; body: Record<string, unknown> }
  | { kind: "updatePage"; id: string; patch: Partial<Page> }
  | { kind: "trashPage"; id: string }
  | { kind: "favorite"; id: string; on: boolean }
  | { kind: "createRow"; databaseId: string; page: Page; values: Record<string, PropertyValue> }
  | { kind: "setValues"; databaseId: string | null; rowId: string; values: Record<string, PropertyValue | null>; reminders?: Record<string, string | null> }
  | { kind: "setRows"; databaseId: string; rows: { id: string; values: Record<string, PropertyValue | null> }[] };

/** A queued write: what to send when the server is back, and what it changes meanwhile. */
export interface QueuedOp {
  seq: number;
  method: string;
  url: string;
  body: unknown;
  op: Op;
  queuedAt: number;
}

/** What a write needs to know about the workspace to be described as an Op. */
export interface OpContext {
  userId: string;
  /** The page list as last read (with queued writes applied), or empty if never read. */
  pages: Page[];
  now: number;
}

const PAGE_PATCH_KEYS = ["title", "titleMd", "icon", "parentId", "position", "private", "aiLocked", "locked", "cover", "description", "font", "smallText", "fullWidth"] as const;

/** The Op a write is, or null when it can't be made offline. */
export function opFor(method: string, url: string, body: unknown, ctx: OpContext): Op | null {
  const path = url.split("?")[0]!;
  const b = (body ?? {}) as Record<string, unknown>;
  let m: RegExpExecArray | null;
  if (method === "POST" && path === "/api/pages") {
    // Only a page whose id the app chose can be made offline: that id is what later edits refer to.
    if (typeof b.id !== "string" || typeof b.markdown === "string") return null;
    const parentId = typeof b.parentId === "string" ? b.parentId : null;
    return { kind: "createPage", page: newPage(b.id, parentId, b, ctx), body: b };
  }
  if (method === "PATCH" && (m = /^\/api\/pages\/([\w-]+)$/.exec(path))) {
    const patch: Partial<Page> = {};
    for (const k of PAGE_PATCH_KEYS) if (k in b) (patch as Record<string, unknown>)[k] = b[k];
    return { kind: "updatePage", id: m[1]!, patch };
  }
  if (method === "DELETE" && (m = /^\/api\/pages\/([\w-]+)$/.exec(path))) return { kind: "trashPage", id: m[1]! };
  if ((method === "PUT" || method === "DELETE") && (m = /^\/api\/favorites\/([\w-]+)$/.exec(path)))
    return { kind: "favorite", id: m[1]!, on: method === "PUT" };
  if (method === "POST" && (m = /^\/api\/databases\/([\w-]+)\/rows$/.exec(path))) {
    if (typeof b.id !== "string") return null;
    const values = (b.values ?? {}) as Record<string, PropertyValue>;
    return { kind: "createRow", databaseId: m[1]!, page: newPage(b.id, m[1]!, b, ctx), values };
  }
  if (method === "PATCH" && (m = /^\/api\/databases\/([\w-]+)\/rows$/.exec(path)) && Array.isArray(b.rows))
    return { kind: "setRows", databaseId: m[1]!, rows: b.rows as { id: string; values: Record<string, PropertyValue | null> }[] };
  if (method === "PATCH" && (m = /^\/api\/rows\/([\w-]+)$/.exec(path))) {
    const rowId = m[1]!;
    const databaseId = ctx.pages.find((p) => p.id === rowId)?.parentId ?? null;
    return { kind: "setValues", databaseId, rowId, values: (b.values ?? {}) as Record<string, PropertyValue | null>, ...(b.reminders ? { reminders: b.reminders as Record<string, string | null> } : {}) };
  }
  return null;
}

function newPage(id: string, parentId: string | null, b: Record<string, unknown>, ctx: OpContext): Page {
  const parent = parentId ? ctx.pages.find((p) => p.id === parentId) : undefined;
  const siblings = ctx.pages.filter((p) => p.parentId === parentId);
  return {
    id,
    parentId,
    title: typeof b.title === "string" ? b.title : "",
    icon: typeof b.icon === "string" ? b.icon : null,
    // Like the server: a database's New button puts the row first.
    position: b.at === "top" ? Math.min(1, ...siblings.map((p) => p.position)) - 1 : Math.max(0, ...siblings.map((p) => p.position)) + 1,
    // Like the server: a sub-page takes its parent's visibility.
    private: parent ? parent.private : b.private === true,
    createdBy: ctx.userId,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    updatedBy: ctx.userId,
    deletedAt: null,
    archivedAt: parent?.archivedAt ?? null,
    isDatabase: false,
    aiLocked: false,
    cover: null,
    description: null,
  };
}

/** The answer the app gets for a write that was queued instead of sent. */
export function queuedResponse(op: Op, ctx: OpContext): unknown {
  switch (op.kind) {
    case "createPage":
    case "createRow":
      return { page: op.page };
    case "updatePage": {
      const page = ctx.pages.find((p) => p.id === op.id);
      return { page: page ? { ...page, ...op.patch } : undefined };
    }
    case "setValues":
      return { values: op.values };
    default:
      return { ok: true };
  }
}

type PagesResponse = { pages: Page[]; archived?: Page[]; favorites: string[] };

/** `data` (a GET of `url`, from the server or the local copy) with the queued writes applied. */
export function applyOps(url: string, data: unknown, ops: Op[]): unknown {
  if (!ops.length || !data || typeof data !== "object") return data;
  const path = url.split("?")[0]!;
  if (path === "/api/pages") return applyToPages(data as PagesResponse, ops);
  let m: RegExpExecArray | null;
  if ((m = /^\/api\/databases\/([\w-]+)$/.exec(path))) {
    const d = data as { database?: Database };
    return d.database ? { ...d, database: applyToDatabase(m[1]!, d.database, ops) } : data;
  }
  if ((m = /^\/api\/pages\/([\w-]+)$/.exec(path))) {
    const d = data as { page?: Page; breadcrumbs?: Page[] };
    if (!d.page) return data;
    let page = d.page;
    for (const op of ops) if (op.kind === "updatePage" && op.id === page.id) page = { ...page, ...op.patch };
    return { ...d, page };
  }
  return data;
}

/** A GET for a page made offline, which the server (and so the local copy) doesn't know yet. */
export function queuedPageResponse(url: string, ops: Op[]): unknown {
  const m = /^\/api\/pages\/([\w-]+)$/.exec(url.split("?")[0]!);
  if (!m) return undefined;
  const made = ops.find((o) => (o.kind === "createPage" || o.kind === "createRow") && o.page.id === m[1]);
  if (!made || (made.kind !== "createPage" && made.kind !== "createRow")) return undefined;
  return applyOps(url, { page: made.page, breadcrumbs: [] }, ops);
}

function applyToPages(data: PagesResponse, ops: Op[]): PagesResponse {
  let pages = [...data.pages];
  let archived = [...(data.archived ?? [])];
  let favorites = [...data.favorites];
  for (const op of ops) {
    if ((op.kind === "createPage" || op.kind === "createRow") && !pages.some((p) => p.id === op.page.id))
      pages.push(op.page);
    else if (op.kind === "updatePage") {
      const patch = (p: Page) => (p.id === op.id ? { ...p, ...op.patch } : p);
      pages = pages.map(patch);
      archived = archived.map(patch);
      // A move under a private (or shared) page changes the whole subtree's side.
      if (op.patch.private !== undefined || op.patch.parentId !== undefined) pages = settleVisibility(pages, op.id);
    } else if (op.kind === "trashPage") {
      const gone = subtree(op.id, [...pages, ...archived]);
      pages = pages.filter((p) => !gone.has(p.id));
      archived = archived.filter((p) => !gone.has(p.id));
    } else if (op.kind === "favorite") {
      favorites = favorites.filter((id) => id !== op.id);
      if (op.on) favorites.push(op.id);
    }
  }
  return { ...data, pages, archived, favorites };
}

/** After a move, every page under `id` takes its root's visibility, as the server does. */
function settleVisibility(pages: Page[], id: string): Page[] {
  const byId = new Map(pages.map((p) => [p.id, p]));
  let root = byId.get(id);
  for (let i = 0; root?.parentId && byId.has(root.parentId) && i < 100; i++) root = byId.get(root.parentId);
  if (!root) return pages;
  const side = root.private;
  const ids = subtree(root.id, pages);
  return pages.map((p) => (ids.has(p.id) && p.private !== side ? { ...p, private: side } : p));
}

function subtree(rootId: string, pages: Page[]): Set<string> {
  const out = new Set([rootId]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of pages)
      if (p.parentId && out.has(p.parentId) && !out.has(p.id)) {
        out.add(p.id);
        grew = true;
      }
  }
  return out;
}

function applyToDatabase(databaseId: string, database: Database, ops: Op[]): Database {
  let values = database.values;
  const set = (rowId: string, patch: Record<string, PropertyValue | null>) => {
    const row = { ...(values[rowId] ?? {}) };
    for (const [k, v] of Object.entries(patch)) {
      // Same as the app's own optimistic write: an empty value is no value.
      if (v === null || v === "" || v === false || (Array.isArray(v) && !v.length)) delete row[k];
      else row[k] = v;
    }
    values = { ...values, [rowId]: row };
  };
  for (const op of ops) {
    if (op.kind === "createRow" && op.databaseId === databaseId) set(op.page.id, op.values);
    else if (op.kind === "setValues" && op.databaseId === databaseId) set(op.rowId, op.values);
    else if (op.kind === "setRows" && op.databaseId === databaseId) for (const r of op.rows) set(r.id, r.values);
  }
  let reminders = database.reminders;
  for (const op of ops)
    if (op.kind === "setValues" && op.databaseId === databaseId)
      for (const [id, remind] of Object.entries(op.reminders ?? {})) reminders = withReminder(reminders, op.rowId, id, remind);
  return values === database.values && reminders === database.reminders ? database : { ...database, values, reminders };
}

/** Pages that exist only in the queue so far: their editors must not connect until they're made. */
export function pendingPageIds(ops: Op[]): Set<string> {
  const ids = new Set<string>();
  for (const op of ops) if (op.kind === "createPage" || op.kind === "createRow") ids.add(op.page.id);
  return ids;
}
