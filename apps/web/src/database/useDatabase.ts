import { useCallback, useEffect, useMemo, useState } from "react";
import { api, uuid, type Database, type DbTemplate, type DbView, type Page, type Property, type PropertyType, type PropertyValue, type SelectOption } from "../api";
import { DESKTOP_RESUME, OFFLINE_FLUSHED, RECONNECT_KICK } from "../offline/net";
import { shiftDependents, type DependencySettings } from "../../shared/dbdeps.ts";
import { isComputed, isReadOnly, type NumberFormat } from "../../shared/dbschema.ts";
import { clock } from "../../shared/dbdate.ts";
import type { Workspace } from "../store";
import { fitRemind, withReminder } from "../../shared/reminder.ts";
import type { Row } from "./query";
import { computeFormulas, type FormulaContext } from "../../shared/dbformula.ts";

// A database on the client = schema/views/values from /api/databases/:id plus
// row pages from the workspace tree (which already streams title and order
// changes). Writes are optimistic, then sent; the SSE "database" nudge brings
// everyone else's changes, and a failed write just refetches the truth.

export interface DatabaseHandle {
  data: Database | null;
  error: string | null;
  retry: () => void;
  rows: Row[];
  /** What formulas read people and linked rows as, and the title column's name (for the formula editor's preview). */
  formulaContext: FormulaContext;
  setValue: (rowId: string, propertyId: string, value: PropertyValue | null) => void;
  /** The same for many rows at once (the table's bulk edit), as one write. */
  setValues: (rows: { id: string; values: Record<string, PropertyValue | null> }[]) => void;
  /** Put a reminder on a row's date, or (null) take it off. */
  setReminder: (rowId: string, propertyId: string, remind: string | null) => void;
  /** `at: "top"` puts it above every row (the New button); otherwise it goes after the last. `template`: start from that template. */
  addRow: (values?: Record<string, PropertyValue>, at?: "top" | "end", template?: string | null) => Promise<Page | undefined>;
  /** A relation's config is `{ databaseId, twoWay }`, a rollup's `{ relationPropertyId, targetPropertyId, function }`. */
  addProperty: (type: PropertyType, name?: string, config?: unknown, options?: Omit<SelectOption, "id">[]) => Promise<Property | undefined>;
  updateProperty: (
    id: string,
    patch: Partial<Pick<Property, "name" | "type" | "options" | "position" | "description">> & { config?: unknown },
  ) => Promise<Property | undefined>;
  /** The same column again beside it, values included. */
  duplicateProperty: (id: string) => Promise<void>;
  deleteProperty: (id: string) => void;
  /** Rename the title column; blank goes back to "Name". */
  renameTitle: (name: string) => void;
  /** Turn sub-items on or off: rows that sit under other rows. */
  setSubItems: (on: boolean) => Promise<void>;
  /** Turn dependencies on (or change how they shift dates), or off with false. */
  setDependencies: (settings: DependencySettings | false) => Promise<void>;
  addView: (type: DbView["type"]) => Promise<DbView | undefined>;
  updateView: (id: string, patch: Partial<Pick<DbView, "name" | "config" | "position">>) => void;
  /** The same view again, right after it. */
  duplicateView: (id: string) => Promise<DbView | undefined>;
  /** Layout: show the same view as another type. */
  setViewLayout: (id: string, type: DbView["type"]) => Promise<void>;
  deleteView: (id: string) => void;
  /** Templates for new rows (the New button's ▾). */
  addTemplate: () => Promise<DbTemplate | undefined>;
  /** `values` are merged into the template's; null clears one. */
  updateTemplate: (
    id: string,
    patch: Partial<Pick<DbTemplate, "title" | "titleMd" | "icon" | "position" | "repeat">> & { values?: Record<string, PropertyValue | null> },
  ) => void;
  duplicateTemplate: (id: string) => void;
  deleteTemplate: (id: string) => void;
  /** The template the New button uses; null for an empty page. */
  setDefaultTemplate: (id: string | null) => void;
}

/** The other rows that move when a row's date does, with their new dates (see shared/dbdeps.ts). */
export function shiftsFor(d: Database, rowId: string, propertyId: string, to: string | undefined): Map<string, string> {
  const deps = d.dependencies;
  if (!deps) return new Map();
  const dateOf = (id: string) => {
    const v = d.values[id]?.[propertyId];
    return typeof v === "string" ? v : undefined;
  };
  const blocking = (id: string) => {
    const v = d.values[id]?.[deps.blocking];
    return Array.isArray(v) ? v : [];
  };
  return shiftDependents(rowId, dateOf(rowId), to, deps, dateOf, blocking);
}

