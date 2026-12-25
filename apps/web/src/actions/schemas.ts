import { useEffect, useSyncExternalStore } from "react";
import { api, type Database, type Property, type PropertyValue } from "../api";
import { TITLE } from "../../shared/dbquery.ts";

// The databases a button's steps name: their properties and templates, read
// once each and again whenever a setup opens.

const known = new Map<string, Database | "missing">();
const listeners = new Set<() => void>();
const reading = new Set<string>();

function read(id: string): void {
  if (reading.has(id)) return;
  reading.add(id);
  api
    .get<{ database: Database }>(`/api/databases/${id}`)
    .then(({ database }) => known.set(id, database))
    .catch(() => known.has(id) || known.set(id, "missing"))
    .finally(() => {
      reading.delete(id);
      for (const fn of listeners) fn();
    });
}

/** A database's properties and templates; undefined while they load, null when it can't be opened. */
export function useSchema(id: string | null | undefined): Database | null | undefined {
  const found = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => (id ? known.get(id) : undefined),
  );
  useEffect(() => {
    if (id) read(id);
  }, [id]);
  return found === "missing" ? null : found;
}

/** A new option on a select, made while choosing it. */
export async function addOption(databaseId: string, prop: Property, name: string) {
  const { property } = await api.patch<{ property: Property }>(`/api/databases/${databaseId}/properties/${prop.id}`, { options: [...prop.options, { id: "", name }] });
  const now = known.get(databaseId);
  if (now && now !== "missing") known.set(databaseId, { ...now, properties: now.properties.map((p) => (p.id === prop.id ? property : p)) });
  for (const fn of listeners) fn();
  return property.options.find((o) => o.name.toLowerCase() === name.toLowerCase());
}

/** The title as a property, by what this database calls it. */
export const titleProperty = (db: Database): Property => ({ ...TITLE, name: db.titleName, position: -1 }) as Property;

/** A row's values, for trying a formula out. */
export const valuesOf = (db: Database, rowId: string): Record<string, PropertyValue> => db.values[rowId] ?? {};
