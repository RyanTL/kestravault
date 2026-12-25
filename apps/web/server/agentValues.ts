import { isPoint, placeText, type Place } from "../shared/place.ts";
import { db } from "./db.ts";
import type { User } from "./auth.ts";
import { getPage, listVisible } from "./pages.ts";
import { rowValues, updateProperty, type Property } from "./databases.ts";
import { fileText, filesInText, readFileText } from "../shared/dbfiles.ts";
import { isReadOnly, parseId, parseNumberText, relationConfig } from "../shared/dbschema.ts";

type Json = Record<string, unknown>;

export const children = (parentId: string | null, user: User) =>
  listVisible(user.id).filter((p) => p.parent_id === parentId);

// ── Database values from agents ──────────────────────────────────────────────
// Agents use names; the store uses ids.

export function findProperty(props: Property[], key: string): Property {
  const k = key.trim().toLowerCase();
  const prop = props.find((p) => p.id === key || p.name.toLowerCase() === k);
  if (!prop) {
    const names = props.map((p) => `"${p.name}" (${p.type})`).join(", ") || "none";
    throw new Error(`no property "${key}". Properties: ${names}. Add one with add_database_property.`);
  }
  return prop;
}

/** Option ids for names, adding any options the property doesn't have yet. */
export function optionIds(databaseId: string, prop: Property, names: string[], user: User): string[] {
  const missing = names.filter((n) => !prop.options.some((o) => o.id === n || o.name.toLowerCase() === n.toLowerCase()));
  if (missing.length) {
    const updated = updateProperty(databaseId, prop.id, user.id, { options: [...prop.options, ...missing] });
    prop.options = updated.options;
  }
  return names.map((n) => prop.options.find((o) => o.id === n || o.name.toLowerCase() === n.toLowerCase())!.id);
}

/** The rows of a relation's database, by id or title, in the order given. */
export function linkedRowIds(prop: Property, keys: string[], user: User): string[] {
  const target = relationConfig(prop)!.databaseId;
  const rows = children(target, user);
  const databaseTitle = getPage(target)?.title || "Untitled";
  return keys.map((key) => {
    const byId = rows.find((r) => r.id === key);
    if (byId) return byId.id;
    const k = key.trim().toLowerCase();
    const named = rows.filter((r) => (r.title || "Untitled").trim().toLowerCase() === k);
    if (named.length === 1) return named[0]!.id;
    if (!named.length)
      throw new Error(`no row "${key}" in "${databaseTitle}" to link "${prop.name}" to. Add it first with add_database_rows, or use its id from get_database.`);
    throw new Error(`several rows in "${databaseTitle}" are named "${key}"; use an id: ${named.slice(0, 5).map((r) => r.id).join(", ")}`);
  });
}

/** A relation value from an agent: titles or ids in a list, or {add, remove} against what's linked now. */
function toLinks(prop: Property, raw: unknown, user: User, rowId?: string): string[] {
  const names = (v: unknown): string[] =>
    v === undefined || v === null ? [] : (Array.isArray(v) ? v : [v]).map((x) => String(x).trim()).filter(Boolean);
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const change = raw as Json;
    const current = rowId ? ((rowValues(rowId, user.id)[prop.id] as string[] | undefined) ?? []) : [];
    const removed = new Set(linkedRowIds(prop, names(change.remove), user));
    const added = linkedRowIds(prop, names(change.add), user);
    return [...new Set([...current.filter((id) => !removed.has(id)), ...added])];
  }
  return [...new Set(linkedRowIds(prop, names(raw), user))];
}

/** The number in an ID an agent wrote: 42, "42" or "TASK-42". */
export function idNumber(raw: unknown): number {
  const n = typeof raw === "number" ? raw : (parseId(String(raw))?.number ?? Number(String(raw).trim()));
  if (!Number.isInteger(n)) throw new Error(`"${String(raw)}" isn't an ID; give its number, or the whole of it (TASK-42)`);
  return n;
}