/** `linkId`: a linked view of the database (a block in another page), which has views of its own. */
export function useDatabase(id: string, ws: Workspace, linkId?: string): DatabaseHandle {
  const [data, setData] = useState<Database | null>(null);
  const [error, setError] = useState<string | null>(null);
  const version = ws.dbVersion[id] ?? 0;
  const base = `/api/databases/${id}`;
  const read = linkId ? `${base}?link=${encodeURIComponent(linkId)}` : base;

  const load = useCallback(async () => {
    try {
      const res = await api.get<{ database: Database }>(read);
      setData(res.database);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [read]);

  useEffect(() => {
    void load();
  }, [load, version]);

  // Recover automatically once the server is reachable again after a disconnect.
  useEffect(() => {
    const onRecover = () => void load();
    addEventListener(OFFLINE_FLUSHED, onRecover);
    addEventListener(RECONNECT_KICK, onRecover);
    addEventListener(DESKTOP_RESUME, onRecover);
    return () => {
      removeEventListener(OFFLINE_FLUSHED, onRecover);
      removeEventListener(RECONNECT_KICK, onRecover);
      removeEventListener(DESKTOP_RESUME, onRecover);
    };
  }, [load]);

  const formulaContext = useMemo<FormulaContext>(() => {
    const members = new Map(ws.members.map((m) => [m.id, m.name]));
    const pages = new Map(ws.pages.map((p) => [p.id, p.title]));
    return {
      titleName: data?.titleName ?? "Name",
      names: (pid) => members.get(pid) ?? (pages.has(pid) ? pages.get(pid) || "Untitled" : ""),
    };
  }, [ws.members, ws.pages, data?.titleName]);

  const rows = useMemo<Row[]>(() => {
    const list = ws.pages
      .filter((p) => p.parentId === id)
      .map((p) => ({
        id: p.id,
        title: p.title,
        icon: p.icon,
        cover: p.cover,
        position: p.position,
        createdAt: p.createdAt,
        values: data?.values[p.id] ?? {},
      }));
    // Formulas are worked out here too, from the values as they are now, so one
    // updates the moment a cell it reads (or the row's title) changes.
    if (data?.properties.some((p) => p.type === "formula")) {
      for (const r of list) r.values = { ...r.values };
      computeFormulas(data.properties, list, formulaContext);
    }
    return list;
  }, [ws.pages, data, id, formulaContext]);

  // Every write: apply locally, send, and on failure resync from the server.
  const send = useCallback(
    async <T>(fn: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await fn();
      } catch (err) {
        setError((err as Error).message);
        void load();
        return undefined;
      }
    },
    [load],
  );

  const setValue: DatabaseHandle["setValue"] = (rowId, propertyId, value) => {
    setData((d) => {
      if (!d) return d;
      // A date that moves takes the rows it blocks along, as the server will.
      const isDate = d.dependencies && d.properties.find((p) => p.id === propertyId)?.type === "date";
      const moved = isDate ? shiftsFor(d, rowId, propertyId, typeof value === "string" ? value : undefined) : [];
      const row = { ...(d.values[rowId] ?? {}) };
      if (value === null || value === "" || value === false || (Array.isArray(value) && !value.length))
        delete row[propertyId];
      else row[propertyId] = value;
      const others = Object.fromEntries([...moved].map(([id, date]) => [id, { ...d.values[id], [propertyId]: date }]));
      const had = d.reminders?.[rowId]?.[propertyId];
      const reminders = had ? withReminder(d.reminders, rowId, propertyId, typeof value === "string" && value ? fitRemind(had, value) : null) : d.reminders;
      return { ...d, reminders, values: { ...d.values, ...others, [rowId]: row } };
    });
    void send(() => api.patch(`/api/rows/${rowId}`, { values: { [propertyId]: value } }));
  };

  const setValues: DatabaseHandle["setValues"] = (rows) => {
    if (!rows.length) return;
    setData((d) => {
      if (!d) return d;
      const next = { ...d.values };
      for (const r of rows) {
        const row = { ...next[r.id] };
        for (const [pid, v] of Object.entries(r.values))
          if (v === null || v === "" || v === false || (Array.isArray(v) && !v.length)) delete row[pid];
          else row[pid] = v;
        next[r.id] = row;
      }
      return { ...d, values: next };
    });
    // In slices the server takes; what it moves along (dependencies, reminders) comes back with its nudge.
    void send(async () => {
      for (let i = 0; i < rows.length; i += 500) await api.patch(`${base}/rows`, { rows: rows.slice(i, i + 500) });
    });
  };

  const setReminder: DatabaseHandle["setReminder"] = (rowId, propertyId, remind) => {
    setData((d) => d && { ...d, reminders: withReminder(d.reminders, rowId, propertyId, remind) });
    void send(() => api.patch(`/api/rows/${rowId}`, { reminders: { [propertyId]: remind } }));
  };

  const addRow: DatabaseHandle["addRow"] = async (values, at, template) => {
    const res = await send(() =>
      api.post<{ page: Page }>(`${base}/rows`, { id: uuid(), values, at, ...(template ? { template, now: clock() } : {}) }),
    );
    if (!res) return undefined;
    setData((d) => (d ? { ...d, values: { ...d.values, [res.page.id]: values ?? {} } } : d));
    // A template brings values of its own, and so does the server: the row's ID, who made it.
    if (template || data?.properties.some((p) => isComputed(p.type) || p.type === "unique_id")) void load();
    await ws.refresh();
    return res.page;
  };

  const addProperty: DatabaseHandle["addProperty"] = async (type, name, config, options) => {
    const res = await send(() => api.post<{ property: Property }>(`${base}/properties`, { type, name, config, ...(options ? { options: options.map((o) => ({ ...o, id: "" })) } : {}) }));
    if (res) setData((d) => (d ? { ...d, properties: [...d.properties, res.property] } : d));
    // These arrive with values of their own, and a relation may have added its mirror to another database.
    if (res && (type === "relation" || (isReadOnly(type) && type !== "formula"))) void load();
    return res?.property;
  };

  const updateProperty: DatabaseHandle["updateProperty"] = async (pid, patch) => {
    const { config, ...local } = patch;
    // A number's format is display-only, so it can show at once like a rename.
    const format = config && typeof config === "object" && "format" in config ? (config as { format?: NumberFormat }) : null;
    setData(
      (d) =>
        d && {
          ...d,
          properties: d.properties
            .map((p) => (p.id === pid ? { ...p, ...local, ...(format ? { config: { ...p.config, ...format } as Property["config"] } : {}) } : p))
            .sort((a, b) => a.position - b.position), // a column dragged to a new place moves there at once
        },
    );
    const res = await send(() => api.patch<{ property: Property }>(`${base}/properties/${pid}`, patch));
    // Type changes, option edits and relation / rollup settings rewrite values server-side; pick those up.
    if (res && (patch.type || patch.options || config)) void load();
    return res?.property;
  };

  const duplicateProperty: DatabaseHandle["duplicateProperty"] = async (pid) => {
    if (await send(() => api.post(`${base}/properties/${pid}/duplicate`))) await load();
  };

  const deleteProperty: DatabaseHandle["deleteProperty"] = (pid) => {
    setData((d) => d && { ...d, properties: d.properties.filter((p) => p.id !== pid) });
    void send(() => api.del(`${base}/properties/${pid}`)).then(load);
  };

  const renameTitle: DatabaseHandle["renameTitle"] = (name) => {
    setData((d) => d && { ...d, titleName: name.trim() || "Name" });
    void send(() => api.patch<{ titleName: string }>(base, { titleName: name })).then(
      (res) => res && setData((d) => d && { ...d, titleName: res.titleName }),
    );
  };

  const setSubItems: DatabaseHandle["setSubItems"] = async (on) => {
    if (!on) setData((d) => d && { ...d, subItems: null });
    // Turning them on adds their two properties.
    if (await send(() => api.patch(base, { subItems: on }))) await load();
  };

  const setDependencies: DatabaseHandle["setDependencies"] = async (settings) => {
    setData((d) => d && { ...d, dependencies: settings && d.dependencies ? { ...d.dependencies, ...settings } : settings ? d.dependencies : null });
    if (await send(() => api.patch(base, { dependencies: settings }))) await load();
  };

  const addView: DatabaseHandle["addView"] = async (type) => {
    const res = await send(() => api.post<{ view: DbView }>(`${base}/views`, { type, ...(linkId ? { linkId } : {}) }));
    if (res) await load(); // a board may have created a Status property
    return res?.view;
  };

  const updateView: DatabaseHandle["updateView"] = (vid, patch) => {
    setData((d) => d && { ...d, views: d.views.map((v) => (v.id === vid ? { ...v, ...patch } : v)).sort((a, b) => a.position - b.position) });
    void send(() => api.patch(`${base}/views/${vid}`, patch));
  };

  const duplicateView: DatabaseHandle["duplicateView"] = async (vid) => {
    const views = data?.views ?? [];
    const i = views.findIndex((v) => v.id === vid);
    const from = views[i];
    if (!from) return undefined;
    const names = new Set(views.map((v) => v.name));
    const stem = from.name.replace(/ \(\d+\)$/, "");
    let n = 1;
    while (names.has(`${stem} (${n})`)) n++;
    const res = await send(async () => {
      const { view } = await api.post<{ view: DbView }>(`${base}/views`, { type: from.type, name: `${stem} (${n})`, config: from.config, ...(linkId ? { linkId } : {}) });
      const next = views[i + 1];
      if (next) await api.patch(`${base}/views/${view.id}`, { position: (from.position + next.position) / 2 });
      return view;
    });
    if (res) await load();
    return res;
  };

  const setViewLayout: DatabaseHandle["setViewLayout"] = async (vid, type) => {
    setData((d) => d && { ...d, views: d.views.map((v) => (v.id === vid ? { ...v, type } : v)) });
    // The server may pick a board's columns or a calendar's date, or make a property for them.
    if (await send(() => api.patch(`${base}/views/${vid}`, { type }))) await load();
  };

  const deleteView: DatabaseHandle["deleteView"] = (vid) => {
    setData((d) => d && { ...d, views: d.views.filter((v) => v.id !== vid) });
    void send(() => api.del(`${base}/views/${vid}`));
  };

  const addTemplate: DatabaseHandle["addTemplate"] = async () => {
    const res = await send(() => api.post<{ template: DbTemplate }>(`${base}/templates`, { title: "" }));
    if (res) setData((d) => d && { ...d, templates: [...(d.templates ?? []), res.template] });
    return res?.template;
  };

  const updateTemplate: DatabaseHandle["updateTemplate"] = (tid, patch) => {
    const merge = (t: DbTemplate): DbTemplate => {
      const { values: changed, ...rest } = patch;
      const values = { ...t.values };
      for (const [pid, v] of Object.entries(changed ?? {}))
        if (v === null || v === "" || v === false || (Array.isArray(v) && !v.length)) delete values[pid];
        else values[pid] = v;
      return { ...t, ...rest, values };
    };
    setData((d) => d && { ...d, templates: d.templates?.map((t) => (t.id === tid ? merge(t) : t)).sort((a, b) => a.position - b.position) });
    void send(() => api.patch(`${base}/templates/${tid}`, patch));
  };

  const duplicateTemplate: DatabaseHandle["duplicateTemplate"] = async (tid) => {
    const res = await send(() => api.post<{ template: DbTemplate }>(`${base}/templates/${tid}/duplicate`, {}));
    if (res) setData((d) => d && { ...d, templates: [...(d.templates ?? []).filter((t) => t.id !== res.template.id), res.template].sort((a, b) => a.position - b.position) });
  };

  const deleteTemplate: DatabaseHandle["deleteTemplate"] = (tid) => {
    setData(
      (d) =>
        d && {
          ...d,
          templates: d.templates?.filter((t) => t.id !== tid),
          defaultTemplate: d.defaultTemplate === tid ? null : d.defaultTemplate,
        },
    );
    void send(() => api.del(`${base}/templates/${tid}`));
  };

  const setDefaultTemplate: DatabaseHandle["setDefaultTemplate"] = (tid) => {
    setData((d) => d && { ...d, defaultTemplate: tid });
    void send(() => api.put(`${base}/default-template`, { templateId: tid }));
  };

  const retry = useCallback(() => {
    setError(null);
    void load();
  }, [load]);

  return {
    data,
    error,
    retry,
    rows,
    formulaContext,
    setValue,
    setValues,
    setReminder,
    addRow,
    addProperty,
    updateProperty,
    duplicateProperty,
    deleteProperty,
    renameTitle,
    setSubItems,
    setDependencies,
    addView,
    updateView,
    duplicateView,
    setViewLayout,
    deleteView,
    addTemplate,
    updateTemplate,
    duplicateTemplate,
    deleteTemplate,
    setDefaultTemplate,
  };
}