/** A files value from an agent: links, or {name, url}, in a list; or {add, remove} against what's there now. */
function toFiles(prop: Property, raw: unknown, user: User, rowId?: string): string[] {
  const list = (v: unknown): string[] =>
    (v === undefined || v === null ? [] : Array.isArray(v) ? v : [v]).flatMap((x: unknown): string[] => {
      const o = x as { url?: unknown; name?: unknown };
      const text = x && typeof x === "object" && typeof o.url === "string" ? [fileText({ url: o.url, name: typeof o.name === "string" ? o.name : null })] : typeof x === "string" ? filesInText(x) : [null];
      if (!text.length || text.includes(null)) throw new Error(`"${prop.name}" holds files: give each as {"name", "url"}, where url is a link (https://…) or /api/files/<id>`);
      return text as string[];
    });
  if (raw && typeof raw === "object" && !Array.isArray(raw) && ("add" in raw || "remove" in raw)) {
    const change = raw as Json;
    const current = rowId ? ((rowValues(rowId, user.id)[prop.id] as string[] | undefined) ?? []) : [];
    const gone = new Set((Array.isArray(change.remove) ? change.remove : change.remove ? [change.remove] : []).map((x: unknown) => String((x as Json)?.url ?? x).toLowerCase()));
    return [...current.filter((t) => [readFileText(t).url, readFileText(t).name].every((k) => !gone.has(k.toLowerCase()))), ...list(change.add)];
  }
  return list(raw);
}

export function toStored(databaseId: string, prop: Property, raw: unknown, user: User, rowId?: string): unknown {
  if (raw === null || raw === undefined || raw === "") return null;
  const list = (v: unknown): string[] =>
    (Array.isArray(v) ? v : String(v).split(",")).map((s) => String(s).trim()).filter(Boolean);
  if (isReadOnly(prop.type)) throw new Error(`"${prop.name}" is filled in automatically and can't be set`);
  switch (prop.type) {
    case "relation":
      return toLinks(prop, raw, user, rowId);
    case "files":
      return toFiles(prop, raw, user, rowId);
    case "place": {
      if (typeof raw === "string") return raw;
      const p = raw as { name?: unknown; address?: unknown; lat?: unknown; lon?: unknown };
      const point = [p.lat, p.lon].filter((n) => n !== undefined && n !== null);
      if (typeof raw !== "object" || Array.isArray(raw) || (point.length && !isPoint(p.lat, p.lon)))
        throw new Error(`"${prop.name}" is a place: give {"name", "address", "lat", "lon"} as search_places returns it (lat -90 to 90, lon -180 to 180)`);
      return placeText(p as Partial<Place>);
    }
    case "text":
    case "url":
    case "email":
    case "phone":
      return typeof raw === "string" ? raw : typeof raw === "number" || typeof raw === "boolean" ? String(raw) : JSON.stringify(raw);
    case "number":
      // "€86,000" and "25%" read as people write them (25% is 0.25, stored as a decimal).
      return typeof raw === "string" ? (parseNumberText(raw)?.value ?? Number(raw.replace(/[,$€£\s]/g, ""))) : raw;
    case "checkbox":
      return typeof raw === "string" ? /^(true|yes|y|1|x|done|checked)$/i.test(raw.trim()) : raw;
    case "date": {
      // A range: {"start", "end"} as in the API, or "start/end", or "start → end" as get_database shows it in text.
      if (typeof raw === "object" && !Array.isArray(raw)) {
        const { start, end } = raw as Json;
        if (start === null || start === undefined || start === "") return null;
        return end === null || end === undefined || end === "" ? start : { start, end };
      }
      return typeof raw === "string" ? raw.trim().replace(/\s*(→|->)\s*/, "/") : raw;
    }
    case "select":
    case "status":
      return optionIds(databaseId, prop, list(raw).slice(0, 1), user)[0];
    case "multi_select":
      return optionIds(databaseId, prop, list(raw), user);
    case "person": {
      const people = db.prepare("SELECT id, name, email FROM users").all() as { id: string; name: string; email: string }[];
      return list(raw).map((who) => {
        const w = who.toLowerCase();
        const p = people.find((u) => u.id === who || u.email.toLowerCase() === w || u.name.toLowerCase() === w);
        if (!p) throw new Error(`no workspace member "${who}" for "${prop.name}"`);
        return p.id;
      });
    }
    default:
      return raw;
  }
}
